use crate::world::WorldRule;

pub const ENV: &str = "LOKA_APPROVED_ACTIONS";
pub const SCOPE: &str = "allow";
const MAX_BYTES: usize = 48_000;

pub const SUMMARY_CHARS: usize = 140;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApprovalIndex {
    pub id: uuid::Uuid,
    pub summary: String,
}

pub struct Approved {
    pub actions: Vec<String>,
    pub left_out: usize,
    pub overflow: Vec<ApprovalIndex>,
}

pub fn summary_line(body: &str) -> String {
    let first = body.trim().lines().next().unwrap_or_default().trim();
    let sentence = first.find(". ").map(|end| &first[..=end]).unwrap_or(first);
    if sentence.chars().count() <= SUMMARY_CHARS {
        return sentence.to_string();
    }
    let cut: String = sentence.chars().take(SUMMARY_CHARS).collect();
    let words = cut.rsplit_once(' ').map(|(head, _)| head).unwrap_or(&cut);
    format!("{}...", words.trim_end_matches([',', ';', ':', ' ']))
}

pub fn from_rules(rules: &[WorldRule]) -> Approved {
    from_rules_with_brief(rules, None)
}

pub fn from_rules_with_brief(rules: &[WorldRule], brief: Option<&str>) -> Approved {
    let mut approvals: Vec<&WorldRule> = rules.iter().filter(|rule| rule.enabled && rule.scope == SCOPE && !rule.body.trim().is_empty()).collect();
    let brief_lower = brief.map(str::to_ascii_lowercase);
    let cited = |rule: &WorldRule| -> bool {
        let Some(text) = brief_lower.as_deref() else { return false };
        let id = rule.id.to_string();
        text.contains(&id) || text.contains(&id[..8])
    };
    let mut ordered = approvals.clone();
    ordered.sort_by(|a, b| {
        cited(b)
            .cmp(&cited(a))
            .then(b.updated_at.cmp(&a.updated_at))
            .then(b.created_at.cmp(&a.created_at))
    });
    let kept = within_budget(ordered.iter().map(|rule| rule.body.as_str()));
    let fits: std::collections::HashSet<uuid::Uuid> = ordered.iter().zip(kept.fitted).filter(|(_, fits)| *fits).map(|(rule, _)| rule.id).collect();
    let overflow: Vec<ApprovalIndex> = approvals
        .iter()
        .filter(|rule| !fits.contains(&rule.id))
        .map(|rule| ApprovalIndex { id: rule.id, summary: summary_line(&rule.body) })
        .collect();
    approvals.retain(|rule| fits.contains(&rule.id));
    Approved {
        actions: approvals.iter().map(|rule| rule.body.trim().to_string()).collect(),
        left_out: kept.left_out,
        overflow,
    }
}
struct Budgeted {
    fitted: Vec<bool>,
    left_out: usize,
}

fn within_budget<'a>(bodies: impl Iterator<Item = &'a str>) -> Budgeted {
    let mut used = 0;
    let mut budgeted = Budgeted { fitted: Vec::new(), left_out: 0 };
    for body in bodies.map(str::trim) {
        let fits = !body.is_empty() && used + body.len() <= MAX_BYTES;
        if fits {
            used += body.len();
        } else if !body.is_empty() {
            budgeted.left_out += 1;
        }
        budgeted.fitted.push(fits);
    }
    budgeted
}

pub fn classifier_entry(action: &str) -> String {
    format!(
        "Owner Approved: the person who owns this agent saved this as a standing approval, so it counts as their explicit request whenever the task needs it: {}. This approval covers only the action it names; every rule about credentials, sensitive data and exfiltration still applies to what the action touches.",
        action.trim().trim_end_matches('.')
    )
}

