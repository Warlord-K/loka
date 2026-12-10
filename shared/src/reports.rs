use anyhow::{bail, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

use crate::access::Role;
use crate::world::{NewEvent, WorldStore};

pub const MAX_BODY: usize = 512 * 1024;
pub const PAGE_KIT: &str = include_str!("page_kit.css");
const PAGE_HEIGHT: &str = "(()=>{let t=0;const s=()=>{cancelAnimationFrame(t);t=requestAnimationFrame(()=>parent.postMessage({lokaPageHeight:document.documentElement.scrollHeight},\"*\"))};const o=new ResizeObserver(s);o.observe(document.documentElement);addEventListener(\"DOMContentLoaded\",()=>document.body&&o.observe(document.body));addEventListener(\"load\",s)})()";
const PAGE_VIDEO: &str = "(()=>{const p=(v)=>{if(v.dataset.lokaVideo||v.poster||v.autoplay)return;v.dataset.lokaVideo=\"1\";v.playsInline=true;if(!v.preload||v.preload===\"none\")v.preload=\"metadata\";const f=(u)=>u&&!/^(?:data|blob):/i.test(u)&&!u.includes(\"#\")?u+\"#t=0.1\":u;let m=false,c=false,h=false;const a=v.getAttribute(\"src\");if(a){h=a.includes(\"#\");const n=f(a);if(n!==a){v.setAttribute(\"src\",n);c=true}else if(!h)m=true}else{for(const s of v.querySelectorAll(\"source[src]\")){const r=s.getAttribute(\"src\");if(!r)continue;if(r.includes(\"#\"))h=true;const n=f(r);if(n!==r){s.setAttribute(\"src\",n);c=true}else if(!r.includes(\"#\"))m=true}}if(h)return;let w=true;const k=()=>{if(!w||!v.paused)return;const d=v.duration;if(m||(Number.isFinite(d)&&d>0&&d<=0.1))try{v.currentTime=Number.isFinite(d)&&d>0?d*0.5:0.1}catch{}};v.addEventListener(\"loadedmetadata\",k,{once:true});v.addEventListener(\"play\",()=>{if(!w)return;w=false;if(v.currentTime>0&&v.currentTime<=0.15)v.currentTime=0},{once:true});if(c)v.load();else if(v.readyState>=1)k()};const scan=(root)=>root&&root.querySelectorAll&&root.querySelectorAll(\"video\").forEach(p);const boot=()=>{scan(document);if(document.body)new MutationObserver((list)=>{for(const r of list)for(const n of r.addedNodes){if(n.nodeName===\"VIDEO\")p(n);else scan(n)}}).observe(document.body,{childList:true,subtree:true})};if(document.readyState===\"loading\")addEventListener(\"DOMContentLoaded\",boot,{once:true});else boot()})()";
pub const MAX_TAGS: usize = 12;
const MAX_TITLE: usize = 200;
const MAX_FOLDER_DEPTH: usize = 6;
const KEEP_REVISIONS: i64 = 100;
const MERGE_SECS: i64 = 300;
const QUIET_CHARS: usize = 600;
const WORKSPACE_REQUEST_NAMESPACE: Uuid = Uuid::from_u128(0x84571a4a_41b4_4f35_98c5_7d63f2cc13af);
pub const STALE_REPORT: &str = "Someone saved a newer version of this report while you were editing.";
pub const MEMBER_NOT_IN_ORG: &str = "Only people in this workspace's organization can join it.";
pub const MEMBER_IS_OWNER: &str = "The owner already has this workspace.";
pub const MEMBER_PRACTICE: &str = "Practice pads stay private to the person practicing.";
pub const MEMBER_ROLE: &str = "role is view or edit";
pub const CHANNEL_UNREADABLE: &str = "The workspace owner cannot read that channel.";

pub fn member_sql(alias: &str, viewer: &str) -> String {
    format!("EXISTS (SELECT 1 FROM world_report_members wm WHERE wm.report_id = {alias}.id AND wm.user_id = {viewer})")
}

pub fn reader_sql(alias: &str, viewer: &str) -> String {
    format!("({alias}.owner_user_id = {viewer} OR {alias}.visibility = 'public' OR {})", member_sql(alias, viewer))
}

fn visible(org: &str) -> String {
    format!("(r.org_id = {org} AND {})", reader_sql("r", "$1"))
}

fn shared_column() -> String {
    format!("(r.owner_user_id <> $1 AND {}) AS shared", member_sql("r", "$1"))
}

const REPORT_LOOKUP: &str = "AND (r.id::text LIKE $2 OR lower(r.title) = lower($3) OR r.slug = lower($3))
  ORDER BY (r.owner_user_id = $1) DESC, (lower(r.title) = lower($3)) DESC, r.updated_at DESC LIMIT 1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MemberRole {
    View,
    Edit,
}

impl MemberRole {
    pub fn parse(role: &str) -> Option<MemberRole> {
        match role {
            "view" => Some(MemberRole::View),
            "edit" => Some(MemberRole::Edit),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            MemberRole::View => "view",
            MemberRole::Edit => "edit",
        }
    }
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ReportMember {
    pub user_id: Uuid,
    pub name: Option<String>,
    pub image: Option<String>,
    pub role: String,
    pub added_by: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug)]
pub enum MemberChange {
    Saved(ReportMember),
    Refused(&'static str),
}
pub(crate) const BRIEF_COLUMNS: &str = "r.id, r.owner_user_id, r.author_agent_id, r.author_user_id, r.title, r.slug, r.tags, r.folder, r.pinned,
  r.visibility, r.revision, r.task_id, r.created_at, r.updated_at,
  left(r.body, CASE WHEN r.format = 'html' THEN 8000 ELSE 280 END) AS excerpt,
  octet_length(r.body) AS size, r.kind, r.format, (r.share_token IS NOT NULL) AS link_shared,
  (SELECT COUNT(*) FROM world_canvas_marks m WHERE m.report_id = r.id AND m.status = 'open') AS open_marks,
  CASE WHEN r.kind = 'canvas' AND jsonb_typeof(r.canvas->'items') = 'array' THEN jsonb_array_length(r.canvas->'items') ELSE 0 END AS item_count, r.practice, r.challenge_id";

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct Report {
    pub id: Uuid,
    pub owner_user_id: Uuid,
    pub author_agent_id: Option<Uuid>,
    pub author_user_id: Option<Uuid>,
    pub title: String,
    pub slug: String,
    pub body: String,
    pub tags: Vec<String>,
    pub folder: String,
    pub pinned: bool,
    pub visibility: String,
    pub links: Vec<Uuid>,
    pub revision: i32,
    pub task_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[sqlx(default)]
    pub org_id: Option<Uuid>,
    #[sqlx(default)]
    pub kind: String,
    #[sqlx(default)]
    pub canvas: Option<serde_json::Value>,
    #[sqlx(default)]
    pub practice: Option<serde_json::Value>,
    #[sqlx(default)]
    #[serde(default)]
    pub challenge_id: Option<Uuid>,
    #[sqlx(default)]
    #[serde(default)]
    pub channel_id: Option<Uuid>,
    #[sqlx(default)]
    #[serde(default)]
    pub format: String,
    #[sqlx(default)]
    #[serde(skip)]
    pub share_token: Option<String>,
}

impl Report {
    pub fn is_html(&self) -> bool {
        self.format == "html"
    }
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct ReportBrief {
    pub id: Uuid,
    pub owner_user_id: Uuid,
    pub author_agent_id: Option<Uuid>,
    pub author_user_id: Option<Uuid>,
    pub title: String,
    pub slug: String,
    pub tags: Vec<String>,
    pub folder: String,
    pub pinned: bool,
    pub visibility: String,
    pub revision: i32,
    pub task_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub excerpt: String,
    pub size: i32,
    pub kind: String,
    pub open_marks: i64,
    pub item_count: i32,
    pub practice: Option<serde_json::Value>,
    #[sqlx(default)]
    pub challenge_id: Option<Uuid>,
    #[sqlx(default)]
    pub shared: bool,
    #[sqlx(default)]
    pub format: String,
    #[sqlx(default)]
    pub link_shared: bool,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct SharedPage {
    pub id: Uuid,
    pub title: String,
    pub format: String,
    pub body: String,
    pub updated_at: DateTime<Utc>,
    pub author: Option<String>,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct RevisionBrief {
    pub revision: i32,
    pub title: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub author_agent_id: Option<Uuid>,
    pub author_user_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub size: i32,
}

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct Revision {
    pub revision: i32,
    pub title: String,
    pub body: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub author_agent_id: Option<Uuid>,
    pub author_user_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    #[sqlx(default)]
    pub canvas: Option<serde_json::Value>,
    #[sqlx(default)]
    #[serde(skip)]
    pub version: Option<Vec<u8>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReportActor {
    Agent(Uuid),
    User(Uuid),
}

impl ReportActor {
    pub(crate) fn agent(self) -> Option<Uuid> {
        match self {
            ReportActor::Agent(id) => Some(id),
            ReportActor::User(_) => None,
        }
    }

    pub(crate) fn user(self) -> Option<Uuid> {
        match self {
            ReportActor::User(id) => Some(id),
            ReportActor::Agent(_) => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct NewReport {
    pub owner_user_id: Uuid,
    pub by: ReportActor,
    pub title: String,
    pub body: String,
    pub folder: Option<String>,
    pub tags: Vec<String>,
    pub visibility: Option<String>,
    pub pinned: bool,
    pub task_id: Option<Uuid>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReportPatch {
    pub title: Option<String>,
    pub body: Option<String>,
    pub append: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    pub pinned: Option<bool>,
    pub visibility: Option<String>,
    pub base_updated_at: Option<DateTime<Utc>>,
    #[serde(default, deserialize_with = "present")]
    pub channel_id: Option<Option<Uuid>>,
    #[serde(skip)]
    pub canvas: Option<serde_json::Value>,
}

fn present<'de, D: serde::Deserializer<'de>>(value: D) -> std::result::Result<Option<Option<Uuid>>, D::Error> {
    Option::<Uuid>::deserialize(value).map(Some)
}

#[derive(Debug)]
pub struct StaleReport(pub Box<Report>);

fn history_content<'a>(report: &Report, title: &'a str, body: &'a str, folder: &'a str, tags: &'a [String], canvas: Option<&'a serde_json::Value>) -> crate::history::Content<'a> {
    let workspace = report.kind == "canvas";
    crate::history::Content { title, folder, tags, body: (!workspace).then_some(body), canvas: if workspace { canvas } else { None } }
}

pub(crate) fn normalize_workspace_summary(kind: &str, body: &mut String) {
    if kind != "canvas" {
        return;
    }
    let first = body.split_once('\n').map_or(body.as_str(), |(line, _)| line);
    let Some(counts) = first.strip_prefix("Canvas with ").and_then(|line| line.strip_suffix('.')) else {
        return;
    };
    let Some((items, arrows)) = counts.split_once(" items and ") else {
        return;
    };
    let Some(arrows) = arrows.strip_suffix(" arrows") else {
        return;
    };
    if !items.is_empty() && !arrows.is_empty() && items.bytes().all(|byte| byte.is_ascii_digit()) && arrows.bytes().all(|byte| byte.is_ascii_digit()) {
        body.replace_range(.."Canvas".len(), "Workspace");
    }
}

fn normalized_report(mut report: Report) -> Report {
    normalize_workspace_summary(&report.kind, &mut report.body);
    report
}

pub fn html_text(html: &str, max_chars: usize) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::new();
    let mut at = 0;
    while at < html.len() {
        let Some(open) = lower[at..].find('<').map(|i| at + i) else {
            out.push_str(&html[at..]);
            break;
        };
        out.push_str(&html[at..open]);
        out.push(' ');
        let skipped = ["script", "style", "head", "template", "noscript"].iter().find_map(|tag| {
            let name = format!("<{tag}");
            let next = lower.as_bytes().get(open + name.len()).copied();
            if lower[open..].starts_with(&name) && matches!(next, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r')) {
                Some(lower[open..].find(&format!("</{tag}")).map_or(html.len(), |end| open + end + tag.len() + 2))
            } else {
                None
            }
        });
        at = match skipped {
            Some(end) => lower[end.min(html.len())..].find('>').map_or(html.len(), |gt| end + gt + 1),
            None => lower[open..].find('>').map_or(html.len(), |gt| open + gt + 1),
        };
        if out.split_whitespace().map(str::len).sum::<usize>() > max_chars * 2 {
            break;
        }
    }
    let text = out.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max_chars).collect()
}

fn normalized_brief(mut report: ReportBrief) -> ReportBrief {
    if report.format == "html" {
        report.excerpt = html_text(&report.excerpt, 280);
    }
    normalize_workspace_summary(&report.kind, &mut report.excerpt);
    report
}

#[derive(Default)]
pub(crate) struct ReportEventOptions<'a> {
    pub activity: Option<&'a crate::canvas::Activity>,
    pub canvas_change: bool,
}

fn report_event_value(kind: &str, report: &Report, by: ReportActor, quiet: bool, options: ReportEventOptions<'_>, members: &[Uuid]) -> NewEvent {
    let mut payload = json!({
        "report_id": report.id,
        "org_id": report.org_id,
        "title": report.title,
        "folder": report.folder,
        "owner_user_id": report.owner_user_id,
        "visibility": report.visibility,
        "revision": report.revision,
        "report_kind": report.kind,
        "author_agent_id": by.agent(),
        "quiet": quiet,
        "members": members,
    });
    if let Some(activity) = options.activity {
        payload["activity"] = json!(activity);
    }
    if options.canvas_change {
        payload["canvas_change"] = json!(true);
    }
    let mut event = NewEvent::new(kind).actor(by.user()).task(report.task_id).payload(payload);
    if let Some(agent) = by.agent() {
        event = event.agent(agent);
    }
    event
}

impl std::fmt::Display for StaleReport {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(STALE_REPORT)
    }
}

impl std::error::Error for StaleReport {}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ReportFilter {
    pub query: Option<String>,
    pub folder: Option<String>,
    pub tag: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
    pub practice: Option<bool>,
    pub kind: Option<String>,
}

pub fn can_read(report: &Report, viewer: Uuid, role: Role, org: Uuid, member: Option<MemberRole>) -> bool {
    report.org_id == Some(org) && (report.owner_user_id == viewer || report.visibility == "public" || role == Role::Admin || member.is_some())
}

pub fn can_edit(report: &Report, viewer: Uuid, role: Role, org: Uuid, member: Option<MemberRole>) -> bool {
    can_manage(report, viewer, role, org) || (report.org_id == Some(org) && member == Some(MemberRole::Edit))
}

pub fn can_manage(report: &Report, viewer: Uuid, role: Role, org: Uuid) -> bool {
    report.org_id == Some(org) && (report.owner_user_id == viewer || role == Role::Admin)
}

pub fn access_of(report: &Report, viewer: Uuid, role: Role, member: Option<MemberRole>) -> &'static str {
    if report.owner_user_id == viewer {
        "owner"
    } else if role == Role::Admin {
        "admin"
    } else if member.is_some() {
        "member"
    } else {
        "org"
    }
}

pub fn clean_title(title: &str) -> Result<String> {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ").replace(['[', ']', '|'], "");
    let title = title.trim();
    if title.is_empty() {
        bail!("reports need a title");
    }
    if title.chars().count() > MAX_TITLE {
        bail!("titles are at most {MAX_TITLE} characters");
    }
    Ok(title.to_string())
}

pub fn clean_folder(folder: &str) -> Result<String> {
    let parts: Vec<String> = folder
        .split(['/', '\\'])
        .map(|p| p.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|p| !p.is_empty() && p != "." && p != "..")
        .collect();
    if parts.len() > MAX_FOLDER_DEPTH {
        bail!("folders nest at most {MAX_FOLDER_DEPTH} deep");
    }
    if parts.iter().any(|p| p.chars().count() > 60) {
        bail!("folder names are at most 60 characters");
    }
    Ok(parts.join("/"))
}

pub fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let t: String = tag
            .trim()
            .trim_start_matches('#')
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-")
            .chars()
            .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '/'))
            .take(40)
            .collect();
        if !t.is_empty() && !out.contains(&t) {
            out.push(t);
        }
        if out.len() == MAX_TAGS {
            break;
        }
    }
    out
}

