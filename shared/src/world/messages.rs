#[allow(unused_imports)]
use super::*;

pub(super) async fn kept_memory(tx: &mut Transaction<'_, Postgres>, session_id: Uuid, before: DateTime<Utc>) -> Result<String> {
    let kept = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT prompt, output FROM session_runs
         WHERE session_id = $1 AND kind = 'turn' AND status = 'completed' AND created_at < $2
           AND prompt <> '/compact'
         ORDER BY created_at DESC LIMIT 40",
    )
    .bind(session_id)
    .bind(before)
    .fetch_all(&mut **tx)
    .await?;
    Ok(replay_memory(&kept))
}

pub(super) fn replay_memory(newest_first: &[(String, Option<String>)]) -> String {
    const BUDGET: usize = 60_000;
    let mut parts: Vec<String> = Vec::new();
    let mut used = 0;
    for (prompt, output) in newest_first {
        let part = format!(
            "[what you were told]\n{}\n[what you answered]\n{}",
            prompt.trim(),
            output.as_deref().unwrap_or("").trim()
        );
        used += part.len();
        if used > BUDGET && !parts.is_empty() {
            break;
        }
        parts.push(part);
    }
    parts.reverse();
    format!(
        "Your conversation was rewound to an earlier point and your mind restarted. This is the part you keep, oldest first. Anything after it never happened:\n\n{}",
        parts.join("\n\n")
    )
}

#[derive(Debug, Clone, FromRow, Serialize, Deserialize)]
pub struct Upload {
    pub id: Uuid,
    pub mime: String,
    pub name: String,
    pub size: i32,
}

impl WorldStore {
    pub async fn insert_message(&self, m: NewMessage<'_>) -> Result<AgentMessage> {
        self.insert_reply(m, None).await
    }

    pub async fn insert_reply(&self, m: NewMessage<'_>, reply_to: Option<Uuid>) -> Result<AgentMessage> {
        self.insert_reply_with(&self.pool, m, reply_to).await
    }

