use loka_shared::effort::Effort;
use serde_json::Value;

use super::EffortDriver;

pub struct Omp;

impl EffortDriver for Omp {
    fn cli(&self) -> &'static str {
        "omp"
    }

    fn reported_by_cli(&self, model: &Value) -> Option<Vec<Effort>> {
        if model.get("reasoning").and_then(Value::as_bool) == Some(false) {
            return Some(Vec::new());
        }
        let levels = model.get("thinking")?.as_array()?;
        Some(Effort::parse_all(levels.iter().filter_map(Value::as_str)))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_the_thinking_levels_of_each_model() {
        let glm = json!({ "selector": "fal/glm-5.3", "reasoning": true, "thinking": ["low", "high", "max"] });
        let plain = json!({ "selector": "fal/flux-text", "reasoning": false });
        let unlisted = json!({ "selector": "fal/other", "reasoning": true });
        assert_eq!(Omp.reported_by_cli(&glm), Some(vec![Effort::Low, Effort::High, Effort::Max]));
        assert_eq!(Omp.reported_by_cli(&plain), Some(Vec::new()));
        assert_eq!(Omp.reported_by_cli(&unlisted), None);
    }
}
