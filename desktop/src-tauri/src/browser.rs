use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, OnceLock};
use std::time::{Duration, Instant};
use serde::Serialize;
use tauri::webview::{Cookie, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::WebviewWindow;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Position, Rect, Size, Url, Webview, WebviewUrl};

pub const LABEL: &str = "loka-browser";
pub const EVENT: &str = "loka:browser";
const HIDDEN_AT: f64 = -20_000.0;
const PROFILE_MAX: usize = 40;
const WARM_PROFILES: usize = 2;
const MAX_HIDDEN_VIEWS: usize = 6;
const HIDDEN_IDLE_TTL: Duration = Duration::from_secs(10 * 60);
const HIDDEN_SWEEP_EVERY: Duration = Duration::from_secs(60);
pub const PANES: u8 = 16;
const COMMAND_SCHEME: &str = "loka-command";
const KEYS_SCRIPT: &str = "document.addEventListener('keydown', function (event) { if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && String(event.key).toLowerCase() === 'k') { event.preventDefault(); event.stopPropagation(); window.location.href = 'loka-command://palette'; } }, true);";

pub fn command_of(url: &Url) -> Option<&'static str> {
    (url.scheme() == COMMAND_SCHEME).then(|| match url.host_str() {
        Some("palette") => "palette",
        _ => "",
    })
}

const EXPORT_LABEL: &str = "loka-browser-export";
const GRANTS_FILE: &str = "grants.json";
const GRANT_EXT: &str = "grant";
const BROWSER_DIR: &str = "browser";
const RESYNC_AFTER: std::time::Duration = std::time::Duration::from_secs(3);

static RUNNER_ROOT: OnceLock<std::sync::Mutex<Option<PathBuf>>> = OnceLock::new();

struct ResyncQueue<H> {
    next_epoch: u64,
    pending: BTreeMap<String, (u64, H)>,
}

impl<H> Default for ResyncQueue<H> {
    fn default() -> Self {
        Self { next_epoch: 0, pending: BTreeMap::new() }
    }
}

impl<H> ResyncQueue<H> {
    fn next_epoch(&mut self) -> u64 {
        self.next_epoch = self.next_epoch.wrapping_add(1).max(1);
        self.next_epoch
    }

    fn schedule(&mut self, profile: &str, epoch: u64, handle: H) -> Option<H> {
        self.pending.insert(profile.to_string(), (epoch, handle)).map(|(_, h)| h)
    }

    fn take_if_current(&mut self, profile: &str, epoch: u64) -> bool {
        if self.pending.get(profile).is_some_and(|(current, _)| *current == epoch) {
            self.pending.remove(profile);
            true
        } else {
            false
        }
    }

    fn cancel(&mut self, profile: &str) -> Option<H> {
        self.pending.remove(profile).map(|(_, h)| h)
    }
}

static PENDING_RESYNC: LazyLock<std::sync::Mutex<ResyncQueue<tauri::async_runtime::JoinHandle<()>>>> =
    LazyLock::new(Default::default);

fn cancel_resync(profile: &str) {
    let previous = PENDING_RESYNC.lock().ok().and_then(|mut queue| queue.cancel(profile));
    if let Some(handle) = previous {
        handle.abort();
    }
}

pub type Grants = BTreeMap<String, String>;

#[derive(Serialize, PartialEq, Debug)]
pub struct GrantCookie {
    name: String,
    value: String,
    domain: String,
    path: String,
    expires: f64,
    #[serde(rename = "httpOnly")]
    http_only: bool,
    secure: bool,
    #[serde(rename = "sameSite", skip_serializing_if = "Option::is_none")]
    same_site: Option<&'static str>,
}

pub fn grant_cookie(cookie: &Cookie<'_>) -> Option<GrantCookie> {
    let domain = cookie.domain()?.to_string();
    let expires = cookie.expires_datetime().map(|at| at.unix_timestamp() as f64).unwrap_or(-1.0);
    let same_site = cookie.same_site().map(|site| match site {
        tauri::webview::cookie::SameSite::Strict => "Strict",
        tauri::webview::cookie::SameSite::Lax => "Lax",
        tauri::webview::cookie::SameSite::None => "None",
    });
    Some(GrantCookie {
        name: cookie.name().to_string(),
        value: cookie.value().to_string(),
        domain,
        path: cookie.path().unwrap_or("/").to_string(),
        expires,
        http_only: cookie.http_only().unwrap_or(false),
        secure: cookie.secure().unwrap_or(false),
        same_site,
    })
}

fn grants_dir(root: &Path) -> PathBuf {
    root.join(BROWSER_DIR)
}

pub fn grant_file(root: &Path, agent: &uuid::Uuid) -> PathBuf {
    grants_dir(root).join(format!("{agent}.{GRANT_EXT}"))
}

fn read_grants(root: &Path) -> Grants {
    std::fs::read_to_string(grants_dir(root).join(GRANTS_FILE)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt as _;
    let dir = path.parent().ok_or("No folder for the grant.")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let temporary = dir.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&temporary, path).map_err(|e| e.to_string())
}

