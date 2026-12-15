use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    Minimal,
    Low,
    Medium,
    High,
    #[serde(rename = "xhigh")]
    XHigh,
    Max,
}

impl Effort {
    pub const ALL: [Effort; 6] = [
        Effort::Minimal,
        Effort::Low,
        Effort::Medium,
        Effort::High,
        Effort::XHigh,
        Effort::Max,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Effort::Minimal => "minimal",
            Effort::Low => "low",
            Effort::Medium => "medium",
            Effort::High => "high",
            Effort::XHigh => "xhigh",
            Effort::Max => "max",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        let raw = raw.trim().to_ascii_lowercase();
        Self::ALL.into_iter().find(|effort| effort.as_str() == raw)
    }

    pub fn parse_all<'a>(raw: impl IntoIterator<Item = &'a str>) -> Vec<Effort> {
        let mut found: Vec<Effort> = raw.into_iter().filter_map(Self::parse).collect();
        found.sort();
        found.dedup();
        found
    }
}

impl fmt::Display for Effort {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct EffortCatalog {
    by_cli: Map<String, Value>,
}

impl EffortCatalog {
    pub fn from_capabilities(capabilities: &Value) -> Self {
        let by_cli = capabilities
            .get("efforts")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        Self { by_cli }
    }

    pub fn merge_capabilities(&mut self, capabilities: &Value) {
        let Some(by_cli) = capabilities.get("efforts").and_then(Value::as_object) else {
            return;
        };
        for (cli, models) in by_cli {
            let Some(models) = models.as_object() else {
                continue;
            };
            for (model, levels) in models {
                let Some(arr) = levels.as_array() else {
                    continue;
                };
                let parsed = Effort::parse_all(arr.iter().filter_map(Value::as_str));
                self.insert_missing(cli, model, &parsed);
            }
        }
    }

    pub fn get(&self, cli: &str, model: &str) -> Option<Vec<Effort>> {
        let models = self.by_cli.get(cli)?.as_object()?;
        let trimmed = model.trim();
        let listed = models
            .get(trimmed)
            .or_else(|| {
                models
                    .iter()
                    .find(|(key, _)| key.eq_ignore_ascii_case(trimmed))
                    .map(|(_, value)| value)
            })?;
        Some(Effort::parse_all(listed.as_array()?.iter().filter_map(Value::as_str)))
    }

    pub fn insert_missing(&mut self, cli: &str, model: &str, efforts: &[Effort]) {
        if self
            .by_cli
            .get(cli)
            .and_then(Value::as_object)
            .is_some_and(|models| models.contains_key(model))
        {
            return;
        }
        self.insert(cli, model, efforts);
    }

    pub fn insert(&mut self, cli: &str, model: &str, efforts: &[Effort]) {
        let models = self.by_cli.entry(cli.to_string()).or_insert_with(|| json!({}));
        if let Some(models) = models.as_object_mut() {
            models.insert(
                model.to_string(),
                json!(efforts.iter().map(|e| e.as_str()).collect::<Vec<_>>()),
            );
        }
    }

    pub fn clear_cli(&mut self, cli: &str) {
        self.by_cli.remove(cli);
    }

    pub fn to_value(&self) -> Value {
        Value::Object(self.by_cli.clone())
    }
}

pub fn available_efforts(cli: &str, model: &str, reported: &EffortCatalog) -> Vec<Effort> {
    if matches!(cli, "cursor" | "opencode") {
        return Vec::new();
    }
    if let Some(levels) = reported.get(cli, model) {
        return levels;
    }
    Effort::parse_all(crate::backends::supported_efforts(cli, model).iter().copied())
}

pub fn clamp_effort_with_catalog(
    cli: &str,
    model: &str,
    effort: Option<&str>,
    reported: &EffortCatalog,
) -> Option<String> {
    let effort = effort?;
    let available = available_efforts(cli, model, reported);
    let refs: Vec<&str> = available.iter().map(|level| level.as_str()).collect();
    crate::backends::clamp_effort_against(effort, &refs)
}

pub fn parse_agent_reasoning_effort_with_catalog(
    raw: Option<&Value>,
    cli: &str,
    model: &str,
    reported: &EffortCatalog,
) -> std::result::Result<Option<Option<String>>, String> {
    let Some(value) = raw else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(Some(None));
    }
    let Some(text) = value.as_str() else {
        return Err(crate::backends::REASONING_EFFORT_ERROR.to_string());
    };
    let trimmed = text.trim().to_ascii_lowercase();
    if trimmed.is_empty() || matches!(trimmed.as_str(), "default" | "inherit" | "none" | "auto") {
        return Ok(Some(None));
    }
    if !crate::backends::AGENT_REASONING_EFFORTS.contains(&trimmed.as_str()) {
        return Err(crate::backends::REASONING_EFFORT_ERROR.to_string());
    }
    Ok(Some(clamp_effort_with_catalog(cli, model, Some(&trimmed), reported)))
}

