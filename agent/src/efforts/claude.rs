use loka_shared::effort::Effort;
use serde_json::Value;

use super::EffortDriver;

pub struct Claude;

impl EffortDriver for Claude {
    fn cli(&self) -> &'static str {
        "claude"
    }

    fn reported_by_cli(&self, model: &Value) -> Option<Vec<Effort>> {
        if model.get("supportsEffort").and_then(Value::as_bool) == Some(false) {
            return Some(Vec::new());
        }
        let levels = model.get("supportedEffortLevels")?.as_array()?;
        Some(Effort::parse_all(levels.iter().filter_map(Value::as_str)))
    }

    fn aliases(&self, model: &Value) -> Vec<String> {
        model.get("resolvedModel").and_then(Value::as_str).map(String::from).into_iter().collect()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_the_levels_each_model_supports() {
        let opus = json!({ "value": "opus", "supportsEffort": true, "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"] });
        let haiku = json!({ "value": "haiku", "supportsEffort": true, "supportedEffortLevels": ["low", "high", "future"] });
        let plain = json!({ "value": "old", "supportsEffort": false });
        let silent = json!({ "value": "new" });
        assert_eq!(Claude.reported_by_cli(&opus).unwrap().len(), 5);
        assert_eq!(Claude.reported_by_cli(&haiku), Some(vec![Effort::Low, Effort::High]));
        assert_eq!(Claude.reported_by_cli(&plain), Some(Vec::new()));
        assert_eq!(Claude.reported_by_cli(&silent), None);
        assert_eq!(Claude.aliases(&json!({ "value": "opus", "resolvedModel": "claude-opus-5-5" })), ["claude-opus-5-5"]);
        assert!(Claude.aliases(&silent).is_empty());
    }
}