fn remember_root(root: &Path) {
    if let Ok(mut slot) = RUNNER_ROOT.get_or_init(Default::default).lock() {
        *slot = Some(root.to_path_buf());
    }
}

fn known_root() -> Option<PathBuf> {
    RUNNER_ROOT.get().and_then(|slot| slot.lock().ok().and_then(|root| root.clone()))
}

async fn profile_cookies(app: &AppHandle, profile: &str) -> Result<Vec<GrantCookie>, String> {
    let cookies = match (0..PANES).find_map(|pane| app.get_webview(&view_label(pane, profile))) {
        Some(view) => view.cookies().map_err(|e| e.to_string())?,
        None => {
            let window = app.get_window("main").ok_or("The Loka window is not open.")?;
            if let Some(stale) = app.get_webview(EXPORT_LABEL) {
                let _ = stale.close();
            }
            let blank: Url = "about:blank".parse().map_err(|_| "Bad blank page.".to_string())?;
            let mut builder = WebviewBuilder::new(EXPORT_LABEL, WebviewUrl::External(blank));
            if separate_profiles() {
                builder = builder.profile_identifier(store_id(profile));
            }
            let view = window
                .add_child(builder, LogicalPosition::new(HIDDEN_AT, HIDDEN_AT), LogicalSize::new(1.0, 1.0))
                .map_err(|e| e.to_string())?;
            let found = view.cookies().map_err(|e| e.to_string());
            let _ = view.close();
            found?
        }
    };
    Ok(cookies.iter().filter_map(grant_cookie).collect())
}

async fn write_grants_for(app: &AppHandle, root: &Path, grants: &Grants, only_profile: Option<&str>) -> Result<(), String> {
    let mut exported: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (agent, profile) in grants {
        if only_profile.is_some_and(|only| only != profile) {
            continue;
        }
        let Ok(agent) = agent.parse::<uuid::Uuid>() else { continue };
        if !exported.contains_key(profile) {
            let cookies = profile_cookies(app, profile).await?;
            exported.insert(profile.clone(), serde_json::to_vec(&cookies).map_err(|e| e.to_string())?);
        }
        write_private(&grant_file(root, &agent), &exported[profile])?;
    }
    Ok(())
}

pub fn resync_soon(app: &AppHandle, profile: &str) {
    let Some(root) = known_root() else { return };
    if !read_grants(&root).values().any(|p| p == profile) {
        cancel_resync(profile);
        return;
    }
    let app = app.clone();
    let profile_key = profile.to_string();
    let Ok(mut queue) = PENDING_RESYNC.lock() else { return };
    let epoch = queue.next_epoch();
    let task_profile = profile_key.clone();
    let handle = tauri::async_runtime::spawn(async move {
        tokio::time::sleep(RESYNC_AFTER).await;
        let current = PENDING_RESYNC
            .lock()
            .ok()
            .is_some_and(|mut q| q.take_if_current(&task_profile, epoch));
        if !current {
            return;
        }
        let Some(latest_root) = known_root() else { return };
        let grants = read_grants(&latest_root);
        if !grants.values().any(|p| p == &task_profile) {
            return;
        }
        let _ = write_grants_for(&app, &latest_root, &grants, Some(&task_profile)).await;
    });
    let previous = queue.schedule(&profile_key, epoch, handle);
    drop(queue);
    if let Some(prev) = previous {
        prev.abort();
    }
}

#[tauri::command]
pub async fn browser_grants(window: WebviewWindow) -> Result<Grants, String> {
    let root = crate::folders::guarded_root(&window).await?;
    remember_root(&root);
    Ok(read_grants(&root))
}

#[tauri::command]
pub async fn browser_grant(app: AppHandle, window: WebviewWindow, agent_id: String, profile: Option<String>) -> Result<Grants, String> {
    let root = crate::folders::guarded_root(&window).await?;
    remember_root(&root);
    let agent = agent_id.parse::<uuid::Uuid>().map_err(|_| "Unknown agent.".to_string())?;
    let mut grants = read_grants(&root);
    match profile {
        Some(profile) => {
            let profile = clean_profile(&profile)?;
            grants.insert(agent.to_string(), profile.clone());
            write_private(&grants_dir(&root).join(GRANTS_FILE), &serde_json::to_vec_pretty(&grants).map_err(|e| e.to_string())?)?;
            let only: Grants = std::iter::once((agent.to_string(), profile)).collect();
            write_grants_for(&app, &root, &only, None).await?;
        }
        None => {
            let removed = grants.remove(&agent.to_string());
            write_private(&grants_dir(&root).join(GRANTS_FILE), &serde_json::to_vec_pretty(&grants).map_err(|e| e.to_string())?)?;
            let _ = std::fs::remove_file(grant_file(&root, &agent));
            if let Some(old_profile) = removed {
                if !grants.values().any(|p| p == &old_profile) {
                    cancel_resync(&old_profile);
                }
            }
        }
    }
    Ok(grants)
}

