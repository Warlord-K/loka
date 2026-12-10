use loka_shared::effort::Effort;
use serde_json::Value;

use super::EffortDriver;

pub struct Codex;

impl EffortDriver for Codex {
    fn cli(&self) -> &'static str {
        "codex"
    }

    fn reported_by_cli(&self, model: &Value) -> Option<Vec<Effort>> {
        let options = model.get("supportedReasoningEfforts")?.as_array()?;
        Some(Effort::parse_all(options.iter().filter_map(|option| option.get("reasoningEffort")?.as_str())))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_the_reasoning_efforts_each_model_lists() {
        let sol = json!({ "model": "gpt-6.1-sol", "defaultReasoningEffort": "medium", "supportedReasoningEfforts": [
            { "reasoningEffort": "low", "description": "Fast" },
            { "reasoningEffort": "medium", "description": "Balanced" },
            { "reasoningEffort": "xhigh", "description": "Deep" },
            { "reasoningEffort": "none", "description": "Off" }
        ]});
        assert_eq!(Codex.reported_by_cli(&sol), Some(vec![Effort::Low, Effort::Medium, Effort::XHigh]));
        assert_eq!(Codex.reported_by_cli(&json!({ "model": "x" })), None);
    }
}
