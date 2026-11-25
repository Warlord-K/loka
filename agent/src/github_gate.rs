use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tracing::warn;
use uuid::Uuid;

pub const SOCKET_ENV: &str = "WORLD_GITHUB_GATE";
pub const SHIMS_ENV: &str = "WORLD_GITHUB_SHIMS";
pub const HIDDEN_LOGINS: &[&str] = &["~/.config/gh", "~/.git-credentials"];
pub const PROMPT_NOTE: &str = "GitHub in this run goes through Loka: `gh` and `git` work only for this quest's repository. Use `gh` for pull requests, issues, checks, workflow runs and `gh api repos/{owner}/{repo}/...`. `git fetch`, `git ls-remote` and `git push` of your own branches work; `git pull` does not (fetch, then merge or rebase), and pushing the default branch or tags is refused. When a command is refused, the message says what is allowed: do not look for another way around it.";

const TOOLS: [&str; 2] = ["gh", "git"];
const NETWORK: [&str; 4] = ["fetch", "push", "ls-remote", "pull"];
const REQUEST_LIMIT: u64 = 2 * 1024 * 1024;
const STDIN_LIMIT: usize = 1024 * 1024;
const REPLY_LIMIT: u64 = 64 * 1024 * 1024;
const COMMAND_WAIT: Duration = Duration::from_secs(30 * 60);
const SILENT: &str = "Loka's GitHub service on this Mac is not answering, so GitHub cannot be reached in this run. Say so in your report; it comes back when Loka restarts.";
const OUTSIDE_A_RUN: &str = "GitHub here only works inside a Loka run that was given it.";
const NO_REPO: &str = "This run has no GitHub repository, so gh cannot be used here.";
const ALLOWED: &str = "gh here works only on this quest's repository: pr (not checkout), issue (not delete, transfer or develop), run view/list/watch/rerun/download/cancel, workflow view/list/run, release view/list/download, repo view, label list/create/edit, and api under repos/{owner}/{repo}.";
const NO_BROWSER: &str = "Opening a browser on this Mac is not available from a run.";
const OUTSIDE_FILES: &str = "Files given to gh must be inside the quest folder or your temp folder.";
const NO_PULL: &str = "git pull is not available here: run git fetch, then git merge or git rebase.";

type Pids = Arc<Mutex<Vec<(u32, Option<u64>)>>>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Grant {
    pub repo: Option<String>,
    pub workdir: PathBuf,
    pub files: Vec<PathBuf>,
    pub protected: Vec<String>,
}

struct Run {
    grant: Grant,
    pids: Pids,
}

static RUNS: Mutex<BTreeMap<Uuid, Run>> = Mutex::new(BTreeMap::new());

pub struct OpenRun(Uuid);

impl OpenRun {
    pub fn new(lease_id: Uuid, grant: Grant, pids: Pids) -> Self {
        RUNS.lock().unwrap().insert(lease_id, Run { grant, pids });
        Self(lease_id)
    }
}

impl Drop for OpenRun {
    fn drop(&mut self) {
        RUNS.lock().unwrap().remove(&self.0);
    }
}

fn spawned_by(pids: &Mutex<Vec<(u32, Option<u64>)>>, pid: u32) -> bool {
    pids.lock().unwrap().iter().any(|(spawned, started)| *spawned == pid && started.is_some() && crate::cli::process_start(pid) == *started)
}

fn grant_for_process(pid: u32) -> Option<Grant> {
    let runs = RUNS.lock().unwrap();
    let mut current = pid;
    for _ in 0..64 {
        if let Some(run) = runs.values().find(|run| spawned_by(&run.pids, current)) {
            return Some(run.grant.clone());
        }
        current = crate::cli::parent_pid(current).filter(|parent| *parent > 1)?;
    }
    None
}

struct Place {
    socket: PathBuf,
    shims: PathBuf,
}

static PLACE: OnceLock<Place> = OnceLock::new();

pub fn environment() -> Option<[(String, String); 2]> {
    let place = PLACE.get()?;
    Some([
        (SOCKET_ENV.to_string(), place.socket.display().to_string()),
        (SHIMS_ENV.to_string(), place.shims.display().to_string()),
    ])
}

pub fn path_with_shims(shims: &str, path: Option<&std::ffi::OsStr>) -> OsString {
    let mut dirs = vec![PathBuf::from(shims)];
    if let Some(path) = path {
        dirs.extend(std::env::split_paths(path).filter(|dir| dir.as_os_str() != shims));
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| OsString::from(shims))
}

pub async fn start(root: &Path) -> Result<()> {
    if PLACE.get().is_some() {
        return Ok(());
    }
    let spaced = |path: &Path| path.to_string_lossy().chars().any(char::is_whitespace);
    let wanted = root.join("github");
    let dir = if spaced(&wanted) || wanted.as_os_str().len() > 80 { std::env::temp_dir().join(format!("loka-github-{}", std::process::id())) } else { wanted };
    let shims = dir.join("bin");
    std::fs::create_dir_all(&shims)?;
    let socket = dir.join("gate.sock");
    let _ = std::fs::remove_file(&socket);
    let listener = tokio::net::UnixListener::bind(&socket).with_context(|| format!("could not open the GitHub gate socket {}", socket.display()))?;
    crate::cli::share_with_jobs(&socket, 0o666)?;
    let exe = std::env::current_exe()?;
    for tool in TOOLS {
        let shim = shims.join(tool);
        if std::fs::read_link(&shim).ok().as_deref() != Some(exe.as_path()) {
            let _ = std::fs::remove_file(&shim);
            std::os::unix::fs::symlink(&exe, &shim).with_context(|| format!("could not link the GitHub shim at {}", shim.display()))?;
        }
    }
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755))?;
        std::fs::set_permissions(&shims, std::fs::Permissions::from_mode(0o755))?;
    }
    if PLACE.set(Place { socket, shims }).is_err() {
        return Ok(());
    }
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    tokio::spawn(async move {
                        if let Err(error) = answer(stream).await {
                            warn!(error = %format!("{error:#}"), "GitHub gate request refused");
                        }
                    });
                }
                Err(error) => {
                    warn!(error = %format!("{error:#}"), "GitHub gate socket accept failed");
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }
        }
    });
    Ok(())
}

