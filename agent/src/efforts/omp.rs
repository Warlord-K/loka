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

pub fn from_config(models_yml: &str) -> Vec<(String, Vec<Effort>)> {
    let Ok(config) = serde_yaml::from_str::<serde_yaml::Value>(models_yml) else {
        return Vec::new();
    };
    let Some(providers) = config.get("providers").and_then(serde_yaml::Value::as_mapping) else {
        return Vec::new();
    };
    providers
        .iter()
        .filter_map(|(name, provider)| Some((name.as_str()?, provider.get("models")?.as_sequence()?)))
        .flat_map(|(provider, models)| {
            models.iter().filter_map(move |model| {
                let id = model.get("id")?.as_str()?;
                let listed = model.get("thinking").and_then(|thinking| thinking.get("efforts")).and_then(serde_yaml::Value::as_sequence);
                let efforts = match (listed, model.get("reasoning").and_then(serde_yaml::Value::as_bool)) {
                    (Some(levels), _) => Effort::parse_all(levels.iter().filter_map(serde_yaml::Value::as_str)),
                    (None, Some(false)) => Vec::new(),
                    (None, _) => return None,
                };
                Some((format!("{provider}/{id}"), efforts))
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn reads_the_levels_an_agents_own_model_config_lists() {
        let yml = "providers:\n  google-vertex:\n    models:\n      - id: gemini-4-neon\n        reasoning: true\n        thinking:\n          mode: google-level\n          efforts: [low, medium, high]\n      - id: plain\n        reasoning: false\n      - id: silent\n        reasoning: true\n";
        assert_eq!(
            from_config(yml),
            [("google-vertex/gemini-4-neon".to_string(), vec![Effort::Low, Effort::Medium, Effort::High]), ("google-vertex/plain".to_string(), Vec::new())]
        );
        assert!(from_config("not: [valid").is_empty());
    }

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
