use anyhow::Result;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::FromRow;
use uuid::Uuid;

use crate::world::WorldStore;

pub const AWAY_LIMIT: i64 = 8;

#[derive(Debug, Clone, Serialize, FromRow, PartialEq)]
pub struct AwayQuest {
    pub id: Uuid,
    pub title: String,
    pub status: String,
    pub pr_url: Option<String>,
    pub agent_id: Option<Uuid>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, FromRow, PartialEq)]
pub struct AwayRoutine {
    pub agent_id: Uuid,
    pub name: String,
    pub runs: i64,
    pub heartbeat: bool,
}

#[derive(Debug, Clone, Serialize, FromRow, PartialEq)]
pub struct AwayReport {
    pub id: Uuid,
    pub title: String,
    pub kind: String,
    pub author_agent_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, FromRow, PartialEq)]
pub struct AwayMessages {
    pub agent_id: Uuid,
    pub messages: i64,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct AwaySummary {
    pub since: Option<DateTime<Utc>>,
    pub quests: Vec<AwayQuest>,
    pub routines: Vec<AwayRoutine>,
    pub reports: Vec<AwayReport>,
    pub messages: Vec<AwayMessages>,
}

impl WorldStore {
    pub async fn away_summary(&self, user: Uuid, org: Uuid, since: DateTime<Utc>) -> Result<AwaySummary> {
        let quests = sqlx::query_as::<_, AwayQuest>(
            "SELECT t.id, t.title, t.status, t.pr_url, t.assigned_agent_id AS agent_id, t.updated_at
             FROM agent_tasks t JOIN agent_profiles a ON a.id = t.assigned_agent_id
             WHERE a.owner_user_id = $1 AND a.org_id = $2 AND t.updated_at > $3
               AND t.status IN ('done', 'failed', 'review')
             ORDER BY t.updated_at DESC LIMIT $4",
        )
        .bind(user)
        .bind(org)
        .bind(since)
        .bind(AWAY_LIMIT);
        let routines = sqlx::query_as::<_, AwayRoutine>(
            "SELECT e.agent_id AS agent_id, COALESCE(e.payload->>'name', 'Routine') AS name, COUNT(*) AS runs,
                    bool_or(COALESCE((e.payload->>'heartbeat')::boolean, false)) AS heartbeat
             FROM world_events e JOIN agent_profiles a ON a.id = e.agent_id
             WHERE e.type = 'tick' AND e.created_at > $3 AND a.owner_user_id = $1 AND a.org_id = $2
             GROUP BY e.agent_id, COALESCE(e.payload->>'name', 'Routine')
             ORDER BY COUNT(*) DESC LIMIT $4",
        )
        .bind(user)
        .bind(org)
        .bind(since)
        .bind(AWAY_LIMIT);
        let reports = sqlx::query_as::<_, AwayReport>(
            "SELECT r.id, r.title, r.kind, r.author_agent_id
             FROM world_reports r
             WHERE r.owner_user_id = $1 AND r.org_id = $2 AND r.created_at > $3 AND r.author_agent_id IS NOT NULL
             ORDER BY r.created_at DESC LIMIT $4",
        )
        .bind(user)
        .bind(org)
        .bind(since)
        .bind(AWAY_LIMIT);
        let messages = sqlx::query_as::<_, AwayMessages>(
            "SELECT m.agent_id, COUNT(*) AS messages
             FROM agent_messages m JOIN agent_profiles a ON a.id = m.agent_id
             WHERE a.owner_user_id = $1 AND a.org_id = $2 AND m.created_at > $3
               AND m.author_kind = 'agent' AND m.reply_to IS NULL
               AND COALESCE(m.meta->>'thread_user_id', $1::text) = $1::text
               AND NOT (m.meta ? 'room_only')
             GROUP BY m.agent_id ORDER BY COUNT(*) DESC LIMIT $4",
        )
        .bind(user)
        .bind(org)
        .bind(since)
        .bind(AWAY_LIMIT);
        let (quests, routines, reports, messages) = tokio::try_join!(
            quests.fetch_all(self.pool()),
            routines.fetch_all(self.pool()),
            reports.fetch_all(self.pool()),
            messages.fetch_all(self.pool()),
        )?;
        Ok(AwaySummary { since: Some(since), quests, routines, reports, messages })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn the_away_summary_shows_only_what_your_own_agents_did_since_you_left() -> Result<()> {
        let Ok(url) = std::env::var("AWAY_TEST_DATABASE_URL") else {
            return Ok(());
        };
        let pool = sqlx::postgres::PgPoolOptions::new().max_connections(2).connect(&url).await?;
        let store = WorldStore::new(pool.clone());
        let tag = Uuid::new_v4().simple().to_string();
        let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (name, slug) VALUES ($1, $1) RETURNING id").bind(format!("away-{tag}")).fetch_one(&pool).await?;
        let user = |name: &str| sqlx::query_scalar::<_, Uuid>("INSERT INTO users (email, world_role) VALUES ($1, 'write') RETURNING id").bind(format!("{name}-{tag}@test.dev"));
        let ana = user("ana").fetch_one(&pool).await?;
        let raj = user("raj").fetch_one(&pool).await?;
        let agent = |slug: &str, owner: Uuid| {
            sqlx::query_scalar::<_, Uuid>("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, $1, 'claude', 'sonnet', $2, $3) RETURNING id")
                .bind(format!("{slug}-{tag}"))
                .bind(owner)
                .bind(org)
        };
        let mine = agent("wren", ana).fetch_one(&pool).await?;
        let theirs = agent("otto", raj).fetch_one(&pool).await?;
        let left = Utc::now() - chrono::Duration::hours(10);
        let quest = |title: &str, by: Uuid, status: &str, hours_ago: i64| {
            sqlx::query("INSERT INTO agent_tasks (title, description, status, assigned_agent_id, user_id, org_id, updated_at) VALUES ($1, '', $2, $3, $4, $5, NOW() - make_interval(hours => $6::int))")
                .bind(title.to_string())
                .bind(status.to_string())
                .bind(by)
                .bind(ana)
                .bind(org)
                .bind(hours_ago as i32)
        };
        quest("Ship the fix", mine, "done", 2).execute(&pool).await?;
        quest("Old work", mine, "done", 20).execute(&pool).await?;
        quest("Still going", mine, "in_progress", 1).execute(&pool).await?;
        quest("Raj's quest", theirs, "done", 1).execute(&pool).await?;
        for (agent_id, name) in [(mine, "Evening standup"), (mine, "Evening standup"), (theirs, "Raj routine")] {
            sqlx::query("INSERT INTO world_events (type, agent_id, payload) VALUES ('tick', $1, $2)")
                .bind(agent_id)
                .bind(json!({ "name": name, "quiet": true }))
                .execute(&pool)
                .await?;
        }
        sqlx::query("INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body) VALUES ($1, 'agent', $1, 'Morning')").bind(mine).execute(&pool).await?;
        sqlx::query("INSERT INTO agent_messages (agent_id, author_kind, author_agent_id, body, meta) VALUES ($1, 'agent', $1, 'For Raj', $2)")
            .bind(mine)
            .bind(json!({ "thread_user_id": raj }))
            .execute(&pool)
            .await?;

        let away = store.away_summary(ana, org, left).await?;
        assert_eq!(away.quests.iter().map(|q| q.title.as_str()).collect::<Vec<_>>(), vec!["Ship the fix"], "only own finished quests since leaving");
        assert_eq!(away.routines, vec![AwayRoutine { agent_id: mine, name: "Evening standup".into(), runs: 2, heartbeat: false }]);
        assert_eq!(away.messages, vec![AwayMessages { agent_id: mine, messages: 1 }], "another person's thread is not counted");
        Ok(())
    }
}
