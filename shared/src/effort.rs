use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

pub const ANY_MODEL: &str = "*";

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
    pub const ALL: [Effort; 6] = [Effort::Minimal, Effort::Low, Effort::Medium, Effort::High, Effort::XHigh, Effort::Max];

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

pub fn names(efforts: &[Effort]) -> String {
    efforts.iter().map(|effort| effort.as_str()).collect::<Vec<_>>().join(", ")
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct EffortCatalog {
    by_cli: Map<String, Value>,
}

impl EffortCatalog {
    pub fn from_capabilities(capabilities: &Value) -> Self {
        let by_cli = capabilities.get("efforts").and_then(Value::as_object).cloned().unwrap_or_default();
        Self { by_cli }
    }

    pub fn reports(&self, cli: &str) -> bool {
        self.by_cli.get(cli).is_some_and(Value::is_object)
    }

    pub fn get(&self, cli: &str, model: &str) -> Option<Vec<Effort>> {
        let models = self.by_cli.get(cli)?.as_object()?;
        let listed = models.get(model.trim()).or_else(|| models.get(ANY_MODEL))?;
        Some(Effort::parse_all(listed.as_array()?.iter().filter_map(Value::as_str)))
    }

    pub fn insert_missing(&mut self, cli: &str, model: &str, efforts: &[Effort]) {
        if self.by_cli.get(cli).and_then(Value::as_object).is_some_and(|models| models.contains_key(model)) {
            return;
        }
        self.insert(cli, model, efforts);
    }

    pub fn insert(&mut self, cli: &str, model: &str, efforts: &[Effort]) {
        let models = self.by_cli.entry(cli.to_string()).or_insert_with(|| json!({}));
        if let Some(models) = models.as_object_mut() {
            models.insert(model.to_string(), json!(efforts.iter().map(|e| e.as_str()).collect::<Vec<_>>()));
        }
    }

    pub fn to_value(&self) -> Value {
        Value::Object(self.by_cli.clone())
    }
}

pub fn check(cli: &str, model: &str, raw: &str, available: &[Effort]) -> Result<Effort, String> {
    if available.is_empty() {
        return Err(format!("{cli} has no effort setting for {model} on this device"));
    }
    let Some(effort) = Effort::parse(raw) else {
        return Err(format!("{} is not an effort level for {cli} {model}. Use one of: {}", raw.trim(), names(available)));
    };
    if !available.contains(&effort) {
        return Err(format!("{cli} {model} does not support {effort} effort. Use one of: {}", names(available)));
    }
    Ok(effort)
}

pub fn keep_valid(current: Option<&str>, available: &[Effort]) -> Option<String> {
    let effort = Effort::parse(current?)?;
    available.contains(&effort).then(|| effort.as_str().to_string())
}

pub fn first_set(explicit: Option<String>, saved: Option<&str>, fallback: impl FnOnce() -> Option<String>) -> Option<String> {
    explicit.or_else(|| saved.and_then(Effort::parse).map(|e| e.as_str().to_string())).or_else(fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_parse_in_order_and_drop_unknown_names() {
        assert_eq!(Effort::parse(" XHigh "), Some(Effort::XHigh));
        assert_eq!(Effort::parse("turbo"), None);
        assert_eq!(Effort::parse_all(["high", "low", "bogus", "high", "none"]), [Effort::Low, Effort::High]);
        assert_eq!(serde_json::to_string(&Effort::XHigh).unwrap(), "\"xhigh\"");
    }

    #[test]
    fn catalog_prefers_the_model_then_the_any_model_entry() {
        let caps = json!({ "efforts": {
            "claude": { "opus": ["low", "high", "max"], "*": ["low", "medium"] },
            "cursor": {}
        }});
        let catalog = EffortCatalog::from_capabilities(&caps);
        assert_eq!(catalog.get("claude", "opus"), Some(vec![Effort::Low, Effort::High, Effort::Max]));
        assert_eq!(catalog.get("claude", "sonnet"), Some(vec![Effort::Low, Effort::Medium]));
        assert_eq!(catalog.get("cursor", "gpt-5"), None);
        assert!(catalog.reports("cursor") && !catalog.reports("codex"));
        assert_eq!(EffortCatalog::from_capabilities(&json!({})).get("claude", "opus"), None);
    }

    #[test]
    fn check_names_the_valid_levels() {
        let available = [Effort::Low, Effort::High];
        assert_eq!(check("claude", "opus", " HIGH ", &available), Ok(Effort::High));
        let unsupported = check("claude", "opus", "max", &available).unwrap_err();
        assert!(unsupported.contains("does not support max") && unsupported.ends_with("low, high"), "{unsupported}");
        let unknown = check("claude", "opus", "turbo", &available).unwrap_err();
        assert!(unknown.ends_with("Use one of: low, high"), "{unknown}");
        assert_eq!(check("cursor", "auto", "low", &[]).unwrap_err(), "cursor has no effort setting for auto on this device");
    }

    #[test]
    fn insert_missing_never_overwrites_a_model() {
        let mut catalog = EffortCatalog::default();
        catalog.insert("omp", "fal/a", &[Effort::Low]);
        catalog.insert_missing("omp", "fal/a", &[Effort::Max]);
        catalog.insert_missing("omp", "a", &[Effort::High]);
        assert_eq!(catalog.get("omp", "fal/a"), Some(vec![Effort::Low]));
        assert_eq!(catalog.get("omp", "a"), Some(vec![Effort::High]));
    }

    #[test]
    fn a_saved_effort_survives_only_while_it_is_listed() {
        assert_eq!(keep_valid(Some("high"), &[Effort::Low, Effort::High]).as_deref(), Some("high"));
        assert_eq!(keep_valid(Some("max"), &[Effort::Low, Effort::High]), None);
        assert_eq!(keep_valid(Some("high"), &[]), None);
        assert_eq!(keep_valid(None, &[Effort::Low]), None);
    }

    #[test]
    fn explicit_choice_beats_the_agent_effort_which_beats_the_default() {
        let default = || Some("medium".to_string());
        assert_eq!(first_set(Some("low".into()), Some("high"), default).as_deref(), Some("low"));
        assert_eq!(first_set(None, Some("high"), default).as_deref(), Some("high"));
        assert_eq!(first_set(None, Some("bogus"), default).as_deref(), Some("medium"));
        assert_eq!(first_set(None, None, || None), None);
    }
}