pub async fn grant_for(workdir: &Path, repo: Option<&str>, base_branch: Option<&str>) -> Grant {
    let workdir = workdir.canonicalize().unwrap_or_else(|_| workdir.to_path_buf());
    let repo = match repo.and_then(repo_name) {
        Some(repo) => Some(repo),
        None => {
            let output = crate::cli::workspace_command("git", &workdir)
                .await
                .args(["remote", "get-url", "origin"])
                .stdin(std::process::Stdio::null())
                .output()
                .await
                .ok()
                .filter(|output| output.status.success());
            output.and_then(|output| repo_of_url(String::from_utf8_lossy(&output.stdout).trim()))
        }
    };
    let mut files = vec![workdir.clone()];
    files.extend(crate::cli::private_temp_dir(&workdir).and_then(|dir| dir.canonicalize().ok()));
    let mut protected: Vec<String> = ["main", "master"].iter().map(|name| name.to_string()).collect();
    protected.extend(base_branch.map(str::to_string));
    protected.sort();
    protected.dedup();
    Grant { repo, workdir, files, protected }
}

#[derive(Serialize, Deserialize)]
struct Request {
    tool: String,
    args: Vec<String>,
    cwd: PathBuf,
    #[serde(default)]
    stdin: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Reply {
    Done { code: i32, stdout: String, stderr: String },
    Refused { message: String },
    Local,
}

fn refused(message: impl Into<String>) -> Reply {
    Reply::Refused { message: message.into() }
}

async fn answer(mut stream: tokio::net::UnixStream) -> Result<()> {
    let pid = stream.peer_cred()?.pid().context("GitHub gate peer has no pid")? as u32;
    let mut asked = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), (&mut stream).take(REQUEST_LIMIT).read_to_end(&mut asked))
        .await
        .context("GitHub gate peer asked nothing")??;
    let reply = match (grant_for_process(pid), serde_json::from_slice::<Request>(&asked)) {
        (None, _) => refused(OUTSIDE_A_RUN),
        (_, Err(_)) => refused("unknown request"),
        (Some(grant), Ok(request)) => serve(&grant, request).await,
    };
    stream.write_all(&serde_json::to_vec(&reply)?).await?;
    stream.shutdown().await?;
    Ok(())
}

async fn serve(grant: &Grant, request: Request) -> Reply {
    let Ok(cwd) = request.cwd.canonicalize() else {
        return refused("the current folder could not be read");
    };
    match request.tool.as_str() {
        "gh" => serve_gh(grant, &cwd, &request.args, request.stdin).await,
        "git" => serve_git(grant, &cwd, &request.args).await,
        _ => refused("unknown tool"),
    }
}

fn inside(path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
}

fn file_allowed(cwd: &Path, roots: &[PathBuf], value: &str, write: bool) -> bool {
    if value == "-" && !write {
        return true;
    }
    let path = cwd.join(value);
    let real = if write && !path.exists() { path.parent().and_then(|parent| parent.canonicalize().ok()) } else { path.canonicalize().ok() };
    real.is_some_and(|real| inside(&real, roots))
}

async fn serve_gh(grant: &Grant, cwd: &Path, args: &[String], stdin: Option<String>) -> Reply {
    let Some(repo) = grant.repo.as_deref() else {
        return refused(NO_REPO);
    };
    if !inside(cwd, &grant.files) {
        return refused("Run gh from inside the quest folder.");
    }
    if let Err(message) = vet_gh(args, repo, &|value, write| file_allowed(cwd, &grant.files, value, write)) {
        return refused(message);
    }
    let mut cmd = crate::cli::workspace_command("gh", cwd).await;
    cmd.args(args)
        .env("GH_REPO", repo)
        .env("GH_HOST", "github.com")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_SPINNER_DISABLED", "1")
        .env("GH_PAGER", "cat")
        .env("PAGER", "cat")
        .env("NO_COLOR", "1")
        .env_remove("GH_ENTERPRISE_TOKEN")
        .env_remove("GITHUB_ENTERPRISE_TOKEN");
    run(cmd, stdin).await
}

