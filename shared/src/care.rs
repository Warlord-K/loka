use crate::world::{BeforeBigWork, WorldRule};

pub const SCOPE: &str = "care";
pub const LEVELS: [&str; 3] = ["careful", "balanced", "fun"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Care {
    Careful,
    #[default]
    Balanced,
    Fun,
}

impl Care {
    pub fn parse(text: &str) -> Option<Care> {
        match text.trim().to_ascii_lowercase().replace(['-', '_'], " ").as_str() {
            "careful" => Some(Care::Careful),
            "balanced" => Some(Care::Balanced),
            "fun" | "just for fun" => Some(Care::Fun),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Care::Careful => "careful",
            Care::Balanced => "balanced",
            Care::Fun => "fun",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Care::Careful => "Careful",
            Care::Balanced => "Balanced",
            Care::Fun => "Just for fun",
        }
    }

    pub fn reviews(self) -> bool {
        self == Care::Careful
    }

    pub fn before_big_work(self, chosen: BeforeBigWork) -> BeforeBigWork {
        match self {
            Care::Careful => BeforeBigWork::AlwaysShowPlan,
            Care::Balanced => chosen,
            Care::Fun => BeforeBigWork::JustBuild,
        }
    }

    pub fn work_line(self) -> Option<&'static str> {
        match self {
            Care::Careful => Some("Work carefully here: small reversible steps, the full checks before done, and ask before anything destructive or hard to undo."),
            Care::Balanced => None,
            Care::Fun => Some("This is just for fun: move fast, skip ceremony and polish, make reasonable calls yourself and keep going without asking."),
        }
    }
}

fn specificity(rule: &WorldRule) -> u8 {
    u8::from(!rule.agent_ids.is_empty()) * 16
        + u8::from(!rule.github_repos.is_empty()) * 8
        + u8::from(!rule.task_kinds.is_empty()) * 4
        + u8::from(!rule.team_ids.is_empty()) * 2
        + u8::from(rule.domain.is_some())
}

pub fn level(rules: &[WorldRule]) -> Care {
    rules
        .iter()
        .filter(|rule| rule.enabled && rule.scope == SCOPE)
        .max_by(|a, b| specificity(a).cmp(&specificity(b)).then(a.updated_at.cmp(&b.updated_at)))
        .and_then(|rule| Care::parse(&rule.body))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Duration, Utc};
    use uuid::Uuid;

    fn care(body: &str) -> WorldRule {
        WorldRule {
            id: Uuid::new_v4(),
            user_id: None,
            scope: SCOPE.into(),
            body: body.into(),
            enabled: true,
            position: 0,
            created_at: Utc::now(),
            updated_at: Utc::now(),
            github_repos: Vec::new(),
            agent_ids: Vec::new(),
            team_ids: Vec::new(),
            task_kinds: Vec::new(),
            default_key: None,
            stock: false,
            model: None,
            domain: None,
        }
    }

    #[test]
    fn the_most_specific_care_setting_wins() {
        assert_eq!(level(&[]), Care::Balanced);
        let everywhere = care("careful");
        let mut repo = care("fun");
        repo.github_repos = vec!["me/toy".into()];
        let mut agent = care("balanced");
        agent.agent_ids = vec![Uuid::new_v4()];
        assert_eq!(level(std::slice::from_ref(&everywhere)), Care::Careful);
        assert_eq!(level(&[everywhere.clone(), repo.clone()]), Care::Fun, "a repo beats everywhere");
        assert_eq!(level(&[repo.clone(), agent.clone(), everywhere.clone()]), Care::Balanced, "an agent beats a repo");
        let mut newer = care("fun");
        newer.updated_at = everywhere.updated_at + Duration::seconds(5);
        assert_eq!(level(&[everywhere.clone(), newer]), Care::Fun, "the newest of equals wins");
        let mut off = care("fun");
        off.enabled = false;
        assert_eq!(level(&[off]), Care::Balanced);
        assert_eq!(Care::parse("Just for fun"), Some(Care::Fun));
        assert!(Care::Careful.reviews() && !Care::Fun.reviews() && !Care::Balanced.reviews());
        assert_eq!(Care::Fun.before_big_work(BeforeBigWork::AlwaysShowPlan), BeforeBigWork::JustBuild);
        assert_eq!(Care::Balanced.before_big_work(BeforeBigWork::AlwaysShowPlan), BeforeBigWork::AlwaysShowPlan);
    }
}