#[derive(Clone, Serialize)]
struct PageState {
    url: String,
    loading: bool,
    profile: String,
    pane: u8,
}

pub fn store_id(profile: &str) -> [u8; 16] {
    let mut hash: u128 = 0x6c62272e07bb014262b821756295c58d;
    for byte in format!("loka-browser:{profile}").bytes() {
        hash ^= u128::from(byte);
        hash = hash.wrapping_mul(0x0000000001000000000000000000013B);
    }
    hash.to_be_bytes()
}

pub fn clean_profile(profile: &str) -> Result<String, String> {
    let name = profile.trim();
    if name.is_empty() || name.chars().count() > PROFILE_MAX || name.chars().any(char::is_control) {
        return Err("Pick a profile name of 1 to 40 characters.".into());
    }
    Ok(name.to_string())
}

pub fn browsable(raw: &str) -> Result<Url, String> {
    let text = raw.trim();
    let with_scheme = if text.contains("://") { text.to_string() } else { format!("https://{text}") };
    let url = Url::parse(&with_scheme).map_err(|_| "That is not a web address.".to_string())?;
    match url.scheme() {
        "http" | "https" if url.host_str().is_some() => Ok(url),
        _ => Err("Only http and https pages open here.".into()),
    }
}

fn separate_profiles() -> bool {
    static MAJOR: OnceLock<u32> = OnceLock::new();
    *MAJOR.get_or_init(|| {
        std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .and_then(|v| v.trim().split('.').next().and_then(|m| m.parse().ok()))
            .unwrap_or(0)
    }) >= 14
}

#[derive(Default)]
struct BrowserState {
    active: Option<String>,
    recent: Vec<String>,
    visible: bool,
    last_urls: BTreeMap<String, String>,
}

impl BrowserState {
    fn activate(&mut self, profile: &str) -> (Option<String>, Option<String>) {
        let previous = self.active.replace(profile.to_string());
        self.visible = true;
        self.recent.retain(|name| name != profile);
        self.recent.push(profile.to_string());
        let evicted = (self.recent.len() > WARM_PROFILES).then(|| self.recent.remove(0));
        (previous, evicted)
    }

    fn fail(&mut self, profile: &str, forget: bool) {
        if forget {
            self.recent.retain(|name| name != profile);
        }
        if self.active.as_deref() == Some(profile) {
            if forget {
                self.active = None;
            }
            self.visible = false;
        }
    }

    fn reveal(&mut self) {
        if self.active.is_some() {
            self.visible = true;
        }
    }
}

#[derive(Clone, Debug)]
struct ViewEntry {
    visible: bool,
    hidden_since: Option<Instant>,
    last_touched: u64,
}

#[derive(Default)]
struct BrowserPool {
    panes: BTreeMap<u8, BrowserState>,
    views: BTreeMap<(u8, String), ViewEntry>,
    clock_seq: u64,
}

impl BrowserPool {
    fn next_seq(&mut self) -> u64 {
        self.clock_seq += 1;
        self.clock_seq
    }

    fn activate(&mut self, pane: u8, profile: &str, now: Instant) -> (Option<String>, Vec<(u8, String)>) {
        let seq = self.next_seq();
        let (previous, pane_evicted) = self.panes.entry(pane).or_default().activate(profile);
        let mut evicted = Vec::new();
        if let Some(prev) = previous.as_ref().filter(|name| name.as_str() != profile) {
            if let Some(entry) = self.views.get_mut(&(pane, prev.clone())) {
                entry.visible = false;
                entry.hidden_since.get_or_insert(now);
                entry.last_touched = seq;
            }
        }
        if let Some(old) = pane_evicted {
            self.views.remove(&(pane, old.clone()));
            evicted.push((pane, old));
        }
        let active_seq = self.next_seq();
        self.views.insert(
            (pane, profile.to_string()),
            ViewEntry { visible: true, hidden_since: None, last_touched: active_seq },
        );
        evicted.extend(self.evict_hidden(now));
        (previous, evicted)
    }

    fn fail(&mut self, pane: u8, profile: &str, forget: bool, now: Instant) {
        if let Some(state) = self.panes.get_mut(&pane) {
            state.fail(profile, forget);
        }
        let key = (pane, profile.to_string());
        if forget {
            self.views.remove(&key);
        } else if let Some(entry) = self.views.get_mut(&key) {
            entry.visible = false;
            entry.hidden_since.get_or_insert(now);
        }
    }

    fn reveal(&mut self, pane: u8) {
        let seq = self.next_seq();
        let active = self.panes.get_mut(&pane).and_then(|state| {
            state.reveal();
            state.active.clone()
        });
        if let Some(profile) = active {
            if let Some(entry) = self.views.get_mut(&(pane, profile)) {
                entry.visible = true;
                entry.hidden_since = None;
                entry.last_touched = seq;
            }
        }
    }