async fn serve_git(grant: &Grant, cwd: &Path, args: &[String]) -> Reply {
    let Some(repo) = grant.repo.as_deref() else {
        return Reply::Local;
    };
    let (dirs, rest) = match git_globals(args) {
        Ok(parsed) => parsed,
        Err(message) => return refused(message),
    };
    let dir = dirs.iter().fold(cwd.to_path_buf(), |dir, next| dir.join(next));
    let Ok(dir) = dir.canonicalize() else {
        return Reply::Local;
    };
    if !dir.starts_with(&grant.workdir) {
        return Reply::Local;
    }
    let Some(top) = git_line(&dir, &["rev-parse", "--show-toplevel"]).await.and_then(|top| PathBuf::from(top).canonicalize().ok()) else {
        return Reply::Local;
    };
    if !top.starts_with(&grant.workdir) {
        return Reply::Local;
    }
    let Some((sub, sub_args)) = rest.split_first() else {
        return Reply::Local;
    };
    let parsed = match parse_network(sub, sub_args) {
        Ok(parsed) => parsed,
        Err(message) => return refused(message),
    };
    let current = git_line(&top, &["symbolic-ref", "--short", "-q", "HEAD"]).await;
    let remote = match parsed.remote.clone() {
        Some(remote) => remote,
        None => default_remote(&top, sub, current.as_deref()).await,
    };
    let urls = remote_urls(&top, &remote, sub == "push").await;
    let matching = urls.iter().filter(|url| repo_of_url(url).is_some_and(|found| found.eq_ignore_ascii_case(repo))).count();
    if matching == 0 {
        return Reply::Local;
    }
    if matching != urls.len() {
        return refused(format!("the remote {remote} points somewhere besides {repo}"));
    }
    if sub == "pull" {
        return refused(NO_PULL);
    }
    if sub == "push" {
        let mut protected = grant.protected.clone();
        if let Some(head) = git_line(&top, &["symbolic-ref", "--short", "-q", &format!("refs/remotes/{remote}/HEAD")]).await {
            protected.push(head.strip_prefix(&format!("{remote}/")).unwrap_or(&head).to_string());
        }
        let targets = match push_targets(&parsed.refspecs, current.as_deref()) {
            Ok(targets) => targets,
            Err(message) => return refused(message),
        };
        if let Some(branch) = targets.iter().find(|branch| protected.contains(branch)) {
            return refused(format!("pushing {branch}, the default branch, is not allowed from a run: push your own branch and let Loka open the pull request"));
        }
        for spec in &parsed.refspecs {
            let source = spec.trim_start_matches('+').split(':').next().unwrap_or_default();
            if !source.is_empty() && !source.starts_with("refs/") && git_line(&top, &["rev-parse", "--verify", "-q", &format!("refs/tags/{source}")]).await.is_some() {
                return refused("pushing tags is not allowed from a run");
            }
        }
    }
    let mut cmd = crate::cli::workspace_command("git", &top).await;
    crate::git::workspace::append_git_config(
        &mut cmd,
        &[("url.https://github.com/.insteadOf", "git@github.com:"), ("url.https://github.com/.insteadOf", "ssh://git@github.com/")],
    );
    cmd.arg(sub);
    cmd.args(&parsed.flags);
    cmd.arg(&remote);
    cmd.args(explicit_refspecs(sub, &parsed.refspecs, current.as_deref()));
    run(cmd, None).await
}

async fn git_line(dir: &Path, args: &[&str]) -> Option<String> {
    let output = crate::cli::workspace_command("git", dir).await.args(args).stdin(std::process::Stdio::null()).output().await.ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (output.status.success() && !text.is_empty()).then_some(text)
}

async fn default_remote(dir: &Path, sub: &str, current: Option<&str>) -> String {
    let mut keys = Vec::new();
    if let Some(branch) = current {
        if sub == "push" {
            keys.push(format!("branch.{branch}.pushRemote"));
            keys.push("remote.pushDefault".to_string());
        }
        keys.push(format!("branch.{branch}.remote"));
    } else if sub == "push" {
        keys.push("remote.pushDefault".to_string());
    }
    for key in keys {
        if let Some(remote) = git_line(dir, &["config", "--get", &key]).await {
            return remote;
        }
    }
    "origin".to_string()
}

async fn remote_urls(dir: &Path, remote: &str, push: bool) -> Vec<String> {
    let mut args = vec!["remote", "get-url", "--all"];
    if push {
        args.push("--push");
    }
    args.push(remote);
    let output = crate::cli::workspace_command("git", dir).await.args(&args).stdin(std::process::Stdio::null()).output().await.ok();
    match output.filter(|output| output.status.success()) {
        Some(output) => String::from_utf8_lossy(&output.stdout).lines().map(str::trim).filter(|line| !line.is_empty()).map(String::from).collect(),
        None => vec![remote.to_string()],
    }
}

fn token_values() -> Vec<String> {
    let mut values: Vec<String> = ["GH_TOKEN", "GITHUB_TOKEN"].iter().filter_map(|name| std::env::var(name).ok()).filter(|value| !value.is_empty()).collect();
    values.extend(crate::claude::sandbox::github_token(&BTreeMap::new()));
    values
}

async fn run(mut cmd: tokio::process::Command, stdin: Option<String>) -> Reply {
    use std::process::Stdio;
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => return refused(format!("could not start the command: {error}")),
    };
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = pipe.write_all(text.as_bytes()).await;
        });
    }
    let output = match tokio::time::timeout(COMMAND_WAIT, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return refused(format!("the command failed: {error}")),
        Err(_) => return refused("the command took longer than 30 minutes and was stopped"),
    };
    let secrets = crate::cli::Redactor::new(tokio::task::spawn_blocking(token_values).await.unwrap_or_default());
    Reply::Done {
        code: output.status.code().unwrap_or(1),
        stdout: secrets.redact(&String::from_utf8_lossy(&output.stdout)),
        stderr: secrets.redact(&String::from_utf8_lossy(&output.stderr)),
    }
}

pub fn repo_name(text: &str) -> Option<String> {
    let text = text.trim().trim_end_matches('/');
    let text = text.strip_suffix(".git").unwrap_or(text);
    let (owner, name) = text.split_once('/')?;
    let valid = |part: &str| !part.is_empty() && part != "." && part != ".." && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    (valid(owner) && valid(name)).then(|| format!("{owner}/{name}"))
}

pub fn repo_of_url(url: &str) -> Option<String> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    let rest = ["https://github.com/", "http://github.com/", "ssh://git@github.com/", "git@github.com:", "git://github.com/", "github.com/"]
        .iter()
        .find_map(|prefix| lower.starts_with(prefix).then(|| &url[prefix.len()..]))?;
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let mut parts = rest.trim_end_matches('/').splitn(3, '/');
    let owner = parts.next()?;
    let name = parts.next()?;
    repo_name(&format!("{owner}/{name}"))
}

fn same_repo(value: &str, repo: &str) -> bool {
    let value = value.trim();
    let named = repo_of_url(value).or_else(|| repo_name(value.strip_prefix("github.com/").unwrap_or(value)));
    named.is_some_and(|named| named.eq_ignore_ascii_case(repo))
}

fn flag_value<'a>(args: &'a [String], index: usize, names: &[&str]) -> Option<Option<&'a str>> {
    let arg = &args[index];
    for name in names {
        if arg == name {
            return Some(args.get(index + 1).map(String::as_str));
        }
        if name.starts_with("--") {
            if let Some(value) = arg.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')) {
                return Some(Some(value));
            }
        } else if let Some(value) = arg.strip_prefix(name).filter(|value| !value.is_empty()) {
            return Some(Some(value));
        }
    }
    None
}