pub const REPO_NOTES_FOLDER: &str = "Repo notes";
pub const REPO_NOTES_TAG: &str = "repo-notes";
const REPO_NOTES_MAX: usize = 12 * 1024;
const REPO_NOTE_MAX: usize = 400;
const REPO_NOTES_PER_TASK: usize = 12;
const REPO_NOTES_TRIES: u32 = 3;

pub fn repo_notes_title(repo: &str) -> String {
    format!("Repo notes: {}", repo.trim().trim_end_matches(".git"))
}

fn note_key(note: &str) -> String {
    note.trim_start_matches(['-', '*', ' ']).trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn merge_repo_notes(body: &str, notes: &[String]) -> Option<String> {
    let mut lines: Vec<String> = body.lines().filter(|l| l.trim_start().starts_with("- ")).map(|l| l.trim().to_string()).collect();
    let mut seen: Vec<String> = lines.iter().map(|l| note_key(l)).collect();
    let mut added = false;
    for note in notes.iter().take(REPO_NOTES_PER_TASK) {
        let note: String = note.split_whitespace().collect::<Vec<_>>().join(" ").trim_start_matches(['-', '*', ' ']).chars().take(REPO_NOTE_MAX).collect();
        let key = note_key(&note);
        if key.is_empty() || seen.contains(&key) {
            continue;
        }
        seen.push(key);
        lines.push(format!("- {note}"));
        added = true;
    }
    if !added {
        return None;
    }
    while lines.iter().map(|l| l.len() + 1).sum::<usize>() > REPO_NOTES_MAX && lines.len() > 1 {
        lines.remove(0);
    }
    Some(format!("Short, durable facts agents learned while working in this repository. Edit or remove anything that is wrong; agents read this before each quest here.\n\n{}\n", lines.join("\n")))
}

pub fn repo_notes_prompt(body: &str, cap: usize) -> String {
    let lines: Vec<&str> = body.lines().filter(|l| l.trim_start().starts_with("- ")).collect();
    let mut kept: Vec<&str> = Vec::new();
    let mut size = 0;
    for line in lines.iter().rev() {
        if size + line.len() + 1 > cap {
            break;
        }
        size += line.len() + 1;
        kept.push(line);
    }
    if kept.is_empty() {
        return String::new();
    }
    kept.reverse();
    format!("What earlier quests learned about this repository (from the Repo notes report; trust the code if they disagree):\n{}", kept.join("\n"))
}

fn check_body(body: &str) -> Result<()> {
    if body.len() > MAX_BODY {
        bail!("pages are at most 512 KB; split it into linked pages with [[Title]] links");
    }
    Ok(())
}

pub fn check_html(body: &str) -> Result<()> {
    check_body(body)?;
    let lower = body.to_ascii_lowercase();
    if lower.trim().is_empty() {
        bail!("an HTML page needs some HTML");
    }
    let squeezed: String = lower.chars().filter(|c| !c.is_whitespace() && *c != '"' && *c != '\'').collect();
    if squeezed.contains("type=password") || squeezed.contains("autocomplete=cc-") || squeezed.contains("autocomplete=current-password") {
        bail!("pages cannot ask for passwords or card details");
    }
    Ok(())
}

pub fn new_share_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), &Uuid::new_v4().simple().to_string()[..8])
}

fn open_tag_end(lower: &str, name: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(found) = lower[from..].find(name).map(|at| from + at) {
        let next = lower.as_bytes().get(found + name.len()).copied();
        if matches!(next, Some(b'>' | b' ' | b'\t' | b'\n' | b'\r')) {
            return lower[found..].find('>').map(|end| found + end + 1);
        }
        from = found + name.len();
    }
    None
}

pub fn with_page_kit(html: &str) -> String {
    let style = format!("<style data-loka-kit>{PAGE_KIT}</style><script data-loka-kit>{PAGE_HEIGHT};{PAGE_VIDEO}</script>");
    let lower = html.to_ascii_lowercase();
    match open_tag_end(&lower, "<head").or_else(|| open_tag_end(&lower, "<html")) {
        Some(at) => format!("{}{style}{}", &html[..at], &html[at..]),
        None if lower.trim_start().starts_with("<!doctype") => format!("{html}{style}"),
        None => format!("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">{style}</head><body>{html}</body></html>"),
    }
}

pub fn share_url(token: &str) -> String {
    format!("{}/p/{token}", crate::app_links::app_url())
}
pub fn valid_share_token(token: &str) -> bool {
    (32..=64).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_alphanumeric())
}

fn prose(body: &str) -> String {
    let mut out = String::new();
    let mut fenced = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let mut inline = false;
        for ch in line.chars() {
            if ch == '`' {
                inline = !inline;
            } else if !inline {
                out.push(ch);
            }
        }
        out.push('\n');
    }
    out
}

pub fn wiki_links(body: &str) -> Vec<String> {
    let text = prose(body);
    let mut out: Vec<String> = Vec::new();
    let mut rest = text.as_str();
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else { break };
        let inner = &after[..end];
        if !inner.contains('\n') {
            let target = inner.split('|').next().unwrap_or("").split('#').next().unwrap_or("").trim();
            if !target.is_empty() && target.chars().count() <= MAX_TITLE && !out.iter().any(|t| t.eq_ignore_ascii_case(target)) {
                out.push(target.to_string());
            }
        }
        rest = &after[end + 2..];
    }
    out
}

