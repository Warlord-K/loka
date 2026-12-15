#[allow(unused_imports)]
use super::*;

pub fn main_clarification_task(origin: &Value) -> Option<Uuid> {
    origin.get("task_id").and_then(Value::as_str).and_then(|task| task.parse().ok())
}

pub fn main_clarification_context_task(origin: &Value) -> Option<Uuid> {
    origin.get("context_task_id").and_then(Value::as_str).and_then(|task| task.parse().ok())
}

pub fn main_clarification_resumes(origin: &Value) -> bool {
    origin.get("resume").and_then(Value::as_bool) == Some(true)
}

pub(super) fn main_clarification_source(origin: &Value) -> Option<i64> {
    origin.get("source_inbox_id").and_then(Value::as_i64)
}

pub(super) fn clarification_channel_route(route: &Value) -> Option<(Uuid, i64, i64)> {
    let channel_id = route.get("channel_id")?.as_str()?.parse().ok()?;
    let message_id = route.get("message_id")?.as_i64().filter(|id| *id > 0)?;
    let root_id = route.get("root_id")?.as_i64().filter(|id| *id > 0)?;
    Some((channel_id, message_id, root_id))
}

pub(super) fn clarification_channel_from_mention(payload: &Value) -> Option<(Uuid, i64, i64)> {
    let channel_id = payload.get("channel_id")?.as_str()?.parse().ok()?;
    let message_id = payload.get("message_id")?.as_i64().filter(|id| *id > 0)?;
    let root_id = payload.get("reply_to").and_then(Value::as_i64).unwrap_or(message_id);
    (root_id > 0).then_some((channel_id, message_id, root_id))
}

pub async fn clarification_channel_allowed(
    conn: &mut sqlx::PgConnection,
    agent_id: Uuid,
    route: &Value,
) -> std::result::Result<bool, sqlx::Error> {
    let Some((channel_id, message_id, root_id)) = clarification_channel_route(route) else {
        return Ok(false);
    };
    let valid = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (
           SELECT 1
           FROM agent_profiles a
           JOIN channels c ON c.id = $2 AND c.org_id = a.org_id
           JOIN org_members om ON om.org_id = c.org_id AND om.user_id = a.owner_user_id
           JOIN channel_messages source
             ON source.channel_id = c.id AND source.id = $3
            AND source.author_kind = 'user' AND source.author_user_id = a.owner_user_id
           JOIN channel_messages root
             ON root.channel_id = c.id AND root.id = $4 AND root.reply_to IS NULL
           WHERE a.id = $1 AND a.owner_user_id IS NOT NULL
             AND COALESCE(source.reply_to, source.id) = root.id
             AND (c.kind = 'channel' OR EXISTS (
               SELECT 1 FROM channel_members member
               WHERE member.channel_id = c.id AND member.member_kind = 'user' AND member.member_id = a.owner_user_id
             ))
         )",
    )
    .bind(agent_id)
    .bind(channel_id)
    .bind(message_id)
    .bind(root_id)
    .fetch_one(&mut *conn)
    .await?;
    if !valid {
        return Ok(false);
    }
    crate::channels::agent_reaches_channel_with(conn, channel_id, agent_id, true).await
}