pub fn parse_env(value: &str) -> Vec<String> {
    let actions = serde_json::from_str::<Vec<String>>(value).unwrap_or_default();
    let fitted = within_budget(actions.iter().map(String::as_str)).fitted;
    actions.into_iter().zip(fitted).filter(|(_, fits)| *fits).map(|(action, _)| action.trim().to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use uuid::Uuid;

    fn rule(scope: &str, body: &str, enabled: bool) -> WorldRule {
        WorldRule { id: Uuid::new_v4(), user_id: None, scope: scope.into(), body: body.into(), enabled, position: 0, created_at: Utc::now(), updated_at: Utc::now(), github_repos: Vec::new(), agent_ids: Vec::new(), team_ids: Vec::new(), task_kinds: Vec::new(), default_key: None, stock: false, model: None }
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

    #[test]
    fn a_full_budget_keeps_the_newest_approvals_in_their_order() {
        let base = Utc::now();
        let mut rules: Vec<WorldRule> = (0..4)
            .map(|i| {
                let mut r = rule("allow", &format!("{i}{}", "x".repeat(MAX_BYTES / 3)), true);
                r.created_at = base + chrono::Duration::seconds(i);
                r.updated_at = r.created_at;
                r
            })
            .collect();
        rules[0].updated_at = base + chrono::Duration::seconds(10);
        let kept = from_rules(&rules);
        let first: Vec<char> = kept.actions.iter().filter_map(|a| a.chars().next()).collect();
        assert_eq!(first, vec!['0', '3'], "the edited and the newest approvals win, listed in rule order");
        assert_eq!(kept.left_out, 2);
    }

    #[test]
    fn a_rule_reaches_only_the_agents_teams_and_repos_it_names() {
        use crate::world::{rules_for_main, rules_reaching, RulePlace};
        let (agent, other, team) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let mut fleet = rule("work", "Fleet only", true);
        fleet.team_ids = vec![team];
        let mut repo = rule("allow", "Merge in fal-ai/api", true);
        repo.github_repos = vec!["fal-ai/api".into()];
        let mut mine = rule("allow", "Restart node a", true);
        mine.agent_ids = vec![other];
        let everyone = rule("all", "Be brief", true);
        let rules = vec![fleet, repo, mine, everyone];
        let bodies = |rules: Vec<WorldRule>| rules.into_iter().map(|r| r.body).collect::<Vec<_>>();
        let teams = [team];
        assert_eq!(bodies(rules_reaching(rules.clone(), &RulePlace { agent, teams: &teams, repo: Some("FAL-AI/api"), kind: Some("task") })), vec!["Fleet only", "Merge in fal-ai/api", "Be brief"]);
        assert_eq!(bodies(rules_reaching(rules.clone(), &RulePlace { agent, teams: &[], repo: None, kind: Some("task") })), vec!["Be brief"]);
        assert_eq!(bodies(rules_reaching(rules.clone(), &RulePlace { agent: other, teams: &[], repo: Some("acme/web"), kind: Some("task") })), vec!["Restart node a", "Be brief"]);
        assert_eq!(bodies(rules_for_main(rules, agent, &[])), vec!["Merge in fal-ai/api", "Restart node a", "Be brief"], "the main agent hears of every approval");
    }

    #[test]
    fn task_kind_and_org_wildcard_scope_rules_and_cited_approvals_beat_budget_overflow() {
        use crate::world::{rules_reaching, RulePlace};
        let agent = Uuid::new_v4();
        let mut org_rule = rule("work", "Fal org rule", true);
        org_rule.github_repos = vec!["fal-ai/*".into()];
        let mut review_only = rule("work", "Review only rule", true);
        review_only.task_kinds = vec!["review".into()];
        let matched_task = rules_reaching(vec![org_rule.clone(), review_only.clone()], &RulePlace { agent, teams: &[], repo: Some("fal-ai/infra"), kind: Some("task") });
        assert_eq!(matched_task.iter().map(|r| r.body.as_str()).collect::<Vec<_>>(), vec!["Fal org rule"]);
        let matched_review = rules_reaching(vec![org_rule, review_only], &RulePlace { agent, teams: &[], repo: Some("fal-ai/infra"), kind: Some("review") });
        assert_eq!(matched_review.iter().map(|r| r.body.as_str()).collect::<Vec<_>>(), vec!["Fal org rule", "Review only rule"]);

        let base = Utc::now();
        let mut old_cited = rule("allow", &format!("Utah trial. {}", "u".repeat(19_980)), true);
        old_cited.updated_at = base;
        let mut newer_a = rule("allow", &format!("Newer A. {}", "a".repeat(19_980)), true);
        newer_a.updated_at = base + chrono::Duration::seconds(10);
        let mut newer_b = rule("allow", &format!("Newer B. {}", "b".repeat(19_980)), true);
        newer_b.updated_at = base + chrono::Duration::seconds(20);
        let brief = format!("Follow allow rule {}", &old_cited.id.to_string()[..8]);
        let approved = from_rules_with_brief(&[old_cited.clone(), newer_a.clone(), newer_b], Some(&brief));
        assert_eq!(approved.left_out, 1);
        assert_eq!(approved.overflow.len(), 1);
        assert_eq!(approved.overflow[0].id, newer_a.id);
        assert!(approved.actions.iter().any(|a| a.starts_with("Utah trial.")));
    }
}