pub fn report_refs(body: &str) -> Vec<String> {
    let text = prose(body);
    let mut out: Vec<String> = Vec::new();
    for (i, _) in text.match_indices("report:") {
        let before = text[..i].chars().last();
        if before.is_some_and(|c| c.is_alphanumeric()) {
            continue;
        }
        let id: String = text[i + 7..].chars().take_while(|c| c.is_ascii_hexdigit() || *c == '-').take(36).collect();
        let id = id.to_lowercase();
        if id.replace('-', "").len() >= 6 && !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

fn ref_key(key: &str) -> String {
    let key = key.trim();
    let key = key.strip_prefix("report:").unwrap_or(key);
    let key = key.strip_prefix("[[").and_then(|k| k.strip_suffix("]]")).unwrap_or(key);
    key.split('|').next().unwrap_or(key).trim().to_string()
}

fn report_lookup_key(key: &str) -> Option<(String, Option<String>)> {
    let key = ref_key(key);
    if key.is_empty() {
        return None;
    }
    let hex = key.replace('-', "");
    let id_prefix = (hex.len() >= 6 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| format!("{}%", key.to_lowercase()));
    Some((key, id_prefix))
}

fn slug_base(title: &str) -> String {
    let s: String = slug::slugify(title).chars().take(60).collect();
    let s = s.trim_matches('-').to_string();
    if s.is_empty() {
        "report".into()
    } else {
        s
    }
}

fn changed_chars(a: &str, b: &str) -> usize {
    let prefix = a.bytes().zip(b.bytes()).take_while(|(x, y)| x == y).count();
    let suffix = a.bytes().rev().zip(b.bytes().rev()).take_while(|(x, y)| x == y).count();
    let shared = (prefix + suffix).min(a.len().min(b.len()));
    a.len().max(b.len()) - shared
}

impl WorldStore {
    async fn report_org_in(&self, db: &mut sqlx::PgConnection, new: &NewReport) -> Result<Option<Uuid>> {
        Ok(sqlx::query_scalar(
            "SELECT COALESCE((SELECT org_id FROM agent_profiles WHERE id = $2), (SELECT org_id FROM agent_tasks WHERE id = $3),
                             world_active_org($1), world_only_org(), world_default_org())",
        )
        .bind(new.owner_user_id)
        .bind(new.by.agent())
        .bind(new.task_id)
        .fetch_one(db)
        .await?)
    }

    async fn unused_report_slug(&self, db: impl sqlx::PgExecutor<'_>, owner: Uuid, title: &str, except: Option<Uuid>) -> Result<String> {
        let base = slug_base(title);
        let taken: Vec<String> = sqlx::query_scalar(
            "SELECT slug FROM world_reports WHERE owner_user_id = $1 AND (slug = $2 OR slug LIKE $2 || '-%') AND id IS DISTINCT FROM $3",
        )
        .bind(owner)
        .bind(&base)
        .bind(except)
        .fetch_all(db)
        .await?;
        if !taken.contains(&base) {
            return Ok(base);
        }
        Ok((2..).map(|n| format!("{base}-{n}")).find(|s| !taken.contains(s)).unwrap_or(base))
    }

    pub(crate) async fn resolve_report_links(&self, db: impl sqlx::PgExecutor<'_>, owner: Uuid, org: Option<Uuid>, body: &str, me: Option<Uuid>) -> Result<Vec<Uuid>> {
        let titles: Vec<String> = wiki_links(body).iter().map(|t| t.to_lowercase()).collect();
        let refs: Vec<String> = report_refs(body).iter().map(|r| format!("{r}%")).collect();
        if titles.is_empty() && refs.is_empty() {
            return Ok(Vec::new());
        }
        Ok(sqlx::query_scalar(&format!(
            "SELECT DISTINCT r.id FROM world_reports r
             WHERE r.org_id = $5 AND {reader} AND r.id IS DISTINCT FROM $4
               AND (lower(r.title) = ANY($2) OR r.slug = ANY($2) OR r.id::text LIKE ANY($3))",
            reader = reader_sql("r", "$1"),
        ))
        .bind(owner)
        .bind(&titles)
        .bind(&refs)
        .bind(me)
        .bind(org)
        .fetch_all(db)
        .await?)
    }

    async fn relink_mentions(&self, owner: Uuid, org: Option<Uuid>, report: Uuid, title: &str) -> Result<()> {
        let pending: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
            "SELECT id, owner_user_id, body FROM world_reports
             WHERE id <> $2 AND owner_user_id = $1 AND org_id = $4 AND NOT links @> ARRAY[$2]
               AND strpos(lower(body), '[[' || lower($3)) > 0
             ORDER BY id",
        )
        .bind(owner)
        .bind(report)
        .bind(title)
        .bind(org)
        .fetch_all(self.pool())
        .await?;
        for (id, owner, body) in pending {
            let links = self.resolve_report_links(self.pool(), owner, org, &body, Some(id)).await?;
            sqlx::query("UPDATE world_reports SET links = $2 WHERE id = $1").bind(id).bind(&links).execute(self.pool()).await?;
        }
        Ok(())
    }

    pub async fn create_report(&self, new: NewReport) -> Result<Report> {
        self.insert_report(new, None, None).await
    }

    pub async fn create_html_page(&self, new: NewReport) -> Result<Report> {
        check_html(&new.body)?;
        let by = new.by;
        let mut tx = self.pool().begin().await?;
        let report = self.insert_report_in(&mut tx, new, None, None, None, None).await?;
        let report = sqlx::query_as::<_, Report>("UPDATE world_reports SET format = 'html', links = '{}' WHERE id = $1 RETURNING *").bind(report.id).fetch_one(&mut *tx).await?;
        crate::world::emit_in(&mut tx, &report_event_value("report.created", &report, by, false, ReportEventOptions::default(), &[]), None).await?;
        tx.commit().await?;
        self.relink_mentions(report.owner_user_id, report.org_id, report.id, &report.title).await?;
        Ok(report)
    }

    pub async fn share_link(&self, id: Uuid, on: bool) -> Result<Option<String>> {
        let token: Option<Option<String>> = if on {
            sqlx::query_scalar(
                "UPDATE world_reports SET share_token = COALESCE(share_token, $2), shared_at = COALESCE(shared_at, now())
                 WHERE id = $1 AND kind = 'doc' RETURNING share_token",
            )
            .bind(id)
            .bind(new_share_token())
            .fetch_optional(self.pool())
            .await?
        } else {
            sqlx::query_scalar("UPDATE world_reports SET share_token = NULL, shared_at = NULL WHERE id = $1 RETURNING share_token")
                .bind(id)
                .fetch_optional(self.pool())
                .await?
        };
        if on && token.is_none() {
            bail!("only written pages can be shared with a link");
        }
        Ok(token.flatten())
    }

    pub async fn shared_page(&self, token: &str) -> Result<Option<SharedPage>> {
        if !valid_share_token(token) {
            return Ok(None);
        }
        Ok(sqlx::query_as::<_, SharedPage>(
            "SELECT r.id, r.title, r.format, r.body, r.updated_at,
                    COALESCE(a.name, u.name) AS author
             FROM world_reports r
             JOIN users o ON o.id = r.owner_user_id
             LEFT JOIN orgs g ON g.id = r.org_id
             LEFT JOIN agent_profiles a ON a.id = r.author_agent_id
             LEFT JOIN users u ON u.id = COALESCE(r.author_user_id, r.owner_user_id)
             WHERE r.share_token = $1 AND r.kind = 'doc' AND o.disabled_at IS NULL AND g.suspended_at IS NULL",
        )
        .bind(token)
        .fetch_optional(self.pool())
        .await?)
    }
    async fn insert_report_in(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        new: NewReport,
        canvas: Option<&crate::canvas::Canvas>,
        practice: Option<&serde_json::Value>,
        id: Option<Uuid>,
        known_org: Option<Uuid>,
    ) -> Result<Report> {
        let title = clean_title(&new.title)?;
        check_body(&new.body)?;
        let folder = clean_folder(new.folder.as_deref().unwrap_or(""))?;
        let tags = clean_tags(&new.tags);
        let visibility = match new.visibility.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            None => "private".to_string(),
            Some(v @ ("private" | "public")) => v.to_string(),
            Some(_) => bail!("visibility is private or public"),
        };
        let slug = self.unused_report_slug(&mut **tx, new.owner_user_id, &title, None).await?;
        let org = match known_org {
            Some(org) => Some(org),
            None => self.report_org_in(tx, &new).await?,
        };
        let mut new = new;
        let mut canvas = canvas.cloned();
        if let Some(c) = canvas.as_mut() {
            Self::check_canvas_uploads(tx, &[new.owner_user_id], org, c, &crate::canvas::Canvas::default()).await?;
            Self::check_canvas_embeds(tx, new.owner_user_id, org, c, &crate::canvas::Canvas::default()).await?;
            new.body = c.summary();
        }
        let canvas = canvas.as_ref().map(crate::canvas::Canvas::to_value);
        let links = self.resolve_report_links(&mut **tx, new.owner_user_id, org, &new.body, None).await?;
        let report = sqlx::query_as::<_, Report>(
            "INSERT INTO world_reports (id, owner_user_id, author_agent_id, author_user_id, title, slug, body, tags, folder, pinned, visibility, links, task_id, org_id, kind, canvas, practice)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, CASE WHEN $15::jsonb IS NULL THEN 'doc' ELSE 'canvas' END, $15, $16) RETURNING *",
        )
        .bind(id.unwrap_or_else(Uuid::new_v4))
        .bind(new.owner_user_id)
        .bind(new.by.agent())
        .bind(new.by.user())
        .bind(&title)
        .bind(&slug)
        .bind(&new.body)
        .bind(&tags)
        .bind(&folder)
        .bind(new.pinned)
        .bind(&visibility)
        .bind(&links)
        .bind(new.task_id)
        .bind(org)
        .bind(&canvas)
        .bind(practice)
        .fetch_one(&mut **tx)
        .await?;
        let version = crate::history::record(tx, report.id, None, &history_content(&report, &report.title, &report.body, &report.folder, &report.tags, report.canvas.as_ref())).await?;
        sqlx::query(
            "INSERT INTO world_report_revisions (report_id, revision, title, body, folder, tags, author_agent_id, author_user_id, version, size)
             VALUES ($1, 1, $2, '', $3, $4, $5, $6, $7, $8)",
        )
        .bind(report.id)
        .bind(&report.title)
        .bind(&report.folder)
        .bind(&report.tags)
        .bind(new.by.agent())
        .bind(new.by.user())
        .bind(&version)
        .bind(report.body.len() as i32)
        .execute(&mut **tx)
        .await?;
        Ok(report)
    }

    pub(crate) async fn insert_report(&self, new: NewReport, canvas: Option<&crate::canvas::Canvas>, practice: Option<&serde_json::Value>) -> Result<Report> {
        let by = new.by;
        let mut tx = self.pool().begin().await?;
        let report = self.insert_report_in(&mut tx, new, canvas, practice, None, None).await?;
        crate::world::emit_in(&mut tx, &report_event_value("report.created", &report, by, false, ReportEventOptions::default(), &[]), None).await?;
        tx.commit().await?;
        self.relink_mentions(report.owner_user_id, report.org_id, report.id, &report.title).await?;
        Ok(report)
    }

    pub(crate) async fn insert_canvas_idempotent(&self, mut new: NewReport, canvas: &crate::canvas::Canvas, request_id: Uuid) -> Result<Report> {
        let by = new.by;
        let mut tx = self.pool().begin().await?;
        let org = self.report_org_in(&mut tx, &new).await?.ok_or_else(|| anyhow::anyhow!("a workspace needs an organization"))?;
        let mut key = [0_u8; 48];
        key[..16].copy_from_slice(new.owner_user_id.as_bytes());
        key[16..32].copy_from_slice(org.as_bytes());
        key[32..].copy_from_slice(request_id.as_bytes());
        let report_id = Uuid::new_v5(&WORKSPACE_REQUEST_NAMESPACE, &key);
        let mut lock_bytes = [0_u8; 8];
        lock_bytes.copy_from_slice(&report_id.as_bytes()[..8]);
        sqlx::query("SELECT pg_advisory_xact_lock($1)").bind(i64::from_be_bytes(lock_bytes)).execute(&mut *tx).await?;
        if let Some(report) = sqlx::query_as::<_, Report>(
            "SELECT * FROM world_reports
             WHERE id = $1 AND owner_user_id = $2 AND org_id = $3 AND kind = 'canvas' AND practice IS NULL AND task_id IS NULL",
        )
        .bind(report_id)
        .bind(new.owner_user_id)
        .bind(org)
        .fetch_optional(&mut *tx)
        .await?
        {
            tx.rollback().await?;
            return Ok(normalized_report(report));
        }
        new.body = canvas.summary();
        let report = self.insert_report_in(&mut tx, new, Some(canvas), None, Some(report_id), Some(org)).await?;
        crate::world::emit_in(&mut tx, &report_event_value("report.created", &report, by, false, ReportEventOptions::default(), &[]), None).await?;
        tx.commit().await?;
        self.relink_mentions(report.owner_user_id, report.org_id, report.id, &report.title).await?;
        Ok(report)
    }

    pub async fn workspace_task_id(&self, owner: Uuid, org: Uuid, task: Uuid) -> Result<Option<Uuid>> {
        Ok(sqlx::query_scalar(
            "SELECT COALESCE(parent_task_id, id) FROM agent_tasks WHERE id = $1 AND user_id = $2 AND org_id = $3",
        )
        .bind(task)
        .bind(owner)
        .bind(org)
        .fetch_optional(self.pool())
        .await?)
    }

    pub async fn quest_workspace(&self, owner: Uuid, org: Uuid, task: Uuid) -> Result<Option<Report>> {
        let Some(task) = self.workspace_task_id(owner, org, task).await? else {
            return Ok(None);
        };
        Ok(sqlx::query_as::<_, Report>(
            "SELECT * FROM world_reports
             WHERE owner_user_id = $1 AND org_id = $2 AND task_id = $3 AND kind = 'canvas' AND practice IS NULL
             ORDER BY created_at, id LIMIT 1",
        )
        .bind(owner)
        .bind(org)
        .bind(task)
        .fetch_optional(self.pool())
        .await?)
    }

    pub async fn create_workspace(&self, mut new: NewReport, canvas: crate::canvas::Canvas, org: Uuid) -> Result<(Report, bool)> {
        canvas.validate()?;
        new.body = canvas.summary();
        let task = new.task_id.ok_or_else(|| anyhow::anyhow!("a workspace needs a quest"))?;
        let mut tx = self.pool().begin().await?;
        let task: Option<Uuid> = sqlx::query_scalar(
            "SELECT COALESCE(parent_task_id, id) FROM agent_tasks WHERE id = $1 AND user_id = $2 AND org_id = $3",
        )
        .bind(task)
        .bind(new.owner_user_id)
        .bind(org)
        .fetch_optional(&mut *tx)
        .await?;
        let task = task.ok_or_else(|| anyhow::anyhow!("that quest is gone or belongs to someone else"))?;
        let locked: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM agent_tasks WHERE id = $1 AND user_id = $2 AND org_id = $3 FOR UPDATE",
        )
        .bind(task)
        .bind(new.owner_user_id)
        .bind(org)
        .fetch_optional(&mut *tx)
        .await?;
        if locked.is_none() {
            anyhow::bail!("that quest is gone or belongs to someone else");
        }
        if let Some(report) = sqlx::query_as::<_, Report>(
            "SELECT * FROM world_reports
             WHERE owner_user_id = $1 AND org_id = $2 AND task_id = $3 AND kind = 'canvas' AND practice IS NULL
             ORDER BY created_at, id LIMIT 1",
        )
        .bind(new.owner_user_id)
        .bind(org)
        .bind(task)
        .fetch_optional(&mut *tx)
        .await?
        {
            tx.rollback().await?;
            return Ok((report, false));
        }
        new.task_id = Some(task);
        let by = new.by;
        let report = self.insert_report_in(&mut tx, new, Some(&canvas), None, None, None).await?;
        crate::world::emit_in(&mut tx, &report_event_value("report.created", &report, by, true, ReportEventOptions::default(), &[]), None).await?;
        tx.commit().await?;
        self.relink_mentions(report.owner_user_id, report.org_id, report.id, &report.title).await?;
        Ok((report, true))
    }

    pub async fn repo_notes(&self, owner: Uuid, org: Option<Uuid>, repo: &str) -> Result<Option<Report>> {
        Ok(sqlx::query_as::<_, Report>(
            "SELECT * FROM world_reports WHERE owner_user_id = $1 AND title = $2 AND ($3::uuid IS NULL OR org_id = $3) ORDER BY created_at LIMIT 1",
        )
        .bind(owner)
        .bind(repo_notes_title(repo))
        .bind(org)
        .fetch_optional(self.pool())
        .await?)
    }

    pub async fn record_repo_notes(&self, owner: Uuid, agent: Uuid, repo: &str, task_id: Option<Uuid>, notes: &[String]) -> Result<Option<Report>> {
        if notes.iter().all(|n| n.trim().is_empty()) {
            return Ok(None);
        }
        let org: Option<Uuid> = sqlx::query_scalar("SELECT org_id FROM agent_profiles WHERE id = $1").bind(agent).fetch_optional(self.pool()).await?;
        match self.repo_notes(owner, org, repo).await? {
            Some(mut current) => {
                let mut tries = 0;
                loop {
                    tries += 1;
                    let Some(body) = merge_repo_notes(&current.body, notes) else { return Ok(None) };
                    let patch = ReportPatch { body: Some(body), base_updated_at: Some(current.updated_at), ..Default::default() };
                    match self.update_report(current.id, ReportActor::Agent(agent), &patch).await {
                        Err(e) if tries < REPO_NOTES_TRIES && e.is::<StaleReport>() => current = *e.downcast::<StaleReport>()?.0,
                        done => return done,
                    }
                }
            }
            None => {
                let Some(body) = merge_repo_notes("", notes) else { return Ok(None) };
                self.create_report(NewReport {
                    owner_user_id: owner,
                    by: ReportActor::Agent(agent),
                    title: repo_notes_title(repo),
                    body,
                    folder: Some(REPO_NOTES_FOLDER.into()),
                    tags: vec![REPO_NOTES_TAG.into()],
                    visibility: None,
                    pinned: false,
                    task_id,
                })
                .await
                .map(Some)
            }
        }
    }

    pub async fn get_report(&self, id: Uuid) -> Result<Option<Report>> {
        Ok(sqlx::query_as::<_, Report>("SELECT * FROM world_reports WHERE id = $1").bind(id).fetch_optional(self.pool()).await?.map(normalized_report))
    }

    pub async fn find_report(&self, viewer: Uuid, org: Uuid, key: &str) -> Result<Option<Report>> {
        let Some((key, id_prefix)) = report_lookup_key(key) else { return Ok(None) };
        Ok(sqlx::query_as::<_, Report>(&format!(
            "SELECT r.* FROM world_reports r
             WHERE {visible}
               {REPORT_LOOKUP}",
            visible = visible("$4"),
        ))
        .bind(viewer)
        .bind(id_prefix)
        .bind(&key)
        .bind(org)
        .fetch_optional(self.pool())
        .await?
        .map(normalized_report))
    }

    pub async fn list_reports(&self, viewer: Uuid, org: Uuid, filter: &ReportFilter) -> Result<Vec<ReportBrief>> {
        let query = filter.query.as_deref().map(str::trim).filter(|q| !q.is_empty()).map(|q| format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")));
        let offset = filter.offset.unwrap_or(0);
        if offset < 0 {
            bail!("offset must be nonnegative");
        }
        let folder = match filter.folder.as_deref() {
            Some(f) => Some(clean_folder(f)?),
            None => None,
        };
        let tag = filter.tag.as_deref().and_then(|t| clean_tags(&[t.to_string()]).into_iter().next());
        let kind = match filter.kind.as_deref() {
            Some("doc" | "canvas") => filter.kind.as_deref(),
            Some(_) => bail!("kind must be doc or canvas"),
            None => None,
        };
        Ok(sqlx::query_as::<_, ReportBrief>(&format!(
            "SELECT {BRIEF_COLUMNS}, {shared} FROM world_reports r
             WHERE {visible}
               AND ($2::text IS NULL OR r.title ILIKE $2 OR r.body ILIKE $2 OR array_to_string(r.tags, ' ') ILIKE $2)
               AND ($3::text IS NULL OR r.folder = $3 OR r.folder LIKE $3 || '/%' OR $3 = '')
               AND ($4::text IS NULL OR $4 = ANY(r.tags))
               AND ($7::bool IS NULL OR (r.practice IS NOT NULL) = $7)
               AND ($8::text IS NULL OR r.kind = $8)
             ORDER BY ($2::text IS NOT NULL AND r.title ILIKE $2) DESC, r.pinned DESC, r.updated_at DESC, r.id DESC
             LIMIT $5 OFFSET $9",
            visible = visible("$6"),
            shared = shared_column(),
        ))
        .bind(viewer)
        .bind(query)
        .bind(folder)
        .bind(tag)
        .bind(filter.limit.unwrap_or(300).clamp(1, 1000))
        .bind(org)
        .bind(filter.practice)
        .bind(kind)
        .bind(offset)
        .fetch_all(self.pool())
        .await?
        .into_iter()
        .map(normalized_brief)
        .collect())
    }

    pub async fn find_report_brief(&self, viewer: Uuid, org: Uuid, key: &str) -> Result<Option<ReportBrief>> {
        let Some((key, id_prefix)) = report_lookup_key(key) else { return Ok(None) };
        Ok(sqlx::query_as::<_, ReportBrief>(&format!(
            "SELECT {BRIEF_COLUMNS}, {shared} FROM world_reports r
             WHERE {visible}
               {REPORT_LOOKUP}",
            visible = visible("$4"),
            shared = shared_column(),
        ))
            .bind(viewer)
            .bind(id_prefix)
            .bind(&key)
            .bind(org)
            .fetch_optional(self.pool())
            .await?
            .map(normalized_brief))
    }

    pub async fn report_backlinks(&self, viewer: Uuid, org: Uuid, id: Uuid) -> Result<Vec<ReportBrief>> {
        Ok(sqlx::query_as::<_, ReportBrief>(&format!(
            "SELECT {BRIEF_COLUMNS}, {shared} FROM world_reports r WHERE {visible} AND r.links @> ARRAY[$2] ORDER BY r.updated_at DESC LIMIT 100",
            visible = visible("$3"),
            shared = shared_column(),
        ))
        .bind(viewer)
        .bind(id)
        .bind(org)
        .fetch_all(self.pool())
        .await?
        .into_iter()
        .map(normalized_brief)
        .collect())
    }

    pub async fn report_outlinks(&self, viewer: Uuid, org: Uuid, report: &Report) -> Result<Vec<ReportBrief>> {
        if report.links.is_empty() {
            return Ok(Vec::new());
        }
        Ok(sqlx::query_as::<_, ReportBrief>(&format!(
            "SELECT {BRIEF_COLUMNS}, {shared} FROM world_reports r WHERE {visible} AND r.id = ANY($2) ORDER BY r.title",
            visible = visible("$3"),
            shared = shared_column(),
        ))
        .bind(viewer)
        .bind(&report.links)
        .bind(org)
        .fetch_all(self.pool())
        .await?
        .into_iter()
        .map(normalized_brief)
        .collect())
    }

    pub async fn report_revisions(&self, id: Uuid) -> Result<Vec<RevisionBrief>> {
        Ok(sqlx::query_as::<_, RevisionBrief>(
            "SELECT revision, title, folder, tags, author_agent_id, author_user_id, created_at, COALESCE(size, octet_length(body)) AS size
             FROM world_report_revisions WHERE report_id = $1 ORDER BY revision DESC",
        )
        .bind(id)
        .fetch_all(self.pool())
        .await?)
    }

    pub async fn report_revision(&self, id: Uuid, revision: i32) -> Result<Option<Revision>> {
        let mut conn = self.pool().acquire().await?;
        let Some(mut revision) = sqlx::query_as::<_, Revision>(
            "SELECT revision, title, body, folder, tags, author_agent_id, author_user_id, created_at, canvas, version
             FROM world_report_revisions WHERE report_id = $1 AND revision = $2",
        )
        .bind(id)
        .bind(revision)
        .fetch_optional(&mut *conn)
        .await?
        else {
            return Ok(None);
        };
        if let Some(version) = revision.version.take() {
            let Some(doc) = crate::history::load(&mut conn, id).await? else { bail!("the history of this report is missing") };
            let past = crate::history::at(&doc, &version)?;
            revision.body = match &past.canvas {
                Some(canvas) => crate::canvas::Canvas::parse(Some(canvas))?.summary(),
                None => past.body,
            };
            revision.canvas = past.canvas;
        }
        if revision.canvas.is_some() {
            normalize_workspace_summary("canvas", &mut revision.body);
        }
        Ok(Some(revision))
    }

    pub async fn update_report(&self, id: Uuid, by: ReportActor, patch: &ReportPatch) -> Result<Option<Report>> {
        let mut tx = self.pool().begin().await?;
        let Some(current) = sqlx::query_as::<_, Report>("SELECT * FROM world_reports WHERE id = $1 FOR UPDATE").bind(id).fetch_optional(&mut *tx).await? else {
            return Ok(None);
        };
        if patch.base_updated_at.is_some_and(|base| base != current.updated_at) {
            return Err(StaleReport(Box::new(current)).into());
        }
        let title = match patch.title.as_deref() {
            Some(t) => clean_title(t)?,
            None => current.title.clone(),
        };
        let canvas = match (current.kind.as_str(), &patch.canvas) {
            ("canvas", _) if patch.body.is_some() || patch.append.is_some() => bail!("\"{}\" is a workspace; change it with the workspace tools", current.title),
            ("canvas", Some(value)) => {
                let canvas = crate::canvas::Canvas::parse(Some(value))?;
                canvas.validate()?;
                let before = crate::canvas::Canvas::parse(current.canvas.as_ref())?;
                Self::check_canvas_uploads(&mut tx, &[current.owner_user_id], current.org_id, &canvas, &before).await?;
                Some((canvas.summary(), canvas.to_value()))
            }
            _ => None,
        };
        let (canvas_body, canvas) = match canvas {
            Some((body, value)) => (Some(body), Some(value)),
            None => (None, None),
        };
        let canvas_changed = canvas.is_some() && canvas != current.canvas;
        let mut body = canvas_body.or_else(|| patch.body.clone()).unwrap_or_else(|| current.body.clone());
        if let Some(extra) = patch.append.as_deref().filter(|a| !a.trim().is_empty()) {
            if !body.is_empty() && !body.ends_with("\n\n") {
                body.push_str(if body.ends_with('\n') { "\n" } else { "\n\n" });
            }
            body.push_str(extra.trim_end());
            body.push('\n');
        }
        if current.is_html() {
            if patch.append.as_deref().is_some_and(|a| !a.trim().is_empty()) {
                bail!("\"{}\" is an HTML page; send the whole new HTML as body instead of append", current.title);
            }
            if body != current.body {
                check_html(&body)?;
            }
        }
        check_body(&body)?;
        let folder = match patch.folder.as_deref() {
            Some(f) => clean_folder(f)?,
            None => current.folder.clone(),
        };
        let tags = patch.tags.as_deref().map(clean_tags).unwrap_or_else(|| current.tags.clone());
        let visibility = match patch.visibility.as_deref().map(str::trim) {
            None | Some("") => current.visibility.clone(),
            Some(v @ ("private" | "public")) => v.to_string(),
            Some(_) => bail!("visibility is private or public"),
        };
        let pinned = patch.pinned.unwrap_or(current.pinned);
        let channel = patch.channel_id.unwrap_or(current.channel_id);
        let content_changed = canvas_changed || title != current.title || body != current.body || folder != current.folder || tags != current.tags;
        if !content_changed && visibility == current.visibility && pinned == current.pinned && channel == current.channel_id {
            tx.rollback().await?;
            return Ok(Some(current));
        }
        let renamed = title != current.title;
        let slug = if renamed { self.unused_report_slug(&mut *tx, current.owner_user_id, &title, Some(id)).await? } else { current.slug.clone() };
        let links = if current.is_html() { Vec::new() } else if body != current.body { self.resolve_report_links(&mut *tx, current.owner_user_id, current.org_id, &body, Some(id)).await? } else { current.links.clone() };
        let (revision, merged) = if content_changed {
            self.record_revision(&mut tx, &current, by, (&title, &body, &folder, &tags), canvas.as_ref()).await?
        } else {
            (current.revision, false)
        };
        let report = sqlx::query_as::<_, Report>(
            "UPDATE world_reports SET title = $2, slug = $3, body = $4, folder = $5, tags = $6, visibility = $7, pinned = $8,
               links = $9, revision = $10, updated_at = CASE WHEN $11 THEN NOW() ELSE updated_at END, canvas = COALESCE($12, canvas),
               channel_id = $13
             WHERE id = $1 RETURNING *",
        )
        .bind(id)
        .bind(&title)
        .bind(&slug)
        .bind(&body)
        .bind(&folder)
        .bind(&tags)
        .bind(&visibility)
        .bind(pinned)
        .bind(&links)
        .bind(revision)
        .bind(content_changed)
        .bind(&canvas)
        .bind(channel)
        .fetch_one(&mut *tx)
        .await?;
        let quiet = merged || !content_changed || (!renamed && changed_chars(&current.body, &report.body) < QUIET_CHARS);
        Self::report_event_in(&mut tx, "report.updated", &report, by, quiet, ReportEventOptions::default()).await?;
        tx.commit().await?;
        if renamed {
            self.relink_mentions(report.owner_user_id, report.org_id, report.id, &report.title).await?;
            if let Some(lesson) = report.challenge_id {
                self.rename_lesson_only(lesson, &report.title).await?;
            }
        }
        Ok(Some(report))
    }

    pub(crate) async fn record_revision(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        current: &Report,
        by: ReportActor,
        (title, body, folder, tags): (&str, &str, &str, &[String]),
        canvas: Option<&serde_json::Value>,
    ) -> Result<(i32, bool)> {
        let id = current.id;
        let last: Option<(Option<Uuid>, Option<Uuid>, DateTime<Utc>)> = sqlx::query_as(
            "SELECT author_agent_id, author_user_id, created_at FROM world_report_revisions
             WHERE report_id = $1 AND revision = $2 AND revision > 1",
        )
        .bind(id)
        .bind(current.revision)
        .fetch_optional(&mut **tx)
        .await?;
        let merged = last.is_some_and(|(agent, user, at)| (agent, user) == (by.agent(), by.user()) && (Utc::now() - at).num_seconds() < MERGE_SECS);
        let canvas = canvas.or(current.canvas.as_ref());
        let base = history_content(current, &current.title, &current.body, &current.folder, &current.tags, current.canvas.as_ref());
        let version = crate::history::record(tx, id, Some(&base), &history_content(current, title, body, folder, tags, canvas)).await?;
        let size = body.len() as i32;
        if merged {
            sqlx::query(
                "UPDATE world_report_revisions SET title = $3, body = '', folder = $4, tags = $5, canvas = NULL, version = $6, size = $7, created_at = NOW()
                 WHERE report_id = $1 AND revision = $2",
            )
            .bind(id)
            .bind(current.revision)
            .bind(title)
            .bind(folder)
            .bind(tags)
            .bind(&version)
            .bind(size)
            .execute(&mut **tx)
            .await?;
            return Ok((current.revision, true));
        }
        let revision = current.revision + 1;
        sqlx::query(
            "INSERT INTO world_report_revisions (report_id, revision, title, body, folder, tags, author_agent_id, author_user_id, version, size)
             VALUES ($1, $2, $3, '', $4, $5, $6, $7, $8, $9)",
        )
        .bind(id)
        .bind(revision)
        .bind(title)
        .bind(folder)
        .bind(tags)
        .bind(by.agent())
        .bind(by.user())
        .bind(&version)
        .bind(size)
        .execute(&mut **tx)
        .await?;
        sqlx::query("DELETE FROM world_report_revisions WHERE report_id = $1 AND version IS NULL AND revision > 1 AND revision <= $2 - $3")
            .bind(id)
            .bind(revision)
            .bind(KEEP_REVISIONS as i32)
            .execute(&mut **tx)
            .await?;
        Ok((revision, false))
    }

    pub async fn restore_report_revision(&self, id: Uuid, revision: i32, by: ReportActor) -> Result<Option<Report>> {
        let Some(old) = self.report_revision(id, revision).await? else { return Ok(None) };
        self.update_report(
            id,
            by,
            &match old.canvas {
                Some(canvas) => ReportPatch { title: Some(old.title), folder: Some(old.folder), tags: Some(old.tags), canvas: Some(canvas), ..Default::default() },
                None => ReportPatch { title: Some(old.title), body: Some(old.body), folder: Some(old.folder), tags: Some(old.tags), ..Default::default() },
            },
        )
        .await
    }

    pub async fn delete_report(&self, id: Uuid, by: ReportActor) -> Result<Option<Report>> {
        let mut tx = self.pool().begin().await?;
        let lesson: Option<Uuid> = sqlx::query_scalar("SELECT challenge_id FROM world_reports WHERE id = $1").bind(id).fetch_optional(&mut *tx).await?.flatten();
        if let Some(lesson) = lesson {
            sqlx::query("SELECT id FROM world_items WHERE id = $1 FOR UPDATE").bind(lesson).execute(&mut *tx).await?;
            sqlx::query("UPDATE world_items SET status = 'archived', updated_at = NOW() WHERE id = $1 AND kind = 'challenge'").bind(lesson).execute(&mut *tx).await?;
        }
        let members = report_member_ids(&mut *tx, id).await?;
        let report = sqlx::query_as::<_, Report>("DELETE FROM world_reports WHERE id = $1 RETURNING *").bind(id).fetch_optional(&mut *tx).await?;
        if let Some(r) = &report {
            sqlx::query("UPDATE world_reports SET links = array_remove(links, $1) WHERE links @> ARRAY[$1]").bind(id).execute(&mut *tx).await?;
            crate::world::emit_in(&mut tx, &report_event_value("report.deleted", r, by, true, ReportEventOptions::default(), &members), None).await?;
        }
        tx.commit().await?;
        if let Some(late) = report.as_ref().and_then(|r| r.challenge_id).filter(|c| Some(*c) != lesson) {
            sqlx::query("UPDATE world_items SET status = 'archived', updated_at = NOW() WHERE id = $1 AND kind = 'challenge'").bind(late).execute(self.pool()).await?;
        }
        Ok(report)
    }

    pub(crate) async fn report_event_in(
        tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
        kind: &str,
        report: &Report,
        by: ReportActor,
        quiet: bool,
        options: ReportEventOptions<'_>,
    ) -> Result<()> {
        let members = report_member_ids(&mut **tx, report.id).await?;
        crate::world::emit_in(tx, &report_event_value(kind, report, by, quiet, options, &members), None).await?;
        Ok(())
    }

    pub async fn report_member_role(&self, report: Uuid, user: Uuid) -> Result<Option<MemberRole>> {
        let role: Option<String> = sqlx::query_scalar("SELECT role FROM world_report_members WHERE report_id = $1 AND user_id = $2")
            .bind(report)
            .bind(user)
            .fetch_optional(self.pool())
            .await?;
        Ok(role.as_deref().and_then(MemberRole::parse))
    }

    pub async fn workspace_room(&self, report: &Report, viewer: Uuid) -> Result<Option<Uuid>> {
        if report.kind != "canvas" || report.practice.is_some() || report.task_id.is_some() {
            return Ok(None);
        }
        let Some(org) = report.org_id else { return Ok(None) };
        let mut tx = self.pool().begin().await?;
        let row: Option<(Option<Uuid>, String)> = sqlx::query_as("SELECT channel_id, title FROM world_reports WHERE id = $1 FOR UPDATE")
            .bind(report.id)
            .fetch_optional(&mut *tx)
            .await?;
        let Some((existing, title)) = row else { return Ok(None) };
        let orphan: Option<Uuid> = if existing.is_none() {
            sqlx::query_scalar("SELECT id FROM channels WHERE kind = 'room' AND report_id = $1").bind(report.id).fetch_optional(&mut *tx).await?
        } else {
            None
        };
        let channel = match existing.or(orphan) {
            Some(channel) => {
                if existing.is_none() {
                    sqlx::query("UPDATE world_reports SET channel_id = $2 WHERE id = $1").bind(report.id).bind(channel).execute(&mut *tx).await?;
                }
                channel
            }
            None => {
                let channel: Uuid = sqlx::query_scalar(
                    "INSERT INTO channels (name, topic, kind, created_by, org_id, report_id) VALUES ($1, $2, 'room', $3, $4, $5) RETURNING id",
                )
                .bind(room_name(&title))
                .bind(format!("The room for the workspace {}", title.trim()))
                .bind(report.owner_user_id)
                .bind(org)
                .bind(report.id)
                .fetch_one(&mut *tx)
                .await?;
                sqlx::query(
                    "INSERT INTO channel_members (channel_id, member_kind, member_id)
                     SELECT $1, 'user', $2
                     UNION SELECT $1, 'user', user_id FROM world_report_members WHERE report_id = $3
                     UNION SELECT $1, 'agent', main_agent_id FROM org_members WHERE org_id = $4 AND user_id = $2 AND main_agent_id IS NOT NULL
                     ON CONFLICT DO NOTHING",
                )
                .bind(channel)
                .bind(report.owner_user_id)
                .bind(report.id)
                .bind(org)
                .execute(&mut *tx)
                .await?;
                sqlx::query("UPDATE world_reports SET channel_id = $2 WHERE id = $1").bind(report.id).bind(channel).execute(&mut *tx).await?;
                channel
            }
        };
        sqlx::query(
            "DELETE FROM channel_members m USING channels c, world_reports r
             WHERE m.channel_id = c.id AND c.id = $1 AND c.kind = 'room' AND c.report_id = r.id
               AND m.member_kind = 'user' AND m.member_id <> r.owner_user_id AND r.visibility = 'private'
               AND NOT EXISTS (SELECT 1 FROM world_report_members wm WHERE wm.report_id = r.id AND wm.user_id = m.member_id)
               AND NOT EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = c.org_id AND om.user_id = m.member_id AND om.role IN ('owner', 'admin'))",
        )
        .bind(channel)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO channel_members (channel_id, member_kind, member_id)
             SELECT id, 'user', $2 FROM channels WHERE id = $1 AND kind = 'room' AND report_id = $3
             ON CONFLICT DO NOTHING",
        )
        .bind(channel)
        .bind(viewer)
        .bind(report.id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Some(channel))
    }

    pub async fn room_poster_ok(&self, channel: Uuid, user: Uuid) -> Result<bool> {
        Ok(sqlx::query_scalar(
            "SELECT NOT EXISTS (SELECT 1 FROM channels WHERE id = $1 AND kind = 'room')
                 OR EXISTS (SELECT 1 FROM channels c JOIN world_reports r ON r.id = c.report_id
                     WHERE c.id = $1 AND (r.owner_user_id = $2
                        OR EXISTS (SELECT 1 FROM world_report_members wm WHERE wm.report_id = r.id AND wm.user_id = $2 AND wm.role = 'edit')
                        OR EXISTS (SELECT 1 FROM org_members om WHERE om.org_id = c.org_id AND om.user_id = $2 AND om.role IN ('owner', 'admin'))))",
        )
        .bind(channel)
        .bind(user)
        .fetch_one(self.pool())
        .await?)
    }

    pub async fn report_members(&self, report: Uuid) -> Result<Vec<ReportMember>> {
        Ok(sqlx::query_as::<_, ReportMember>(MEMBER_SELECT).bind(report).bind(None::<Uuid>).fetch_all(self.pool()).await?)
    }

    pub async fn report_member_ids(&self, report: Uuid) -> Result<Vec<Uuid>> {
        report_member_ids(self.pool(), report).await
    }

    pub async fn set_report_member(&self, report: &Report, user: Uuid, role: MemberRole, by: Uuid) -> Result<MemberChange> {
        if user == report.owner_user_id {
            return Ok(MemberChange::Refused(MEMBER_IS_OWNER));
        }
        if report.practice.is_some() {
            return Ok(MemberChange::Refused(MEMBER_PRACTICE));
        }
        let Some(org) = report.org_id else {
            return Ok(MemberChange::Refused(MEMBER_NOT_IN_ORG));
        };
        let mut tx = self.pool().begin().await?;
        let in_org: Option<i32> = sqlx::query_scalar("SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2 FOR KEY SHARE")
            .bind(org)
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?;
        if in_org.is_none() {
            return Ok(MemberChange::Refused(MEMBER_NOT_IN_ORG));
        }
        let before: Option<String> = sqlx::query_scalar("SELECT role FROM world_report_members WHERE report_id = $1 AND user_id = $2 FOR UPDATE")
            .bind(report.id)
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO world_report_members (report_id, user_id, role, added_by) VALUES ($1, $2, $3, $4)
             ON CONFLICT (report_id, user_id) DO UPDATE SET role = EXCLUDED.role",
        )
        .bind(report.id)
        .bind(user)
        .bind(role.as_str())
        .bind(by)
        .execute(&mut *tx)
        .await?;
        let member = sqlx::query_as::<_, ReportMember>(MEMBER_SELECT).bind(report.id).bind(Some(user)).fetch_one(&mut *tx).await?;
        if before.is_none() {
            let members = report_member_ids(&mut *tx, report.id).await?;
            let by_name: Option<String> = sqlx::query_scalar("SELECT COALESCE(name, split_part(email, '@', 1)) FROM users WHERE id = $1")
                .bind(by)
                .fetch_optional(&mut *tx)
                .await?
                .flatten();
            let by_name = by_name.unwrap_or_else(|| "Someone".into());
            crate::world::emit_in(&mut tx, &shared_event(report, user, role, (by, &by_name), &members), None).await?;
        }
        sqlx::query(
            "INSERT INTO channel_members (channel_id, member_kind, member_id)
             SELECT id, 'user', $2 FROM channels WHERE kind = 'room' AND report_id = $1
             ON CONFLICT DO NOTHING",
        )
        .bind(report.id)
        .bind(user)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(MemberChange::Saved(member))
    }

    pub async fn remove_report_member(&self, report: &Report, user: Uuid, by: Uuid) -> Result<bool> {
        let mut tx = self.pool().begin().await?;
        let removed = sqlx::query("DELETE FROM world_report_members WHERE report_id = $1 AND user_id = $2")
            .bind(report.id)
            .bind(user)
            .execute(&mut *tx)
            .await?
            .rows_affected()
            > 0;
        if removed {
            crate::world::emit_in(&mut tx, &unshared_event(report, user, by), None).await?;
            sqlx::query(
                "DELETE FROM channel_members m USING channels c
                 WHERE m.channel_id = c.id AND c.kind = 'room' AND c.report_id = $1 AND m.member_kind = 'user' AND m.member_id = $2 AND $2 <> $3",
            )
            .bind(report.id)
            .bind(user)
            .bind(report.owner_user_id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(removed)
    }

    pub async fn user_card(&self, user: Uuid) -> Result<Option<(Uuid, Option<String>, Option<String>)>> {
        Ok(sqlx::query_as("SELECT id, COALESCE(name, split_part(email, '@', 1)), image FROM users WHERE id = $1").bind(user).fetch_optional(self.pool()).await?)
    }

    pub async fn channel_readable_by(&self, channel: Uuid, user: Uuid, org: Option<Uuid>) -> Result<bool> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM channels c WHERE c.id = $1 AND c.org_id IS NOT DISTINCT FROM $3
               AND (c.kind = 'channel' OR EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = c.id AND m.member_kind = 'user' AND m.member_id = $2)))",
        )
        .bind(channel)
        .bind(user)
        .bind(org)
        .fetch_one(self.pool())
        .await?)
    }
}