pub(super) async fn main_clarification_source_valid(
    conn: &mut sqlx::PgConnection,
    origin: &Value,
    agent_id: Uuid,
    task_id: Option<Uuid>,
) -> Result<bool> {
    let Some(source_id) = main_clarification_source(origin) else {
        return Ok(task_id.is_some());
    };
    let source = sqlx::query_as::<_, (String, Value)>(
        "SELECT kind, payload FROM agent_inbox WHERE id = $1 AND agent_id = $2 FOR UPDATE",
    )
    .bind(source_id)
    .bind(agent_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((kind, payload)) = source else {
        return Ok(false);
    };
    let owner = payload.get("from_owner").and_then(Value::as_bool) == Some(true);
    let source_task = payload.get("task_id").and_then(Value::as_str).and_then(|task| task.parse::<Uuid>().ok());
    let source_scope = task_id.or_else(|| main_clarification_context_task(origin));
    Ok(match kind.as_str() {
        "task.assigned" => {
            task_id == source_task
                && task_id.is_some()
                && payload.get("subscribed").and_then(Value::as_bool) != Some(true)
                && payload.get("clarification_continuation").is_none()
        }
        "message" => {
            if let Some(route) = origin.get("clarification_channel") {
                owner
                    && task_id.is_none()
                    && source_task.is_none()
                    && payload.get("clarification_channel") == Some(route)
                    && payload.get("clarification_continuation").is_some()
                    && clarification_handoff(&payload).is_some()
                    && clarification_channel_allowed(conn, agent_id, route).await?
            } else {
                owner && source_scope == source_task
            }
        }
        "channel.mention" => {
            let route = origin.get("clarification_channel");
            owner
                && task_id.is_none()
                && source_task.is_none()
                && route.and_then(clarification_channel_route) == clarification_channel_from_mention(&payload)
                && match route {
                    Some(route) => clarification_channel_allowed(conn, agent_id, route).await?,
                    None => false,
                }
        }
        "onboarding.finished" => owner && task_id.is_none(),
        _ => false,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainClarificationPost {
    Posted,
    AlreadyHandled,
    Refused,
}

pub const CLARIFICATION_POST_REFUSED: &str =
    "I could not attach that question because the request changed. Please send the request again.";

pub fn main_clarification_open(status: &str, assigned: Option<Uuid>, agent_id: Uuid, resumed: bool) -> bool {
    assigned == Some(agent_id)
        && (matches!(status, "todo" | "planning" | "in_progress") || (resumed && status != "cancelled"))
}

pub async fn quest_clarification_with(
    conn: &mut sqlx::PgConnection,
    task_id: Uuid,
    agent_id: Uuid,
    owner_user_id: Uuid,
) -> Result<Option<AgentMessage>> {
    Ok(sqlx::query_as::<_, AgentMessage>(&format!(
        "SELECT m.*
         FROM agent_messages m
         JOIN agent_profiles a ON a.id = m.agent_id
         JOIN agent_tasks t ON t.id = $1 AND t.assigned_agent_id = m.agent_id
         LEFT JOIN agent_sessions s
           ON s.id::text = m.meta->'clarification'->>'session_id'
          AND s.agent_id = m.agent_id AND s.task_id = t.id AND s.status <> 'archived'
         WHERE m.agent_id = $2 AND m.author_kind <> 'user' AND a.owner_user_id = $3
           AND {}
           AND COALESCE(m.meta->'clarification'->>'task_id', m.meta->'clarify_request'->>'task_id') = t.id::text
           AND NOT EXISTS (
             SELECT 1 FROM agent_messages answer
             WHERE answer.agent_id = m.agent_id AND answer.meta->>'answers' = m.id::text
           )
           AND NOT EXISTS (
             SELECT 1 FROM agent_inbox i
             WHERE i.agent_id = m.agent_id AND i.kind = 'task.assigned'
               AND i.status IN ('pending', 'processing')
               AND i.payload->>'task_id' = t.id::text
               AND i.payload ? 'clarification_continuation'
               AND (
                 i.payload->'clarification_waiting_for'->>'prerequisite' = 'clarification'
                 AND (s.id IS NULL OR i.payload->'clarification_waiting_for'->>'session_id' = s.id::text)
               ) IS NOT TRUE
           )
           AND (
             (m.meta->'clarification' IS NOT NULL AND s.plan_state = 'clarifying' AND t.status IN ('in_progress', 'failed'))
             OR
             (m.meta->'clarify_request' IS NOT NULL AND (
               t.status IN ('todo', 'planning', 'in_progress')
               OR (m.meta->'clarify_request'->>'resume' = 'true' AND t.status <> 'cancelled')
             ))
           )
         ORDER BY CASE WHEN m.meta->'clarification' IS NOT NULL THEN 0 ELSE 1 END,
                  m.created_at DESC, m.id DESC
         LIMIT 1",
        crate::guests::thread_filter("$2", "$3"),
    ))
    .bind(task_id)
    .bind(agent_id)
    .bind(owner_user_id)
    .fetch_optional(conn)
    .await?)
}

pub async fn clarification_continuation_pending_with(
    conn: &mut sqlx::PgConnection,
    task_id: Uuid,
    agent_id: Uuid,
) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (
           SELECT 1 FROM agent_inbox
           WHERE agent_id = $2 AND kind = 'task.assigned'
             AND status IN ('pending', 'processing')
             AND payload->>'task_id' = $1::text
             AND payload ? 'clarification_continuation'
         )",
    )
    .bind(task_id)
    .bind(agent_id)
    .fetch_one(conn)
    .await?)
}

pub(crate) async fn transfer_retry_clarification_resources(
    tx: &mut Transaction<'_, Postgres>,
    source_run: Uuid,
    retry_run: Uuid,
) -> Result<()> {
    transfer_clarification_resources(tx, source_run, retry_run, false).await
}

pub(crate) async fn transfer_plan_clarification_resources(
    tx: &mut Transaction<'_, Postgres>,
    source_run: Uuid,
    next_run: Uuid,
) -> Result<()> {
    transfer_clarification_resources(tx, source_run, next_run, true).await
}

pub(super) async fn transfer_clarification_resources(
    tx: &mut Transaction<'_, Postgres>,
    source_run: Uuid,
    next_run: Uuid,
    same_session: bool,
) -> Result<()> {
    let compatible = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (
           SELECT 1 FROM session_runs source
           JOIN session_runs next
             ON next.agent_id = source.agent_id
            AND next.task_id IS NOT DISTINCT FROM source.task_id
            AND (NOT $3 OR next.session_id = source.session_id)
           WHERE source.id = $1 AND next.id = $2
         )",
    )
    .bind(source_run)
    .bind(next_run)
    .bind(same_session)
    .fetch_one(&mut **tx)
    .await?;
    if !compatible {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO runner_run_inbox (run_id, inbox_id)
         SELECT $2, x.inbox_id
         FROM runner_run_inbox x
         JOIN agent_inbox i ON i.id = x.inbox_id
         JOIN session_runs source ON source.id = x.run_id
         WHERE x.run_id = $1 AND i.agent_id = source.agent_id
           AND i.status = 'done' AND i.payload ? 'clarification_continuation'
         ON CONFLICT DO NOTHING",
    )
    .bind(source_run)
    .bind(next_run)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "UPDATE agent_messages answer SET run_id = $2
         FROM session_runs source
         WHERE source.id = $1 AND answer.run_id = source.id
           AND answer.agent_id = source.agent_id
           AND answer.author_kind = 'user' AND answer.meta ? 'answers'
           AND EXISTS (
             SELECT 1 FROM agent_messages card
             JOIN agent_sessions card_session
               ON card_session.id::text = card.meta->'clarification'->>'session_id'
              AND card_session.agent_id = source.agent_id
              AND card_session.task_id = source.task_id
             WHERE card.id::text = answer.meta->>'answers' AND card.agent_id = answer.agent_id
               AND card.author_kind <> 'user'
               AND card.meta->'clarification'->>'task_id' = source.task_id::text
           )",
    )
    .bind(source_run)
    .bind(next_run)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(super) fn clarification_continuation_meta(payload: &Value) -> Option<(Uuid, Uuid, &str, bool)> {
    let card = payload.get("clarification_continuation")?.as_str()?.parse().ok()?;
    let task = payload.get("task_id")?.as_str()?.parse().ok()?;
    let status = payload.get("clarification_status")?.as_str()?;
    let resumed = payload.get("clarification_resume").and_then(Value::as_bool) == Some(true);
    (payload.get("resume").and_then(Value::as_bool) == Some(true)).then_some((card, task, status, resumed))
}