fn field_file(value: &str) -> Option<&str> {
    value.split_once('=').and_then(|(_, rest)| rest.strip_prefix('@'))
}

fn vet_gh(args: &[String], repo: &str, file_ok: &dyn Fn(&str, bool) -> bool) -> Result<(), String> {
    let Some(group) = args.first().map(String::as_str) else {
        return Err(ALLOWED.into());
    };
    if matches!(group, "--version" | "version" | "help" | "--help" | "-h") {
        return Ok(());
    }
    let sub = args.get(1).map(String::as_str).unwrap_or_default();
    let fields = matches!(group, "api" | "workflow");
    for index in 0..args.len() {
        let arg = args[index].as_str();
        if arg == "--web" || (arg == "-w" && !(group == "run" && sub == "list")) {
            return Err(NO_BROWSER.into());
        }
        if let Some(value) = flag_value(args, index, &["--repo", "-R"]) {
            if !value.is_some_and(|value| same_repo(value, repo)) {
                return Err(format!("This run can only use {repo}."));
            }
        }
        if let Some(value) = flag_value(args, index, &["--hostname"]) {
            if value != Some("github.com") {
                return Err("Only github.com is available here.".into());
            }
        }
        let lower = arg.to_ascii_lowercase();
        if (lower.starts_with("https://github.com/") || lower.starts_with("http://github.com/") || lower.starts_with("github.com/")) && !same_repo(arg, repo) {
            return Err(format!("This run can only use {repo}."));
        }
        if fields {
            if let Some(Some(value)) = flag_value(args, index, &["--field", "-F"]) {
                if field_file(value).is_some_and(|path| !file_ok(path, false)) {
                    return Err(OUTSIDE_FILES.into());
                }
            }
        } else if let Some(Some(value)) = flag_value(args, index, &["--body-file", "-F", "--recover"]) {
            if !file_ok(value, false) {
                return Err(OUTSIDE_FILES.into());
            }
        }
        if let Some(Some(value)) = flag_value(args, index, &["--input"]) {
            if !file_ok(value, false) {
                return Err(OUTSIDE_FILES.into());
            }
        }
        if !fields {
            if let Some(Some(value)) = flag_value(args, index, &["--dir", "-D", "--output", "-O"]) {
                if !file_ok(value, true) {
                    return Err(OUTSIDE_FILES.into());
                }
            }
        }
    }
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        return Ok(());
    }
    let allowed = match group {
        "pr" => !sub.is_empty() && sub != "checkout",
        "issue" => !sub.is_empty() && !matches!(sub, "delete" | "transfer" | "develop"),
        "run" => matches!(sub, "view" | "list" | "watch" | "rerun" | "download" | "cancel"),
        "workflow" => matches!(sub, "view" | "list" | "run"),
        "release" => matches!(sub, "view" | "list" | "download"),
        "label" => matches!(sub, "list" | "create" | "edit"),
        "repo" => {
            if sub != "view" {
                false
            } else if let Some(named) = args.get(2).filter(|arg| !arg.starts_with('-')) {
                same_repo(named, repo)
            } else {
                true
            }
        }
        "api" => return vet_api(&args[1..], repo),
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(ALLOWED.into())
    }
}

fn vet_api(args: &[String], repo: &str) -> Result<(), String> {
    let mut method: Option<String> = None;
    let mut body = false;
    let mut endpoint: Option<&str> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        let (flag, attached) = match arg.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value)),
            _ => (arg, None),
        };
        let takes_value = matches!(
            flag,
            "-X" | "--method" | "-f" | "--raw-field" | "-F" | "--field" | "--input" | "-H" | "--header" | "-q" | "--jq" | "-t" | "--template" | "--cache" | "-p" | "--preview" | "--hostname"
        );
        if takes_value {
            let value = match attached {
                Some(value) => value,
                None => {
                    index += 1;
                    args.get(index).map(String::as_str).ok_or_else(|| format!("{flag} needs a value"))?
                }
            };
            match flag {
                "-X" | "--method" => method = Some(value.to_ascii_uppercase()),
                "-f" | "--raw-field" | "-F" | "--field" | "--input" => body = true,
                _ => {}
            }
        } else if let Some(value) = arg.strip_prefix("-X").filter(|value| !value.is_empty() && !arg.starts_with("--")) {
            method = Some(value.to_ascii_uppercase());
        } else if arg.starts_with('-') && !matches!(flag, "--paginate" | "--slurp" | "-i" | "--include" | "--silent" | "--verbose") {
            return Err(format!("gh api {arg} is not available here."));
        } else if arg.starts_with('-') {
        } else if endpoint.is_none() {
            endpoint = Some(arg);
        } else {
            return Err("gh api takes one endpoint.".into());
        }
        index += 1;
    }
    let endpoint = endpoint.ok_or_else(|| "gh api needs an endpoint under repos/{owner}/{repo}.".to_string())?;
    let method = method.unwrap_or_else(|| if body { "POST".into() } else { "GET".into() });
    let rest = api_rest(endpoint, repo)?;
    api_allowed(&method, &rest)
}