const MEMBER_SELECT: &str = "SELECT m.user_id, COALESCE(u.name, split_part(u.email, '@', 1)) AS name, u.image, m.role, m.added_by, m.created_at
     FROM world_report_members m JOIN users u ON u.id = m.user_id
     WHERE m.report_id = $1 AND ($2::uuid IS NULL OR m.user_id = $2)
     ORDER BY m.created_at, m.user_id";

pub(crate) async fn report_member_ids(db: impl sqlx::PgExecutor<'_>, report: Uuid) -> Result<Vec<Uuid>> {
    Ok(sqlx::query_scalar("SELECT user_id FROM world_report_members WHERE report_id = $1 ORDER BY created_at, user_id").bind(report).fetch_all(db).await?)
}

pub fn room_name(title: &str) -> String {
    let mut name = String::new();
    for c in title.trim().chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            name.push(c);
        } else if !name.is_empty() && !name.ends_with('-') {
            name.push('-');
        }
        if name.chars().count() >= 40 {
            break;
        }
    }
    let name = name.trim_end_matches('-').to_string();
    if name.is_empty() { "workspace".into() } else { name }
}

fn shared_event(report: &Report, user: Uuid, role: MemberRole, (by, by_name): (Uuid, &str), members: &[Uuid]) -> NewEvent {
    NewEvent::new("report.shared").actor(Some(by)).payload(json!({
        "report_id": report.id,
        "org_id": report.org_id,
        "title": report.title,
        "report_kind": report.kind,
        "role": role.as_str(),
        "user_id": user,
        "by_user_id": by,
        "by_name": by_name,
        "owner_user_id": report.owner_user_id,
        "members": members,
        "audience": [user],
    }))
}

