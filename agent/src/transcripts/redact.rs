use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use loka_shared::redaction::{is_identifier, Redactor, MASK, MIN_SECRET_BYTES};
use loka_shared::transcripts::TranscriptResponse;
use regex_lite::Regex;
use uuid::Uuid;

static ACTIVE_JOB_SECRETS: LazyLock<Mutex<HashMap<Uuid, Arc<[String]>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub struct ActiveJobSecretsGuard(Uuid);

impl ActiveJobSecretsGuard {
    pub fn register(lease_id: Uuid, redactor: &Redactor) -> Self {
        let values: Arc<[String]> = redactor
            .values()
            .iter()
            .filter(|v| v.len() >= MIN_SECRET_BYTES && !is_identifier(v))
            .cloned()
            .collect::<Vec<_>>()
            .into();
        ACTIVE_JOB_SECRETS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(lease_id, values);
        Self(lease_id)
    }
}

impl Drop for ActiveJobSecretsGuard {
    fn drop(&mut self) {
        ACTIVE_JOB_SECRETS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.0);
    }
}

pub fn active_job_secrets() -> Vec<String> {
    let guard = ACTIVE_JOB_SECRETS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut out = Vec::new();
    for list in guard.values() {
        out.extend(list.iter().cloned());
    }
    out
}

struct SecretPatterns {
    direct: Vec<Regex>,
    bearer: Regex,
}

static PATTERNS: LazyLock<SecretPatterns> = LazyLock::new(|| {
    let direct = [
        r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        r"sk-ant-[A-Za-z0-9_-]{12,}",
        r"sk-(?:proj|svcacct|live)-[A-Za-z0-9_-]{12,}",
        r"(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}",
        r"github_pat_[A-Za-z0-9_]{20,}",
        r"xox[bpoas]-[A-Za-z0-9-]{10,}",
        r"AIza[0-9A-Za-z_-]{20,}",
        r"(?:AKIA|ASIA)[0-9A-Z]{16}",
        r"eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
    ]
    .into_iter()
    .map(|pat| Regex::new(pat).expect("valid secret regex"))
    .collect();
    let bearer = Regex::new(r"(?i)(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})").expect("valid bearer regex");
    SecretPatterns { direct, bearer }
});

pub struct Layer1Redactor {
    literals: Redactor,
}

impl Layer1Redactor {
    pub fn for_runner(runner_token: Option<&str>, extra: &[String]) -> Self {
        let mut values: Vec<String> = crate::cli::host_secrets()
            .iter()
            .filter(|value| !is_identifier(value))
            .cloned()
            .collect();
        values.extend(active_job_secrets());
        if let Some(token) = runner_token.filter(|t| t.len() >= MIN_SECRET_BYTES && !is_identifier(t)) {
            values.push(token.to_string());
        }
        for value in extra {
            if value.len() >= MIN_SECRET_BYTES && !is_identifier(value) {
                values.push(value.clone());
            }
        }
        Self { literals: Redactor::new(values) }
    }

    #[cfg(test)]
    pub fn new_with_values<S: AsRef<str>>(values: impl IntoIterator<Item = S>) -> Self {
        let filtered: Vec<String> = values
            .into_iter()
            .map(|v| v.as_ref().to_string())
            .filter(|v| v.len() >= MIN_SECRET_BYTES && !is_identifier(v))
            .collect();
        Self { literals: Redactor::new(filtered) }
    }

    pub fn redact(&self, text: &str) -> String {
        redact_secret_patterns(&self.literals.redact(text))
    }
}

pub fn redact_secret_patterns(text: &str) -> String {
    let mut out = text.to_string();
    for regex in &PATTERNS.direct {
        if regex.is_match(&out) {
            out = regex
                .replace_all(&out, |caps: &regex_lite::Captures<'_>| {
                    let matched = caps.get(0).map(|m| m.as_str()).unwrap_or_default();
                    if is_identifier(matched) {
                        matched.to_string()
                    } else {
                        MASK.to_string()
                    }
                })
                .into_owned();
        }
    }
    if PATTERNS.bearer.is_match(&out) {
        out = PATTERNS
            .bearer
            .replace_all(&out, |caps: &regex_lite::Captures<'_>| {
                let prefix = caps.get(1).map(|m| m.as_str()).unwrap_or("Bearer ");
                let token = caps.get(2).map(|m| m.as_str()).unwrap_or_default();
                if is_identifier(token) {
                    format!("{prefix}{token}")
                } else {
                    format!("{prefix}{MASK}")
                }
            })
            .into_owned();
    }
    out
}

impl Layer1Redactor {

    pub fn redact_response(&self, response: &mut TranscriptResponse) {
        response.redact_with(|text| self.redact(text));
    }
}