fn api_rest(endpoint: &str, repo: &str) -> Result<Vec<String>, String> {
    let outside = || format!("gh api here only reaches repos/{repo}/... (or repos/{{owner}}/{{repo}}/...).");
    let trimmed = endpoint.trim();
    let path = match trimmed.get(..23) {
        Some(prefix) if prefix.eq_ignore_ascii_case("https://api.github.com/") => &trimmed[23..],
        _ if trimmed.contains("://") => return Err(outside()),
        _ => trimmed,
    };
    let path = path.split(['?', '#']).next().unwrap_or_default();
    if path.contains('%') || path.contains('\\') {
        return Err(outside());
    }
    let path = path.trim_start_matches('/');
    if path.eq_ignore_ascii_case("graphql") {
        return Err("gh api graphql is not available here, use the REST endpoints under repos/{owner}/{repo}.".into());
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.len() < 3 || segments.iter().any(|segment| segment.is_empty() || *segment == "." || *segment == "..") || !segments[0].eq_ignore_ascii_case("repos") {
        return Err(outside());
    }
    let (owner, name) = repo.split_once('/').ok_or_else(outside)?;
    let owner_ok = matches!(segments[1], "{owner}" | ":owner") || segments[1].eq_ignore_ascii_case(owner);
    let name_ok = matches!(segments[2], "{repo}" | ":repo") || segments[2].eq_ignore_ascii_case(name);
    if !owner_ok || !name_ok {
        return Err(outside());
    }
    Ok(segments[3..].iter().map(|segment| segment.to_ascii_lowercase()).collect())
}

const NEVER: &[&str] = &[
    "hooks",
    "keys",
    "collaborators",
    "invitations",
    "environments",
    "rulesets",
    "transfer",
    "dependabot",
    "codespaces",
    "interaction-limits",
    "autolinks",
    "properties",
    "teams",
    "vulnerability-alerts",
    "automated-security-fixes",
    "private-vulnerability-reporting",
];

const WRITES: &[(&[&str], &[&str])] = &[
    (&["POST"], &["issues"]),
    (&["PATCH"], &["issues", "*"]),
    (&["POST"], &["issues", "*", "comments"]),
    (&["PATCH"], &["issues", "comments", "*"]),
    (&["POST", "PUT", "DELETE"], &["issues", "*", "labels"]),
    (&["DELETE"], &["issues", "*", "labels", "*"]),
    (&["POST", "DELETE"], &["issues", "*", "assignees"]),
    (&["POST"], &["pulls"]),
    (&["PATCH"], &["pulls", "*"]),
    (&["POST"], &["pulls", "*", "reviews"]),
    (&["PUT"], &["pulls", "*", "reviews", "*"]),
    (&["POST"], &["pulls", "*", "reviews", "*", "events"]),
    (&["POST"], &["pulls", "*", "comments"]),
    (&["POST"], &["pulls", "*", "comments", "*", "replies"]),
    (&["PATCH"], &["pulls", "comments", "*"]),
    (&["POST", "DELETE"], &["pulls", "*", "requested_reviewers"]),
    (&["POST"], &["statuses", "*"]),
    (&["POST"], &["check-runs"]),
    (&["PATCH"], &["check-runs", "*"]),
    (&["POST"], &["actions", "runs", "*", "rerun"]),
    (&["POST"], &["actions", "runs", "*", "rerun-failed-jobs"]),
    (&["POST"], &["actions", "runs", "*", "cancel"]),
    (&["POST"], &["actions", "jobs", "*", "rerun"]),
    (&["POST"], &["actions", "workflows", "*", "dispatches"]),
    (&["POST"], &["labels"]),
    (&["PATCH"], &["labels", "*"]),
];

fn api_allowed(method: &str, rest: &[String]) -> Result<(), String> {
    let first = rest.first().map(String::as_str).unwrap_or_default();
    let second = rest.get(1).map(String::as_str).unwrap_or_default();
    let sensitive = NEVER.contains(&first)
        || (first == "actions" && matches!(second, "secrets" | "variables" | "permissions" | "runners" | "oidc"))
        || (first == "branches" && rest.iter().any(|segment| segment == "protection"));
    if sensitive {
        return Err("That part of the repository settings is not available from a run.".into());
    }
    if method == "GET" {
        return Ok(());
    }
    if rest.is_empty() {
        return Err("Changing the repository itself is not available from a run.".into());
    }
    let matches = |shape: &[&str]| shape.len() == rest.len() && shape.iter().zip(rest).all(|(want, got)| *want == "*" || want == got);
    if WRITES.iter().any(|(methods, shape)| methods.contains(&method) && matches(shape)) {
        Ok(())
    } else {
        Err(format!("gh api {method} on that path is not available from a run: only issues, pull requests, reviews, comments, labels, statuses, check runs, workflow reruns and dispatches can change."))
    }
}

fn git_globals(args: &[String]) -> Result<(Vec<String>, &[String]), String> {
    let mut dirs = Vec::new();
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        match arg.as_str() {
            "-C" => {
                dirs.push(args.get(index + 1).cloned().ok_or("-C needs a folder")?);
                index += 2;
            }
            "-P" | "--no-pager" | "--no-optional-locks" => index += 1,
            other if other.starts_with('-') => return Err(format!("git {other} before fetch or push is not available for GitHub here; use -C only.")),
            _ => break,
        }
    }
    Ok((dirs, &args[index..]))
}

#[derive(Debug, PartialEq, Eq)]
struct Network {
    flags: Vec<String>,
    remote: Option<String>,
    refspecs: Vec<String>,
}

fn parse_network(sub: &str, args: &[String]) -> Result<Network, String> {
    let refused: &[&str] = match sub {
        "push" => &["--all", "--branches", "--mirror", "--tags", "--follow-tags", "--delete", "-d", "--prune", "--receive-pack", "--exec", "--repo", "--recurse-submodules"],
        "fetch" | "pull" => &["--upload-pack", "--all", "--multiple", "--recurse-submodules", "--recurse-submodules-default"],
        "ls-remote" => &["--upload-pack", "--exec"],
        _ => return Err("only fetch, ls-remote and push reach GitHub here".into()),
    };
    let valued: &[&str] = &[
        "--depth",
        "--deepen",
        "--shallow-since",
        "--shallow-exclude",
        "--negotiation-tip",
        "--refmap",
        "-j",
        "--jobs",
        "--filter",
        "-o",
        "--push-option",
        "--server-option",
        "--sort",
    ];
    let mut network = Network { flags: Vec::new(), remote: None, refspecs: Vec::new() };
    let mut index = 0;
    let mut positional_only = false;
    while let Some(arg) = args.get(index) {
        index += 1;
        if !positional_only && arg == "--" {
            positional_only = true;
            continue;
        }
        if !positional_only && arg.starts_with('-') {
            let flag = arg.split_once('=').map_or(arg.as_str(), |(flag, _)| flag);
            if refused.contains(&flag) {
                return Err(format!("git {sub} {flag} is not available from a run"));
            }
            network.flags.push(arg.clone());
            if valued.contains(&arg.as_str()) {
                let value = args.get(index).ok_or_else(|| format!("{arg} needs a value"))?;
                network.flags.push(value.clone());
                index += 1;
            }
            continue;
        }
        if network.remote.is_none() {
            network.remote = Some(arg.clone());
        } else {
            network.refspecs.push(arg.clone());
        }
    }
    Ok(network)
}