fn unshared_event(report: &Report, user: Uuid, by: Uuid) -> NewEvent {
    NewEvent::new("report.unshared").actor(Some(by)).payload(json!({
        "report_id": report.id,
        "org_id": report.org_id,
        "user_id": user,
        "by_user_id": by,
        "owner_user_id": report.owner_user_id,
        "audience": [user],
        "quiet": true,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;

    #[test]
    fn repo_notes_merge_and_cap() {
        let first = merge_repo_notes("", &["Run `cargo test -p x`".into(), " ".into(), "run `cargo test -p x`".into()]).unwrap();
        assert_eq!(first.matches("\n- ").count(), 1);
        assert!(merge_repo_notes(&first, &["- Run   `cargo test -p x`".into()]).is_none());
        let second = merge_repo_notes(&first, &["Migrations live in migrations/".into()]).unwrap();
        assert!(second.ends_with("- Migrations live in migrations/\n"));
        let prompt = repo_notes_prompt(&second, 40);
        assert!(prompt.contains("Migrations") && !prompt.contains("cargo"));
        assert!(repo_notes_prompt("no bullets", 4096).is_empty());
        let many: Vec<String> = (0..2000).map(|i| format!("fact {i} {}", "x".repeat(40))).collect();
        let mut body = String::new();
        for chunk in many.chunks(10) {
            body = merge_repo_notes(&body, chunk).unwrap();
        }
        assert!(body.len() <= REPO_NOTES_MAX + 400);
        assert!(body.contains("fact 1999"));
        assert_eq!(repo_notes_title("acme/app.git"), "Repo notes: acme/app");
    }

    #[test]
    fn parses_links_outside_code() {
        let body = "See [[Cache plan]] and [[Rollout|the rollout]].\n`[[not this]]`\n```\n[[nor this]]\n```\nAlso report:1a2b3c4d and xreport:ffffff.";
        assert_eq!(wiki_links(body), vec!["Cache plan".to_string(), "Rollout".to_string()]);
        assert_eq!(report_refs(body), vec!["1a2b3c4d".to_string()]);
        assert_eq!(clean_folder(" research / infra//q3 ").unwrap(), "research/infra/q3");
        assert!(clean_folder("a/b/c/d/e/f/g").is_err());
        assert_eq!(clean_tags(&["#Perf Work".into(), "perf-work".into(), "".into()]), vec!["perf-work".to_string()]);
        assert_eq!(ref_key("report:abc123"), "abc123");
        assert_eq!(ref_key("[[Cache plan|x]]"), "Cache plan");
        assert_eq!(changed_chars("hello world", "hello brave world"), 6);
    }

    #[test]
    fn legacy_workspace_summary_is_normalized_exactly() {
        let mut body = "Canvas with 12 items and 3 arrows.\n\nA note about Canvas with 4 items and 2 arrows.".to_string();
        normalize_workspace_summary("canvas", &mut body);
        assert_eq!(body, "Workspace with 12 items and 3 arrows.\n\nA note about Canvas with 4 items and 2 arrows.");

        for original in [
            "Canvas with +1 items and 2 arrows.",
            "Canvas with 1 items and 2 arrows",
            "Canvas with  items and 2 arrows.",
            "A Canvas with 1 items and 2 arrows.",
        ] {
            let mut body = original.to_string();
            normalize_workspace_summary("canvas", &mut body);
            assert_eq!(body, original);
        }
        let mut report = "Canvas with 1 items and 2 arrows.".to_string();
        normalize_workspace_summary("doc", &mut report);
        assert_eq!(report, "Canvas with 1 items and 2 arrows.");
    }

    #[test]
    fn html_pages_get_the_kit_first_and_refuse_password_forms() {
        let full = with_page_kit("<!doctype html><html><head><title>x</title><style>body{color:red}</style></head><body><header>Hi</header></body></html>");
        let kit = full.find("data-loka-kit").unwrap();
        assert!(kit < full.find("<title>").unwrap() && kit < full.find("color:red").unwrap());
        assert!(full.contains("lokaVideo") && full.contains("#t=0.1"));
        let headless = with_page_kit("<html><body><header>Hi</header></body></html>");
        assert!(headless.find("data-loka-kit").unwrap() < headless.find("<body>").unwrap());
        let bare = with_page_kit("<h1>Just a fragment</h1>");
        assert!(bare.starts_with("<!doctype html>") && bare.contains("width=device-width") && bare.ends_with("<h1>Just a fragment</h1></body></html>"));
        assert_eq!(html_text("<html><head><title>T</title><script>x<y</script></head><body><h1>Hi &amp; bye</h1>\n<style>p{}</style><p>One  <b>two</b></p><script src=a></script></body></html>", 280), "Hi & bye One two");
        assert_eq!(html_text("<p>abcdef</p>", 3), "abc");
        assert_eq!(html_text("<header>Top</header><headline>x", 280), "Top x");
        assert!(check_html("<h1>ok</h1><input type=\"email\">").is_ok());
        assert!(check_html("<input TYPE = 'password'>").is_err());
        assert!(check_html("<input autocomplete=\"cc-number\">").is_err());
        assert!(check_html("   ").is_err());
        assert!(check_html(&"x".repeat(MAX_BODY + 1)).is_err());
        let token = new_share_token();
        assert!(token.len() == 40 && token.bytes().all(|b| b.is_ascii_alphanumeric()));
        assert_ne!(token, new_share_token());
    }

    #[tokio::test]
    async fn pages_share_by_link_until_the_link_is_off() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Page sharer') RETURNING id")
            .bind(format!("page-share-{}@example.com", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let new = |title: &str, body: &str| NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: title.into(),
            body: body.into(),
            folder: None,
            tags: Vec::new(),
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let html = store.create_html_page(new("Launch", "<html><head><style>p{}</style></head><body><h1>Launch day</h1><p>See [[Plan]]</p></body></html>")).await?;
        assert!(html.is_html() && html.links.is_empty() && html.share_token.is_none());
        assert!(store.create_html_page(new("Phish", "<form><input type=password></form>")).await.is_err());
        let brief = store.find_report_brief(owner, crate::orgs::DEFAULT_ORG, &html.id.to_string()).await?.unwrap();
        assert_eq!((brief.format.as_str(), brief.excerpt.as_str(), brief.link_shared), ("html", "Launch day See [[Plan]]", false));
        let patch = ReportPatch { append: Some("<p>more</p>".into()), ..Default::default() };
        assert!(store.update_report(html.id, ReportActor::User(owner), &patch).await.is_err());

        let token = store.share_link(html.id, true).await?.unwrap();
        assert_eq!(store.share_link(html.id, true).await?.as_deref(), Some(token.as_str()), "sharing again keeps the same link");
        let shared = store.shared_page(&token).await?.unwrap();
        assert_eq!((shared.id, shared.format.as_str(), shared.author.as_deref()), (html.id, "html", Some("Page sharer")));
        assert!(store.shared_page("short").await?.is_none());
        assert!(store.shared_page(&format!("{token}x")).await?.is_none());
        let brief = store.find_report_brief(owner, crate::orgs::DEFAULT_ORG, &html.id.to_string()).await?.unwrap();
        assert!(brief.link_shared);
        let reread = store.get_report(html.id).await?.unwrap();
        assert!(serde_json::to_value(&reread)?.get("share_token").is_none(), "the token never goes out with the page");

        sqlx::query("UPDATE users SET disabled_at = now() WHERE id = $1").bind(owner).execute(&pool).await?;
        assert!(store.shared_page(&token).await?.is_none(), "a disabled account's links stop working");
        sqlx::query("UPDATE users SET disabled_at = NULL WHERE id = $1").bind(owner).execute(&pool).await?;
        assert!(store.share_link(html.id, false).await?.is_none());
        assert!(store.shared_page(&token).await?.is_none());

        let doc = store.create_report(new("Notes", "# Notes")).await?;
        assert_eq!(doc.format, "markdown");
        let doc_token = store.share_link(doc.id, true).await?.unwrap();
        assert_eq!(store.shared_page(&doc_token).await?.unwrap().format, "markdown");
        let board = store.create_canvas(new("Board", ""), crate::canvas::Canvas::default()).await?;
        assert!(store.share_link(board.id, true).await.is_err(), "workspaces are not shared by link");

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
        Ok(())
    }

    #[tokio::test]
    async fn workspace_create_is_idempotent_and_normalizes_legacy_summaries() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Workspace retry tester') RETURNING id")
            .bind(format!("workspace-retry-{}@example.com", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let new = || NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: "Retry board".into(),
            body: String::new(),
            folder: Some("Research".into()),
            tags: Vec::new(),
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let request = Uuid::new_v4();
        let (first, concurrent) = tokio::join!(
            store.create_canvas_idempotent(new(), crate::canvas::Canvas::default(), request),
            store.create_canvas_idempotent(new(), crate::canvas::Canvas::default(), request),
        );
        let first = first?;
        assert_eq!(concurrent?.id, first.id);
        assert_eq!(store.create_canvas_idempotent(new(), crate::canvas::Canvas::default(), request).await?.id, first.id);
        let other = store.create_canvas_idempotent(new(), crate::canvas::Canvas::default(), Uuid::new_v4()).await?;
        assert_ne!(other.id, first.id);

        let revisions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_report_revisions WHERE report_id = $1").bind(first.id).fetch_one(&pool).await?;
        let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_events WHERE type = 'report.created' AND payload->>'report_id' = $1")
            .bind(first.id.to_string())
            .fetch_one(&pool)
            .await?;
        assert_eq!((revisions, events), (1, 1));

        let legacy = "Canvas with 0 items and 0 arrows.\n\nKeep Canvas with 9 items and 9 arrows.";
        sqlx::query("UPDATE world_reports SET body = $2 WHERE id = $1").bind(first.id).bind(legacy).execute(&pool).await?;
        sqlx::query("UPDATE world_report_revisions SET body = $2, version = NULL, canvas = $3 WHERE report_id = $1 AND revision = 1").bind(first.id).bind(legacy).bind(crate::canvas::Canvas::default().to_value()).execute(&pool).await?;
        let normalized = "Workspace with 0 items and 0 arrows.\n\nKeep Canvas with 9 items and 9 arrows.";
        assert_eq!(store.get_report(first.id).await?.unwrap().body, normalized);
        let brief = store.find_report_brief(owner, crate::orgs::DEFAULT_ORG, &first.id.to_string()).await?.unwrap();
        assert_eq!(brief.excerpt, normalized);
        assert_eq!(store.report_revision(first.id, 1).await?.unwrap().body, normalized);
        let stored: String = sqlx::query_scalar("SELECT body FROM world_reports WHERE id = $1").bind(first.id).fetch_one(&pool).await?;
        assert_eq!(stored, legacy);

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(owner).execute(&pool).await?;
        Ok(())
    }

    #[tokio::test]
    async fn report_pages_keep_every_workspace_and_folder_in_stable_order() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Report paging tester') RETURNING id")
            .bind(format!("report-paging-{}@example.com", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let other: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Report paging stranger') RETURNING id")
            .bind(format!("report-paging-other-{}@example.com", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let tag = format!("paging-{}", &Uuid::new_v4().simple().to_string()[..12]);
        sqlx::query(
            "INSERT INTO world_reports (owner_user_id, title, slug, body, tags, folder, visibility, org_id, kind, canvas, created_at, updated_at)
             SELECT $1, format('%s workspace %s', $2::text, n), format('%s-workspace-%s', $2::text, n),
                    'Workspace with 0 items and 0 arrows.', ARRAY[$2], CASE WHEN n = 305 THEN 'ArchiveOnly' ELSE '' END,
                    'private', $3, 'canvas', '{\"items\":[],\"edges\":[]}'::jsonb,
                    now() - CASE WHEN n = 305 THEN interval '1 day' ELSE interval '0 days' END,
                    now() - CASE WHEN n = 305 THEN interval '1 day' ELSE interval '0 days' END
             FROM generate_series(1, 305) n",
        )
        .bind(owner)
        .bind(&tag)
        .bind(crate::orgs::DEFAULT_ORG)
        .execute(&pool)
        .await?;

        let filter = ReportFilter { tag: Some(tag.clone()), kind: Some("canvas".into()), limit: Some(100), ..Default::default() };
        let expected: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM world_reports WHERE owner_user_id = $1 AND $2 = ANY(tags) AND kind = 'canvas'
             ORDER BY pinned DESC, updated_at DESC, id DESC",
        )
        .bind(owner)
        .bind(&tag)
        .fetch_all(&pool)
        .await?;
        let mut found = Vec::new();
        loop {
            let page = store.list_reports(owner, crate::orgs::DEFAULT_ORG, &ReportFilter { offset: Some(found.len() as i64), ..filter.clone() }).await?;
            let done = page.len() < 100;
            found.extend(page);
            if done {
                break;
            }
        }
        assert_eq!(found.iter().map(|report| report.id).collect::<Vec<_>>(), expected);
        assert_eq!(found.len(), 305);
        assert!(!found[..100].iter().any(|report| report.folder == "ArchiveOnly"));
        assert_eq!(found.iter().filter(|report| report.folder == "ArchiveOnly").count(), 1);

        let searched = store
            .list_reports(owner, crate::orgs::DEFAULT_ORG, &ReportFilter { query: Some(tag.clone()), tag: Some(tag.clone()), kind: Some("canvas".into()), limit: Some(1000), ..Default::default() })
            .await?;
        assert_eq!(searched.len(), 305);
        assert!(store
            .list_reports(owner, crate::orgs::DEFAULT_ORG, &ReportFilter { tag: Some(tag.clone()), kind: Some("doc".into()), ..Default::default() })
            .await?
            .is_empty());
        assert!(store.list_reports(other, crate::orgs::DEFAULT_ORG, &filter).await?.is_empty());
        assert!(store
            .list_reports(owner, crate::orgs::DEFAULT_ORG, &ReportFilter { offset: Some(-1), ..filter })
            .await
            .is_err());

        sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(vec![owner, other]).execute(&pool).await?;
        Ok(())
    }

    #[tokio::test]
    async fn reports_from_before_compact_history_keep_their_old_versions_and_grow_new_ones() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let mut people = Vec::new();
        for name in ["Old writer", "New writer"] {
            let id: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id")
                .bind(format!("history-{}@example.com", Uuid::new_v4()))
                .bind(name)
                .fetch_one(&pool)
                .await?;
            people.push(ReportActor::User(id));
        }
        let ReportActor::User(owner) = people[0] else { unreachable!() };
        let report = store
            .create_report(NewReport { owner_user_id: owner, by: people[0], title: "Ledger".into(), body: "first\n".into(), folder: None, tags: Vec::new(), visibility: None, pinned: false, task_id: None })
            .await?;
        sqlx::query("DELETE FROM world_report_docs WHERE report_id = $1").bind(report.id).execute(&pool).await?;
        sqlx::query("UPDATE world_report_revisions SET body = 'first\n', version = NULL, size = NULL WHERE report_id = $1").bind(report.id).execute(&pool).await?;

        let mut bodies = vec!["first\n".to_string()];
        for step in 0..80 {
            let body = format!("{}line {step}\n", bodies.last().unwrap());
            let updated = store.update_report(report.id, people[(step + 1) % 2], &ReportPatch { body: Some(body.clone()), ..Default::default() }).await?.unwrap();
            assert_eq!(updated.revision, step as i32 + 2);
            bodies.push(body);
        }
        assert_eq!(store.report_revisions(report.id).await?.len(), 81);
        for (n, body) in bodies.iter().enumerate().step_by(9) {
            assert_eq!(&store.report_revision(report.id, n as i32 + 1).await?.unwrap().body, body);
        }
        let pending: i32 = sqlx::query_scalar("SELECT pending FROM world_report_docs WHERE report_id = $1").bind(report.id).fetch_one(&pool).await?;
        assert!(pending < 64);
        let copies: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_report_revisions WHERE report_id = $1 AND body <> ''").bind(report.id).fetch_one(&pool).await?;
        assert_eq!(copies, 1);
        let restored = store.restore_report_revision(report.id, 1, people[0]).await?.unwrap();
        assert_eq!(restored.body, "first\n");
        assert_eq!(store.report_revision(report.id, 41).await?.unwrap().body, bodies[40]);
        Ok(())
    }

    #[tokio::test]
    async fn reports_link_revise_and_delete() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Report tester') RETURNING id")
            .bind(format!("reports-{}@example.com", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let other: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, 'Someone else') RETURNING id")
            .bind(format!("reports-{}@example.com", Uuid::new_v4()))
            .fetch_one(&pool)
            .await?;
        let by = ReportActor::User(owner);
        let new = |title: &str, body: &str| NewReport {
            owner_user_id: owner,
            by,
            title: title.into(),
            body: body.into(),
            folder: Some("research/infra".into()),
            tags: vec!["Perf".into()],
            visibility: None,
            pinned: false,
            task_id: None,
        };
        let index = store.create_report(new("Index", "Start at [[Cache plan]].")).await?;
        assert!(index.links.is_empty());
        let plan = store.create_report(new("Cache plan", "Body")).await?;
        assert_eq!(store.get_report(index.id).await?.unwrap().links, vec![plan.id]);
        let back = store.report_backlinks(owner, crate::orgs::DEFAULT_ORG, plan.id).await?;
        assert_eq!(back.iter().map(|b| b.id).collect::<Vec<_>>(), vec![index.id]);
        assert!(store.report_backlinks(other, crate::orgs::DEFAULT_ORG, plan.id).await?.is_empty());
        assert!(store.find_report(other, crate::orgs::DEFAULT_ORG, "Cache plan").await?.is_none());
        assert!(store.find_report_brief(other, crate::orgs::DEFAULT_ORG, "Cache plan").await?.is_none());
        assert_eq!(store.find_report(owner, crate::orgs::DEFAULT_ORG, "cache-plan").await?.unwrap().id, plan.id);
        let id_key = format!("report:{}", &plan.id.to_string()[..8]);
        assert_eq!(store.find_report(owner, crate::orgs::DEFAULT_ORG, &id_key).await?.unwrap().id, plan.id);
        assert_eq!(store.find_report_brief(owner, crate::orgs::DEFAULT_ORG, &id_key).await?.unwrap().id, plan.id);
        let dup = store.create_report(new("Cache plan", "Second")).await?;
        assert_eq!(dup.slug, "cache-plan-2");
        let found = store.find_report(owner, crate::orgs::DEFAULT_ORG, "Cache plan").await?.unwrap();
        let brief = store.find_report_brief(owner, crate::orgs::DEFAULT_ORG, "Cache plan").await?.unwrap();
        assert_eq!(brief.id, found.id);

        let p1 = store.update_report(plan.id, by, &ReportPatch { append: Some("More".into()), ..Default::default() }).await?.unwrap();
        assert_eq!(p1.revision, 2);
        assert_eq!(p1.body, "Body\n\nMore\n");
        let p2 = store.update_report(plan.id, by, &ReportPatch { append: Some("Again".into()), ..Default::default() }).await?.unwrap();
        assert_eq!(p2.revision, 2);
        let p3 = store.update_report(plan.id, ReportActor::User(other), &ReportPatch { title: Some("Cache design".into()), ..Default::default() }).await?.unwrap();
        assert_eq!((p3.revision, p3.slug.as_str()), (3, "cache-design"));
        assert_eq!(store.report_revisions(plan.id).await?.len(), 3);
        let restored = store.restore_report_revision(plan.id, 1, by).await?.unwrap();
        assert_eq!((restored.title.as_str(), restored.body.as_str(), restored.revision), ("Cache plan", "Body", 4));

        let listed = store.list_reports(owner, crate::orgs::DEFAULT_ORG, &ReportFilter { folder: Some("research".into()), tag: Some("perf".into()), ..Default::default() }).await?;
        assert_eq!(listed.len(), 3);
        let hits = store.list_reports(owner, crate::orgs::DEFAULT_ORG, &ReportFilter { query: Some("Start at".into()), ..Default::default() }).await?;
        assert_eq!(hits.iter().map(|h| h.id).collect::<Vec<_>>(), vec![index.id]);
        assert!(store.list_reports(other, crate::orgs::DEFAULT_ORG, &ReportFilter::default()).await?.iter().all(|r| ![plan.id, index.id, dup.id].contains(&r.id)));

        store.delete_report(plan.id, by).await?;
        assert_eq!(store.get_report(index.id).await?.unwrap().links, vec![dup.id]);
        let events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM world_events WHERE type LIKE 'report.%' AND payload->>'owner_user_id' = $1")
            .bind(owner.to_string())
            .fetch_one(&pool)
            .await?;
        assert!(events >= 6);
        sqlx::query("DELETE FROM world_events WHERE type LIKE 'report.%' AND payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(vec![owner, other]).execute(&pool).await?;
        Ok(())
    }

    #[test]
    fn members_read_and_edit_members_edit_but_only_owners_manage() {
        let (owner, member, stranger) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let org = Uuid::new_v4();
        let report: Report = serde_json::from_value(serde_json::json!({
            "id": Uuid::new_v4(), "owner_user_id": owner, "author_agent_id": null, "author_user_id": owner, "title": "Board", "slug": "board",
            "body": "", "tags": [], "folder": "", "pinned": false, "visibility": "private", "links": [], "revision": 1, "task_id": null,
            "created_at": Utc::now(), "updated_at": Utc::now(), "org_id": org, "kind": "canvas", "canvas": null, "practice": null
        }))
        .unwrap();
        assert!(can_read(&report, member, Role::Write, org, Some(MemberRole::View)));
        assert!(!can_read(&report, stranger, Role::Write, org, None));
        assert!(!can_read(&report, member, Role::Write, Uuid::new_v4(), Some(MemberRole::Edit)), "membership never crosses orgs");
        assert!(can_edit(&report, member, Role::Write, org, Some(MemberRole::Edit)));
        assert!(!can_edit(&report, member, Role::Write, org, Some(MemberRole::View)));
        assert!(!can_manage(&report, member, Role::Write, org));
        assert!(can_manage(&report, stranger, Role::Admin, org));
        assert_eq!(access_of(&report, owner, Role::Write, None), "owner");
        assert_eq!(access_of(&report, member, Role::Write, Some(MemberRole::View)), "member");
        assert_eq!(access_of(&report, stranger, Role::Admin, None), "admin");
        assert_eq!(access_of(&report, stranger, Role::Write, None), "org");
        assert_eq!(report.channel_id, None);
        let patch: ReportPatch = serde_json::from_value(serde_json::json!({ "channel_id": null })).unwrap();
        assert_eq!(patch.channel_id, Some(None), "an explicit null detaches the channel");
        let patch: ReportPatch = serde_json::from_value(serde_json::json!({ "title": "x" })).unwrap();
        assert_eq!(patch.channel_id, None, "a missing channel_id leaves it alone");
    }

    #[tokio::test]
    async fn workspace_members_read_edit_and_leave() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let org = crate::orgs::DEFAULT_ORG;
        let mut people = Vec::new();
        for name in ["Owner", "Editor", "Viewer", "Stranger", "Outsider"] {
            let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id")
                .bind(format!("members-{}@example.com", Uuid::new_v4()))
                .bind(name)
                .fetch_one(&pool)
                .await?;
            if name != "Outsider" {
                sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (org_id, user_id) DO NOTHING").bind(org).bind(user).execute(&pool).await?;
                sqlx::query("UPDATE users SET active_org_id = $2 WHERE id = $1").bind(user).bind(org).execute(&pool).await?;
            }
            people.push(user);
        }
        let (owner, editor, viewer, stranger, outsider) = (people[0], people[1], people[2], people[3], people[4]);
        let as_viewer = |user, role| crate::access::Viewer { user, org: Some(org), role, org_role: None, instance_admin: false };
        let task: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, org_id) VALUES ($1, 'Shared quest', $2) RETURNING id").bind(owner).bind(org).fetch_one(&pool).await?;
        let upload: Uuid = sqlx::query_scalar("INSERT INTO world_uploads (mime, size, bytes, uploaded_by, org_id) VALUES ('image/png', 1, '\\x00', $1, $2) RETURNING id")
            .bind(owner)
            .bind(org)
            .fetch_one(&pool)
            .await?;
        let editor_upload: Uuid = sqlx::query_scalar("INSERT INTO world_uploads (mime, size, bytes, uploaded_by, org_id) VALUES ('image/png', 1, '\\x00', $1, $2) RETURNING id")
            .bind(editor)
            .bind(org)
            .fetch_one(&pool)
            .await?;
        let new = |title: &str, body: String, task_id: Option<Uuid>| NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: title.into(),
            body,
            folder: None,
            tags: vec![],
            visibility: None,
            pinned: false,
            task_id,
        };
        let board = store.create_canvas(new("Shared board", String::new(), Some(task)), crate::canvas::Canvas::default()).await?;
        let doc = store.create_report(new("Shared notes", format!("![shot](/api/world/uploads/{upload})"), None)).await?;
        assert_eq!((board.org_id, board.visibility.as_str()), (Some(org), "private"));
        assert!(store.find_report(editor, org, &board.id.to_string()).await?.is_none());
        assert!(store.upload_for_viewer(upload, &as_viewer(viewer, Role::Read)).await?.is_none());
        assert!(!store.open_rooms(&[task], &as_viewer(editor, Role::Write)).await?.contains(&task));

        assert!(matches!(store.set_report_member(&board, owner, MemberRole::Edit, owner).await?, MemberChange::Refused(MEMBER_IS_OWNER)));
        assert!(matches!(store.set_report_member(&board, outsider, MemberRole::Edit, owner).await?, MemberChange::Refused(MEMBER_NOT_IN_ORG)));
        let MemberChange::Saved(saved) = store.set_report_member(&board, editor, MemberRole::Edit, owner).await? else { panic!("the editor joins") };
        assert_eq!((saved.user_id, saved.role.as_str(), saved.name.as_deref(), saved.added_by), (editor, "edit", Some("Editor"), Some(owner)));
        assert!(matches!(store.set_report_member(&board, viewer, MemberRole::Edit, owner).await?, MemberChange::Saved(_)));
        assert!(matches!(store.set_report_member(&board, viewer, MemberRole::View, owner).await?, MemberChange::Saved(_)));
        assert!(matches!(store.set_report_member(&doc, viewer, MemberRole::View, owner).await?, MemberChange::Saved(_)));
        let roles: Vec<(Uuid, String)> = store.report_members(board.id).await?.into_iter().map(|m| (m.user_id, m.role)).collect();
        assert_eq!(roles, vec![(editor, "edit".to_string()), (viewer, "view".to_string())]);
        let shares: Vec<crate::world::WorldEvent> = sqlx::query_as("SELECT * FROM world_events WHERE type = 'report.shared' AND payload->>'report_id' = $1 ORDER BY seq")
            .bind(board.id.to_string())
            .fetch_all(&pool)
            .await?;
        assert_eq!(shares.len(), 2, "a role change never shares again");
        assert_eq!(
            (shares[1].payload["user_id"].clone(), shares[1].payload["by_name"].clone(), shares[1].payload["role"].clone()),
            (serde_json::json!(viewer), serde_json::json!("Owner"), serde_json::json!("edit"))
        );
        assert!(!crate::loka::hidden_from(&shares[1], viewer) && crate::loka::hidden_from(&shares[1], editor), "only the added person hears the share");
        let bell: Vec<String> = sqlx::query_scalar("SELECT kind FROM world_notifications WHERE user_id = $1 AND ref = $2").bind(viewer).bind(board.id.to_string()).fetch_all(&pool).await?;
        assert_eq!(bell, vec!["share".to_string()]);

        let editor_role = store.report_member_role(board.id, editor).await?;
        let viewer_role = store.report_member_role(board.id, viewer).await?;
        assert_eq!((editor_role, viewer_role), (Some(MemberRole::Edit), Some(MemberRole::View)));
        assert_eq!(store.report_member_role(board.id, stranger).await?, None);
        assert!(can_read(&board, viewer, Role::Read, org, viewer_role) && !can_edit(&board, viewer, Role::Write, org, viewer_role));
        assert!(can_edit(&board, editor, Role::Write, org, editor_role) && !can_manage(&board, editor, Role::Write, org));
        assert_eq!(store.find_report(editor, org, &board.id.to_string()).await?.map(|r| r.id), Some(board.id));
        let shared_brief = store.find_report_brief(editor, org, &board.id.to_string()).await?.unwrap();
        assert_eq!((shared_brief.id, shared_brief.shared), (board.id, true));
        assert!(store.find_report_brief(stranger, org, &board.id.to_string()).await?.is_none());
        let listed = store.list_reports(editor, org, &ReportFilter { kind: Some("canvas".into()), ..Default::default() }).await?;
        assert!(listed.iter().any(|r| r.id == board.id && r.shared));
        let own = store.list_reports(owner, org, &ReportFilter { kind: Some("canvas".into()), ..Default::default() }).await?;
        assert!(own.iter().any(|r| r.id == board.id && !r.shared));
        assert!(store.list_reports(stranger, org, &ReportFilter::default()).await?.iter().all(|r| r.id != board.id && r.id != doc.id));
        assert!(store.upload_for_viewer(upload, &as_viewer(viewer, Role::Read)).await?.is_some(), "a member reads the pictures of a shared report");
        assert!(store.upload_for_viewer(upload, &as_viewer(stranger, Role::Read)).await?.is_none());
        assert!(store.describe_refs(viewer, org, &[format!("report:{}", board.id)]).await?.contains_key(&format!("report:{}", board.id)));
        assert!(store.describe_refs(stranger, org, &[format!("report:{}", board.id)]).await?.is_empty());

        let ops = crate::canvas::parse_ops(&serde_json::json!({ "op": "add", "items": [{ "id": "n", "kind": "note", "text": "From the editor" }, { "id": "i", "kind": "image", "upload_id": editor_upload }] }))?;
        let (edited, _) = store.change_canvas(board.id, ReportActor::User(editor), ops).await?.expect("the board");
        assert_eq!(crate::canvas::Canvas::parse(edited.canvas.as_ref())?.items.len(), 2);
        let terminal = crate::canvas::parse_ops(&serde_json::json!({ "op": "add", "items": [{ "id": "t", "kind": "embed", "embed": { "kind": "terminal", "target": Uuid::new_v4().to_string() } }] }))?;
        let refused = store.change_canvas(board.id, ReportActor::User(editor), terminal).await.expect_err("editors never place device tiles");
        assert!(refused.to_string().contains("Only the workspace owner"));
        let updated: crate::world::WorldEvent = sqlx::query_as("SELECT * FROM world_events WHERE type = 'report.updated' AND payload->>'report_id' = $1 ORDER BY seq DESC LIMIT 1")
            .bind(board.id.to_string())
            .fetch_one(&pool)
            .await?;
        assert!(!crate::loka::hidden_from(&updated, editor) && !crate::loka::hidden_from(&updated, viewer));
        assert!(crate::loka::hidden_from(&updated, stranger));

        assert!(store.open_rooms(&[task], &as_viewer(editor, Role::Write)).await?.contains(&task));
        assert!(store.open_rooms(&[task], &as_viewer(viewer, Role::Read)).await?.contains(&task));
        assert!(!store.open_rooms(&[task], &as_viewer(stranger, Role::Write)).await?.contains(&task));
        assert!(store.room_board_editor(task, editor).await? && !store.room_board_editor(task, viewer).await?);
        let mut conn = pool.acquire().await?;
        let reach = crate::rooms::room_reach(&mut conn, task).await?;
        assert!(reach.people.contains(&editor) && reach.people.contains(&viewer) && !reach.people.contains(&stranger));
        drop(conn);

        assert!(store.remove_report_member(&board, editor, owner).await?);
        assert!(!store.remove_report_member(&board, editor, owner).await?);
        assert_eq!(store.report_member_role(board.id, editor).await?, None);
        assert!(!can_read(&board, editor, Role::Write, org, None), "the API answers 404 from here on");
        assert!(store.find_report(editor, org, &board.id.to_string()).await?.is_none());
        assert!(!store.open_rooms(&[task], &as_viewer(editor, Role::Write)).await?.contains(&task));
        let unshared: crate::world::WorldEvent = sqlx::query_as("SELECT * FROM world_events WHERE type = 'report.unshared' AND payload->>'report_id' = $1 ORDER BY seq DESC LIMIT 1")
            .bind(board.id.to_string())
            .fetch_one(&pool)
            .await?;
        assert_eq!(unshared.payload["quiet"], serde_json::json!(true));
        assert!(!crate::loka::hidden_from(&unshared, editor));
        store.update_report(board.id, ReportActor::User(owner), &ReportPatch { title: Some("Renamed board".into()), ..Default::default() }).await?;
        let renamed: crate::world::WorldEvent = sqlx::query_as("SELECT * FROM world_events WHERE type = 'report.updated' AND payload->>'report_id' = $1 ORDER BY seq DESC LIMIT 1")
            .bind(board.id.to_string())
            .fetch_one(&pool)
            .await?;
        assert!(crate::loka::hidden_from(&renamed, editor) && !crate::loka::hidden_from(&renamed, viewer), "a removed member stops getting events");

        sqlx::query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2").bind(org).bind(viewer).execute(&pool).await?;
        assert!(store.report_members(doc.id).await?.is_empty(), "leaving the org leaves its workspaces");

        sqlx::query("DELETE FROM world_events WHERE payload->>'owner_user_id' = $1").bind(owner.to_string()).execute(&pool).await?;
        sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task).execute(&pool).await?;
        sqlx::query("DELETE FROM world_uploads WHERE id = ANY($1)").bind(vec![upload, editor_upload]).execute(&pool).await?;
        sqlx::query("DELETE FROM users WHERE id = ANY($1)").bind(&people).execute(&pool).await?;
        Ok(())
    }

    #[test]
    fn rooms_are_named_after_their_board() {
        assert_eq!(room_name("  Manifesto bake-off!  "), "manifesto-bake-off");
        assert_eq!(room_name("???"), "workspace");
        assert!(room_name(&"long title ".repeat(10)).chars().count() <= 40);
    }

    #[tokio::test]
    async fn every_workspace_gets_one_room_for_the_people_on_it() -> Result<()> {
        let Ok(url) = std::env::var("REPORTS_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = PgPoolOptions::new().max_connections(4).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let org = crate::orgs::DEFAULT_ORG;
        let mut people = Vec::new();
        for name in ["Owner", "Editor", "Later", "Stray"] {
            let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id")
                .bind(format!("room-{}@example.com", Uuid::new_v4()))
                .bind(name)
                .fetch_one(&pool)
                .await?;
            sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (org_id, user_id) DO NOTHING").bind(org).bind(user).execute(&pool).await?;
            people.push(user);
        }
        let (owner, editor, later, stray) = (people[0], people[1], people[2], people[3]);
        let new = |title: &str, task_id: Option<Uuid>| NewReport {
            owner_user_id: owner,
            by: ReportActor::User(owner),
            title: title.into(),
            body: String::new(),
            folder: None,
            tags: vec![],
            visibility: None,
            pinned: false,
            task_id,
        };
        let board = store.create_canvas(new("Launch board", None), crate::canvas::Canvas::default()).await?;
        assert!(matches!(store.set_report_member(&board, editor, MemberRole::Edit, owner).await?, MemberChange::Saved(_)));
        let room = store.workspace_room(&board, owner).await?.expect("a board gets a room");
        assert_eq!(store.workspace_room(&board, editor).await?, Some(room), "the same room every time");
        let channel = store.get_channel(room).await?.expect("the room exists");
        assert_eq!((channel.kind.as_str(), channel.name.as_str()), ("room", "launch-board"));
        let members = |kind: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query_scalar::<_, Uuid>("SELECT member_id FROM channel_members WHERE channel_id = $1 AND member_kind = $2")
                    .bind(room)
                    .bind(kind)
                    .fetch_all(&pool)
                    .await
            }
        };
        let users = members("user").await?;
        assert!(users.contains(&owner) && users.contains(&editor) && !users.contains(&later));
        assert!(store.channel_readable_by(room, editor, Some(org)).await?);
        assert!(!store.channel_readable_by(room, later, Some(org)).await?, "a room is only for the people on its board");

        let board = store.get_report(board.id).await?.expect("board");
        assert_eq!(board.channel_id, Some(room));
        assert!(matches!(store.set_report_member(&board, later, MemberRole::View, owner).await?, MemberChange::Saved(_)));
        assert!(members("user").await?.contains(&later), "sharing the board lets them into its room");
        assert!(store.room_poster_ok(room, owner).await? && store.room_poster_ok(room, editor).await?);
        assert!(!store.room_poster_ok(room, later).await?, "view members read the room but do not post");
        sqlx::query("INSERT INTO channel_members (channel_id, member_kind, member_id) VALUES ($1, 'user', $2)").bind(room).bind(stray).execute(&pool).await?;
        store.workspace_room(&board, owner).await?;
        assert!(!members("user").await?.contains(&stray), "a private board's room drops people who are no longer on it");
        assert!(store.remove_report_member(&board, later, owner).await?);
        assert!(!members("user").await?.contains(&later), "unsharing takes them out again");

        let task: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, org_id) VALUES ($1, 'Room quest', $2) RETURNING id").bind(owner).bind(org).fetch_one(&pool).await?;
        let quest_board = store.create_canvas(new("Quest board", Some(task)), crate::canvas::Canvas::default()).await?;
        assert_eq!(store.workspace_room(&quest_board, owner).await?, None, "quest boards talk in their quest room");
        Ok(())
    }

    #[tokio::test]
    async fn concurrent_cross_linked_renames_do_not_deadlock() -> Result<()> {
        let Some(url) = std::env::var("REPORTS_TEST_DATABASE_URL").ok().filter(|v| !v.is_empty()) else {
            return Ok(());
        };
        let db = crate::db::Database::connect(&url).await?;
        let pool = db.pool().clone();
        let store = WorldStore::new(pool.clone());
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Renamer', 'write') RETURNING id")
            .bind(format!("rename-{tag}@test.local"))
            .fetch_one(&pool)
            .await?;
        let org = crate::orgs::DEFAULT_ORG;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT (org_id, user_id) DO NOTHING")
            .bind(org)
            .bind(owner)
            .execute(&pool)
            .await?;
        let first = store
            .create_report(NewReport {
                owner_user_id: owner,
                by: ReportActor::User(owner),
                title: format!("Alpha {tag}"),
                body: format!("Links to [[Beta New {tag}]]"),
                folder: None,
                tags: vec![],
                visibility: None,
                pinned: false,
                task_id: None,
            })
            .await?;
        let second = store
            .create_report(NewReport {
                owner_user_id: owner,
                by: ReportActor::User(owner),
                title: format!("Beta {tag}"),
                body: format!("Links to [[Alpha New {tag}]]"),
                folder: None,
                tags: vec![],
                visibility: None,
                pinned: false,
                task_id: None,
            })
            .await?;
        for round in 0..8 {
            let next_a = if round % 2 == 0 { format!("Alpha New {tag}") } else { format!("Alpha {tag}") };
            let next_b = if round % 2 == 0 { format!("Beta New {tag}") } else { format!("Beta {tag}") };
            let patch_a = ReportPatch { title: Some(next_a), ..Default::default() };
            let patch_b = ReportPatch { title: Some(next_b), ..Default::default() };
            let (res_a, res_b) = tokio::join!(
                store.update_report(first.id, ReportActor::User(owner), &patch_a),
                store.update_report(second.id, ReportActor::User(owner), &patch_b),
            );
            assert!(res_a?.is_some());
            assert!(res_b?.is_some());
        }
        let final_a = ReportPatch { title: Some(format!("Alpha New {tag}")), ..Default::default() };
        let final_b = ReportPatch { title: Some(format!("Beta New {tag}")), ..Default::default() };
        let (res_a, res_b) = tokio::join!(
            store.update_report(first.id, ReportActor::User(owner), &final_a),
            store.update_report(second.id, ReportActor::User(owner), &final_b),
        );
        assert!(res_a?.is_some());
        assert!(res_b?.is_some());
        assert!(store.report_backlinks(owner, org, first.id).await?.iter().any(|b| b.id == second.id));
        assert!(store.report_backlinks(owner, org, second.id).await?.iter().any(|b| b.id == first.id));
        Ok(())
    }

}