    fn hide(&mut self, panes: &[u8], now: Instant) -> Vec<(u8, String)> {
        for &pane in panes {
            let active = self.panes.get_mut(&pane).and_then(|state| {
                state.visible = false;
                state.active.clone()
            });
            if let Some(profile) = active {
                let seq = self.next_seq();
                if let Some(entry) = self.views.get_mut(&(pane, profile)) {
                    entry.visible = false;
                    entry.hidden_since.get_or_insert(now);
                    entry.last_touched = seq;
                }
            }
        }
        self.evict_hidden(now)
    }

    fn evict_hidden(&mut self, now: Instant) -> Vec<(u8, String)> {
        let mut evicted: Vec<(u8, String)> = self
            .views
            .iter()
            .filter(|(_, entry)| !entry.visible && entry.hidden_since.is_some_and(|at| now.saturating_duration_since(at) >= HIDDEN_IDLE_TTL))
            .map(|(key, _)| key.clone())
            .collect();
        for key in &evicted {
            self.drop_view(key);
        }
        let mut hidden: Vec<(u64, u8, String)> = self
            .views
            .iter()
            .filter(|(_, entry)| !entry.visible)
            .map(|((pane, profile), entry)| (entry.last_touched, *pane, profile.clone()))
            .collect();
        if hidden.len() > MAX_HIDDEN_VIEWS {
            hidden.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));
            let excess = hidden.len() - MAX_HIDDEN_VIEWS;
            for (_, pane, profile) in hidden.into_iter().take(excess) {
                let key = (pane, profile);
                self.drop_view(&key);
                evicted.push(key);
            }
        }
        evicted
    }

    fn drop_view(&mut self, key: &(u8, String)) {
        self.views.remove(key);
        if let Some(state) = self.panes.get_mut(&key.0) {
            state.recent.retain(|name| name != &key.1);
        }
    }

    fn close_panes(&mut self, panes: &[u8]) -> Vec<(u8, String)> {
        let mut closed = Vec::new();
        for &pane in panes {
            let profiles = self
                .panes
                .get_mut(&pane)
                .map(|state| {
                    state.active = None;
                    state.visible = false;
                    state.last_urls.clear();
                    std::mem::take(&mut state.recent)
                })
                .unwrap_or_default();
            for profile in profiles {
                self.views.remove(&(pane, profile.clone()));
                closed.push((pane, profile));
            }
            self.views.retain(|(p, _), _| *p != pane);
        }
        closed
    }

    fn record_url(&mut self, pane: u8, profile: &str, url: &str) {
        self.panes.entry(pane).or_default().last_urls.insert(profile.to_string(), url.to_string());
    }

    fn preserved_url(&self, pane: u8, profile: &str) -> Option<String> {
        self.panes.get(&pane)?.last_urls.get(profile).cloned()
    }

    fn has_hidden_views(&self) -> bool {
        self.views.values().any(|entry| !entry.visible)
    }
}

static BROWSERS: LazyLock<std::sync::Mutex<BrowserPool>> = LazyLock::new(Default::default);
static HIDDEN_SWEEPER_RUNNING: AtomicBool = AtomicBool::new(false);

pub fn pane_of(pane: Option<u8>) -> Result<u8, String> {
    let pane = pane.unwrap_or(0);
    if pane < PANES { Ok(pane) } else { Err("Loka keeps at most sixteen browser pages open. Close one to open another.".into()) }
}

fn with_pool<T>(f: impl FnOnce(&mut BrowserPool) -> T) -> Option<T> {
    let mut pool = BROWSERS.lock().ok()?;
    Some(f(&mut pool))
}

fn profile_label(profile: &str) -> String {
    format!("{LABEL}-{:032x}", u128::from_be_bytes(store_id(profile)))
}

pub fn view_label(pane: u8, profile: &str) -> String {
    match pane {
        0 => profile_label(profile),
        _ => format!("{LABEL}-{pane}-{:032x}", u128::from_be_bytes(store_id(profile))),
    }
}

fn activate_profile(pane: u8, profile: &str) -> (Option<String>, Vec<(u8, String)>) {
    with_pool(|pool| pool.activate(pane, profile, Instant::now())).unwrap_or((None, Vec::new()))
}

fn fail_activation(pane: u8, profile: &str, forget: bool) {
    with_pool(|pool| pool.fail(pane, profile, forget, Instant::now()));
}

fn record_url(pane: u8, profile: &str, url: &Url) {
    with_pool(|pool| pool.record_url(pane, profile, url.as_str()));
}

fn preserved_url(pane: u8, profile: &str) -> Option<String> {
    with_pool(|pool| pool.preserved_url(pane, profile)).flatten()
}

fn close_views(app: &AppHandle, views: &[(u8, String)]) {
    for (pane, profile) in views {
        if let Some(view) = app.get_webview(&view_label(*pane, profile)) {
            let _ = view.close();
        }
    }
}