    pub async fn insert_reply_with<'e, E: sqlx::PgExecutor<'e>>(&self, executor: E, m: NewMessage<'_>, reply_to: Option<Uuid>) -> Result<AgentMessage> {
        Ok(sqlx::query_as::<_, AgentMessage>(
            "INSERT INTO agent_messages (agent_id, author_kind, author_user_id, author_agent_id, body, session_id, run_id, meta, reply_to)
             VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, '{}'::jsonb), $9) RETURNING *",
        )
        .bind(m.agent_id)
        .bind(m.author_kind)
        .bind(m.author_user_id)
        .bind(m.author_agent_id)
        .bind(m.body)
        .bind(m.session_id)
        .bind(m.run_id)
        .bind(if m.meta.is_null() { None } else { Some(&m.meta) })
        .bind(reply_to)
        .fetch_one(executor)
        .await?)
    }

    pub async fn insert_upload(&self, mime: &str, name: &str, bytes: &[u8], user: Option<Uuid>) -> Result<Upload> {
        Ok(sqlx::query_as::<_, Upload>(
            "INSERT INTO world_uploads (mime, name, size, bytes, uploaded_by) VALUES ($1, $2, $3, $4, $5)
             RETURNING id, mime, name, size",
        )
        .bind(mime)
        .bind(name)
        .bind(bytes.len() as i32)
        .bind(bytes)
        .bind(user)
        .fetch_one(&self.pool)
        .await?)
    }

    pub async fn get_upload(&self, id: Uuid, org: Option<Uuid>) -> Result<Option<(String, Vec<u8>)>> {
        Ok(sqlx::query_as::<_, (String, Vec<u8>)>("SELECT mime, bytes FROM world_uploads WHERE id = $1 AND ($2::uuid IS NULL OR org_id = $2)")
            .bind(id)
            .bind(org)
            .fetch_optional(&self.pool)
            .await?)
    }

    pub async fn upload_infos(&self, ids: &[Uuid]) -> Result<Vec<(Uuid, String, i32)>> {
        Ok(sqlx::query_as::<_, (Uuid, String, i32)>("SELECT id, mime, size FROM world_uploads WHERE id = ANY($1)").bind(ids).fetch_all(&self.pool).await?)
    }

    pub async fn upload_name(&self, id: Uuid) -> Result<Option<String>> {
        Ok(sqlx::query_scalar::<_, String>("SELECT name FROM world_uploads WHERE id = $1").bind(id).fetch_optional(&self.pool).await?)
    }

    pub async fn own_uploads(&self, ids: &[Uuid], user: Uuid, org: Option<Uuid>) -> Result<Vec<Upload>> {
        Ok(sqlx::query_as::<_, Upload>(
            "SELECT id, mime, name, size FROM world_uploads
             WHERE id = ANY($1) AND uploaded_by = $2 AND org_id IS NOT DISTINCT FROM $3",
        )
        .bind(ids)
        .bind(user)
        .bind(org)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn upload_for_viewer(&self, id: Uuid, viewer: &crate::access::Viewer) -> Result<Option<(String, Vec<u8>)>> {
        self.upload_query(id, viewer, "u.mime, u.bytes").await
    }

    pub async fn upload_info_for_viewer(&self, id: Uuid, viewer: &crate::access::Viewer) -> Result<Option<(String, i64)>> {
        self.upload_query(id, viewer, "u.mime, octet_length(u.bytes)::bigint").await
    }

    pub async fn upload_slice(&self, id: Uuid, start: i64, len: i64) -> Result<Vec<u8>> {
        Ok(sqlx::query_scalar::<_, Vec<u8>>("SELECT substring(bytes FROM $2::int FOR $3::int) FROM world_uploads WHERE id = $1")
            .bind(id)
            .bind(start + 1)
            .bind(len)
            .fetch_optional(&self.pool)
            .await?
            .unwrap_or_default())
    }

    async fn upload_query<T>(&self, id: Uuid, viewer: &crate::access::Viewer, columns: &str) -> Result<Option<T>>
    where
        T: for<'r> sqlx::FromRow<'r, sqlx::postgres::PgRow> + Send + Unpin,
    {
        let Some(org) = viewer.org else {
            return Ok(None);
        };
        let admin = viewer.role == crate::access::Role::Admin;
        Ok(sqlx::query_as::<_, T>(&format!(
            "SELECT {columns} FROM world_uploads u
             WHERE u.id = $1 AND u.org_id = $2
               AND (
                 u.uploaded_by = $3
                 OR EXISTS (
                   SELECT 1 FROM agent_messages m JOIN agent_profiles a ON a.id = m.agent_id
                   WHERE m.meta ? 'attachments'
                     AND m.meta->'attachments' @> jsonb_build_array(jsonb_build_object('id', u.id::text))
                     AND a.org_id = $2
                     AND ($4 OR a.visibility = 'public' OR a.owner_user_id = $3)
                     AND COALESCE((m.meta->>'thread_user_id')::uuid, CASE WHEN m.author_kind = 'user' THEN m.author_user_id END, a.owner_user_id) = $3
                 )
                 OR EXISTS (
                   SELECT 1 FROM channel_messages m JOIN channels c ON c.id = m.channel_id
                   WHERE m.meta ? 'attachments'
                     AND m.meta->'attachments' @> jsonb_build_array(jsonb_build_object('id', u.id::text))
                     AND c.org_id = $2
                     AND (c.kind = 'channel' OR EXISTS (
                       SELECT 1 FROM channel_members cm
                       WHERE cm.channel_id = c.id AND cm.member_kind = 'user' AND cm.member_id = $3
                     ))
                 )
                 OR EXISTS (
                   SELECT 1 FROM world_reports r
                   WHERE r.org_id = $2
                     AND ($4 OR {reader})
                     AND strpos(r.body, '/api/world/uploads/' || u.id::text) > 0
                 )
                 OR EXISTS (
                   SELECT 1 FROM world_practice_attempts p JOIN world_reports r ON r.id = p.report_id
                   WHERE p.image_upload_id = u.id AND r.org_id = $2
                     AND ($4 OR {reader})
                 )
               )",
            reader = crate::reports::reader_sql("r", "$3"),
        ))
        .bind(id)
        .bind(org)
        .bind(viewer.user)
        .bind(admin)
        .fetch_optional(&self.pool)
        .await?)
    }

    pub async fn edit_user_message(&self, agent_id: Uuid, message_id: Uuid, user_id: Uuid, body: &str) -> Result<Option<(AgentMessage, String)>> {
        let mut tx = self.pool.begin().await?;
        let previous = sqlx::query_scalar::<_, String>(
            "SELECT body FROM agent_messages
             WHERE id = $1 AND agent_id = $2 AND author_kind = 'user' AND author_user_id = $3
             FOR UPDATE",
        )
        .bind(message_id)
        .bind(agent_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(previous) = previous else {
            return Ok(None);
        };
        let message = sqlx::query_as::<_, AgentMessage>(
            "UPDATE agent_messages SET body = $2, edited_at = now() WHERE id = $1
             RETURNING *, (SELECT role FROM agent_sessions s WHERE s.id = agent_messages.session_id) AS session_role",
        )
        .bind(message_id)
        .bind(body)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Some((message, previous)))
    }

    pub async fn replace_pending_message(
        &self,
        agent_id: Uuid,
        message_id: Uuid,
        user_id: Uuid,
        body: &str,
        meta: &Value,
        payload: &Value,
    ) -> Result<Option<AgentMessage>> {
        let mut tx = self.pool.begin().await?;
        let replaced = sqlx::query(
            "UPDATE agent_inbox SET payload = ($3 - 'from_owner' - 'trusted')
               || jsonb_build_object('from_owner', COALESCE(payload->'from_owner', 'false'::jsonb), 'trusted', COALESCE(payload->'trusted', 'false'::jsonb))
             WHERE agent_id = $1 AND kind = 'message' AND status = 'pending' AND payload->>'message_id' = $2",
        )
        .bind(agent_id)
        .bind(message_id.to_string())
        .bind(payload)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if replaced == 0 {
            return Ok(None);
        }
        let message = sqlx::query_as::<_, AgentMessage>(
            "UPDATE agent_messages SET body = $4, meta = meta || $5, edited_at = now()
             WHERE id = $1 AND agent_id = $2 AND author_kind = 'user' AND author_user_id = $3
             RETURNING *, (SELECT role FROM agent_sessions s WHERE s.id = agent_messages.session_id) AS session_role",
        )
        .bind(message_id)
        .bind(agent_id)
        .bind(user_id)
        .bind(body)
        .bind(meta)
        .fetch_optional(&mut *tx)
        .await?;
        if message.is_some() {
            tx.commit().await?;
        }
        Ok(message)
    }

    pub async fn rewind_to_message(&self, agent_id: Uuid, message_id: Uuid, user_id: Uuid) -> Result<Rewound> {
        let mut tx = self.pool.begin().await?;
        let claimed = sqlx::query_scalar::<_, Option<String>>(
            "SELECT inbox_claimed_by FROM agent_profiles WHERE id = $1 FOR UPDATE",
        )
        .bind(agent_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(claimed) = claimed else {
            return Ok(Rewound::NotFound);
        };
        if claimed.is_some() {
            return Ok(Rewound::Busy);
        }
        let Some(sent_at) = sqlx::query_scalar::<_, DateTime<Utc>>(
            "SELECT created_at FROM agent_messages
             WHERE id = $1 AND agent_id = $2 AND author_kind = 'user' AND author_user_id = $3",
        )
        .bind(message_id)
        .bind(agent_id)
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?
        else {
            return Ok(Rewound::NotFound);
        };
        let main = sqlx::query_as::<_, AgentSession>(
            "SELECT * FROM agent_sessions WHERE agent_id = $1 AND role = 'main' AND status = 'active' FOR UPDATE",
        )
        .bind(agent_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(main) = &main {
            let busy = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (SELECT 1 FROM session_runs WHERE session_id = $1 AND status IN ('queued', 'running'))",
            )
            .bind(main.id)
            .fetch_one(&mut *tx)
            .await?;
            if busy {
                return Ok(Rewound::Busy);
            }
        }
        let item = sqlx::query_as::<_, (String, DateTime<Utc>)>(
            "SELECT status, created_at FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message' AND payload->>'message_id' = $2
             ORDER BY id LIMIT 1",
        )
        .bind(agent_id)
        .bind(message_id.to_string())
        .fetch_optional(&mut *tx)
        .await?;
        let mut rewind = None;
        if let (Some(main), Some((status, queued_at))) = (&main, &item) {
            if status != "pending" {
                let dropped = sqlx::query_as::<_, (DateTime<Utc>, String)>(
                    "SELECT created_at, prompt FROM session_runs
                     WHERE session_id = $1 AND kind = 'turn' AND created_at >= $2
                     ORDER BY created_at LIMIT 1",
                )
                .bind(main.id)
                .bind(queued_at)
                .fetch_optional(&mut *tx)
                .await?;
                let Some((dropped_at, dropped_prompt)) = dropped else {
                    return Ok(Rewound::Unsupported(
                        "That message was answered by an earlier mind of this agent, so it cannot be rewound".into(),
                    ));
                };
                let kept = sqlx::query_as::<_, (Option<String>,)>(
                    "SELECT checkpoint FROM session_runs
                     WHERE session_id = $1 AND kind = 'turn' AND status = 'completed' AND created_at < $2
                     ORDER BY created_at DESC LIMIT 1",
                )
                .bind(main.id)
                .bind(dropped_at)
                .fetch_optional(&mut *tx)
                .await?;
                let kept_anchor = kept
                    .as_ref()
                    .and_then(|(raw,)| raw.as_deref())
                    .filter(|raw| crate::runners::RunCheckpoint::parse(raw).is_none())
                    .map(str::to_string);
                rewind = Some(match (&kept, kept_anchor, main.backend.as_str()) {
                    (None, _, _) => json!({ "fresh": true }),
                    (Some(_), Some(at), "claude" | "cursor" | "opencode") => json!({ "from": main.cli_session_id, "at": at, "before": dropped_at }),
                    (Some(_), _, "codex" | "omp") => json!({
                        "from": main.cli_session_id,
                        "drop": dropped_prompt.chars().take(400).collect::<String>(),
                        "before": dropped_at,
                    }),
                    (Some(_), _, _) => json!({ "fresh": true, "memory": kept_memory(&mut tx, main.id, dropped_at).await? }),
                });
            }
        }
        let deleted = sqlx::query_scalar::<_, Uuid>(&format!(
            "DELETE FROM agent_messages m
             WHERE m.agent_id = $1 AND m.created_at >= $2
               AND COALESCE(m.meta->>'kind', '') <> 'quest'
               AND NOT EXISTS (SELECT 1 FROM agent_sessions s WHERE s.id = m.session_id AND s.role = 'aside')
               AND {}
             RETURNING m.id",
            crate::guests::thread_filter("$1", "$3")
        ))
        .bind(agent_id)
        .bind(sent_at)
        .bind(user_id)
        .fetch_all(&mut *tx)
        .await?;
        let ids: Vec<String> = deleted.iter().map(Uuid::to_string).collect();
        sqlx::query(
            "DELETE FROM agent_inbox
             WHERE agent_id = $1 AND status = 'pending' AND payload->>'message_id' = ANY($2)",
        )
        .bind(agent_id)
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
        if let (Some(main), Some(rewind)) = (&main, &rewind) {
            let fresh = rewind.get("fresh").is_some();
            sqlx::query(
                "UPDATE agent_sessions
                 SET rewind = $2 - 'memory',
                     summary = CASE WHEN $3 THEN COALESCE($2->>'memory', summary) ELSE summary END,
                     cli_session_id = CASE WHEN $3 THEN NULL ELSE cli_session_id END,
                     usage_baseline = CASE WHEN $3 THEN '{}'::jsonb ELSE usage_baseline END,
                     rules_hash = CASE WHEN $3 THEN NULL ELSE rules_hash END,
                     context_sent = CASE WHEN $3 THEN '{}'::jsonb ELSE context_sent END,
                     context_tokens = CASE WHEN $3 THEN 0 ELSE context_tokens END,
                     updated_at = NOW()
                 WHERE id = $1",
            )
            .bind(main.id)
            .bind(rewind)
            .bind(fresh)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(Rewound::Done { deleted, rewound_session: rewind.is_some() })
    }

    pub async fn fall_back_to_replay(&self, session_id: Uuid) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        let rewind = sqlx::query_scalar::<_, Option<Value>>(
            "SELECT rewind FROM agent_sessions WHERE id = $1 FOR UPDATE",
        )
        .bind(session_id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten();
        let Some(before) = rewind
            .as_ref()
            .filter(|r| r.get("fresh").is_none())
            .and_then(|r| r.get("before"))
            .and_then(|v| serde_json::from_value::<DateTime<Utc>>(v.clone()).ok())
        else {
            return Ok(false);
        };
        let memory = kept_memory(&mut tx, session_id, before).await?;
        sqlx::query(
            "UPDATE agent_sessions
             SET rewind = $2, summary = $3, cli_session_id = NULL, usage_baseline = '{}'::jsonb,
                 rules_hash = NULL, context_sent = '{}'::jsonb, context_tokens = 0, updated_at = NOW()
             WHERE id = $1",
        )
        .bind(session_id)
        .bind(json!({ "fresh": true }))
        .bind(memory)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(true)
    }

    pub async fn post_quest_started(&self, agent_id: Uuid, task_id: Uuid, task_session_id: Uuid, title: &str, brief: Option<&str>) -> Result<()> {
        let main = self.main_session(agent_id).await?;
        let msg = self
            .insert_message(NewMessage {
                agent_id,
                author_kind: "system",
                author_user_id: None,
                author_agent_id: Some(agent_id),
                body: brief.map(str::trim).unwrap_or(""),
                session_id: main.map(|m| m.id),
                run_id: None,
                meta: json!({
                    "kind": "quest",
                    "title": title,
                    "status": "started",
                    "task_id": task_id,
                    "session_id": task_session_id,
                }),
            })
            .await?;
        self.emit(
            NewEvent::new("message.created")
                .agent(agent_id)
                .task(Some(task_id))
                .payload(json!({ "message_id": msg.id, "author_kind": "system", "quest": "started", "quiet": true })),
            None,
        )
        .await?;
        Ok(())
    }

    pub async fn clear_session_rewind(&self, id: Uuid) -> Result<()> {
        sqlx::query("UPDATE agent_sessions SET rewind = NULL WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn list_messages(&self, agent_id: Uuid, viewer: Uuid, limit: i64) -> Result<Vec<AgentMessage>> {
        self.list_messages_page(agent_id, viewer, limit, None, None).await
    }

    pub async fn list_messages_page(
        &self,
        agent_id: Uuid,
        viewer: Uuid,
        limit: i64,
        after: Option<DateTime<Utc>>,
        before: Option<DateTime<Utc>>,
    ) -> Result<Vec<AgentMessage>> {
        Ok(self.messages_page_with_owner(agent_id, viewer, limit, after, before).await?.0)
    }

    pub async fn messages_page_with_owner(
        &self,
        agent_id: Uuid,
        viewer: Uuid,
        limit: i64,
        after: Option<DateTime<Utc>>,
        before: Option<DateTime<Utc>>,
    ) -> Result<(Vec<AgentMessage>, Option<Uuid>)> {
        let order = if after.is_some() { "ASC" } else { "DESC" };
        let owner: Option<Uuid> = sqlx::query_scalar("SELECT owner_user_id FROM agent_profiles WHERE id = $1")
            .bind(agent_id)
            .fetch_optional(&self.pool)
            .await?
            .flatten();
        let window = format!(
            "AND ($3::timestamptz IS NULL OR m.created_at >= $3 OR m.edited_at >= $3)
             AND ($4::timestamptz IS NULL OR m.created_at < $4)
             AND m.reply_to IS NULL
             AND s.role IS DISTINCT FROM 'quick'
             AND m.kind IN ('chat', 'needs_you') AND NOT (m.meta ? 'room_only')
             AND {}",
            crate::guests::thread_filter_known(owner == Some(viewer), "$5")
        );
        let sql = format!(
            "SELECT * FROM (
               (SELECT m.*, s.role AS session_role FROM agent_messages m
                LEFT JOIN agent_sessions s ON s.id = m.session_id
                WHERE m.agent_id = $1 {window}
                ORDER BY m.created_at {order} LIMIT $2)
               UNION ALL
               (SELECT m.*, s.role AS session_role FROM agent_messages m
                LEFT JOIN agent_sessions s ON s.id = m.session_id
                WHERE m.author_kind = 'agent' AND m.author_agent_id = $1 AND m.agent_id <> $1 AND m.author_agent_id <> m.agent_id {window}
                ORDER BY m.created_at {order} LIMIT $2)
             ) page
             ORDER BY page.created_at {order} LIMIT $2"
        );
        let mut rows = sqlx::query_as::<_, AgentMessage>(&sql)
            .bind(agent_id)
            .bind(limit)
            .bind(after)
            .bind(before)
            .bind(viewer)
            .fetch_all(&self.pool)
            .await?;
        if after.is_none() {
            rows.reverse();
        }
        self.fill_reply_authors(&mut rows, viewer, owner == Some(viewer)).await?;
        Ok((rows, owner))
    }

    async fn fill_reply_authors(&self, rows: &mut [AgentMessage], viewer: Uuid, viewer_owns_agent: bool) -> Result<()> {
        let roots: Vec<Uuid> = rows.iter().filter(|m| m.reply_count > 0).map(|m| m.id).collect();
        if roots.is_empty() {
            return Ok(());
        }
        let authors = sqlx::query_as::<_, (Uuid, String, Option<Uuid>, Option<Uuid>, Option<String>, Option<Value>, Option<String>)>(&format!(
            "SELECT m.reply_to, m.author_kind, m.author_user_id,
                    COALESCE(m.author_agent_id, CASE WHEN m.author_kind = 'agent' THEN m.agent_id END) AS author_agent_id,
                    COALESCE(a.name, u.name, split_part(u.email, '@', 1)) AS name,
                    a.look AS look, a.avatar_emoji AS emoji
             FROM agent_messages m
             LEFT JOIN agent_profiles a ON a.id = COALESCE(m.author_agent_id, CASE WHEN m.author_kind = 'agent' THEN m.agent_id END)
             LEFT JOIN users u ON u.id = m.author_user_id
             WHERE m.reply_to = ANY($1) AND {}
             GROUP BY 1, 2, 3, 4, 5, 6, 7
             ORDER BY MAX(m.created_at) DESC",
            crate::guests::thread_filter_known(viewer_owns_agent, "$2")
        ))
        .bind(&roots)
        .bind(viewer)
        .fetch_all(&self.pool)
        .await?;
        let mut by_root: HashMap<Uuid, Vec<Value>> = HashMap::new();
        for (root, kind, user_id, agent_id, name, look, emoji) in authors {
            let list = by_root.entry(root).or_default();
            if list.len() < 4 {
                list.push(json!({ "kind": kind, "user_id": user_id, "agent_id": agent_id, "name": name, "look": look, "emoji": emoji }));
            }
        }
        for row in rows.iter_mut() {
            if let Some(list) = by_root.remove(&row.id) {
                row.reply_authors = Some(Value::Array(list));
            }
        }
        Ok(())
    }

    pub async fn events_since_in(&self, org: Uuid, after_seq: i64, limit: i64) -> Result<Vec<WorldEvent>> {
        Ok(sqlx::query_as::<_, WorldEvent>(
            "SELECT * FROM world_events WHERE seq > $1 AND org_id = $3 ORDER BY seq LIMIT $2",
        )
        .bind(after_seq)
        .bind(limit)
        .bind(org)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn replay_gap(&self, org: Uuid, after_seq: i64, cap: i64) -> Result<ReplayGap> {
        let (head, missed): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT COALESCE(MAX(seq), 0) FROM world_events WHERE org_id = $2),
                    (SELECT COUNT(*) FROM (SELECT 1 FROM world_events WHERE seq > $1 AND org_id = $2 LIMIT $3) gap)",
        )
        .bind(after_seq)
        .bind(org)
        .bind(cap + 1)
        .fetch_one(&self.pool)
        .await?;
        Ok(ReplayGap { head, missed })
    }

    pub async fn recent_events(&self, agent_id: Option<Uuid>, limit: i64) -> Result<Vec<WorldEvent>> {
        self.recent_events_in(None, agent_id, limit).await
    }

    pub async fn recent_events_in(&self, org: Option<Uuid>, agent_id: Option<Uuid>, limit: i64) -> Result<Vec<WorldEvent>> {
        let mut rows = sqlx::query_as::<_, WorldEvent>(
            "SELECT * FROM world_events WHERE ($1::uuid IS NULL OR agent_id = $1) AND ($3::uuid IS NULL OR org_id = $3) ORDER BY seq DESC LIMIT $2",
        )
        .bind(agent_id)
        .bind(limit)
        .bind(org)
        .fetch_all(&self.pool)
        .await?;
        rows.reverse();
        Ok(rows)
    }

    pub async fn agent_feed(&self, org: Option<Uuid>, agent_id: Option<Uuid>, types: &[String], limit: i64) -> Result<Vec<WorldEvent>> {
        let patterns = event_type_patterns(types);
        let mut rows = sqlx::query_as::<_, WorldEvent>(
            "SELECT * FROM world_events
             WHERE (cardinality($1::text[]) = 0 OR type LIKE ANY($1))
               AND ($2::uuid IS NULL OR agent_id = $2)
               AND ($4::uuid IS NULL OR org_id = $4)
               AND (cardinality($1::text[]) > 0 OR COALESCE(payload->>'quiet', '') <> 'true')
             ORDER BY seq DESC LIMIT $3",
        )
        .bind(&patterns)
        .bind(agent_id)
        .bind(limit)
        .bind(org)
        .fetch_all(&self.pool)
        .await?;
        rows.reverse();
        Ok(rows)
    }

    pub async fn mcp_agent_feed(
        &self,
        org: Uuid,
        caller: Uuid,
        owner: Option<Uuid>,
        owned: &[Uuid],
        types: &[String],
        limit: i64,
    ) -> Result<Vec<WorldEvent>> {
        let patterns = event_type_patterns(types);
        let org_visible: Vec<String> = crate::event_scope::ORG_VISIBLE
            .iter()
            .map(|kind| if kind.ends_with('.') { format!("{kind}%") } else { (*kind).to_string() })
            .collect();
        let loka_private: Vec<String> = crate::loka::PRIVATE_PREFIXES.iter().map(|kind| format!("{kind}%")).collect();
        let mut rows = sqlx::query_as::<_, WorldEvent>(
            "SELECT e.* FROM world_events e
             CROSS JOIN LATERAL (
               SELECT COALESCE(
                 e.related_task_id,
                 world_event_related_task_id(e.task_id, e.run_id, e.session_id, e.payload)
               ) AS task_id
             ) event_quest
             LEFT JOIN agent_tasks quest ON quest.id = event_quest.task_id
             WHERE (cardinality($1::text[]) = 0 OR e.type LIKE ANY($1))
               AND e.org_id = $2
               AND (e.agent_id IS NULL
                 OR e.agent_id = ANY($5)
                 OR (e.quest_scope IS NOT NULL AND e.type = 'task.changed'))
               AND (cardinality($1::text[]) > 0 OR COALESCE(e.payload->>'quiet', '') <> 'true')
               AND ((e.type IN ('task.changed', 'task.deleted')
                     AND (e.quest_scope IS NOT NULL
                       OR (e.agent_id IS NULL AND jsonb_typeof(e.payload->'audience') = 'array')))
                 OR (event_quest.task_id IS NULL AND e.type NOT LIKE 'task.%')
                 OR (quest.org_id = e.org_id
                   AND CASE WHEN $4::uuid IS NULL THEN quest.assigned_agent_id = $3
                     ELSE EXISTS (
                       SELECT 1 FROM agent_profiles quest_agent
                       WHERE quest_agent.id = quest.assigned_agent_id AND quest_agent.owner_user_id = $4)
                       OR (quest.assigned_agent_id IS NULL AND (quest.user_id = $4 OR quest.assignee_user_id = $4))
                   END))
               AND NOT EXISTS (
                 SELECT 1 FROM channels c
                 WHERE c.id = world_safe_uuid(e.payload->>'channel_id') AND c.kind <> 'channel'
                   AND NOT EXISTS (
                     SELECT 1 FROM channel_members m
                     WHERE m.channel_id = c.id
                       AND ((m.member_kind = 'user' AND m.member_id = $4)
                         OR (m.member_kind = 'agent' AND m.member_id = $3))))
               AND CASE WHEN $4::uuid IS NULL THEN
                 e.type NOT LIKE 'slack.%'
                 AND NOT (e.type IN ('task.changed', 'task.deleted')
                          AND (e.quest_scope IS NOT NULL OR e.agent_id IS NULL)
                          AND NOT (e.type = 'task.deleted' AND e.quest_scope IS NOT NULL AND e.agent_id = $3))
                 AND (e.type LIKE ANY($6) OR e.agent_id = $3)
               ELSE
                 NOT (((e.type LIKE 'slack.%' OR e.type LIKE 'todo.%' OR e.type LIKE 'github.%')
                       AND e.payload->>'owner_user_id' IS DISTINCT FROM $4::text)
                   OR (e.type LIKE 'timer.%' AND COALESCE(jsonb_typeof(e.payload->'owner_user_id') = 'string', false)
                       AND e.payload->>'owner_user_id' IS DISTINCT FROM $4::text))
                 AND NOT (
                   e.payload->>'owner_user_id' IS DISTINCT FROM $4::text
                   AND NOT (e.type LIKE 'team.%' AND COALESCE(e.payload->'audience' ? $4::text, false))
                   AND ((e.type LIKE ANY($7)
                         AND NOT (e.type LIKE ANY(ARRAY['region.%', 'report.%', 'presence.%'])
                                  AND COALESCE(e.payload->>'visibility' = 'public', false)))
                     OR (e.type LIKE 'item.%' AND COALESCE(e.payload->'private' = 'true'::jsonb, false))))
                 AND CASE
                   WHEN e.agent_id IS NOT NULL AND world_safe_uuid(e.payload->>'thread_user_id') IS NOT NULL
                     THEN world_safe_uuid(e.payload->>'thread_user_id') = $4
                   WHEN e.agent_id IS NOT NULL AND (e.type LIKE 'message.%' OR e.type LIKE 'messages.%')
                     THEN CASE WHEN e.actor_user_id IS NOT NULL THEN e.actor_user_id = $4 ELSE e.agent_id = ANY($5) END
                   WHEN e.quest_scope IS NOT NULL AND e.type IN ('task.changed', 'task.deleted')
                     THEN CASE WHEN e.type = 'task.deleted'
                       THEN world_quest_event_detail_allows_in(e.quest_scope, $4, e.org_id)
                       ELSE world_quest_event_scope_allows_in(e.quest_scope, $4, e.org_id)
                     END
                   WHEN e.agent_id IS NULL AND e.type IN ('task.changed', 'task.deleted')
                     THEN COALESCE(e.payload->'audience' ? $4::text, false)
                   WHEN e.type LIKE ANY($6) THEN true
                   ELSE e.actor_user_id = $4
                     OR e.payload->>'owner_user_id' = $4::text
                     OR COALESCE(e.payload->'audience' ? $4::text, false)
                     OR e.agent_id = ANY($5)
                 END
               END
             ORDER BY e.seq DESC LIMIT $8",
        )
        .bind(&patterns)
        .bind(org)
        .bind(caller)
        .bind(owner)
        .bind(owned)
        .bind(&org_visible)
        .bind(&loka_private)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        rows.reverse();
        if let Some(viewer) = owner {
            rows = rows
                .into_iter()
                .map(|event| crate::event_scope::card_invalidation_for_viewer(event, viewer, false, false))
                .collect();
        }
        Ok(rows)
    }

}
