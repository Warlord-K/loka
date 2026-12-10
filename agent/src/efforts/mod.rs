use loka_shared::effort::{Effort, EffortCatalog};
use loka_shared::world::{WorldAgent, WorldStore};
use serde_json::Value;

mod claude;
mod codex;
mod cursor;
mod omp;
mod opencode;

pub trait EffortDriver: Sync {
    fn cli(&self) -> &'static str;

    fn reported_by_cli(&self, _model: &Value) -> Option<Vec<Effort>> {
        None
    }

    fn aliases(&self, _model: &Value) -> Vec<String> {
        Vec::new()
    }

    fn available_efforts(&self, model: &str, reported: &EffortCatalog) -> Vec<Effort> {
        reported.get(self.cli(), model).unwrap_or_default()
    }
}

const DRIVERS: [&dyn EffortDriver; 5] = [&claude::Claude, &codex::Codex, &omp::Omp, &cursor::Cursor, &opencode::OpenCode];

pub fn driver(cli: &str) -> Option<&'static dyn EffortDriver> {
    DRIVERS.into_iter().find(|driver| driver.cli() == cli)
}

pub fn available_efforts(cli: &str, model: &str, reported: &EffortCatalog) -> Vec<Effort> {
    driver(cli).map(|driver| driver.available_efforts(model, reported)).unwrap_or_default()
}

pub fn keep_valid(saved: Option<&str>, cli: &str, model: &str, reported: &EffortCatalog) -> Option<String> {
    loka_shared::effort::keep_valid(saved, &available_efforts(cli, model, reported))
}

pub async fn catalog_for(store: &WorldStore, agent: &WorldAgent, capabilities: Option<&Value>) -> anyhow::Result<EffortCatalog> {
    let mut catalog = capabilities.map(EffortCatalog::from_capabilities).unwrap_or_default();
    if let Some(config) = store.omp_config(agent.id).await? {
        for (selector, efforts) in omp::from_config(&config) {
            catalog.insert("omp", &selector, &efforts);
            if let Some((_, bare)) = selector.split_once('/') {
                catalog.insert_missing("omp", bare, &efforts);
            }
        }
    }
    Ok(catalog)
}

pub async fn applicable(store: &WorldStore, agent: &WorldAgent, cli: &str, model: &str, capabilities: Option<&Value>) -> Option<String> {
    let saved = agent.effort.as_deref()?;
    let reported = catalog_for(store, agent, capabilities).await.ok()?;
    keep_valid(Some(saved), cli, model, &reported)
}

pub const CLEAR_WORDS: [&str; 3] = ["default", "auto", "none"];