fn ensure_hidden_sweeper(app: &AppHandle) {
    if !with_pool(|pool| pool.has_hidden_views()).unwrap_or(false) {
        return;
    }
    if HIDDEN_SWEEPER_RUNNING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(HIDDEN_SWEEP_EVERY).await;
            let (evicted, keep_running) = with_pool(|pool| {
                let evicted = pool.evict_hidden(Instant::now());
                (evicted, pool.has_hidden_views())
            })
            .unwrap_or_default();
            close_views(&app, &evicted);
            if !keep_running {
                HIDDEN_SWEEPER_RUNNING.store(false, Ordering::Release);
                if with_pool(|pool| pool.has_hidden_views()).unwrap_or(false)
                    && HIDDEN_SWEEPER_RUNNING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok()
                {
                    continue;
                }
                break;
            }
        }
    });
}

fn open_profile(pane: u8) -> Option<String> {
    BROWSERS.lock().ok().and_then(|pool| pool.panes.get(&pane).and_then(|state| state.active.clone()))
}

fn current(app: &AppHandle, pane: u8) -> Option<Webview> {
    open_profile(pane).and_then(|profile| app.get_webview(&view_label(pane, &profile)))
}

fn visible_profile(pane: u8) -> Option<String> {
    BROWSERS.lock().ok().and_then(|pool| pool.panes.get(&pane).and_then(|state| if state.visible { state.active.clone() } else { None }))
}
fn announce(app: &AppHandle, url: &Url, loading: bool, profile: &str, pane: u8) {
    let Some(main) = app.get_webview("main") else { return };
    let Ok(detail) = serde_json::to_string(&PageState { url: url.to_string(), loading, profile: profile.to_string(), pane }) else { return };
    let _ = main.eval(format!("window.dispatchEvent(new CustomEvent('{EVENT}', {{ detail: {detail} }}))"));
}

fn title_inset(app: &AppHandle, viewport: f64) -> f64 {
    let Some(main) = app.get_webview("main") else { return 0.0 };
    let scale = main.window().scale_factor().unwrap_or(1.0);
    let Ok(size) = main.size() else { return 0.0 };
    let full = f64::from(size.height) / scale;
    if viewport > 0.0 && full > viewport { full - viewport } else { 0.0 }
}

