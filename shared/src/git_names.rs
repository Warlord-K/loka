use anyhow::{bail, Result};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrackedPr<'a> {
    url: &'a str,
    repo: &'a str,
    number: i32,
}

impl<'a> TrackedPr<'a> {
    pub fn parse(url: &'a str) -> Option<Self> {
        let (scheme, rest) = url.split_once("://")?;
        if scheme != "https" {
            return None;
        }
        let (host, path) = rest.split_once('/')?;
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        let (repo, number) = path.rsplit_once("/pull/")?;
        validate_repo(repo).ok()?;
        if number.is_empty()
            || number.starts_with('0')
            || !number.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        let number = number.parse::<i32>().ok().filter(|number| *number > 0)?;
        Some(Self { url, repo, number })
    }

    pub fn url(self) -> &'a str {
        self.url
    }

    pub fn repo(self) -> &'a str {
        self.repo
    }

    pub fn number(self) -> i32 {
        self.number
    }

    pub fn same_identity(self, other: Self) -> bool {
        self.number == other.number && self.repo.eq_ignore_ascii_case(other.repo)
    }
}

pub fn validate_repo(repo: &str) -> Result<&str> {
    let parts = repo.split('/').collect::<Vec<_>>();
    if parts.len() != 2
        || parts.iter().any(|part| {
            part.is_empty()
                || part.len() > 100
                || matches!(*part, "." | "..")
                || part.starts_with('-')
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
    {
        bail!("repository must be an owner/name GitHub repository");
    }
    Ok(repo)
}

pub fn github_repo(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    let bare = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    let bare = bare.strip_suffix(".git").unwrap_or(bare);
    Ok(validate_repo(bare)?.to_string())
}

pub fn validate_git_ref(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 240
        || value.starts_with('-')
        || value.contains("..")
        || value.contains("@{")
        || value.bytes().any(|byte| byte <= b' ' || matches!(byte, b'~' | b'^' | b':' | b'?' | b'*' | b'[' | b'\\'))
    {
        bail!("invalid Git ref");
    }
    Ok(())
}
const RESERVED_GITHUB_OWNERS: &[&str] = &[
    "about",
    "apps",
    "collections",
    "customer-stories",
    "enterprise",
    "events",
    "explore",
    "features",
    "issues",
    "login",
    "marketplace",
    "new",
    "notifications",
    "organizations",
    "orgs",
    "pricing",
    "pulls",
    "search",
    "security",
    "settings",
    "signup",
    "sponsors",
    "team",
    "topics",
    "trending",
    "users",
];

fn is_repo_char(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')
}

fn push_unique_repo(out: &mut Vec<String>, candidate: &str) {
    let trimmed = candidate.trim_end_matches(['.', ',', ';', ':', ')', ']', '}', '\'', '"', '`']);
    let trimmed = trimmed.strip_suffix(".git").unwrap_or(trimmed);
    let Ok(valid) = validate_repo(trimmed) else {
        return;
    };
    let Some((owner, _)) = valid.split_once('/') else {
        return;
    };
    if RESERVED_GITHUB_OWNERS.iter().any(|reserved| owner.eq_ignore_ascii_case(reserved)) {
        return;
    }
    if !out.iter().any(|known| known.eq_ignore_ascii_case(valid)) {
        out.push(valid.to_string());
    }
}

pub fn extract_github_repos(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = text.to_ascii_lowercase();
    for prefix in ["https://github.com/", "http://github.com/", "ssh://git@github.com/", "git@github.com:"] {
        let mut cursor = 0;
        while let Some(offset) = lower[cursor..].find(prefix) {
            let start = cursor + offset + prefix.len();
            let rest = &text[start..];
            let end = rest
                .find(|c: char| c.is_whitespace() || matches!(c, ')' | ']' | '}' | '>' | '"' | '\'' | '`' | ',' | ';' | '?' | '#'))
                .unwrap_or(rest.len());
            let mut parts = rest[..end].trim_end_matches('/').splitn(3, '/');
            if let (Some(owner), Some(name)) = (parts.next(), parts.next()) {
                push_unique_repo(&mut out, &format!("{owner}/{name}"));
            }
            cursor = start;
        }
    }
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'/' && i > 0 && i + 1 < bytes.len() {
            let mut start = i;
            while start > 0 && is_repo_char(bytes[start - 1]) {
                start -= 1;
            }
            let mut end = i + 1;
            while end < bytes.len() && is_repo_char(bytes[end]) {
                end += 1;
            }
            let prev_ok = start == 0 || !matches!(bytes[start - 1], b'/' | b'@' | b':' | b'\\' | b'~');
            let next_ok = end == bytes.len() || bytes[end] != b'/';
            if prev_ok && next_ok && start < i && i + 1 < end {
                let candidate = &text[start..end];
                push_unique_repo(&mut out, candidate);
            }
            i = end;
        } else {
            i += 1;
        }
    }
    out
}

pub fn accessible_repo_match(candidate: &str, accessible: &[String]) -> Option<String> {
    let clean = github_repo(candidate).ok()?;
    for entry in accessible {
        let trimmed = entry.trim();
        if !trimmed.ends_with("/*") {
            if let Ok(known) = github_repo(trimmed) {
                if known.eq_ignore_ascii_case(&clean) {
                    return Some(known);
                }
            }
        }
    }
    for entry in accessible {
        let trimmed = entry.trim();
        if trimmed.ends_with("/*") && crate::world::repo_matches(trimmed, &clean) {
            return Some(clean);
        }
    }
    None
}

pub fn infer_accessible_repo(texts: &[&str], accessible: &[String]) -> Option<String> {
    if accessible.is_empty() {
        return None;
    }
    let mut matched: Vec<String> = Vec::new();
    for text in texts {
        for candidate in extract_github_repos(text) {
            if let Some(canonical) = accessible_repo_match(&candidate, accessible) {
                if !matched.iter().any(|known| known.eq_ignore_ascii_case(&canonical)) {
                    matched.push(canonical);
                }
            }
        }
    }
    (matched.len() == 1).then(|| matched.remove(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repos_must_be_plain_owner_name() {
        assert!(validate_repo("acme/castle").is_ok());
        assert!(validate_repo("owner/../../repo").is_err());
        assert!(validate_repo("a/..").is_err());
        assert!(validate_repo("a/.").is_err());
        assert!(validate_repo("-x/repo").is_err());
        assert!(validate_repo("https://github.com/a/b").is_err());
        assert_eq!(github_repo("https://github.com/a/b.git").unwrap(), "a/b");
        assert_eq!(github_repo("a/b").unwrap(), "a/b");
        assert!(github_repo("https://evil.example/x/--config=core.fsmonitor=sh").is_err());
        assert!(github_repo("https://github.com/a/--upload-pack=x").is_err());
    }

    #[test]
    fn refs_cannot_be_options() {
        assert!(validate_git_ref("world/task-42").is_ok());
        assert!(validate_git_ref("--upload-pack=bad").is_err());
        assert!(validate_git_ref("a..b").is_err());
        assert!(validate_git_ref("a b").is_err());
    }

    #[test]
    fn tracked_pull_requests_keep_repo_and_number_together() {
        let tracked = TrackedPr::parse("https://github.com/Acme/App/pull/21").unwrap();
        assert_eq!(tracked.repo(), "Acme/App");
        assert_eq!(tracked.number(), 21);
        assert_eq!(tracked.url(), "https://github.com/Acme/App/pull/21");
        assert!(tracked.same_identity(TrackedPr::parse("https://github.com/acme/app/pull/21").unwrap()));
        assert!(!tracked.same_identity(TrackedPr::parse("https://github.com/other/app/pull/21").unwrap()));
        assert!(TrackedPr::parse("https://github.com/acme/app/pull/0").is_none());
        assert!(TrackedPr::parse("https://github.com/acme/app/pull/021").is_none());
        assert!(TrackedPr::parse("https://github.com/acme/app/pull/2147483648").is_none());
        assert!(TrackedPr::parse("https://github.com/acme/app/pull/21/files").is_none());
    }
    #[test]
    fn infers_single_accessible_repo_and_rejects_ambiguous_or_unauthorized() {
        let accessible = vec![
            "acme/castle".to_string(),
            "acme/lamp".to_string(),
            "acme-labs/*".to_string(),
        ];
        assert_eq!(
            infer_accessible_repo(&["Fix bug in https://github.com/acme/castle/pull/124"], &accessible).as_deref(),
            Some("acme/castle"),
        );
        assert_eq!(
            infer_accessible_repo(&["Check acme-labs/infra#22637 and fix yes/no toggle"], &accessible).as_deref(),
            Some("acme-labs/infra"),
        );
        assert_eq!(
            infer_accessible_repo(&["Sync acme/castle and acme/lamp"], &accessible),
            None,
        );
        assert_eq!(
            infer_accessible_repo(&["Check https://github.com/stranger/secret/issues/1"], &accessible),
            None,
        );
        assert_eq!(
            infer_accessible_repo(&["Inspect api/src/routes/tasks.rs only"], &accessible),
            None,
        );
        assert_eq!(
            infer_accessible_repo(&["Open https://github.com/settings/tokens"], &accessible),
            None,
        );
        assert_eq!(
            accessible_repo_match("https://github.com/acme/castle.git", &accessible).as_deref(),
            Some("acme/castle"),
        );
        assert_eq!(accessible_repo_match("other/private", &accessible), None);
    }
}