fn explicit_refspecs(sub: &str, refspecs: &[String], current: Option<&str>) -> Vec<String> {
    match (sub, refspecs.is_empty(), current) {
        ("push", true, Some(branch)) => vec![format!("refs/heads/{branch}:refs/heads/{branch}")],
        _ => refspecs.to_vec(),
    }
}

fn push_targets(refspecs: &[String], current: Option<&str>) -> Result<Vec<String>, String> {
    let detached = || "this checkout has no branch to push".to_string();
    if refspecs.is_empty() {
        return current.map(|branch| vec![branch.to_string()]).ok_or_else(detached);
    }
    let mut targets = Vec::new();
    for spec in refspecs {
        let spec = spec.trim_start_matches('+');
        let (source, target) = spec.split_once(':').unwrap_or((spec, spec));
        if source.is_empty() {
            return Err("deleting branches is not allowed from a run".into());
        }
        if target.contains('*') || source.contains('*') {
            return Err("push one branch at a time, without patterns".into());
        }
        let target = if target == "HEAD" || target == "@" { current.ok_or_else(detached)? } else { target };
        let target = target.strip_prefix("refs/heads/").unwrap_or(target);
        if target.starts_with("refs/") || target.is_empty() {
            return Err("only branches can be pushed from a run".into());
        }
        targets.push(target.to_string());
    }
    Ok(targets)
}

pub fn invoked() -> Option<&'static str> {
    let arg0 = std::env::args_os().next()?;
    let name = Path::new(&arg0).file_name()?.to_str()?.to_string();
    TOOLS.into_iter().find(|tool| *tool == name)
}

fn git_network(args: &[String]) -> bool {
    let mut index = 0;
    while let Some(arg) = args.get(index) {
        match arg.as_str() {
            "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--super-prefix" | "--config-env" => index += 2,
            other if other.starts_with('-') => index += 1,
            other => return NETWORK.contains(&other),
        }
    }
    false
}

fn wants_stdin(args: &[String]) -> bool {
    args.iter().any(|arg| arg == "-" || arg.ends_with("=-") || arg.ends_with("@-"))
}

pub fn shim(tool: &str) -> i32 {
    let raw: Vec<OsString> = std::env::args_os().skip(1).collect();
    let socket = std::env::var_os(SOCKET_ENV).filter(|socket| !socket.is_empty());
    let text: Option<Vec<String>> = raw.iter().map(|arg| arg.to_str().map(String::from)).collect();
    let (Some(socket), Some(args)) = (socket, text) else {
        return exec_real(tool, &raw);
    };
    if tool == "git" && !git_network(&args) {
        return exec_real(tool, &raw);
    }
    let stdin = if tool == "gh" && wants_stdin(&args) && unsafe { libc::isatty(0) } == 0 {
        use std::io::Read;
        let mut buffer = Vec::new();
        let _ = std::io::stdin().take(STDIN_LIMIT as u64 + 1).read_to_end(&mut buffer);
        if buffer.len() > STDIN_LIMIT {
            eprintln!("{tool}: input over 1 MB is not passed on here");
            return 1;
        }
        Some(String::from_utf8_lossy(&buffer).into_owned())
    } else {
        None
    };
    let cwd = std::env::current_dir().unwrap_or_default();
    let request = Request { tool: tool.to_string(), args, cwd, stdin };
    match ask(Path::new(&socket), &request) {
        Some(Reply::Done { code, stdout, stderr }) => {
            use std::io::Write;
            let _ = std::io::stdout().write_all(stdout.as_bytes());
            let _ = std::io::stderr().write_all(stderr.as_bytes());
            code
        }
        Some(Reply::Refused { message }) => {
            eprintln!("{tool}: {message}");
            1
        }
        Some(Reply::Local) => exec_real(tool, &raw),
        None => {
            eprintln!("{tool}: {SILENT}");
            1
        }
    }
}

fn ask(socket: &Path, request: &Request) -> Option<Reply> {
    use std::io::{Read, Write};
    let mut stream = std::os::unix::net::UnixStream::connect(socket).ok()?;
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_read_timeout(Some(COMMAND_WAIT + Duration::from_secs(60)));
    stream.write_all(&serde_json::to_vec(request).ok()?).ok()?;
    let _ = stream.shutdown(std::net::Shutdown::Write);
    let mut text = Vec::new();
    let _ = (&stream).take(REPLY_LIMIT).read_to_end(&mut text);
    serde_json::from_slice(&text).ok()
}

fn real_binary(tool: &str) -> Option<PathBuf> {
    let me = std::env::current_exe().ok().and_then(|exe| exe.canonicalize().ok());
    let shims = std::env::var_os(SHIMS_ENV).and_then(|dir| PathBuf::from(dir).canonicalize().ok());
    let path = std::env::var_os("PATH").unwrap_or_else(|| OsString::from("/usr/bin:/bin"));
    std::env::split_paths(&path).find_map(|dir| {
        if shims.is_some() && dir.canonicalize().ok() == shims {
            return None;
        }
        let candidate = dir.join(tool);
        let real = candidate.canonicalize().ok()?;
        use std::os::unix::fs::PermissionsExt;
        let executable = std::fs::metadata(&real).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0);
        (executable && Some(&real) != me.as_ref()).then_some(candidate)
    })
}

