use crate::world::WorldRule;

pub const ENV: &str = "LOKA_APPROVED_ACTIONS";
pub const SCOPE: &str = "allow";
const MAX_BYTES: usize = 48_000;

pub struct Approved {
    pub actions: Vec<String>,
    pub left_out: usize,
}

pub fn from_rules(rules: &[WorldRule]) -> Approved {
    within_budget(rules.iter().filter(|rule| rule.enabled && rule.scope == SCOPE).map(|rule| rule.body.as_str()))
}

fn within_budget<'a>(bodies: impl Iterator<Item = &'a str>) -> Approved {
    let mut used = 0;
    let mut approved = Approved { actions: Vec::new(), left_out: 0 };
    for body in bodies.map(str::trim).filter(|body| !body.is_empty()) {
        if used + body.len() > MAX_BYTES {
            approved.left_out += 1;
            continue;
        }
        used += body.len();
        approved.actions.push(body.to_string());
    }
    approved
}

pub fn classifier_entry(action: &str) -> String {
    format!(
        "Owner Approved: the person who owns this agent saved this as a standing approval, so it counts as their explicit request whenever the task needs it: {}. This approval covers only the action it names; every rule about credentials, sensitive data and exfiltration still applies to what the action touches.",
        action.trim().trim_end_matches('.')
    )
}

pub fn parse_env(value: &str) -> Vec<String> {
    let actions = serde_json::from_str::<Vec<String>>(value).unwrap_or_default();
    within_budget(actions.iter().map(String::as_str)).actions
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use uuid::Uuid;

    fn rule(scope: &str, body: &str, enabled: bool) -> WorldRule {
        WorldRule { id: Uuid::new_v4(), user_id: None, scope: scope.into(), body: body.into(), enabled, position: 0, created_at: Utc::now(), updated_at: Utc::now(), github_repos: Vec::new(), model: None }
    }

    #[test]
    fn only_enabled_allow_rules_become_approvals() {
        let rules = [rule("allow", " Delete folders under /tmp the quest made ", true), rule("allow", "off", false), rule("work", "no comments", true)];
        assert_eq!(from_rules(&rules).actions, vec!["Delete folders under /tmp the quest made".to_string()]);
        assert_eq!(parse_env(&serde_json::to_string(&from_rules(&rules).actions).unwrap()), from_rules(&rules).actions);
        assert!(parse_env("not json").is_empty());
        assert!(classifier_entry("Run scripts in ./scripts.").contains("Run scripts in ./scripts. This approval"));
    }

    #[test]
    fn long_and_late_approvals_arrive_whole() {
        let long = format!("Run the restore steps {}", "on node a, then node b. ".repeat(100));
        let mut rules: Vec<WorldRule> = (0..60).map(|i| rule("allow", &format!("Approval number {i}"), true)).collect();
        rules.push(rule("allow", &long, true));
        let approved = from_rules(&rules);
        assert_eq!((approved.actions.len(), approved.left_out), (61, 0), "no count cap");
        assert_eq!(approved.actions.last(), Some(&long.trim().to_string()), "never cut inside a rule");
        assert_eq!(parse_env(&serde_json::to_string(&approved.actions).unwrap()), approved.actions);
        let huge: Vec<WorldRule> = (0..3).map(|i| rule("allow", &format!("{i}{}", "x".repeat(MAX_BYTES / 2)), true)).collect();
        let over = from_rules(&huge);
        assert_eq!((over.actions.len(), over.left_out), (1, 2), "whole rules until the budget, the rest counted");
    }
}