pub fn first_set(
    explicit: Option<String>,
    saved: Option<&str>,
    fallback: impl FnOnce() -> Option<String>,
) -> Option<String> {
    explicit
        .or_else(|| saved.and_then(Effort::parse).map(|e| e.as_str().to_string()))
        .or_else(fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_parse_in_order_and_drop_unknown_names() {
        assert_eq!(Effort::parse(" XHigh "), Some(Effort::XHigh));
        assert_eq!(Effort::parse("turbo"), None);
        assert_eq!(
            Effort::parse_all(["high", "low", "bogus", "high", "none", "off"]),
            [Effort::Low, Effort::High]
        );
        assert_eq!(serde_json::to_string(&Effort::XHigh).unwrap(), "\"xhigh\"");
    }

    #[test]
    fn available_efforts_uses_reported_levels_and_falls_back_when_unlisted() {
        let caps = json!({
            "efforts": {
                "claude": { "opus": ["low", "medium", "high"], "haiku": [] },
                "codex": { "gpt-5.4": ["low", "high", "xhigh"] },
                "cursor": { "auto": ["low"] },
                "opencode": { "x/y": ["high"] },
                "omp": { "fal/glm-5.3": ["low", "high", "max"], "fal/plain": [] }
            }
        });
        let catalog = EffortCatalog::from_capabilities(&caps);
        assert_eq!(
            available_efforts("claude", "opus", &catalog),
            [Effort::Low, Effort::Medium, Effort::High]
        );
        assert!(available_efforts("claude", "haiku", &catalog).is_empty());
        assert_eq!(
            available_efforts("claude", "sonnet", &catalog),
            [Effort::Low, Effort::Medium, Effort::High, Effort::XHigh, Effort::Max]
        );
        assert_eq!(
            available_efforts("codex", "gpt-5.4", &catalog),
            [Effort::Low, Effort::High, Effort::XHigh]
        );
        assert_eq!(
            available_efforts("omp", "fal/glm-5.3", &catalog),
            [Effort::Low, Effort::High, Effort::Max]
        );
        assert!(available_efforts("omp", "fal/plain", &catalog).is_empty());
        assert_eq!(
            available_efforts("omp", "google-vertex/gemini-4-neon", &catalog),
            [Effort::Low, Effort::Medium, Effort::High]
        );
        assert!(available_efforts("cursor", "auto", &catalog).is_empty());
        assert!(available_efforts("opencode", "x/y", &catalog).is_empty());
    }

    #[test]
    fn clamp_and_parse_respect_catalog_and_clear_words() {
        let caps = json!({
            "efforts": {
                "claude": { "opus": ["low", "medium", "high"], "haiku": [] }
            }
        });
        let catalog = EffortCatalog::from_capabilities(&caps);
        assert_eq!(
            parse_agent_reasoning_effort_with_catalog(Some(&json!("max")), "claude", "opus", &catalog),
            Ok(Some(Some("high".to_string())))
        );
        assert_eq!(
            parse_agent_reasoning_effort_with_catalog(Some(&json!("high")), "claude", "haiku", &catalog),
            Ok(Some(None))
        );
        assert_eq!(
            parse_agent_reasoning_effort_with_catalog(Some(&json!("auto")), "claude", "opus", &catalog),
            Ok(Some(None))
        );
        assert_eq!(
            parse_agent_reasoning_effort_with_catalog(Some(&json!("default")), "claude", "opus", &catalog),
            Ok(Some(None))
        );
        assert!(
            parse_agent_reasoning_effort_with_catalog(Some(&json!("turbo")), "claude", "opus", &catalog).is_err()
        );
    }

    #[test]
    fn insert_missing_and_merge_never_overwrite_existing_models() {
        let mut catalog = EffortCatalog::default();
        catalog.insert("omp", "fal/a", &[Effort::Low]);
        catalog.insert_missing("omp", "fal/a", &[Effort::Max]);
        catalog.insert_missing("omp", "a", &[Effort::High]);
        catalog.merge_capabilities(&json!({
            "efforts": {
                "omp": { "fal/a": ["high"], "fal/b": ["medium", "high"] }
            }
        }));
        assert_eq!(catalog.get("omp", "fal/a"), Some(vec![Effort::Low]));
        assert_eq!(catalog.get("omp", "a"), Some(vec![Effort::High]));
        assert_eq!(catalog.get("omp", "fal/b"), Some(vec![Effort::Medium, Effort::High]));
    }

    #[test]
    fn explicit_choice_beats_saved_which_beats_fallback() {
        let fallback = || Some("medium".to_string());
        assert_eq!(first_set(Some("low".into()), Some("high"), fallback).as_deref(), Some("low"));
        assert_eq!(first_set(None, Some("high"), fallback).as_deref(), Some("high"));
        assert_eq!(first_set(None, Some("bogus"), fallback).as_deref(), Some("medium"));
        assert_eq!(first_set(None, None, || None), None);
    }
}