pub(super) fn clarification_continuation_card(payload: &Value) -> Option<Uuid> {
    payload.get("clarification_continuation")?.as_str()?.parse().ok()
}

pub(super) fn clarification_handoff(payload: &Value) -> Option<(&str, &str, &str)> {
    let handoff = payload.get("clarification_handoff")?;
    Some((
        handoff.get("request")?.as_str()?,
        handoff.get("question")?.as_str()?,
        handoff.get("answer")?.as_str()?,
    ))
}

pub fn clarification_continuation_unbound(item: &InboxItem) -> bool {
    item.kind == "message"
        && item.payload.get("task_id").is_none_or(Value::is_null)
        && item.payload.get("from_owner").and_then(Value::as_bool) == Some(true)
        && clarification_continuation_card(&item.payload).is_some()
        && clarification_handoff(&item.payload).is_some()
}

pub fn clarification_continuation_brief(item: &InboxItem) -> Option<String> {
    let bound = clarification_continuation_task(item).is_some();
    let unbound = clarification_continuation_unbound(item);
    if !bound && !unbound {
        return None;
    }
    if let Some(handoff) = item.payload.get("clarification_handoff").and_then(Value::as_object) {
        let request = handoff.get("request").and_then(Value::as_str);
        let question = handoff.get("question").and_then(Value::as_str)?;
        let answer = handoff.get("answer").and_then(Value::as_str)?;
        let mut brief = crate::quests::clarification_exchange(request, question, answer, &item.payload);
        if unbound {
            if let Some(note) = clarification_channel_handoff(&item.payload) {
                brief.push_str(&note);
            }
        }
        return Some(brief);
    }
    if !bound {
        return None;
    }
    let brief = item.payload.get("brief").and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty())?;
    let resources = crate::quests::clarification_answer_resources(&item.payload);
    Some(format!("{brief}{resources}"))
}

pub(super) fn clarification_channel_handoff(payload: &Value) -> Option<String> {
    let route = payload.get("clarification_channel")?;
    let channel_id = route.get("channel_id")?.as_str()?.parse::<Uuid>().ok()?;
    let root_id = route.get("root_id")?.as_i64().filter(|id| *id > 0)?;
    Some(format!(
        "\n\n[private channel handoff]\nThe accepted answer and files are private. Put any outward update in the original channel with post_to_channel (channel: {channel_id}, thread: msg:ch{root_id}) without quoting private details."
    ))
}

pub(super) fn clarification_continuation_unbound_matches(
    item: &InboxItem,
    agent_id: Uuid,
    kind: &str,
    inbox_status: &str,
    payload: &Value,
) -> bool {
    clarification_continuation_unbound(item)
        && agent_id == item.agent_id
        && kind == "message"
        && matches!(inbox_status, "pending" | "processing")
        && payload.get("task_id").is_none_or(Value::is_null)
        && payload.get("from_owner").and_then(Value::as_bool) == Some(true)
        && clarification_continuation_card(payload) == clarification_continuation_card(&item.payload)
        && payload.get("clarification_handoff") == item.payload.get("clarification_handoff")
        && clarification_handoff(payload).is_some()
}

