use std::collections::{BTreeSet, HashMap};

use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;
use uuid::Uuid;

use crate::kit_catalog::{
    self, CatalogAuthKind, CatalogCategory, CatalogItemKind, CatalogPayload, CatalogSpec, CATALOG,
};
use crate::kits::{
    self, clean_text, collect_needs, inspect_schedule_actions, inspect_stdio_commands,
    safe_author_display_name, scan_manifest, KitError, KitManifest, KitNeed, KitRow,
    PublicKitPreview, PublishedKit, ScanReport, ScheduleActionInfo, StdioCommandInfo, KIT_COLUMNS,
    KIT_SELECT,
};
use crate::world::WorldStore;

pub const MAX_MARKETPLACE_TAGS: usize = 8;
pub const MAX_TAG_CHARS: usize = 32;
pub const MAX_REVIEW_NOTE_CHARS: usize = 400;

const FEATURED_OFFICIAL_SLUGS: &[&str] = &[
    "code-review",
    "security-audit",
    "linear",
    "notion",
    "playwright",
    "github",
    "repo-team",
    "goal-kit",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceItemSource {
    Official,
    Community,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceSourceFilter {
    All,
    Official,
    Community,
}

impl MarketplaceSourceFilter {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "all" => Some(Self::All),
            "official" | "loka" => Some(Self::Official),
            "community" => Some(Self::Community),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceKindFilter {
    All,
    Skill,
    Agent,
    Team,
    McpServer,
}

impl MarketplaceKindFilter {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "all" => Some(Self::All),
            "skill" | "skills" => Some(Self::Skill),
            "agent" | "agents" => Some(Self::Agent),
            "team" | "teams" => Some(Self::Team),
            "mcp_server" | "mcp" | "tool" | "tools" => Some(Self::McpServer),
            _ => None,
        }
    }

    pub fn matches_kind(self, kind: &str) -> bool {
        match self {
            Self::All => true,
            Self::Skill => kind == "skill",
            Self::Agent => kind == "agent",
            Self::Team => kind == "team",
            Self::McpServer => kind == "mcp_server",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceSort {
    Featured,
    Popular,
    Newest,
}

impl MarketplaceSort {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "featured" => Some(Self::Featured),
            "popular" | "installs" => Some(Self::Popular),
            "newest" | "recent" => Some(Self::Newest),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceSafetyTier {
    PromptOnly,
    NeedsAuth,
    RunsLocalCommands,
}

impl MarketplaceSafetyTier {
    pub fn label(self) -> &'static str {
        match self {
            Self::PromptOnly => "Skill / prompt only",
            Self::NeedsAuth => "Needs key or sign-in",
            Self::RunsLocalCommands => "Runs local commands - preview required",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct MarketplaceQuery {
    pub q: Option<String>,
    pub kind: Option<MarketplaceKindFilter>,
    pub category: Option<CatalogCategory>,
    pub source: Option<MarketplaceSourceFilter>,
    pub sort: Option<MarketplaceSort>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketplaceItem {
    pub id: String,
    pub canonical_ref: String,
    pub source: MarketplaceItemSource,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub category: CatalogCategory,
    pub tags: Vec<String>,
    pub featured: bool,
    pub author: String,
    pub safety_tier: MarketplaceSafetyTier,
    pub safety_label: String,
    pub install_count: i32,
    pub version: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slug: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connector_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_kind: Option<CatalogAuthKind>,
    #[serde(default)]
    pub required_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketplaceItemDetail {
    pub item: MarketplaceItem,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_markdown: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_spec: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kit_preview: Option<PublicKitPreview>,
}

#[derive(Debug, Clone)]
pub struct SubmitMarketplaceRequest {
    pub category: CatalogCategory,
    pub tags: Vec<String>,
    pub author_display_name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarketplaceDecision {
    Approve,
    Reject,
    Feature,
    Unfeature,
    Unlist,
}

impl MarketplaceDecision {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "approve" => Some(Self::Approve),
            "reject" => Some(Self::Reject),
            "feature" => Some(Self::Feature),
            "unfeature" => Some(Self::Unfeature),
            "unlist" => Some(Self::Unlist),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct MarketplaceDecisionRequest {
    pub decision: MarketplaceDecision,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdminMarketplaceSubmission {
    pub id: Uuid,
    pub token: String,
    pub canonical_ref: String,
    pub url: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub version: i32,
    pub author_display_name: String,
    pub owner_user_id: Uuid,
    pub owner_name: Option<String>,
    pub org_id: Uuid,
    pub org_name: Option<String>,
    pub marketplace_status: String,
    pub marketplace_category: Option<String>,
    pub marketplace_tags: Vec<String>,
    pub marketplace_featured: bool,
    pub marketplace_submitted_at: Option<DateTime<Utc>>,
    pub marketplace_reviewed_at: Option<DateTime<Utc>>,
    pub marketplace_review_note: Option<String>,
    pub safety_tier: MarketplaceSafetyTier,
    pub safety_label: String,
    pub install_count: i32,
    pub manifest: KitManifest,
    pub needs: Vec<KitNeed>,
    pub scan_report: ScanReport,
    pub stdio_commands: Vec<StdioCommandInfo>,
    pub schedule_actions: Vec<ScheduleActionInfo>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub fn clean_tags(raw: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for entry in raw {
        let normalized: String = entry
            .trim()
            .to_ascii_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == ' ' { c } else { '-' })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-")
            .trim_matches('-')
            .chars()
            .take(MAX_TAG_CHARS)
            .collect();
        if normalized.is_empty() || !seen.insert(normalized.clone()) {
            continue;
        }
        out.push(normalized);
        if out.len() >= MAX_MARKETPLACE_TAGS {
            break;
        }
    }
    out
}

pub fn official_safety_tier(spec: &CatalogSpec) -> MarketplaceSafetyTier {
    match spec.kind {
        CatalogItemKind::Skill => MarketplaceSafetyTier::PromptOnly,
        CatalogItemKind::McpServer => match spec.payload {
            CatalogPayload::Connector(_) => MarketplaceSafetyTier::NeedsAuth,
            CatalogPayload::McpCommand { .. } => {
                if spec.auth_kind != CatalogAuthKind::None || !spec.required_keys.is_empty() {
                    MarketplaceSafetyTier::NeedsAuth
                } else {
                    MarketplaceSafetyTier::RunsLocalCommands
                }
            }
            CatalogPayload::BuiltinSkill(_) | CatalogPayload::CuratedSkill(_) => {
                MarketplaceSafetyTier::PromptOnly
            }
        },
    }
}

pub fn community_safety_tier(manifest: &KitManifest, needs: &[KitNeed]) -> MarketplaceSafetyTier {
    if manifest.has_stdio_or_schedule_actions() {
        MarketplaceSafetyTier::RunsLocalCommands
    } else if !needs.is_empty() {
        MarketplaceSafetyTier::NeedsAuth
    } else {
        MarketplaceSafetyTier::PromptOnly
    }
}

fn official_item(spec: &CatalogSpec, install_count: i32) -> MarketplaceItem {
    let canonical = format!("catalog:{}", spec.slug);
    let safety_tier = official_safety_tier(spec);
    MarketplaceItem {
        id: canonical.clone(),
        canonical_ref: canonical,
        source: MarketplaceItemSource::Official,
        kind: spec.kind.as_str().to_string(),
        title: spec.name.to_string(),
        summary: spec.summary.to_string(),
        category: spec.category,
        tags: spec.tags.iter().map(|t| (*t).to_string()).collect(),
        featured: FEATURED_OFFICIAL_SLUGS.contains(&spec.slug),
        author: "Loka".to_string(),
        safety_tier,
        safety_label: safety_tier.label().to_string(),
        install_count,
        version: 1,
        slug: Some(spec.slug.to_string()),
        token: None,
        connector_provider: spec.connector_provider.map(str::to_string),
        auth_kind: Some(spec.auth_kind),
        required_keys: spec.required_keys.iter().map(|k| (*k).to_string()).collect(),
        created_at: None,
        updated_at: None,
    }
}

#[derive(Debug, FromRow)]
struct ApprovedCommunityRow {
    id: Uuid,
    token: String,
    kind: String,
    title: String,
    summary: String,
    version: i32,
    manifest: Value,
    needs: Value,
    install_count: i32,
    marketplace_category: Option<String>,
    marketplace_tags: Vec<String>,
    marketplace_featured: bool,
    author: Option<String>,
    marketplace_reviewed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct AdminSubmissionRow {
    id: Uuid,
    owner_user_id: Uuid,
    owner_name: Option<String>,
    org_id: Uuid,
    org_name: Option<String>,
    token: String,
    kind: String,
    title: String,
    summary: String,
    version: i32,
    manifest: Value,
    needs: Value,
    scan_report: Value,
    revoked_at: Option<DateTime<Utc>>,
    install_count: i32,
    marketplace_status: String,
    marketplace_category: Option<String>,
    marketplace_tags: Vec<String>,
    marketplace_featured: bool,
    author_display_name: Option<String>,
    marketplace_submitted_at: Option<DateTime<Utc>>,
    marketplace_reviewed_at: Option<DateTime<Utc>>,
    marketplace_review_note: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    registry_url: Option<String>,
}

fn community_row_to_item(row: &ApprovedCommunityRow) -> Option<(MarketplaceItem, PublicKitPreview)> {
    let manifest: KitManifest = serde_json::from_value(row.manifest.clone()).ok()?;
    let needs: Vec<KitNeed> =
        serde_json::from_value(row.needs.clone()).unwrap_or_else(|_| collect_needs(&manifest));
    let stdio_commands = inspect_stdio_commands(&manifest.mcp_servers);
    let schedule_actions = inspect_schedule_actions(&manifest.schedules);
    let safety_tier = community_safety_tier(&manifest, &needs);
    let category = row
        .marketplace_category
        .as_deref()
        .and_then(CatalogCategory::parse)
        .unwrap_or(CatalogCategory::Engineering);
    let author_opt = safe_author_display_name(row.author.as_deref());
    let author = author_opt.clone().unwrap_or_else(|| "Loka community".to_string());
    let canonical = format!("kit:{}", row.token);
    let required_keys: Vec<String> = needs
        .iter()
        .filter(|n| n.kind == "secret")
        .map(|n| n.name.clone())
        .collect();
    let item = MarketplaceItem {
        id: canonical.clone(),
        canonical_ref: canonical,
        source: MarketplaceItemSource::Community,
        kind: row.kind.clone(),
        title: row.title.clone(),
        summary: row.summary.clone(),
        category,
        tags: row.marketplace_tags.clone(),
        featured: row.marketplace_featured,
        author,
        safety_tier,
        safety_label: safety_tier.label().to_string(),
        install_count: row.install_count,
        version: row.version,
        slug: None,
        token: Some(row.token.clone()),
        connector_provider: None,
        auth_kind: None,
        required_keys,
        created_at: Some(row.marketplace_reviewed_at.unwrap_or(row.created_at)),
        updated_at: Some(row.updated_at),
    };
    let preview = PublicKitPreview {
        id: row.id,
        token: row.token.clone(),
        kind: row.kind.clone(),
        title: row.title.clone(),
        summary: row.summary.clone(),
        version: row.version,
        author: author_opt,
        manifest,
        needs,
        stdio_commands,
        schedule_actions,
        install_count: row.install_count,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
    Some((item, preview))
}

fn admin_row_to_submission(row: AdminSubmissionRow) -> Result<AdminMarketplaceSubmission> {
    let manifest: KitManifest = serde_json::from_value(row.manifest)?;
    let needs: Vec<KitNeed> =
        serde_json::from_value(row.needs).unwrap_or_else(|_| collect_needs(&manifest));
    let scan_report: ScanReport = serde_json::from_value(row.scan_report).unwrap_or_default();
    let stdio_commands = inspect_stdio_commands(&manifest.mcp_servers);
    let schedule_actions = inspect_schedule_actions(&manifest.schedules);
    let safety_tier = community_safety_tier(&manifest, &needs);
    let author_display_name = safe_author_display_name(row.author_display_name.as_deref())
        .or_else(|| safe_author_display_name(row.owner_name.as_deref()))
        .unwrap_or_else(|| "Loka community".to_string());
    let url = row.registry_url.unwrap_or_else(|| kits::share_url(&row.token));
    Ok(AdminMarketplaceSubmission {
        id: row.id,
        canonical_ref: format!("kit:{}", row.token),
        token: row.token,
        url,
        kind: row.kind,
        title: row.title,
        summary: row.summary,
        version: row.version,
        author_display_name,
        owner_user_id: row.owner_user_id,
        owner_name: row.owner_name,
        org_id: row.org_id,
        org_name: row.org_name,
        marketplace_status: row.marketplace_status,
        marketplace_category: row.marketplace_category,
        marketplace_tags: row.marketplace_tags,
        marketplace_featured: row.marketplace_featured,
        marketplace_submitted_at: row.marketplace_submitted_at,
        marketplace_reviewed_at: row.marketplace_reviewed_at,
        marketplace_review_note: row.marketplace_review_note,
        safety_tier,
        safety_label: safety_tier.label().to_string(),
        install_count: row.install_count,
        manifest,
        needs,
        scan_report,
        stdio_commands,
        schedule_actions,
        revoked_at: row.revoked_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}

fn score_marketplace_item(item: &MarketplaceItem, query: &str) -> u32 {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return 1;
    }
    let primary = item
        .slug
        .as_deref()
        .or(item.token.as_deref())
        .unwrap_or(&item.id);
    let tag_refs: Vec<&str> = item
        .tags
        .iter()
        .map(String::as_str)
        .chain(std::iter::once(item.author.as_str()))
        .collect();
    kit_catalog::score_fields(
        primary,
        &item.title,
        &item.summary,
        &tag_refs,
        item.category.as_str(),
        &item.kind,
        trimmed,
    )
}

impl WorldStore {
    async fn catalog_install_counts(&self) -> Result<HashMap<String, i32>> {
        let rows: Vec<(String, i32)> =
            sqlx::query_as("SELECT slug, install_count FROM world_catalog_stats")
                .fetch_all(self.pool())
                .await?;
        Ok(rows.into_iter().collect())
    }

    pub async fn list_marketplace(&self, query: &MarketplaceQuery) -> Result<Vec<MarketplaceItem>> {
        let source_filter = query.source.unwrap_or(MarketplaceSourceFilter::All);
        let kind_filter = query.kind.unwrap_or(MarketplaceKindFilter::All);
        let sort = query.sort.unwrap_or(MarketplaceSort::Featured);
        let q = query.q.as_deref().map(str::trim).unwrap_or("");

        let mut items = Vec::new();

        if matches!(source_filter, MarketplaceSourceFilter::All | MarketplaceSourceFilter::Official) {
            let counts = self.catalog_install_counts().await?;
            for spec in CATALOG {
                let item = official_item(spec, *counts.get(spec.slug).unwrap_or(&0));
                if !kind_filter.matches_kind(&item.kind) {
                    continue;
                }
                if query.category.is_some_and(|c| item.category != c) {
                    continue;
                }
                items.push(item);
            }
        }

        if matches!(source_filter, MarketplaceSourceFilter::All | MarketplaceSourceFilter::Community) {
            let rows = sqlx::query_as::<_, ApprovedCommunityRow>(
                "SELECT k.id, k.token, k.kind, k.title, k.summary, k.version,
                        k.manifest, k.needs, k.install_count,
                        k.marketplace_category, k.marketplace_tags, k.marketplace_featured,
                        COALESCE(NULLIF(btrim(k.author_display_name), ''), NULLIF(btrim(u.name), '')) AS author,
                        k.marketplace_reviewed_at, k.created_at, k.updated_at
                 FROM world_kits k
                 JOIN users u ON u.id = k.owner_user_id
                 WHERE k.marketplace_status = 'approved'
                   AND k.revoked_at IS NULL
                   AND (k.expires_at IS NULL OR k.expires_at > NOW())
                 ORDER BY k.marketplace_featured DESC, k.install_count DESC, k.marketplace_reviewed_at DESC NULLS LAST, k.updated_at DESC
                 LIMIT 200",
            )
            .fetch_all(self.pool())
            .await?;

            for row in rows {
                let Some((item, _)) = community_row_to_item(&row) else {
                    continue;
                };
                if !kind_filter.matches_kind(&item.kind) {
                    continue;
                }
                if query.category.is_some_and(|c| item.category != c) {
                    continue;
                }
                items.push(item);
            }
        }

        let mut scored: Vec<(u32, usize, MarketplaceItem)> = items
            .into_iter()
            .enumerate()
            .filter_map(|(idx, item)| {
                let score = score_marketplace_item(&item, q);
                (score > 0).then_some((score, idx, item))
            })
            .collect();

        scored.sort_by(|a, b| {
            let score_ord = if !q.is_empty() {
                b.0.cmp(&a.0)
            } else {
                std::cmp::Ordering::Equal
            };
            score_ord.then_with(|| match sort {
                MarketplaceSort::Featured => b
                    .2
                    .featured
                    .cmp(&a.2.featured)
                    .then_with(|| b.2.install_count.cmp(&a.2.install_count))
                    .then_with(|| {
                        let a_official = matches!(a.2.source, MarketplaceItemSource::Official);
                        let b_official = matches!(b.2.source, MarketplaceItemSource::Official);
                        b_official.cmp(&a_official)
                    })
                    .then_with(|| a.1.cmp(&b.1)),
                MarketplaceSort::Popular => b
                    .2
                    .install_count
                    .cmp(&a.2.install_count)
                    .then_with(|| b.2.featured.cmp(&a.2.featured))
                    .then_with(|| a.1.cmp(&b.1)),
                MarketplaceSort::Newest => b
                    .2
                    .created_at
                    .cmp(&a.2.created_at)
                    .then_with(|| b.2.featured.cmp(&a.2.featured))
                    .then_with(|| a.1.cmp(&b.1)),
            })
        });

        Ok(scored.into_iter().map(|(_, _, item)| item).collect())
    }

    pub async fn get_marketplace_item(&self, raw_id: &str) -> Result<Option<MarketplaceItemDetail>> {
        let trimmed = raw_id.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }

        if let Some(slug) = trimmed.strip_prefix("catalog:") {
            let Some(spec) = kit_catalog::find(slug) else {
                return Ok(None);
            };
            let counts = self.catalog_install_counts().await?;
            let item = official_item(spec, *counts.get(spec.slug).unwrap_or(&0));
            return Ok(Some(MarketplaceItemDetail {
                item,
                skill_markdown: spec.skill_markdown().map(str::to_string),
                install_spec: Some(spec.install_spec()),
                kit_preview: None,
            }));
        }

        let maybe_token = trimmed.strip_prefix("kit:").unwrap_or(trimmed);
        if kits::valid_token(maybe_token) {
            let row = sqlx::query_as::<_, ApprovedCommunityRow>(
                "SELECT k.id, k.token, k.kind, k.title, k.summary, k.version,
                        k.manifest, k.needs, k.install_count,
                        k.marketplace_category, k.marketplace_tags, k.marketplace_featured,
                        COALESCE(NULLIF(btrim(k.author_display_name), ''), NULLIF(btrim(u.name), '')) AS author,
                        k.marketplace_reviewed_at, k.created_at, k.updated_at
                 FROM world_kits k
                 JOIN users u ON u.id = k.owner_user_id
                 WHERE k.token = $1
                   AND k.marketplace_status = 'approved'
                   AND k.revoked_at IS NULL
                   AND (k.expires_at IS NULL OR k.expires_at > NOW())",
            )
            .bind(maybe_token)
            .fetch_optional(self.pool())
            .await?;
            if let Some(row) = row {
                if let Some((item, preview)) = community_row_to_item(&row) {
                    let skill_markdown = preview.manifest.skills.first().map(|s| s.body.clone());
                    return Ok(Some(MarketplaceItemDetail {
                        item,
                        skill_markdown,
                        install_spec: None,
                        kit_preview: Some(preview),
                    }));
                }
            }
            return Ok(None);
        }

        if let Some(spec) = kit_catalog::find(trimmed) {
            let counts = self.catalog_install_counts().await?;
            let item = official_item(spec, *counts.get(spec.slug).unwrap_or(&0));
            return Ok(Some(MarketplaceItemDetail {
                item,
                skill_markdown: spec.skill_markdown().map(str::to_string),
                install_spec: Some(spec.install_spec()),
                kit_preview: None,
            }));
        }

        Ok(None)
    }

    pub async fn submit_kit_to_marketplace(
        &self,
        owner: Uuid,
        org: Uuid,
        kit_id: Uuid,
        req: SubmitMarketplaceRequest,
    ) -> std::result::Result<PublishedKit, KitError> {
        let existing = sqlx::query_as::<_, KitRow>(&format!("{KIT_SELECT} WHERE id = $1 AND org_id = $2"))
            .bind(kit_id)
            .bind(org)
            .fetch_optional(self.pool())
            .await?
            .ok_or(KitError::NotFound)?;
        if existing.owner_user_id != owner {
            return Err(KitError::Forbidden("Only the kit owner can submit it to the Marketplace.".into()));
        }
        if existing.revoked_at.is_some() {
            return Err(KitError::Invalid("Revoked kits cannot be submitted to the Marketplace.".into()));
        }
        if existing.expires_at.is_some_and(|e| e <= Utc::now()) {
            return Err(KitError::Invalid("Expired kits cannot be submitted to the Marketplace.".into()));
        }
        let manifest: KitManifest = serde_json::from_value(existing.manifest.clone())
            .map_err(|_| KitError::Invalid("This kit snapshot is invalid.".into()))?;
        let report = scan_manifest(&existing.title, &existing.summary, &manifest, &[]);
        if report.blocked {
            return Err(KitError::SecretsDetected(report));
        }
        let tags = clean_tags(&req.tags);
        let author = match req.author_display_name.as_deref() {
            Some(raw) if !raw.trim().is_empty() => {
                safe_author_display_name(Some(raw)).ok_or_else(|| {
                    KitError::Invalid("Author display name cannot be an email address.".into())
                })?
            }
            _ => match safe_author_display_name(existing.author_display_name.as_deref()) {
                Some(name) => name,
                None => {
                    let user_name: Option<String> =
                        sqlx::query_scalar("SELECT NULLIF(btrim(name), '') FROM users WHERE id = $1")
                            .bind(owner)
                            .fetch_optional(self.pool())
                            .await?
                            .flatten();
                    safe_author_display_name(user_name.as_deref())
                        .unwrap_or_else(|| "Loka community".to_string())
                }
            },
        };
        let updated = sqlx::query_as::<_, KitRow>(&format!(
            "UPDATE world_kits
             SET marketplace_status = 'pending_review',
                 marketplace_category = $2,
                 marketplace_tags = $3,
                 marketplace_featured = FALSE,
                 author_display_name = $4,
                 marketplace_submitted_at = NOW(),
                 marketplace_review_note = NULL,
                 scan_report = $5,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING {KIT_COLUMNS}"
        ))
        .bind(kit_id)
        .bind(req.category.as_str())
        .bind(&tags)
        .bind(&author)
        .bind(serde_json::to_value(&report).map_err(|e| anyhow::anyhow!(e))?)
        .fetch_one(self.pool())
        .await?;
        Ok(updated.into_published())
    }

    pub async fn withdraw_kit_from_marketplace(
        &self,
        user: Uuid,
        org: Uuid,
        admin: bool,
        kit_id: Uuid,
    ) -> std::result::Result<PublishedKit, KitError> {
        let existing = sqlx::query_as::<_, KitRow>(&format!("{KIT_SELECT} WHERE id = $1 AND org_id = $2"))
            .bind(kit_id)
            .bind(org)
            .fetch_optional(self.pool())
            .await?
            .ok_or(KitError::NotFound)?;
        if !admin && existing.owner_user_id != user {
            return Err(KitError::Forbidden("You can only withdraw your own kits from the Marketplace.".into()));
        }
        let updated = sqlx::query_as::<_, KitRow>(&format!(
            "UPDATE world_kits
             SET marketplace_status = 'unlisted',
                 marketplace_featured = FALSE,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING {KIT_COLUMNS}"
        ))
        .bind(kit_id)
        .fetch_one(self.pool())
        .await?;
        Ok(updated.into_published())
    }

    pub async fn list_admin_marketplace_submissions(&self) -> Result<Vec<AdminMarketplaceSubmission>> {
        let rows = sqlx::query_as::<_, AdminSubmissionRow>(
            "SELECT k.id, k.owner_user_id, NULLIF(btrim(u.name), '') AS owner_name,
                    k.org_id, NULLIF(btrim(o.name), '') AS org_name,
                    k.token, k.kind, k.title, k.summary, k.version,
                    k.manifest, k.needs, k.scan_report, k.revoked_at, k.install_count,
                    k.marketplace_status, k.marketplace_category, k.marketplace_tags, k.marketplace_featured,
                    k.author_display_name, k.marketplace_submitted_at, k.marketplace_reviewed_at, k.marketplace_review_note,
                    k.created_at, k.updated_at, k.registry_url
             FROM world_kits k
             JOIN users u ON u.id = k.owner_user_id
             JOIN orgs o ON o.id = k.org_id
             WHERE k.marketplace_status <> 'unlisted' OR k.marketplace_reviewed_at IS NOT NULL
             ORDER BY
               CASE k.marketplace_status
                 WHEN 'pending_review' THEN 0
                 WHEN 'approved' THEN 1
                 WHEN 'rejected' THEN 2
                 ELSE 3
               END,
               k.marketplace_submitted_at DESC NULLS LAST,
               k.marketplace_reviewed_at DESC NULLS LAST,
               k.updated_at DESC
             LIMIT 200",
        )
        .fetch_all(self.pool())
        .await?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            if let Ok(sub) = admin_row_to_submission(row) {
                out.push(sub);
            }
        }
        Ok(out)
    }

    async fn get_admin_marketplace_submission(
        &self,
        kit_id: Uuid,
    ) -> Result<Option<AdminMarketplaceSubmission>> {
        let row = sqlx::query_as::<_, AdminSubmissionRow>(
            "SELECT k.id, k.owner_user_id, NULLIF(btrim(u.name), '') AS owner_name,
                    k.org_id, NULLIF(btrim(o.name), '') AS org_name,
                    k.token, k.kind, k.title, k.summary, k.version,
                    k.manifest, k.needs, k.scan_report, k.revoked_at, k.install_count,
                    k.marketplace_status, k.marketplace_category, k.marketplace_tags, k.marketplace_featured,
                    k.author_display_name, k.marketplace_submitted_at, k.marketplace_reviewed_at, k.marketplace_review_note,
                    k.created_at, k.updated_at, k.registry_url
             FROM world_kits k
             JOIN users u ON u.id = k.owner_user_id
             JOIN orgs o ON o.id = k.org_id
             WHERE k.id = $1",
        )
        .bind(kit_id)
        .fetch_optional(self.pool())
        .await?;
        match row {
            Some(row) => Ok(Some(admin_row_to_submission(row)?)),
            None => Ok(None),
        }
    }

    pub async fn decide_marketplace_submission(
        &self,
        reviewer_user_id: Uuid,
        kit_id: Uuid,
        req: MarketplaceDecisionRequest,
    ) -> std::result::Result<AdminMarketplaceSubmission, KitError> {
        let existing = sqlx::query_as::<_, KitRow>(&format!("{KIT_SELECT} WHERE id = $1"))
            .bind(kit_id)
            .fetch_optional(self.pool())
            .await?
            .ok_or(KitError::NotFound)?;

        let clean_note = req
            .note
            .as_deref()
            .map(|n| clean_text(n, MAX_REVIEW_NOTE_CHARS))
            .filter(|n| !n.is_empty());

        match req.decision {
            MarketplaceDecision::Approve => {
                if existing.revoked_at.is_some() {
                    return Err(KitError::Invalid("Cannot approve a revoked kit.".into()));
                }
                let manifest: KitManifest = serde_json::from_value(existing.manifest.clone())
                    .map_err(|_| KitError::Invalid("Kit manifest is invalid.".into()))?;
                let report = scan_manifest(&existing.title, &existing.summary, &manifest, &[]);
                if report.blocked {
                    return Err(KitError::SecretsDetected(report));
                }
                sqlx::query(
                    "UPDATE world_kits
                     SET marketplace_status = 'approved',
                         marketplace_reviewed_at = NOW(),
                         marketplace_reviewed_by = $2,
                         marketplace_review_note = $3,
                         scan_report = $4,
                         updated_at = NOW()
                     WHERE id = $1",
                )
                .bind(kit_id)
                .bind(reviewer_user_id)
                .bind(&clean_note)
                .bind(serde_json::to_value(&report).map_err(|e| anyhow::anyhow!(e))?)
                .execute(self.pool())
                .await?;
            }
            MarketplaceDecision::Reject => {
                sqlx::query(
                    "UPDATE world_kits
                     SET marketplace_status = 'rejected',
                         marketplace_featured = FALSE,
                         marketplace_reviewed_at = NOW(),
                         marketplace_reviewed_by = $2,
                         marketplace_review_note = $3,
                         updated_at = NOW()
                     WHERE id = $1",
                )
                .bind(kit_id)
                .bind(reviewer_user_id)
                .bind(&clean_note)
                .execute(self.pool())
                .await?;
            }
            MarketplaceDecision::Feature => {
                if existing.marketplace_status != "approved" || existing.revoked_at.is_some() {
                    return Err(KitError::Invalid("Only active approved kits can be featured.".into()));
                }
                sqlx::query(
                    "UPDATE world_kits
                     SET marketplace_featured = TRUE, updated_at = NOW()
                     WHERE id = $1",
                )
                .bind(kit_id)
                .execute(self.pool())
                .await?;
            }
            MarketplaceDecision::Unfeature => {
                sqlx::query(
                    "UPDATE world_kits
                     SET marketplace_featured = FALSE, updated_at = NOW()
                     WHERE id = $1",
                )
                .bind(kit_id)
                .execute(self.pool())
                .await?;
            }
            MarketplaceDecision::Unlist => {
                sqlx::query(
                    "UPDATE world_kits
                     SET marketplace_status = 'unlisted',
                         marketplace_featured = FALSE,
                         marketplace_reviewed_at = NOW(),
                         marketplace_reviewed_by = $2,
                         marketplace_review_note = $3,
                         updated_at = NOW()
                     WHERE id = $1",
                )
                .bind(kit_id)
                .bind(reviewer_user_id)
                .bind(&clean_note)
                .execute(self.pool())
                .await?;
            }
        }

        self.get_admin_marketplace_submission(kit_id)
            .await?
            .ok_or(KitError::NotFound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kits::{KitKind, KitSkill, PublishKitRequest};
    use crate::test_db;

    #[test]
    fn clean_tags_normalizes_dedupes_and_caps() {
        let tags = clean_tags(&[
            "  Code Review ".into(),
            "code-review".into(),
            "PR/Checks!!".into(),
            "".into(),
            "a".into(),
            "b".into(),
            "c".into(),
            "d".into(),
            "e".into(),
            "f".into(),
            "g".into(),
        ]);
        assert_eq!(tags.len(), MAX_MARKETPLACE_TAGS);
        assert_eq!(tags[0], "code-review");
        assert_eq!(tags[1], "pr-checks");
    }

    #[test]
    fn safe_author_rejects_emails() {
        assert_eq!(safe_author_display_name(Some("alice@example.com")), None);
        assert_eq!(safe_author_display_name(Some("  Alice Builder  ")), Some("Alice Builder".into()));
        assert_eq!(safe_author_display_name(Some("   ")), None);
    }

    #[tokio::test]
    async fn marketplace_lifecycle_and_standalone_skill_roundtrip() {
        let Some(db) = test_db::connect_isolated_db_with_max(4).await.unwrap() else {
            return;
        };
        let store = WorldStore::new(db.pool().clone());
        let owner = Uuid::new_v4();
        let installer = Uuid::new_v4();
        let reviewer = Uuid::new_v4();
        let org_a = Uuid::new_v4();
        let org_b = Uuid::new_v4();

        sqlx::query("INSERT INTO users (id, email, name) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)")
            .bind(owner)
            .bind(format!("owner-{owner}@example.com"))
            .bind("Priya Maker")
            .bind(installer)
            .bind(format!("installer-{installer}@example.com"))
            .bind("Installer")
            .bind(reviewer)
            .bind(format!("reviewer-{reviewer}@example.com"))
            .bind("Admin Reviewer")
            .execute(db.pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO orgs (id, name, slug) VALUES ($1, 'Org A', $2), ($3, 'Org B', $4)")
            .bind(org_a)
            .bind(format!("org-a-{}", &org_a.to_string()[..8]))
            .bind(org_b)
            .bind(format!("org-b-{}", &org_b.to_string()[..8]))
            .execute(db.pool())
            .await
            .unwrap();

        let skill = store
            .upsert_skill(
                "release-checklist",
                "Step-by-step release verification checklist.",
                "# Release Checklist\n\nVerify tests, migrations, and rollback plan before shipping.",
                None,
                "agent",
                Some(owner),
                Some(org_a),
            )
            .await
            .unwrap();

        let published = store
            .publish_kit(
                owner,
                org_a,
                PublishKitRequest {
                    kind: KitKind::Skill,
                    source_id: skill.id,
                    title: Some("Release Checklist".into()),
                    summary: Some("Verify tests, migrations, and rollback plan before shipping.".into()),
                    expires_in_days: None,
                },
            )
            .await
            .unwrap();

        assert_eq!(published.kind, "skill");
        assert_eq!(published.marketplace_status, "unlisted");
        assert_eq!(published.source_skill_id, Some(skill.id));

        let community_before = store
            .list_marketplace(&MarketplaceQuery {
                source: Some(MarketplaceSourceFilter::Community),
                ..Default::default()
            })
            .await
            .unwrap();
        assert!(community_before.iter().all(|i| i.token.as_deref() != Some(published.token.as_str())));
        assert!(store.get_marketplace_item(&format!("kit:{}", published.token)).await.unwrap().is_none());

        let submitted = store
            .submit_kit_to_marketplace(
                owner,
                org_a,
                published.id,
                SubmitMarketplaceRequest {
                    category: CatalogCategory::Engineering,
                    tags: vec!["release".into(), "checklist".into()],
                    author_display_name: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(submitted.marketplace_status, "pending_review");
        assert_eq!(submitted.marketplace_category.as_deref(), Some("engineering"));
        assert_eq!(submitted.author_display_name.as_deref(), Some("Priya Maker"));

        let community_pending = store
            .list_marketplace(&MarketplaceQuery {
                source: Some(MarketplaceSourceFilter::Community),
                ..Default::default()
            })
            .await
            .unwrap();
        assert!(community_pending.iter().all(|i| i.token.as_deref() != Some(published.token.as_str())));

        let queue = store.list_admin_marketplace_submissions().await.unwrap();
        assert!(queue.iter().any(|s| s.id == published.id && s.marketplace_status == "pending_review"));

        let approved = store
            .decide_marketplace_submission(
                reviewer,
                published.id,
                MarketplaceDecisionRequest {
                    decision: MarketplaceDecision::Approve,
                    note: Some("Clean and useful skill".into()),
                },
            )
            .await
            .unwrap();
        assert_eq!(approved.marketplace_status, "approved");

        let community_approved = store
            .list_marketplace(&MarketplaceQuery {
                q: Some("release checklist".into()),
                kind: Some(MarketplaceKindFilter::Skill),
                category: Some(CatalogCategory::Engineering),
                source: Some(MarketplaceSourceFilter::Community),
                sort: Some(MarketplaceSort::Featured),
            })
            .await
            .unwrap();
        assert_eq!(community_approved.len(), 1);
        assert_eq!(community_approved[0].canonical_ref, format!("kit:{}", published.token));
        assert_eq!(community_approved[0].safety_tier, MarketplaceSafetyTier::PromptOnly);
        assert_eq!(community_approved[0].author, "Priya Maker");

        let detail = store
            .get_marketplace_item(&format!("kit:{}", published.token))
            .await
            .unwrap()
            .expect("approved kit detail must load");
        assert_eq!(detail.item.title, "Release Checklist");
        assert!(detail.skill_markdown.as_deref().unwrap_or("").contains("Verify tests"));

        let installed = store
            .install_kit(installer, org_b, &published.token, kits::InstallKitOptions::default())
            .await
            .unwrap();
        assert!(installed.created_agent_ids.is_empty());
        let org_b_skills = store.visible_skills(Some(installer), true, Some(org_b)).await.unwrap();
        assert!(org_b_skills.iter().any(|s| s.name == "release-checklist"));

        store.revoke_kit(owner, org_a, false, published.id).await.unwrap();
        let community_after_revoke = store
            .list_marketplace(&MarketplaceQuery {
                source: Some(MarketplaceSourceFilter::Community),
                ..Default::default()
            })
            .await
            .unwrap();
        assert!(community_after_revoke.iter().all(|i| i.token.as_deref() != Some(published.token.as_str())));
        assert!(store.get_marketplace_item(&format!("kit:{}", published.token)).await.unwrap().is_none());

        let leaky_manifest = KitManifest {
            format: kits::KIT_FORMAT.into(),
            version: kits::KIT_VERSION,
            kind: KitKind::Skill,
            agents: Vec::new(),
            skills: vec![KitSkill {
                id: Uuid::new_v4(),
                name: "leaky".into(),
                description: "Contains a literal secret".into(),
                body: "Use token sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".into(),
                source_url: None,
            }],
            mcp_servers: Vec::new(),
            rules: Vec::new(),
            schedules: Vec::new(),
            watches: Vec::new(),
            team: None,
        };
        let leaky_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO world_kits (id, owner_user_id, org_id, token, kind, title, summary, version, manifest, needs, scan_report)
             VALUES ($1, $2, $3, $4, 'skill', 'Leaky', 'Has secret', 1, $5, '[]'::jsonb, '{}'::jsonb)",
        )
        .bind(leaky_id)
        .bind(owner)
        .bind(org_a)
        .bind(kits::new_token())
        .bind(serde_json::to_value(&leaky_manifest).unwrap())
        .execute(db.pool())
        .await
        .unwrap();

        let err = store
            .submit_kit_to_marketplace(
                owner,
                org_a,
                leaky_id,
                SubmitMarketplaceRequest {
                    category: CatalogCategory::Engineering,
                    tags: vec![],
                    author_display_name: None,
                },
            )
            .await
            .unwrap_err();
        assert!(matches!(err, KitError::SecretsDetected(_)));
    }
}