fn exec_real(tool: &str, args: &[OsString]) -> i32 {
    use std::os::unix::process::CommandExt;
    let Some(real) = real_binary(tool) else {
        eprintln!("{tool}: command not found");
        return 127;
    };
    let error = std::process::Command::new(real).args(args).exec();
    eprintln!("{tool}: {error}");
    126
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "Acme/Widgets";

    fn words(text: &str) -> Vec<String> {
        text.split_whitespace().map(String::from).collect()
    }

    fn gh(text: &str) -> Result<(), String> {
        vet_gh(&words(text), REPO, &|value, _| value == "-" || value.starts_with("body") || value.starts_with("out"))
    }

    #[test]
    fn gh_reaches_only_this_quests_repository() {
        for allowed in [
            "pr list",
            "pr view 12 --json title,body",
            "pr create --title x --body-file body.md",
            "pr comment 3 --body-file -",
            "pr checks 3",
            "pr merge 3 --squash",
            "issue view 4",
            "issue comment 4 --body hi",
            "run view 99 --log-failed",
            "run list -w ci.yml",
            "run download 99 --dir out",
            "workflow run ci.yml -F ref=main",
            "release view v1",
            "repo view",
            "repo view acme/widgets",
            "label create bug",
            "pr list -R acme/widgets",
            "pr view https://github.com/Acme/Widgets/pull/3",
            "--version",
            "auth --help",
        ] {
            assert_eq!(gh(allowed), Ok(()), "{allowed}");
        }
        for refused in [
            "pr checkout 3",
            "issue delete 4",
            "issue transfer 4 other/repo",
            "issue develop 4 --checkout",
            "pr list -R other/repo",
            "pr list --repo=other/repo",
            "pr list -Rother/repo",
            "pr view https://github.com/other/repo/pull/3",
            "pr view 3 --web",
            "pr view 3 -w",
            "pr create --body-file /etc/passwd",
            "pr create -F ../secret",
            "run download 99 -D /tmp/x",
            "workflow run ci.yml -F key=@/etc/passwd",
            "repo view other/repo",
            "repo edit --visibility public",
            "repo delete",
            "auth token",
            "gist create body.md",
            "secret set X",
            "variable list",
            "ssh-key list",
            "codespace list",
            "org list",
            "extension install x",
            "alias set x y",
            "config set editor vim",
            "search repos x",
            "status",
            "browse",
            "project list",
            "label delete bug",
            "release create v2",
            "",
        ] {
            assert!(gh(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn gh_api_stays_under_this_repository_and_changes_only_work_items() {
        for allowed in [
            "api repos/acme/widgets/pulls",
            "api /repos/Acme/Widgets/pulls/3/comments",
            "api repos/{owner}/{repo}/issues?state=open",
            "api repos/:owner/:repo/actions/runs --paginate",
            "api https://api.github.com/repos/acme/widgets/commits/abc/status",
            "api repos/acme/widgets/issues -f title=x",
            "api -X PATCH repos/acme/widgets/pulls/3 -f body=x",
            "api --method=post repos/acme/widgets/issues/3/comments -F body=@body.md",
            "api -XPOST repos/acme/widgets/actions/runs/9/rerun-failed-jobs",
            "api repos/acme/widgets/pulls/3/reviews --input body.json",
            "api -X DELETE repos/acme/widgets/issues/3/labels/bug",
            "api repos/acme/widgets/contents/README.md -H Accept:application/vnd.github.raw",
        ] {
            assert_eq!(gh(allowed), Ok(()), "{allowed}");
        }
        for refused in [
            "api graphql -f query=x",
            "api /graphql",
            "api user",
            "api repos/other/widgets/pulls",
            "api repos/acme/other/pulls",
            "api repos/acme/widgets/../other/pulls",
            "api repos/acme/widgets/./hooks",
            "api repos/acme/widgets/%2e%2e/x",
            "api repos/acme/widgets//pulls",
            "api https://evil.example/repos/acme/widgets/pulls",
            "api repos/acme/widgets/hooks",
            "api repos/acme/widgets/keys",
            "api repos/acme/widgets/collaborators/bob -X PUT",
            "api repos/acme/widgets/actions/secrets",
            "api repos/acme/widgets/actions/variables",
            "api repos/acme/widgets/environments",
            "api repos/acme/widgets/branches/main/protection",
            "api repos/acme/widgets/rulesets",
            "api -X DELETE repos/acme/widgets",
            "api -X PATCH repos/acme/widgets -f private=false",
            "api repos/acme/widgets/transfer -f new_owner=x",
            "api -X POST repos/acme/widgets/git/refs -f ref=refs/heads/main",
            "api -X PATCH repos/acme/widgets/git/refs/heads/main -f sha=x",
            "api -X PUT repos/acme/widgets/contents/x -f content=y",
            "api -X DELETE repos/acme/widgets/issues/3",
            "api repos/acme/widgets/forks -X POST",
            "api repos/acme/widgets/issues -F body=@/etc/passwd",
            "api repos/acme/widgets/issues --input /etc/passwd",
            "api repos/acme/widgets/issues --hostname evil.example",
            "api repos/acme/widgets/pulls repos/other/x/pulls",
            "api --unknown repos/acme/widgets/pulls",
            "api",
        ] {
            assert!(gh(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn repository_names_come_from_every_github_url_shape() {
        for url in [
            "https://github.com/Acme/Widgets.git",
            "https://github.com/Acme/Widgets",
            "git@github.com:Acme/Widgets.git",
            "ssh://git@github.com/Acme/Widgets",
            "github.com/Acme/Widgets/pull/3",
        ] {
            assert_eq!(repo_of_url(url).as_deref(), Some("Acme/Widgets"), "{url}");
        }
        for url in ["https://gitlab.com/Acme/Widgets", "https://github.com.evil/Acme/Widgets", "https://github.com/Acme", "/tmp/repo", "https://github.com/../x"] {
            assert_eq!(repo_of_url(url), None, "{url}");
        }
        assert!(same_repo("acme/widgets", REPO) && !same_repo("acme/widgets2", REPO));
    }

    #[test]
    fn git_network_commands_are_parsed_and_unsafe_ones_refused() {
        assert!(git_network(&words("fetch origin")));
        assert!(git_network(&words("-C sub -c x=y push")));
        assert!(git_network(&words("--no-pager ls-remote")));
        assert!(!git_network(&words("status")));
        assert!(!git_network(&words("-c remote.origin.url=x log")));
        assert!(!git_network(&words("clone https://github.com/a/b")));
        assert_eq!(git_globals(&words("-C sub push origin x")).map(|(dirs, rest)| (dirs, rest.to_vec())), Ok((words("sub"), words("push origin x"))));
        assert!(git_globals(&words("-c credential.helper=x push")).is_err());
        assert!(git_globals(&words("--git-dir=/x fetch")).is_err());
        assert_eq!(
            parse_network("push", &words("-u --force-with-lease origin feature:feature")),
            Ok(Network { flags: words("-u --force-with-lease"), remote: Some("origin".into()), refspecs: words("feature:feature") })
        );
        assert_eq!(parse_network("fetch", &words("--depth 1 origin main")).map(|n| n.flags), Ok(words("--depth 1")));
        for refused in ["--mirror", "--all", "--tags", "--delete", "-d", "--receive-pack=x", "--exec=x", "--repo=x", "--prune", "--follow-tags"] {
            assert!(parse_network("push", &words(&format!("{refused} origin"))).is_err(), "{refused}");
        }
        assert!(parse_network("fetch", &words("--upload-pack=evil origin")).is_err());
        assert!(parse_network("fetch", &words("--all")).is_err());
        assert!(parse_network("ls-remote", &words("--exec=evil origin")).is_err());
        assert!(parse_network("clone", &words("x")).is_err());
    }

    #[test]
    fn a_bare_push_sends_only_the_current_branch_whatever_push_default_says() {
        assert_eq!(explicit_refspecs("push", &[], Some("quest/a")), vec!["refs/heads/quest/a:refs/heads/quest/a".to_string()]);
        assert_eq!(explicit_refspecs("push", &["x".to_string()], Some("quest/a")), vec!["x".to_string()]);
        assert!(explicit_refspecs("fetch", &[], Some("quest/a")).is_empty());
    }

    #[test]
    fn pushes_name_their_target_branches_and_never_delete_or_push_refs() {
        assert_eq!(push_targets(&[], Some("feature")), Ok(words("feature")));
        assert!(push_targets(&[], None).is_err());
        assert_eq!(push_targets(&words("HEAD"), Some("feature")), Ok(words("feature")));
        assert_eq!(push_targets(&words("+HEAD:refs/heads/other"), Some("feature")), Ok(words("other")));
        assert_eq!(push_targets(&words("a b:c"), Some("x")), Ok(words("a c")));
        assert!(push_targets(&words(":feature"), Some("x")).is_err());
        assert!(push_targets(&words("HEAD:refs/tags/v1"), Some("x")).is_err());
        assert!(push_targets(&words("HEAD:refs/notes/x"), Some("x")).is_err());
        assert!(push_targets(&words("refs/heads/*:refs/heads/*"), Some("x")).is_err());
    }

    #[test]
    fn the_shim_puts_its_folder_first_on_the_path_once() {
        let path = path_with_shims("/shims", Some(std::ffi::OsStr::new("/usr/bin:/shims:/bin")));
        assert_eq!(path, OsString::from("/shims:/usr/bin:/bin"));
        assert_eq!(path_with_shims("/shims", None), OsString::from("/shims"));
        assert!(wants_stdin(&words("pr comment 3 --body-file -")) && wants_stdin(&words("api x -F body=@-")) && !wants_stdin(&words("pr list")));
    }

    #[test]
    fn files_given_to_gh_must_stay_inside_the_quest_and_its_temp_folder() {
        let base = std::env::temp_dir().join(format!("github-gate-{}", Uuid::new_v4().simple()));
        let quest = base.join("quest");
        let temp = base.join("temp");
        std::fs::create_dir_all(quest.join("docs")).unwrap();
        std::fs::create_dir_all(&temp).unwrap();
        std::fs::write(quest.join("docs").join("body.md"), "x").unwrap();
        std::fs::write(temp.join("body.md"), "x").unwrap();
        std::fs::write(base.join("secret"), "x").unwrap();
        std::os::unix::fs::symlink(base.join("secret"), quest.join("link")).unwrap();
        let roots = vec![quest.canonicalize().unwrap(), temp.canonicalize().unwrap()];
        let cwd = roots[0].clone();
        assert!(file_allowed(&cwd, &roots, "docs/body.md", false));
        assert!(file_allowed(&cwd, &roots, &temp.join("body.md").display().to_string(), false));
        assert!(file_allowed(&cwd, &roots, "-", false));
        assert!(file_allowed(&cwd, &roots, "new-dir", true));
        assert!(!file_allowed(&cwd, &roots, "../secret", false));
        assert!(!file_allowed(&cwd, &roots, "link", false), "a symlink out of the quest is refused");
        assert!(!file_allowed(&cwd, &roots, "/etc/hosts", false));
        assert!(!file_allowed(&cwd, &roots, "../outside/new", true));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn only_processes_a_run_started_get_its_grant() {
        let me = std::process::id();
        let grant = Grant { repo: Some(REPO.into()), workdir: PathBuf::from("/q"), files: vec![PathBuf::from("/q")], protected: words("main") };
        let lease = Uuid::new_v4();
        assert_eq!(grant_for_process(me), None);
        {
            let _run = OpenRun::new(lease, grant.clone(), Arc::new(Mutex::new(vec![(me, crate::cli::process_start(me))])));
            assert_eq!(grant_for_process(me), Some(grant.clone()));
            let mut child = std::process::Command::new("sleep").arg("5").spawn().unwrap();
            assert_eq!(grant_for_process(child.id()), Some(grant.clone()), "a child of the run gets its grant");
            let _ = child.kill();
            let _ = child.wait();
        }
        assert_eq!(grant_for_process(me), None, "the grant ends with the run");
    }
}