pub(super) fn clarification_continuation_matches(
    item: &InboxItem,
    task_status: &str,
    assigned: Option<Uuid>,
    agent_id: Uuid,
    kind: &str,
    inbox_status: &str,
    payload: &Value,
) -> bool {
    let Some((card_id, task_id, accepted_status, resumed)) = clarification_continuation_meta(&item.payload) else {
        return false;
    };
    kind == "task.assigned"
        && agent_id == item.agent_id
        && matches!(inbox_status, "pending" | "processing")
        && clarification_continuation_meta(payload).is_some_and(|(current_card, current_task, current_status, current_resumed)| {
            current_card == card_id
                && current_task == task_id
                && current_status == accepted_status
                && current_resumed == resumed
                && current_status == task_status
                && main_clarification_open(task_status, assigned, agent_id, resumed)
        })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ClarificationContinuationKind {
    Bound,
    Unbound,
}

pub(super) async fn clarification_continuation_current_for_task(
    conn: &mut sqlx::PgConnection,
    item: &InboxItem,
    task_id: Uuid,
    task_status: &str,
    assigned: Option<Uuid>,
) -> Result<Option<ClarificationContinuationKind>> {
    let current = sqlx::query_as::<_, (Uuid, String, String, Value)>(
        "SELECT agent_id, kind, status, payload FROM agent_inbox WHERE id = $1 FOR UPDATE",
    )
    .bind(item.id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((agent_id, kind, inbox_status, payload)) = current.as_ref() else {
        return Ok(None);
    };
    if clarification_continuation_meta(&item.payload).is_some_and(|(_, bound_task, _, _)| bound_task == task_id)
        && clarification_continuation_matches(item, task_status, assigned, *agent_id, kind, inbox_status, payload)
    {
        return Ok(Some(ClarificationContinuationKind::Bound));
    }
    if assigned != Some(item.agent_id)
        || matches!(task_status, "done" | "cancelled")
        || !clarification_continuation_unbound_matches(item, *agent_id, kind, inbox_status, payload)
    {
        return Ok(None);
    }
    Ok(Some(ClarificationContinuationKind::Unbound))
}

pub(super) async fn link_clarification_continuation(
    conn: &mut sqlx::PgConnection,
    run_id: Uuid,
    item: &InboxItem,
) -> Result<()> {
    sqlx::query("INSERT INTO runner_run_inbox (run_id, inbox_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
        .bind(run_id)
        .bind(item.id)
        .execute(conn)
        .await?;
    Ok(())
}

pub(super) async fn finish_clarification_continuation(conn: &mut sqlx::PgConnection, item_id: i64, error: Option<&str>) -> Result<()> {
    sqlx::query(
        "UPDATE agent_inbox SET status = 'done', error = $2, done_at = NOW()
         WHERE id = $1 AND status IN ('pending', 'processing') AND payload ? 'clarification_continuation'",
    )
    .bind(item_id)
    .bind(error)
    .execute(conn)
    .await?;
    Ok(())
}

pub(super) async fn park_clarification_continuation(
    conn: &mut sqlx::PgConnection,
    item: &InboxItem,
    task_id: Uuid,
    session_id: Uuid,
    prerequisite: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE agent_inbox
         SET status = 'pending', retry_at = 'infinity',
             error = 'Waiting for the quest to continue',
             payload = jsonb_set(payload, '{clarification_waiting_for}', jsonb_build_object(
               'task_id', $2::text, 'session_id', $3::text, 'prerequisite', $4::text))
         WHERE id = $1 AND status = 'processing' AND payload ? 'clarification_continuation'",
    )
    .bind(item.id)
    .bind(task_id)
    .bind(session_id)
    .bind(prerequisite)
    .execute(conn)
    .await?;
    Ok(())
}

pub(crate) async fn adopt_saved_clarifications(
    conn: &mut sqlx::PgConnection,
    run_id: Uuid,
    session_id: Uuid,
    agent_id: Uuid,
    task_id: Uuid,
) -> Result<u64> {
    let task = sqlx::query_as::<_, (String, Option<Uuid>)>(
        "SELECT status, assigned_agent_id FROM agent_tasks WHERE id = $1",
    )
    .bind(task_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((status, assigned)) = task else {
        return Ok(0);
    };
    let items = sqlx::query_as::<_, InboxItem>(
        "SELECT id, agent_id, kind, event_seq, payload, status, attempts, created_at
         FROM agent_inbox
         WHERE agent_id = $1 AND kind IN ('task.assigned', 'message') AND status IN ('pending', 'processing')
           AND (
             (payload->'clarification_waiting_for'->>'task_id' = $2::text
               AND payload->'clarification_waiting_for'->>'session_id' = $3::text)
             OR (kind = 'task.assigned' AND payload->>'task_id' = $2::text
               AND NOT payload ? 'clarification_waiting_for')
           )
           AND payload ? 'clarification_continuation'
         ORDER BY id
         FOR UPDATE",
    )
    .bind(agent_id)
    .bind(task_id)
    .bind(session_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut adopted = 0;
    for item in items {
        let valid = clarification_continuation_matches(
            &item, &status, assigned, item.agent_id, &item.kind, &item.status, &item.payload,
        ) || assigned == Some(item.agent_id)
            && !matches!(status.as_str(), "done" | "cancelled")
            && clarification_continuation_unbound_matches(
                &item, item.agent_id, &item.kind, &item.status, &item.payload,
            );
        if !valid {
            finish_clarification_continuation(
                &mut *conn,
                item.id,
                Some("Quest changed after the clarification answer"),
            )
            .await?;
            continue;
        }
        let Some(exchange) = clarification_continuation_brief(&item) else {
            finish_clarification_continuation(&mut *conn, item.id, Some("Invalid clarification continuation")).await?;
            continue;
        };
        let updated = sqlx::query(
            "UPDATE session_runs SET prompt = prompt || E'\n\n[clarification answered while this quest was waiting]\n' || $2
             WHERE id = $1 AND session_id = $3 AND agent_id = $4 AND task_id = $5 AND status = 'queued'",
        )
        .bind(run_id)
        .bind(exchange)
        .bind(session_id)
        .bind(agent_id)
        .bind(task_id)
        .execute(&mut *conn)
        .await?;
        if updated.rows_affected() == 0 {
            continue;
        }
        link_clarification_continuation(conn, run_id, &item).await?;
        finish_clarification_continuation(conn, item.id, None).await?;
        adopted += 1;
    }
    Ok(adopted)
}

pub async fn adopt_saved_clarifications_into_queued_run(
    conn: &mut sqlx::PgConnection,
    agent_id: Uuid,
    task_id: Uuid,
) -> Result<Option<Uuid>> {
    let queued = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT r.id, r.session_id
         FROM session_runs r
         JOIN agent_sessions s ON s.id = r.session_id
         WHERE r.agent_id = $1 AND r.task_id = $2 AND r.kind = 'followup' AND r.status = 'queued'
           AND s.agent_id = $1 AND s.task_id = $2 AND s.role = 'task' AND s.status <> 'archived'
         ORDER BY r.created_at, r.id
         FOR UPDATE OF r, s LIMIT 1",
    )
    .bind(agent_id)
    .bind(task_id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((run_id, session_id)) = queued else {
        return Ok(None);
    };
    Ok((adopt_saved_clarifications(conn, run_id, session_id, agent_id, task_id).await? > 0).then_some(run_id))
}

pub fn clarification_continuation_task(item: &InboxItem) -> Option<Uuid> {
    if item.kind != "task.assigned" {
        return None;
    }
    clarification_continuation_meta(&item.payload).map(|(_, task, _, _)| task)
}

pub(super) async fn retire_task_continuations(
    tx: &mut Transaction<'_, Postgres>,
    task_id: Uuid,
    agent_id: Option<Uuid>,
    note: &str,
) -> Result<Vec<Uuid>> {
    Ok(sqlx::query_scalar(
        "UPDATE agent_inbox SET status = 'done', error = $3, done_at = NOW()
         WHERE kind IN ('task.assigned', 'message') AND status IN ('pending', 'processing')
           AND (payload->>'task_id' = $1::text
             OR payload->'clarification_waiting_for'->>'task_id' = $1::text)
           AND payload ? 'clarification_continuation'
           AND ($2::uuid IS NULL OR agent_id = $2)
         RETURNING agent_id",
    )
    .bind(task_id)
    .bind(agent_id)
    .bind(note)
    .fetch_all(&mut **tx)
    .await?)
}

pub(crate) async fn settle_task_closure(
    tx: &mut Transaction<'_, Postgres>,
    task_id: Uuid,
    agent_id: Option<Uuid>,
    note: &str,
) -> Result<Vec<Uuid>> {
    let task_ids = match agent_id {
        Some(_) => vec![task_id],
        None => {
            sqlx::query_scalar::<_, Uuid>(
                "WITH RECURSIVE closed(id, parent_task_id) AS (
                   SELECT id, parent_task_id FROM agent_tasks WHERE id = $1
                   UNION
                   SELECT parent.id, parent.parent_task_id
                   FROM agent_tasks parent JOIN closed child ON parent.id = child.parent_task_id
                   WHERE parent.status = 'done' AND parent.completed_at = NOW()
                 )
                 SELECT id FROM closed",
            )
            .bind(task_id)
            .fetch_all(&mut **tx)
            .await?
        }
    };
    let mut agents = Vec::new();
    for closed_task in task_ids {
        let close_note = if closed_task == task_id { note } else { "All quest parts finished" };
        agents.extend(settle_task_clarifications(tx, closed_task, agent_id, None, None, close_note).await?);
        agents.extend(retire_task_continuations(tx, closed_task, agent_id, close_note).await?);
    }
    agents.sort_unstable();
    agents.dedup();
    Ok(agents)
}

pub async fn settle_task_clarification_siblings(
    tx: &mut Transaction<'_, Postgres>,
    task_id: Uuid,
    agent_id: Uuid,
    keep_card: Uuid,
    keep_session: Option<Uuid>,
    note: &str,
) -> Result<Vec<Uuid>> {
    settle_task_clarifications(tx, task_id, Some(agent_id), Some(keep_card), keep_session, note).await
}

pub(super) async fn settle_task_clarifications(
    tx: &mut Transaction<'_, Postgres>,
    task_id: Uuid,
    agent_id: Option<Uuid>,
    keep_card: Option<Uuid>,
    keep_session: Option<Uuid>,
    note: &str,
) -> Result<Vec<Uuid>> {
    let cards = sqlx::query_as::<_, (Uuid, Option<Uuid>, Uuid, Uuid, Uuid)>(
        "SELECT m.id,
                CASE WHEN m.meta->'clarification' IS NOT NULL THEN s.id ELSE m.session_id END,
                m.agent_id, a.owner_user_id, $1::uuid
         FROM agent_messages m
         JOIN agent_profiles a ON a.id = m.agent_id AND a.owner_user_id IS NOT NULL
         LEFT JOIN agent_sessions s ON s.id::text = m.meta->'clarification'->>'session_id' AND s.agent_id = m.agent_id
         WHERE COALESCE(m.meta->'clarification'->>'task_id', m.meta->'clarify_request'->>'task_id') = $1::uuid::text
           AND ($2::uuid IS NULL OR m.agent_id = $2)
           AND ($3::uuid IS NULL OR m.id <> $3)
           AND (m.meta->'clarify_request' IS NOT NULL OR (s.task_id = $1 AND s.plan_state = 'clarifying'))
           AND NOT EXISTS (SELECT 1 FROM agent_messages answer WHERE answer.agent_id = m.agent_id AND answer.meta->>'answers' = m.id::text)
         ORDER BY m.created_at FOR UPDATE OF m",
    )
    .bind(task_id)
    .bind(agent_id)
    .bind(keep_card)
    .fetch_all(&mut **tx)
    .await?;
    let mut agents = settle_clarification_cards(tx, cards, note).await?;
    agents.extend(sqlx::query_scalar::<_, Uuid>(
        "UPDATE agent_sessions SET plan_state = NULL, updated_at = NOW()
         WHERE task_id = $1 AND ($2::uuid IS NULL OR agent_id = $2)
           AND ($3::uuid IS NULL OR id <> $3) AND plan_state = 'clarifying'
         RETURNING agent_id",
    )
    .bind(task_id)
    .bind(agent_id)
    .bind(keep_session)
    .fetch_all(&mut **tx)
    .await?);
    agents.sort_unstable();
    agents.dedup();
    Ok(agents)
}

pub(crate) async fn settle_deleted_task_clarifications(
    tx: &mut Transaction<'_, Postgres>,
    task_ids: &[Uuid],
    note: &str,
) -> Result<Vec<Uuid>> {
    if task_ids.is_empty() {
        return Ok(Vec::new());
    }
    let locked = sqlx::query_scalar::<_, Uuid>(
        "WITH RECURSIVE deleted(id) AS (
           SELECT id FROM agent_tasks WHERE id = ANY($1)
           UNION
           SELECT child.id FROM agent_tasks child JOIN deleted parent ON child.parent_task_id = parent.id
         )
         SELECT task.id FROM agent_tasks task JOIN deleted ON deleted.id = task.id
         ORDER BY task.id FOR UPDATE OF task",
    )
    .bind(task_ids)
    .fetch_all(&mut **tx)
    .await?;
    if locked.is_empty() {
        return Ok(Vec::new());
    }
    settle_contextual_task_clarifications(tx, &locked, note).await
}

pub(crate) async fn settle_contextual_task_clarifications(
    tx: &mut Transaction<'_, Postgres>,
    task_ids: &[Uuid],
    note: &str,
) -> Result<Vec<Uuid>> {
    if task_ids.is_empty() {
        return Ok(Vec::new());
    }
    let cards = sqlx::query_as::<_, (Uuid, Option<Uuid>, Uuid, Uuid, Uuid)>(
        "SELECT m.id, m.session_id, m.agent_id, a.owner_user_id,
                world_safe_uuid(m.meta->'clarify_request'->>'context_task_id')
         FROM agent_messages m
         JOIN agent_profiles a ON a.id = m.agent_id AND a.owner_user_id IS NOT NULL
         WHERE m.author_kind <> 'user'
           AND world_safe_uuid(m.meta->'clarify_request'->>'context_task_id') = ANY($1)
           AND NOT EXISTS (SELECT 1 FROM agent_messages answer WHERE answer.agent_id = m.agent_id AND answer.meta->>'answers' = m.id::text)
         ORDER BY m.created_at FOR UPDATE OF m",
    )
    .bind(task_ids)
    .fetch_all(&mut **tx)
    .await?;
    settle_clarification_cards(tx, cards, note).await
}

pub(super) async fn settle_clarification_cards(
    tx: &mut Transaction<'_, Postgres>,
    cards: Vec<(Uuid, Option<Uuid>, Uuid, Uuid, Uuid)>,
    note: &str,
) -> Result<Vec<Uuid>> {
    let mut agents = Vec::new();
    for (card_id, session_id, agent_id, owner, task_id) in cards {
        let message_id = sqlx::query_scalar::<_, Uuid>(
            "INSERT INTO agent_messages (agent_id, author_kind, author_user_id, body, meta)
             VALUES ($1, 'user', $2, $3, $4) RETURNING id",
        )
        .bind(agent_id)
        .bind(owner)
        .bind(note)
        .bind(json!({ "answers": card_id, "auto": true }))
        .fetch_one(&mut **tx)
        .await?;
        let mut event = NewEvent::new("message.created")
            .agent(agent_id)
            .task(Some(task_id))
            .actor(Some(owner))
            .payload(json!({
                "message_id": message_id,
                "author": "Loka",
                "author_kind": "user",
                "body": note,
                "quiet": true,
                "answer_card": card_id,
            }));
        if let Some(session_id) = session_id {
            event = event.session(session_id);
        }
        emit_in(tx, &event, None).await?;
        emit_answered_card_settlement_in(tx, agent_id, card_id, Some(owner)).await?;
        agents.push(agent_id);
    }
    agents.sort_unstable();
    agents.dedup();
    Ok(agents)
}

impl WorldStore {
    pub async fn quest_clarification(
        &self,
        task_id: Uuid,
        agent_id: Uuid,
        owner_user_id: Uuid,
    ) -> Result<Option<AgentMessage>> {
        let mut conn = self.pool.acquire().await?;
        quest_clarification_with(&mut conn, task_id, agent_id, owner_user_id).await
    }

    async fn insert_main_clarification(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        task_id: Option<Uuid>,
        agent_name: &str,
        choices: &[String],
        message: NewMessage<'_>,
    ) -> Result<AgentMessage> {
        let agent_id = message.agent_id;
        let session_id = message.session_id;
        let run_id = message.run_id;
        let context_task_id = message
            .meta
            .get("clarify_request")
            .and_then(main_clarification_context_task);
        let body = message.body.to_string();
        let posted = self.insert_reply_with(&mut **tx, message, None).await?;
        let mut created = NewEvent::new("message.created")
            .agent(agent_id)
            .payload(json!({
                "message_id": posted.id,
                "author": agent_name,
                "author_kind": "agent",
                "body": body,
                "ask": true,
            }));
        let mut attention = NewEvent::new("attention.requested")
            .agent(agent_id)
            .payload(json!({
                "text": body,
                "agent": agent_name,
                "message_id": posted.id,
                "choices": choices,
                "clarification": true,
            }));
        if let Some(task_id) = task_id.or(context_task_id) {
            created = created.task(Some(task_id));
            attention = attention.task(Some(task_id));
        }
        if let Some(session_id) = session_id {
            created = created.session(session_id);
            attention = attention.session(session_id);
        }
        if let Some(run_id) = run_id {
            created = created.run(run_id);
            attention = attention.run(run_id);
        }
        emit_in(tx, &created, None).await?;
        emit_in(tx, &attention, None).await?;
        let changed = sqlx::query(
            "UPDATE agent_profiles SET status = 'waiting', status_detail = $2, updated_at = NOW()
             WHERE id = $1 AND (status IS DISTINCT FROM 'waiting' OR status_detail IS DISTINCT FROM $2)",
        )
        .bind(agent_id)
        .bind(crate::quests::CLARIFICATION_WAITING_DETAIL)
        .execute(&mut **tx)
        .await?
        .rows_affected();
        if changed > 0 {
            emit_in(
                tx,
                &NewEvent::new("agent.status")
                    .agent(agent_id)
                    .payload(json!({ "status": "waiting", "detail": crate::quests::CLARIFICATION_WAITING_DETAIL })),
                None,
            )
            .await?;
        }
        Ok(posted)
    }

    async fn post_clarification_channel_notice(&self, agent_id: Uuid, card_id: Uuid, route: &Value) -> Result<()> {
        let Some((channel_id, _, root_id)) = clarification_channel_route(route) else {
            return Ok(());
        };
        let Some(channel) = self.get_channel(channel_id).await? else {
            return Ok(());
        };
        self.post_channel_reply(
            &channel,
            crate::channels::Author::Agent(agent_id),
            &format!("[Answer privately](msg:{card_id})"),
            json!({ "no_wake": true }),
            Some(root_id),
        )
        .await?;
        Ok(())
    }

    pub async fn post_main_clarification(
        &self,
        task_id: Uuid,
        agent_name: &str,
        choices: &[String],
        message: NewMessage<'_>,
    ) -> Result<Option<AgentMessage>> {
        let (_, posted) = self
            .post_main_clarification_outcome(task_id, agent_name, choices, message)
            .await?;
        Ok(posted)
    }

    async fn post_main_clarification_outcome(
        &self,
        task_id: Uuid,
        agent_name: &str,
        choices: &[String],
        message: NewMessage<'_>,
    ) -> Result<(MainClarificationPost, Option<AgentMessage>)> {
        let Some(origin) = message.meta.get("clarify_request") else {
            return Ok((MainClarificationPost::Refused, None));
        };
        let linked_task = main_clarification_task(origin);
        if linked_task != Some(task_id) {
            return Ok((MainClarificationPost::Refused, None));
        }
        let resumed = main_clarification_resumes(origin);
        let mut tx = self.pool.begin().await?;
        let task = sqlx::query_as::<_, (String, Option<Uuid>, Option<Uuid>)>(
            "SELECT t.status, t.assigned_agent_id, a.owner_user_id
             FROM agent_tasks t LEFT JOIN agent_profiles a ON a.id = t.assigned_agent_id
             WHERE t.id = $1 FOR NO KEY UPDATE OF t",
        )
        .bind(task_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((status, assigned, Some(owner))) = task else {
            return Ok((MainClarificationPost::Refused, None));
        };
        let source_id = main_clarification_source(origin);
        if !main_clarification_source_valid(&mut tx, origin, message.agent_id, Some(task_id)).await? {
            return Ok((MainClarificationPost::Refused, None));
        }
        let replayed = if let Some(source_id) = source_id {
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (
                   SELECT 1 FROM agent_messages
                   WHERE agent_id = $1 AND author_kind = 'agent' AND meta->>'kind' = 'ask'
                     AND meta->'clarify_request'->>'task_id' = $2::text
                     AND meta->'clarify_request'->>'source_inbox_id' = $3::text
                 )",
            )
            .bind(message.agent_id)
            .bind(task_id)
            .bind(source_id)
            .fetch_one(&mut *tx)
            .await?
        } else if let Some(run_id) = message.run_id {
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS (
                   SELECT 1 FROM agent_messages
                   WHERE agent_id = $1 AND run_id = $2 AND author_kind = 'agent' AND meta->>'kind' = 'ask'
                     AND meta->'clarify_request'->>'task_id' = $3::text
                 )",
            )
            .bind(message.agent_id)
            .bind(run_id)
            .bind(task_id)
            .fetch_one(&mut *tx)
            .await?
        } else {
            false
        };
        if replayed
            || clarification_continuation_pending_with(&mut tx, task_id, message.agent_id).await?
            || quest_clarification_with(&mut tx, task_id, message.agent_id, owner).await?.is_some()
        {
            return Ok((MainClarificationPost::AlreadyHandled, None));
        }
        if !main_clarification_open(&status, assigned, message.agent_id, resumed) {
            return Ok((MainClarificationPost::Refused, None));
        }
        let run_id = message.run_id;
        let work_started = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM session_runs work
               WHERE work.kind IN ('task', 'followup')
                 AND (work.task_id = $1 OR work.session_id IN (SELECT id FROM agent_sessions WHERE task_id = $1))
                 AND (
                   work.status IN ('queued', 'running')
                   OR ($2::uuid IS NOT NULL AND work.created_at > (SELECT created_at FROM session_runs WHERE id = $2))
                 )
             )",
        )
        .bind(task_id)
        .bind(run_id)
        .fetch_one(&mut *tx)
        .await?;
        if work_started {
            return Ok((MainClarificationPost::Refused, None));
        }
        let posted = self
            .insert_main_clarification(&mut tx, Some(task_id), agent_name, choices, message)
            .await?;
        tx.commit().await?;
        Ok((MainClarificationPost::Posted, Some(posted)))
    }

    pub async fn post_main_request_clarification(
        &self,
        agent_name: &str,
        choices: &[String],
        message: NewMessage<'_>,
    ) -> Result<MainClarificationPost> {
        let Some(origin) = message.meta.get("clarify_request") else {
            return Ok(MainClarificationPost::Refused);
        };
        if let Some(task_id) = main_clarification_task(origin) {
            return self
                .post_main_clarification_outcome(task_id, agent_name, choices, message)
                .await
                .map(|(outcome, _)| outcome);
        }
        let Some(source_id) = main_clarification_source(origin) else {
            return Ok(MainClarificationPost::Refused);
        };
        let channel_route = origin.get("clarification_channel").cloned();
        let agent_id = message.agent_id;
        let mut tx = self.pool.begin().await?;
        if let Some(task_id) = main_clarification_context_task(origin) {
            let valid_context = sqlx::query_scalar::<_, bool>(
                "SELECT i.created_at >= COALESCE(t.completed_at, t.updated_at, t.created_at)
                 FROM agent_tasks t
                 JOIN agent_inbox i ON i.id = $2 AND i.agent_id = $3
                 WHERE t.id = $1 AND t.status = 'done' AND t.assigned_agent_id = $3
                   AND i.kind = 'message' AND i.payload->>'task_id' = $1::text
                 FOR NO KEY UPDATE OF t FOR UPDATE OF i",
            )
            .bind(task_id)
            .bind(source_id)
            .bind(agent_id)
            .fetch_optional(&mut *tx)
            .await?
            .unwrap_or(false);
            if !valid_context {
                return Ok(MainClarificationPost::Refused);
            }
        }
        if !main_clarification_source_valid(&mut tx, origin, message.agent_id, None).await? {
            return Ok(MainClarificationPost::Refused);
        }
        let replayed = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (
               SELECT 1 FROM agent_messages
               WHERE agent_id = $1 AND author_kind = 'agent' AND meta->>'kind' = 'ask'
                 AND meta->'clarify_request'->>'source_inbox_id' = $2::text
             )",
        )
        .bind(message.agent_id)
        .bind(source_id)
        .fetch_one(&mut *tx)
        .await?;
        if replayed {
            return Ok(MainClarificationPost::AlreadyHandled);
        }
        let posted = self.insert_main_clarification(&mut tx, None, agent_name, choices, message).await?;
        tx.commit().await?;
        if let Some(route) = channel_route {
            self.post_clarification_channel_notice(agent_id, posted.id, &route).await?;
        }
        Ok(MainClarificationPost::Posted)
    }

}
