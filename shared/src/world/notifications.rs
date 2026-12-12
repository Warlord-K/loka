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
        let org_key = org.unwrap_or_else(Uuid::nil);
        let is_all = matches!(which, BellClear::All);
        let (ids, upto) = match which {
            BellClear::All => (None, None),
            BellClear::Items(ids) => (Some(ids), None),
            BellClear::UpTo(seq) => (None, Some(seq)),
        };
        let mut tx = self.pool.begin().await?;
        let cleared: Vec<(String, Option<String>, Option<Uuid>)> = sqlx::query_as(
            "UPDATE world_notifications SET cleared_at = NOW()
              WHERE user_id = $1 AND org_id = $2 AND cleared_at IS NULL
                AND ($3::BIGINT[] IS NULL OR id = ANY($3))
                AND ($4::BIGINT IS NULL OR event_seq <= $4)
              RETURNING kind, ref, agent_id",
        )
        .bind(user_id)
        .bind(org_key)
        .bind(ids)
        .bind(upto)
        .fetch_all(&mut *tx)
        .await?;
        let cleared_count = cleared.len() as u64;
        let mut waiting_agents: HashSet<Uuid> = cleared
            .iter()
            .filter(|(kind, _, _)| kind == "ask")
            .filter_map(|(_, _, aid)| *aid)
            .collect();

        if is_all {
            let sql = format!(
                "UPDATE agent_messages m
                    SET input_resolved_at = NOW(),
                        input_resolution = $3
                   FROM agent_profiles a
                  WHERE a.id = m.agent_id
                    AND ($2::uuid IS NULL OR a.org_id = $2)
                    AND m.needs_input
                    AND m.input_resolved_at IS NULL
                    AND m.reply_to IS NULL
                    AND m.kind IN ('chat', 'needs_you')
                    AND NOT (COALESCE(m.meta, '{{}}'::jsonb) ? 'room_only')
                    AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.id = m.session_id AND s.role = 'quick')
                    AND (a.owner_user_id = $1 OR (
                      COALESCE(m.meta->>'kind', '') <> 'shell'
                      AND NOT (m.meta ? 'shell_share')
                      AND NOT (m.meta ? 'shell_command')
                    ))
                    AND {}
                  RETURNING m.id, m.agent_id, a.owner_user_id, m.input_resolved_at",
                crate::guests::thread_filter("a.id", "$1")
            );
            type ResolvedInputRow = (Uuid, Uuid, Option<Uuid>, Option<DateTime<Utc>>);
            let resolved: Vec<ResolvedInputRow> = sqlx::query_as(&sql)
                .bind(user_id)
                .bind(org)
                .bind(INPUT_RESOLUTION_DISMISSED)
                .fetch_all(&mut *tx)
                .await?;
            if !resolved.is_empty() {
                let id_strings: Vec<String> = resolved.iter().map(|(id, _, _, _)| id.to_string()).collect();
                sqlx::query("UPDATE world_notifications SET cleared_at = NOW() WHERE kind = 'ask' AND ref = ANY($1) AND cleared_at IS NULL")
                    .bind(&id_strings)
                    .execute(&mut *tx)
                    .await?;
                let mut by_agent: HashMap<Uuid, (bool, DateTime<Utc>, Vec<Uuid>)> = HashMap::new();
                for (msg_id, agent_id, owner_id, at) in resolved {
                    waiting_agents.insert(agent_id);
                    let entry = by_agent
                        .entry(agent_id)
                        .or_insert_with(|| (owner_id == Some(user_id), at.unwrap_or_else(Utc::now), Vec::new()));
                    entry.2.push(msg_id);
                }
                for (agent_id, (owns, resolved_at, msg_ids)) in by_agent {
                    let mut payload = json!({
                        "owner_user_id": user_id,
                        "agent_id": agent_id,
                        "tag": Value::Null,
                        "message_ids": msg_ids,
                        "resolution": INPUT_RESOLUTION_DISMISSED,
                        "resolved_at": resolved_at,
                        "quiet": true,
                    });
                    if !owns {
                        payload["thread_user_id"] = json!(user_id);
                    }
                    let event = NewEvent::new("messages.input_cleared")
                        .agent(agent_id)
                        .actor(Some(user_id))
                        .payload(payload);
                    emit_in(&mut tx, &event, None).await?;
                }
            }
        } else {
            let ask_ids: Vec<Uuid> = cleared
                .iter()
                .filter(|(kind, _, _)| kind == "ask")
                .filter_map(|(_, reference, _)| reference.as_deref().and_then(|raw| raw.parse::<Uuid>().ok()))
                .collect();
            if !ask_ids.is_empty() {
                let sql = format!(
                    "UPDATE agent_messages m
                        SET input_resolved_at = NOW(),
                            input_resolution = $3
                       FROM agent_profiles a
                      WHERE a.id = m.agent_id
                        AND m.id = ANY($2)
                        AND m.needs_input
                        AND m.input_resolved_at IS NULL
                        AND {}
                      RETURNING m.*, (SELECT role FROM agent_sessions s WHERE s.id = m.session_id) AS session_role",
                    crate::guests::thread_filter("a.id", "$1")
                );
                let resolved = sqlx::query_as::<_, AgentMessage>(&sql)
                    .bind(user_id)
                    .bind(&ask_ids)
                    .bind(INPUT_RESOLUTION_DISMISSED)
                    .fetch_all(&mut *tx)
                    .await?;
                if !resolved.is_empty() {
                    let id_strings: Vec<String> = resolved.iter().map(|m| m.id.to_string()).collect();
                    sqlx::query("UPDATE world_notifications SET cleared_at = NOW() WHERE kind = 'ask' AND ref = ANY($1) AND cleared_at IS NULL")
                        .bind(&id_strings)
                        .execute(&mut *tx)
                        .await?;
                    for message in &resolved {
                        waiting_agents.insert(message.agent_id);
                        let event = NewEvent::new("message.input_updated")
                            .agent(message.agent_id)
                            .actor(Some(user_id))
                            .payload(input_event_payload(message));
                        emit_in(&mut tx, &event, None).await?;
                    }
                }
            }
        }

        tx.commit().await?;
        if !waiting_agents.is_empty() {
            let agents: Vec<Uuid> = waiting_agents.into_iter().collect();
            let _ = self.clear_clarification_waiting(&agents).await;
        }
        Ok(cleared_count)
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