fn place(view: &Webview, x: f64, y: f64, width: f64, height: f64, viewport: f64) -> Result<(), String> {
    let y = y + title_inset(view.app_handle(), viewport);
    view
        .set_bounds(Rect { position: Position::Logical(LogicalPosition::new(x, y)), size: Size::Logical(LogicalSize::new(width.max(1.0), height.max(1.0))) })
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn browser_open(
    app: AppHandle,
    profile: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    viewport: f64,
    resume: Option<bool>,
    pane: Option<u8>,
) -> Result<(), String> {
    let pane = pane_of(pane)?;
    let profile = clean_profile(&profile)?;
    let resuming = resume.unwrap_or(false);
    let mut target = browsable(&url)?;
    if resuming {
        if let Some(saved) = preserved_url(pane, &profile).and_then(|raw| browsable(&raw).ok()) {
            target = saved;
        }
    } else {
        record_url(pane, &profile, &target);
    }
    let window = app.get_window("main").ok_or("The Loka window is not open.")?;
    let label = view_label(pane, &profile);
    let (previous, evicted) = activate_profile(pane, &profile);
    if let Some(previous) = previous.filter(|name| name != &profile) {
        if let Some(view) = app.get_webview(&view_label(pane, &previous)) {
            let _ = view.hide();
        }
    }
    close_views(&app, &evicted);
    ensure_hidden_sweeper(&app);
    if let Some(view) = app.get_webview(&label) {
        let result = (|| {
            if !resuming {
                view.navigate(target).map_err(|e| e.to_string())?;
            }
            place(&view, x, y, width, height, viewport)?;
            view.show().map_err(|e| e.to_string())?;
            if resuming {
                if let Ok(url) = view.url() {
                    record_url(pane, &profile, &url);
                    announce(&app, &url, false, &profile, pane);
                }
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = view.hide();
            fail_activation(pane, &profile, false);
            ensure_hidden_sweeper(&app);
        }
        return result;
    }
    record_url(pane, &profile, &target);
    let loaded = profile.clone();
    let command_profile = profile.clone();
    let new_window_profile = profile.clone();
    let commands = app.clone();
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(target))
        .initialization_script(KEYS_SCRIPT)
        .on_navigation(move |url| match command_of(url) {
            Some("palette") => {
                let main = (visible_profile(pane).as_deref() == Some(command_profile.as_str())).then(|| commands.get_webview("main")).flatten();
                if let Some(main) = main {
                    let _ = main.set_focus();
                    let _ = main.eval("window.dispatchEvent(new CustomEvent('world:desktop-command',{detail:'palette'}))");
                }
                false
            }
            Some(_) => false,
            None => true,
        })
        .on_page_load(move |view, payload| {
            let loading = matches!(payload.event(), PageLoadEvent::Started);
            if matches!(payload.url().scheme(), "http" | "https") {
                record_url(pane, &loaded, payload.url());
            }
            if visible_profile(pane).as_deref() == Some(loaded.as_str()) {
                announce(view.app_handle(), payload.url(), loading, &loaded, pane);
            }
            if !loading {
                resync_soon(view.app_handle(), &loaded);
            }
        })
        .on_new_window(move |url, _| {
            if visible_profile(pane).as_deref() == Some(new_window_profile.as_str()) && matches!(url.scheme(), "http" | "https") {
                let _ = open::that(url.as_str());
            }
            NewWindowResponse::Deny
        });
    if separate_profiles() {
        builder = builder.profile_identifier(store_id(&profile));
    }
    let inset = title_inset(&app, viewport);
    if let Err(error) = window
        .add_child(builder, LogicalPosition::new(x, y + inset), LogicalSize::new(width.max(1.0), height.max(1.0)))
    {
        fail_activation(pane, &profile, true);
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn browser_place(app: AppHandle, x: f64, y: f64, width: f64, height: f64, viewport: f64, reveal: Option<bool>, pane: Option<u8>) -> Result<(), String> {
    let pane = pane_of(pane)?;
    match current(&app, pane) {
        Some(view) => {
            place(&view, x, y, width, height, viewport)?;
            if reveal.unwrap_or(true) && visible_profile(pane).is_none() {
                view.show().map_err(|e| e.to_string())?;
                with_pool(|pool| pool.reveal(pane));
            }
            Ok(())
        }
        None => Ok(()),
    }
}

fn chosen_panes(pane: Option<u8>) -> Result<Vec<u8>, String> {
    match pane {
        Some(pane) => Ok(vec![pane_of(Some(pane))?]),
        None => Ok((0..PANES).collect()),
    }
}

#[tauri::command]
pub fn browser_hide(app: AppHandle, pane: Option<u8>) -> Result<(), String> {
    let panes = chosen_panes(pane)?;
    let mut hid = false;
    for &pane in &panes {
        if let Some(view) = current(&app, pane) {
            view.hide().map_err(|e| e.to_string())?;
            hid = true;
        }
    }
    let evicted = with_pool(|pool| pool.hide(&panes, Instant::now())).unwrap_or_default();
    close_views(&app, &evicted);
    ensure_hidden_sweeper(&app);
    if hid {
        if let Some(main) = app.get_webview("main") {
            let _ = main.set_focus();
        }
    }
    Ok(())
}

fn ready_view(app: &AppHandle, pane: Option<u8>, profile: Option<String>) -> Result<Webview, String> {
    let pane = pane_of(pane)?;
    if profile.is_some_and(|profile| open_profile(pane).as_deref() != Some(profile.as_str())) {
        return Err("The browser is switching profiles.".into());
    }
    current(app, pane).ok_or_else(|| "The browser is not open.".into())
}

#[tauri::command]
pub fn browser_go(app: AppHandle, url: String, profile: Option<String>, pane: Option<u8>) -> Result<(), String> {
    let target = browsable(&url)?;
    let slot = pane_of(pane)?;
    let view = ready_view(&app, Some(slot), profile)?;
    if let Some(active) = open_profile(slot) {
        record_url(slot, &active, &target);
    }
    view.navigate(target).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn browser_step(app: AppHandle, step: String, profile: Option<String>, pane: Option<u8>) -> Result<(), String> {
    let script = match step.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        "stop" => "window.stop()",
        _ => return Err("Unknown browser step.".into()),
    };
    ready_view(&app, pane, profile)?.eval(script).map_err(|e| e.to_string())
}

const PAGE_TEXT: usize = 12_000;
const PAGE_READ_WAIT: std::time::Duration = std::time::Duration::from_secs(3);
const PAGE_SCRIPT: &str = "(() => { const cap = (v, n) => String(v || '').replace(/\\s+\\n/g, '\\n').slice(0, n); let picked = ''; try { picked = String(window.getSelection ? window.getSelection() : ''); } catch (e) {} return JSON.stringify({ title: cap(document.title, 300), selection: cap(picked, 4000), text: cap(document.body ? document.body.innerText : '', 12000) }); })()";

#[derive(Serialize, Debug, PartialEq)]
pub struct PageRead {
    url: String,
    title: String,
    selection: String,
    text: String,
}

pub fn page_read(url: &str, raw: &str) -> PageRead {
    let decoded: serde_json::Value = serde_json::from_str(raw).unwrap_or(serde_json::Value::Null);
    let inner = match decoded {
        serde_json::Value::String(text) => serde_json::from_str(&text).unwrap_or(serde_json::Value::Null),
        other => other,
    };
    let field = |key: &str, max: usize| inner.get(key).and_then(serde_json::Value::as_str).unwrap_or("").trim().chars().take(max).collect::<String>();
    PageRead { url: url.to_string(), title: field("title", 300), selection: field("selection", 4000), text: field("text", PAGE_TEXT) }
}

#[tauri::command]
pub async fn browser_page(app: AppHandle, profile: Option<String>, pane: Option<u8>) -> Result<PageRead, String> {
    let view = ready_view(&app, pane, profile)?;
    let url = view.url().map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Open a web page first.".into());
    }
    let (sender, receiver) = tokio::sync::oneshot::channel::<String>();
    let sender = std::sync::Mutex::new(Some(sender));
    view.eval_with_callback(PAGE_SCRIPT, move |result| {
        if let Some(sender) = sender.lock().ok().and_then(|mut slot| slot.take()) {
            let _ = sender.send(result);
        }
    })
    .map_err(|e| e.to_string())?;
    let raw = tokio::time::timeout(PAGE_READ_WAIT, receiver).await.map_err(|_| "The page did not answer in time.".to_string())?.map_err(|_| "The page did not answer.".to_string())?;
    Ok(page_read(url.as_str(), &raw))
}

#[tauri::command]
pub fn browser_close(app: AppHandle, pane: Option<u8>) -> Result<(), String> {
    let panes = chosen_panes(pane)?;
    let closed = with_pool(|pool| pool.close_panes(&panes)).unwrap_or_default();
    for (pane, profile) in closed {
        if let Some(view) = app.get_webview(&view_label(pane, &profile)) {
            view.close().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_profile_has_its_own_stable_store() {
        assert_eq!(store_id("Personal"), store_id("Personal"));
        assert_ne!(store_id("Personal"), store_id("Work"));
        assert_eq!(store_id("Personal"), [237, 26, 159, 15, 81, 112, 123, 248, 30, 180, 0, 21, 239, 97, 215, 33], "changing the store id would lose every profile's logins");
    }

    #[test]
    fn each_profile_has_its_own_stable_view() {
        assert_eq!(profile_label("Personal"), profile_label("Personal"));
        assert_ne!(profile_label("Personal"), profile_label("Work"));
        assert_ne!(profile_label("Personal"), LABEL);
        assert_ne!(profile_label("Personal"), EXPORT_LABEL);
    }

    #[test]
    fn a_page_read_takes_double_encoded_results_and_caps_them() {
        let inner = serde_json::json!({ "title": " Docs ", "selection": "picked", "text": "x".repeat(PAGE_TEXT + 50) }).to_string();
        let read = page_read("https://a.b/", &serde_json::to_string(&inner).unwrap());
        assert_eq!(read.title, "Docs");
        assert_eq!(read.selection, "picked");
        assert_eq!(read.text.chars().count(), PAGE_TEXT);
        assert_eq!(page_read("https://a.b/", &inner).title, "Docs");
        assert_eq!(page_read("https://a.b/", "not json"), PageRead { url: "https://a.b/".into(), title: String::new(), selection: String::new(), text: String::new() });
    }

    #[test]
    fn each_pane_has_its_own_views_and_the_first_keeps_the_old_names() {
        assert_eq!(view_label(0, "Personal"), profile_label("Personal"));
        let labels: std::collections::BTreeSet<String> = (0..PANES).map(|pane| view_label(pane, "Personal")).collect();
        assert_eq!(labels.len(), usize::from(PANES));
        assert_ne!(view_label(1, "Personal"), view_label(1, "Work"));
        assert_eq!(pane_of(None), Ok(0));
        assert_eq!(pane_of(Some(3)), Ok(3));
        assert!(pane_of(Some(PANES)).is_err());
    }

    #[test]
    fn warm_profiles_are_recent_and_bounded() {
        let mut state = BrowserState::default();
        assert_eq!(state.activate("Personal"), (None, None));
        assert_eq!(state.activate("Work"), (Some("Personal".into()), None));
        assert_eq!(state.activate("Personal"), (Some("Work".into()), None));
        assert_eq!(state.activate("Client"), (Some("Personal".into()), Some("Work".into())));
        assert_eq!(state.recent, ["Personal", "Client"]);
        assert_eq!(state.active.as_deref(), Some("Client"));
        assert!(state.visible);
    }

    #[test]
    fn a_warm_view_error_keeps_the_view_available_to_hide() {
        let mut state = BrowserState::default();
        state.activate("Personal");
        state.fail("Personal", false);
        assert_eq!(state.active.as_deref(), Some("Personal"));
        assert_eq!(state.recent, ["Personal"]);
        assert!(!state.visible);
    }

    #[test]
    fn legacy_place_reveals_the_active_view() {
        let mut state = BrowserState::default();
        state.activate("Personal");
        state.visible = false;
        state.reveal();
        assert_eq!(state.active.as_deref(), Some("Personal"));
        assert!(state.visible);
    }

    #[test]
    fn only_real_web_pages_open() {
        assert_eq!(browsable("example.com").unwrap().as_str(), "https://example.com/");
        assert_eq!(browsable(" http://localhost:3000/x ").unwrap().as_str(), "http://localhost:3000/x");
        assert!(browsable("file:///etc/passwd").is_err());
        assert!(browsable("javascript:alert(1)").is_err());
        assert!(browsable("tauri://localhost").is_err());
    }

    #[test]
    fn only_the_palette_command_is_honoured() {
        assert_eq!(command_of(&Url::parse("loka-command://palette").unwrap()), Some("palette"));
        assert_eq!(command_of(&Url::parse("loka-command://quit").unwrap()), Some(""));
        assert_eq!(command_of(&Url::parse("https://palette.example").unwrap()), None);
    }

    #[test]
    fn profile_names_are_short_and_plain() {
        assert_eq!(clean_profile("  Work  ").unwrap(), "Work");
        assert!(clean_profile("").is_err());
        assert!(clean_profile(&"x".repeat(41)).is_err());
        assert!(clean_profile("a\nb").is_err());
    }

    #[test]
    fn cookie_resync_coalesces_per_profile() {
        let mut queue: ResyncQueue<&str> = ResyncQueue::default();
        let e1 = queue.next_epoch();
        assert_eq!(queue.schedule("Work", e1, "first"), None);
        let e2 = queue.next_epoch();
        assert_eq!(queue.schedule("Work", e2, "second"), Some("first"));
        assert_ne!(e1, e2);
        let e_other = queue.next_epoch();
        assert_eq!(queue.schedule("Personal", e_other, "personal"), None);
        assert!(!queue.take_if_current("Work", e1));
        assert!(queue.take_if_current("Work", e2));
        assert!(!queue.take_if_current("Work", e2));
        assert_eq!(queue.cancel("Personal"), Some("personal"));
        assert!(!queue.take_if_current("Personal", e_other));
    }

    #[test]
    fn hidden_views_evict_oldest_beyond_lru_cap_and_preserve_urls_without_touching_visible_pane() {
        let mut pool = BrowserPool::default();
        let t0 = Instant::now();
        for pane in 0..8u8 {
            let url = format!("https://example.com/{pane}");
            pool.record_url(pane, "Personal", &url);
            let (_, evicted) = pool.activate(pane, "Personal", t0 + Duration::from_secs(u64::from(pane)));
            assert!(evicted.is_empty());
            if pane < 7 {
                let hidden_evicted = pool.hide(&[pane], t0 + Duration::from_secs(u64::from(pane) + 1));
                if pane < 6 {
                    assert!(hidden_evicted.is_empty());
                } else {
                    assert_eq!(hidden_evicted, vec![(0, "Personal".to_string())]);
                }
            }
        }
        assert!(!pool.views.contains_key(&(0, "Personal".to_string())));
        assert_eq!(pool.preserved_url(0, "Personal").as_deref(), Some("https://example.com/0"));
        assert!(pool.views.get(&(7, "Personal".to_string())).is_some_and(|entry| entry.visible));
        assert_eq!(pool.views.values().filter(|entry| !entry.visible).count(), MAX_HIDDEN_VIEWS);

        let (_, evicted_on_touch) = pool.activate(1, "Personal", t0 + Duration::from_secs(20));
        assert!(evicted_on_touch.is_empty());
        let evicted_after_hide = pool.hide(&[1], t0 + Duration::from_secs(21));
        assert!(evicted_after_hide.is_empty());

        pool.record_url(8, "Personal", "https://example.com/8");
        pool.activate(8, "Personal", t0 + Duration::from_secs(22));
        let evicted_next = pool.hide(&[8], t0 + Duration::from_secs(23));
        assert_eq!(evicted_next, vec![(2, "Personal".to_string())], "recently used pane 1 stays hot while oldest pane 2 evicts");
        assert_eq!(pool.preserved_url(2, "Personal").as_deref(), Some("https://example.com/2"));
        assert!(pool.views.contains_key(&(7, "Personal".to_string())), "visible pane 7 is never evicted");
    }

    #[test]
    fn hidden_views_evict_after_idle_ttl_while_visible_pane_stays_alive() {
        let mut pool = BrowserPool::default();
        let t0 = Instant::now();
        pool.record_url(0, "Personal", "https://docs.example.com/a");
        pool.activate(0, "Personal", t0);
        pool.hide(&[0], t0 + Duration::from_secs(5));

        pool.record_url(1, "Work", "https://docs.example.com/b");
        pool.activate(1, "Work", t0 + Duration::from_secs(10));

        assert!(pool.evict_hidden(t0 + Duration::from_secs(5) + HIDDEN_IDLE_TTL - Duration::from_secs(1)).is_empty());
        assert!(pool.has_hidden_views());

        let expired = pool.evict_hidden(t0 + Duration::from_secs(5) + HIDDEN_IDLE_TTL);
        assert_eq!(expired, vec![(0, "Personal".to_string())]);
        assert!(!pool.has_hidden_views());
        assert!(pool.views.contains_key(&(1, "Work".to_string())));
        assert_eq!(pool.preserved_url(0, "Personal").as_deref(), Some("https://docs.example.com/a"));

        pool.activate(0, "Personal", t0 + Duration::from_secs(700));
        assert!(pool.views.get(&(0, "Personal".to_string())).is_some_and(|entry| entry.visible));
        assert_eq!(pool.preserved_url(0, "Personal").as_deref(), Some("https://docs.example.com/a"));
    }
}