pub fn change(
    saved: Option<&str>,
    requested: Option<&Value>,
    cli: &str,
    model: &str,
    target_changed: bool,
    reported: &EffortCatalog,
) -> Result<Option<Value>, String> {
    match requested {
        Some(Value::Null) => Ok(Some(Value::Null)),
        Some(Value::String(raw)) => {
            let word = raw.trim().to_ascii_lowercase();
            if word.is_empty() || CLEAR_WORDS.contains(&word.as_str()) {
                return Ok(Some(Value::Null));
            }
            let valid = available_efforts(cli, model, reported);
            loka_shared::effort::check(cli, model, &word, &valid)
                .map(|effort| Some(Value::String(effort.as_str().to_string())))
                .map_err(|error| format!("{error}. Use default to go back to the CLI's own setting"))
        }
        Some(_) => Err("effort must be a level name or null".to_string()),
        None if target_changed && saved.is_some() => Ok(keep_valid(saved, cli, model, reported).is_none().then_some(Value::Null)),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn catalog(value: Value) -> EffortCatalog {
        EffortCatalog::from_capabilities(&json!({ "efforts": value }))
    }

    #[test]
    fn nothing_is_offered_for_a_model_the_device_has_not_reported() {
        let none = EffortCatalog::default();
        for (cli, model) in [("claude", "opus"), ("codex", "gpt-5.5"), ("omp", "fal/kimi-k3"), ("cursor", "auto"), ("opencode", "x/y"), ("grok", "grok-build")] {
            assert!(available_efforts(cli, model, &none).is_empty(), "{cli}");
        }
    }

    #[test]
    fn every_driver_answers_for_the_model_asked_or_the_any_model_entry() {
        let reported = catalog(json!({
            "claude": { "haiku": [], "opus": ["low", "max"], "*": ["low"] },
            "codex": { "gpt-6.1-sol": ["minimal", "low", "xhigh"] },
            "omp": { "fal/glm-5.3": ["low", "high", "max"] }
        }));
        assert!(available_efforts("claude", "haiku", &reported).is_empty());
        assert_eq!(available_efforts("claude", "opus", &reported), [Effort::Low, Effort::Max]);
        assert_eq!(available_efforts("claude", "claude-sonnet-9", &reported), [Effort::Low]);
        assert_eq!(available_efforts("codex", "gpt-6.1-sol", &reported), [Effort::Minimal, Effort::Low, Effort::XHigh]);
        assert!(available_efforts("codex", "gpt-other", &reported).is_empty());
        assert_eq!(available_efforts("omp", "fal/glm-5.3", &reported), [Effort::Low, Effort::High, Effort::Max]);
        assert!(available_efforts("omp", "fal/unlisted", &reported).is_empty());
    }

    #[test]
    fn efforts_the_cli_does_not_report_for_cursor_and_opencode_are_ignored() {
        let reported = catalog(json!({ "cursor": { "auto": ["low"] }, "opencode": { "*": ["high"] } }));
        assert!(available_efforts("cursor", "auto", &reported).is_empty());
        assert!(available_efforts("opencode", "a/b", &reported).is_empty());
    }

    fn validate(cli: &str, model: &str, raw: &str, reported: &EffortCatalog) -> Result<Effort, String> {
        loka_shared::effort::check(cli, model, raw, &available_efforts(cli, model, reported))
    }

    #[test]
    fn validation_checks_against_the_drivers_own_list() {
        let reported = catalog(json!({ "claude": { "opus": ["low", "high"] }, "codex": { "gpt-5.5": ["low", "medium", "high"] } }));
        assert_eq!(validate("claude", "opus", "high", &reported), Ok(Effort::High));
        let refused = validate("claude", "opus", "max", &reported).unwrap_err();
        assert!(refused.contains("Use one of: low, high"), "{refused}");
        assert_eq!(validate("codex", "gpt-5.5", "minimal", &reported).unwrap_err(), "codex gpt-5.5 does not support minimal effort. Use one of: low, medium, high");
        assert_eq!(validate("cursor", "auto", "low", &reported).unwrap_err(), "cursor has no effort setting for auto on this device");
    }

    #[test]
    fn changes_are_checked_cleared_or_dropped_with_the_target() {
        let reported = catalog(json!({ "claude": { "opus": ["low", "high", "max"], "haiku": ["low"] } }));
        let set = |raw: &str, model: &str| change(None, Some(&json!(raw)), "claude", model, false, &reported);
        assert_eq!(set("HIGH", "opus"), Ok(Some(json!("high"))));
        assert_eq!(set("default", "opus"), Ok(Some(Value::Null)));
        assert_eq!(change(Some("low"), Some(&Value::Null), "claude", "opus", false, &reported), Ok(Some(Value::Null)));
        let refused = set("max", "haiku").unwrap_err();
        assert!(refused.contains("Use one of: low") && refused.contains("default"), "{refused}");
        assert!(set("turbo", "haiku").unwrap_err().contains("Use one of: low"));
        assert!(change(None, Some(&json!(3)), "claude", "opus", false, &reported).is_err());
        assert_eq!(change(Some("max"), None, "claude", "haiku", true, &reported), Ok(Some(Value::Null)));
        assert_eq!(change(Some("max"), None, "claude", "opus", true, &reported), Ok(None));
        assert_eq!(change(Some("max"), None, "cursor", "auto", true, &reported), Ok(Some(Value::Null)));
        assert_eq!(change(Some("max"), None, "claude", "unlisted", true, &reported), Ok(Some(Value::Null)));
        assert_eq!(change(Some("max"), None, "claude", "haiku", false, &reported), Ok(None));
        assert_eq!(change(None, None, "claude", "haiku", true, &reported), Ok(None));
        assert_eq!(
            change(None, Some(&json!("low")), "cursor", "auto", false, &reported).unwrap_err(),
            "cursor has no effort setting for auto on this device. Use default to go back to the CLI's own setting"
        );
    }

    #[test]
    fn a_saved_effort_is_dropped_when_the_new_model_does_not_list_it() {
        let reported = catalog(json!({ "claude": { "opus": ["low", "high", "max"], "haiku": ["low", "high"] } }));
        assert_eq!(keep_valid(Some("max"), "claude", "opus", &reported).as_deref(), Some("max"));
        assert_eq!(keep_valid(Some("max"), "claude", "haiku", &reported), None);
        assert_eq!(keep_valid(Some("high"), "cursor", "auto", &reported), None);
        assert_eq!(keep_valid(None, "claude", "opus", &reported), None);
    }
}
