#[allow(unused_imports)]
use super::*;

#[derive(Debug, Clone, serde::Serialize)]
pub struct Notifications {
    pub items: Vec<BellItem>,
    pub events: Vec<WorldEvent>,
    pub unread: i64,
    pub unread_seqs: Vec<i64>,
    pub by_agent: std::collections::HashMap<Uuid, i64>,
}

#[derive(Debug, Clone, serde::Serialize, sqlx::FromRow)]
pub struct BellItem {
    pub id: i64,
    pub seq: i64,
    pub kind: String,
    pub agent_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub cleared_at: Option<DateTime<Utc>>,
}

pub enum BellClear {
    All,
    Items(Vec<i64>),
    UpTo(i64),
}

impl WorldStore {
    pub async fn notifications(&self, user_id: Uuid, org: Option<Uuid>, limit: i64, cleared: bool) -> Result<Notifications> {
        let org = org.unwrap_or_else(Uuid::nil);
        let items = sqlx::query_as::<_, BellItem>(if cleared {
            "SELECT id, event_seq AS seq, kind, agent_id, created_at, cleared_at FROM world_notifications
              WHERE user_id = $1 AND org_id = $2 AND cleared_at IS NOT NULL
              ORDER BY cleared_at DESC LIMIT $3"
        } else {
            "SELECT id, event_seq AS seq, kind, agent_id, created_at, cleared_at FROM world_notifications
              WHERE user_id = $1 AND org_id = $2 AND cleared_at IS NULL
              ORDER BY id DESC LIMIT $3"
        })
        .bind(user_id)
        .bind(org)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        let seqs: Vec<i64> = items.iter().map(|i| i.seq).collect();
        let events = sqlx::query_as::<_, WorldEvent>("SELECT * FROM world_events WHERE seq = ANY($1) ORDER BY seq")
            .bind(&seqs)
            .fetch_all(&self.pool)
            .await?;
        let counts = sqlx::query_as::<_, (Option<Uuid>, i64, i64)>(
            "SELECT agent_id, COUNT(*), COUNT(*) FILTER (WHERE kind IN ('message', 'ask')) FROM world_notifications
              WHERE user_id = $1 AND org_id = $2 AND cleared_at IS NULL GROUP BY agent_id",
        )
        .bind(user_id)
        .bind(org)
        .fetch_all(&self.pool)
        .await?;
        let unread = counts.iter().map(|(_, n, _)| *n).sum();
        let by_agent = counts.into_iter().filter(|(_, _, chat)| *chat > 0).filter_map(|(agent, _, chat)| agent.map(|a| (a, chat))).collect();
        let unread_seqs = if cleared { Vec::new() } else { seqs };
        Ok(Notifications { items, events, unread, unread_seqs, by_agent })
    }

    pub async fn clear_notifications(&self, user_id: Uuid, org: Option<Uuid>, which: BellClear) -> Result<u64> {
        let org = org.unwrap_or_else(Uuid::nil);
        let (ids, upto) = match which {
            BellClear::All => (None, None),
            BellClear::Items(ids) => (Some(ids), None),
            BellClear::UpTo(seq) => (None, Some(seq)),
        };
        Ok(sqlx::query(
            "UPDATE world_notifications SET cleared_at = NOW()
              WHERE user_id = $1 AND org_id = $2 AND cleared_at IS NULL
                AND ($3::BIGINT[] IS NULL OR id = ANY($3))
                AND ($4::BIGINT IS NULL OR event_seq <= $4)",
        )
        .bind(user_id)
        .bind(org)
        .bind(ids)
        .bind(upto)
        .execute(&self.pool)
        .await?
        .rows_affected())
    }

    pub async fn mark_agent_thread_seen(&self, user_id: Uuid, agent_id: Uuid) -> Result<()> {
        sqlx::query(
            "UPDATE world_notifications SET cleared_at = NOW()
              WHERE user_id = $1 AND agent_id = $2 AND kind = 'message' AND cleared_at IS NULL",
        )
        .bind(user_id)
        .bind(agent_id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn mark_notifications_seen(&self, user_id: Uuid, seq: i64) -> Result<()> {
        sqlx::query(
            "INSERT INTO notification_reads (user_id, last_seen_seq) VALUES ($1, $2)
             ON CONFLICT (user_id) DO UPDATE SET last_seen_seq = GREATEST(notification_reads.last_seen_seq, $2), updated_at = NOW()",
        )
        .bind(user_id)
        .bind(seq)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

}
