#[allow(unused_imports)]
use super::*;

#[cfg(test)]
pub(super) mod message_task_tests {
    use super::*;

    pub(in crate::routes::world) async fn state(url: &str) -> anyhow::Result<AppState> {
        let db = loka_shared::db::Database::connect(url).await?;
        let pool = db.pool().clone();
        Ok(AppState {
            db,
            config: crate::config::ApiConfig { repos: vec![], backends: indexmap::IndexMap::new(), skills: vec![], mcp_servers: vec![] },
            world: loka_shared::world::WorldStore::new(pool.clone()),
            runners: loka_shared::runners::RunnerStore::new(pool),
            world_tx: tokio::sync::broadcast::channel(8).0,
            signal_tx: tokio::sync::broadcast::channel(8).0,
            runner_tx: crate::runner_wakes::RunnerWakes::default(),
            term: crate::terminal::TermHub::new(),
            runner_rpc: crate::runner_rpc::RpcHub::new("test".into(), None),
        })
    }

    #[tokio::test]
    async fn a_clarification_answer_keeps_the_original_quest_resources() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let user: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Ana', 'write', $2) RETURNING id",
        )
        .bind(format!("task-message-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(user)
            .execute(state.db.pool())
            .await?;
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id)
             VALUES ($1, 'Pri', 'claude', 'sonnet', $2, $3) RETURNING id",
        )
        .bind(format!("task-message-{tag}"))
        .bind(user)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
             VALUES ($1, 'Keep task context', 'in_progress', $2, $3) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let viewer = Viewer {
            user,
            org: Some(loka_shared::orgs::DEFAULT_ORG),
            role: Role::Write,
            org_role: Some(loka_shared::orgs::OrgRole::Member),
            instance_admin: false,
        };
        let original_tail = "ORIGINAL_ROOM_TEXT_TAIL";
        let answer_tail = "ACCEPTED_ANSWER_TEXT_TAIL";
        let original_body = format!("{} {original_tail}", "original request context ".repeat(300));
        let answer_body = format!("{} {answer_tail}", "accepted answer context ".repeat(300));
        assert!(original_body.len() > 6000);
        assert!(answer_body.len() > 6000);
        let upload = state.world.insert_upload("text/plain", "request.txt", b"original attachment", Some(user)).await?;
        let result = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: original_body,
                attachments: vec![upload.id],
                options: None,
                answers: None,
                spoken: false,
                task_id: Some(task),
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: Some(json!({ "text": "original quoted context" })),
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("post_message returned {status}"))?;
        assert_eq!(result.0, StatusCode::CREATED);
        let (source_inbox_id, mut payload): (i64, Value) = sqlx::query_as(
            "SELECT id, payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message' AND status = 'pending'
             ORDER BY id DESC LIMIT 1",
        )
        .bind(agent)
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(payload["task_id"], json!(task));
        let stranger: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Eve', 'write', $2) RETURNING id",
        )
        .bind(format!("foreign-task-message-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(stranger)
            .execute(state.db.pool())
            .await?;
        let foreign = state.world.insert_upload("text/plain", "foreign.txt", b"foreign attachment", Some(stranger)).await?;
        payload["attachments"].as_array_mut().unwrap().push(json!({
            "id": foreign.id,
            "mime": "text/plain",
            "name": "foreign.txt",
            "url": format!("/api/world/uploads/{}", foreign.id),
        }));
        payload["files"].as_array_mut().unwrap().push(json!({
            "id": foreign.id,
            "mime": "text/plain",
            "name": "foreign.txt",
            "text": "foreign attachment",
        }));
        sqlx::query("UPDATE agent_inbox SET payload = $2 WHERE id = $1")
            .bind(source_inbox_id)
            .bind(&payload)
            .execute(state.db.pool())
            .await?;
        let card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "Which database should this use?",
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "Stored origin request is intentionally shorter",
                            "task_id": task,
                            "title": "Keep task context",
                            "source_inbox_id": source_inbox_id,
                            "message_id": result.1.id,
                        },
                    }),
                },
                None,
            )
            .await?;
        let answer = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: answer_body,
                attachments: vec![],
                options: None,
                answers: Some(card.id),
                spoken: false,
                task_id: Some(task),
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: None,
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("answer post_message returned {status}"))?;
        assert_eq!(answer.0, StatusCode::CREATED);
        assert_eq!(answer.1.meta["attachments"], json!([]));
        assert!(answer.1.meta.get("quote").is_none());
        let continuations: Vec<Value> = sqlx::query_scalar(
            "SELECT payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'task.assigned'
               AND payload->>'clarification_continuation' = $2",
        )
        .bind(agent)
        .bind(card.id.to_string())
        .fetch_all(state.db.pool())
        .await?;
        assert_eq!(continuations.len(), 1);
        let continuation = &continuations[0];
        assert_eq!(continuation["attachments"].as_array().unwrap().len(), 1);
        assert_eq!(continuation["files"].as_array().unwrap().len(), 1);
        assert_eq!(continuation["attachments"][0]["id"], json!(upload.id));
        assert_eq!(continuation["files"][0]["id"], json!(upload.id));
        assert_eq!(continuation["files"][0]["text"], "original attachment");
        assert!(continuation["brief"].as_str().unwrap().contains("original quoted context"));
        assert!(continuation["brief"].as_str().unwrap().contains(original_tail));
        assert!(continuation["brief"].as_str().unwrap().contains(answer_tail));
        assert!(continuation["clarification_handoff"]["request"].as_str().unwrap().contains(original_tail));
        assert!(continuation["clarification_handoff"]["request"].as_str().unwrap().contains("original quoted context"));
        assert_eq!(continuation["clarification_handoff"]["question"], "Which database should this use?");
        assert!(continuation["clarification_handoff"]["answer"].as_str().unwrap().contains(answer_tail));
        Ok(())
    }

    #[tokio::test]
    async fn an_unbound_clarification_queues_one_canonical_private_handoff() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let user: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Mira', 'write', $2) RETURNING id",
        )
        .bind(format!("unbound-clarification-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(user)
            .execute(state.db.pool())
            .await?;
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id)
             VALUES ($1, 'Rio', 'claude', 'sonnet', $2, $3) RETURNING id",
        )
        .bind(format!("unbound-clarification-{tag}"))
        .bind(user)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let caller_task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
             VALUES ($1, 'Unrelated room', 'in_progress', $2, $3) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let viewer = Viewer {
            user,
            org: Some(loka_shared::orgs::DEFAULT_ORG),
            role: Role::Write,
            org_role: Some(loka_shared::orgs::OrgRole::Member),
            instance_admin: false,
        };
        let linked = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "The linked deployment context",
                    session_id: None,
                    run_id: None,
                    meta: Value::Null,
                },
                None,
            )
            .await?;
        let upload_bytes = b"private original attachment";
        let upload = state.world.insert_upload("text/plain", "private.txt", upload_bytes, Some(user)).await?;
        let original_tail = "UNBOUND_ORIGINAL_TAIL";
        let answer_tail = "UNBOUND_ANSWER_TAIL";
        let original_body = format!(
            "Use msg:{} as context. {} {original_tail}",
            linked.id,
            "unbound original context ".repeat(260),
        );
        let answer_body = format!("{} {answer_tail}", "unbound accepted answer ".repeat(260));
        assert!(original_body.len() > 5500);
        assert!(answer_body.len() > 5500);
        let original = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: original_body,
                attachments: vec![upload.id],
                options: None,
                answers: None,
                spoken: false,
                task_id: None,
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: Some(json!({ "text": "unbound original quote" })),
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("original post_message returned {status}"))?;
        let (source_inbox_id, source_payload): (i64, Value) = sqlx::query_as(
            "SELECT id, payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message' AND payload->>'message_id' = $2
             ORDER BY id DESC LIMIT 1",
        )
        .bind(agent)
        .bind(original.1.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(source_payload["links"].as_array().unwrap().len(), 1);
        let card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "Which environment should I use?",
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "Stored preview is shorter",
                            "source_inbox_id": source_inbox_id,
                            "message_id": original.1.id,
                        },
                    }),
                },
                None,
            )
            .await?;
        let answer = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: answer_body,
                attachments: vec![],
                options: None,
                answers: Some(card.id),
                spoken: false,
                task_id: Some(caller_task),
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: Some(json!({ "text": "unbound answer quote" })),
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("answer post_message returned {status}"))?;
        let continuations: Vec<(i64, Value)> = sqlx::query_as(
            "SELECT id, payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message'
               AND payload->>'clarification_continuation' = $2",
        )
        .bind(agent)
        .bind(card.id.to_string())
        .fetch_all(state.db.pool())
        .await?;
        assert_eq!(continuations.len(), 1);
        let continuation_id = continuations[0].0;
        let continuation = &continuations[0].1;
        assert_eq!(continuation["message_id"], json!(answer.1.id));
        assert!(continuation["body"].as_str().unwrap().contains(answer_tail));
        assert!(continuation["task_id"].is_null());
        assert!(continuation["clarification_handoff"]["request"].as_str().unwrap().contains(original_tail));
        assert!(continuation["clarification_handoff"]["request"].as_str().unwrap().contains("unbound original quote"));
        assert_eq!(continuation["clarification_handoff"]["question"], "Which environment should I use?");
        assert!(continuation["clarification_handoff"]["answer"].as_str().unwrap().contains(answer_tail));
        assert_eq!(continuation["attachments"].as_array().unwrap().len(), 1);
        assert_eq!(continuation["attachments"][0]["id"], json!(upload.id));
        assert_eq!(continuation["attachments"][0]["url"], json!(format!("/api/world/uploads/{}", upload.id)));
        assert_eq!(continuation["files"].as_array().unwrap().len(), 1);
        assert_eq!(continuation["files"][0]["text"], "private original attachment");
        assert_eq!(continuation["links"].as_array().unwrap().len(), 1);
        assert_eq!(continuation["links"][0]["ref"], json!(linked.id));
        assert_eq!(continuation["from_owner"], true);
        assert!(continuation.get("clarification_channel").is_none());
        assert_eq!(continuation["quote"]["text"], "unbound answer quote");
        let carried_bytes: Vec<u8> = sqlx::query_scalar("SELECT bytes FROM world_uploads WHERE id = $1")
            .bind(continuation["attachments"][0]["id"].as_str().unwrap().parse::<Uuid>()?)
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(carried_bytes.as_slice(), upload_bytes);
        let visible_event: Value = sqlx::query_scalar(
            "SELECT payload FROM world_events WHERE type = 'message.created' AND payload->>'message_id' = $1",
        )
        .bind(answer.1.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(visible_event["attachments"], json!([]));
        assert_eq!(visible_event["files"], json!([]));
        assert_eq!(visible_event["links"], json!([]));
        assert!(visible_event.get("clarification_handoff").is_none());
        let mut tx = state.db.pool().begin().await?;
        let legacy_prior = clarification_source_resources(
            &mut tx,
            &json!({ "message_id": answer.1.id }),
            agent,
            user,
            viewer.org,
            None,
        )
        .await?;
        assert_eq!(legacy_prior["clarification_handoff"], continuation["clarification_handoff"]);
        drop(tx);

        let completed_task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
             VALUES ($1, 'Completed source', 'todo', $2, $3) RETURNING id",
        )
        .bind(user)
        .bind(agent)
        .bind(viewer.org)
        .fetch_one(state.db.pool())
        .await?;
        sqlx::query("UPDATE agent_tasks SET status = 'done' WHERE id = $1")
            .bind(completed_task)
            .execute(state.db.pool())
            .await?;
        let completed_source = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: "Use the completed quest as context".into(),
                attachments: vec![upload.id],
                options: None,
                answers: None,
                spoken: false,
                task_id: Some(completed_task),
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: None,
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("completed source post_message returned {status}"))?;
        let completed_source_inbox: i64 = sqlx::query_scalar(
            "SELECT id FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message' AND payload->>'message_id' = $2
             ORDER BY id DESC LIMIT 1",
        )
        .bind(agent)
        .bind(completed_source.1.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        let completed_card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "Which matching format?",
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "Use the completed quest as context",
                            "source_inbox_id": completed_source_inbox,
                            "message_id": completed_source.1.id,
                            "context_task_id": completed_task,
                        },
                    }),
                },
                None,
            )
            .await?;
        let completed_room = quest_room(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(viewer.clone()),
            Path(completed_task),
            Query(RoomQuery { after: None, since: None, focus: None }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("completed room returned {status}"))?;
        assert_eq!(completed_room.0["clarification"]["id"], completed_card.id.to_string());
        assert!(completed_room.0["room"]["messages"]
            .as_array()
            .is_some_and(|messages| messages.iter().any(|message| message["id"] == completed_card.id.to_string())));
        let completed_answer = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: "Use CSV".into(),
                attachments: vec![],
                options: None,
                answers: Some(completed_card.id),
                spoken: false,
                task_id: Some(completed_task),
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: None,
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("completed answer post_message returned {status}"))?;
        let completed_continuation: Value = sqlx::query_scalar(
            "SELECT payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message'
               AND payload->>'clarification_continuation' = $2",
        )
        .bind(agent)
        .bind(completed_card.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert!(completed_continuation["task_id"].is_null());
        assert_eq!(completed_continuation["attachments"][0]["id"], json!(upload.id));
        let completed_event_task: Option<Uuid> = sqlx::query_scalar(
            "SELECT task_id FROM world_events WHERE type = 'message.created' AND payload->>'message_id' = $1",
        )
        .bind(completed_answer.1.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(completed_event_task, Some(completed_task));
        let answered_room = quest_room(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(viewer.clone()),
            Path(completed_task),
            Query(RoomQuery { after: None, since: None, focus: None }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("answered completed room returned {status}"))?;
        assert!(answered_room.0["clarification"].is_null());
        assert!(answered_room.0["room"]["messages"]
            .as_array()
            .is_some_and(|messages| messages.iter().any(|message| {
                message["id"] == completed_answer.1.id.to_string()
                    && message["meta"]["context_task_id"] == completed_task.to_string()
            })));

        let stale_card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "Which stale format?",
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "Use the completed quest as context",
                            "source_inbox_id": completed_source_inbox,
                            "message_id": completed_source.1.id,
                            "context_task_id": completed_task,
                        },
                    }),
                },
                None,
            )
            .await?;
        state.world.delete_task(completed_task, "Mira", None).await?;
        let inbox_before_stale_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
            .bind(agent)
            .fetch_one(state.db.pool())
            .await?;
        for task_id in [None, Some(completed_task)] {
            let stale_answer = post_message(
                State(state.clone()),
                Extension(UserId(user)),
                Extension(Role::Write),
                Extension(viewer.clone()),
                Path(agent),
                Json(PostMessage {
                    body: "Use JSON".into(),
                    attachments: vec![],
                    options: None,
                    answers: Some(stale_card.id),
                    spoken: false,
                    task_id,
                    reply_to: None,
                    share_output: false,
                    run_on: None,
                    shell: None,
                    quote: None,
                    changes: None,
                }),
            )
            .await;
            assert_eq!(stale_answer.expect_err("deleted contextual quest"), StatusCode::CONFLICT);
        }
        let stale_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages WHERE agent_id = $1 AND meta->>'answers' = $2")
            .bind(agent)
            .bind(stale_card.id.to_string())
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(stale_answers, 1);
        let inbox_after_stale_answers: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1")
            .bind(agent)
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(inbox_after_stale_answers, inbox_before_stale_answers);

        let second_question = "Which deployment window should I use?";
        let second_answer_tail = "SECOND_ACCEPTED_ANSWER_TAIL";
        let second_answer = format!("{} {second_answer_tail}", "second accepted answer ".repeat(280));
        let second_card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: second_question,
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "SECOND_ROUND_VISIBLE_PREVIEW_MUST_NOT_APPEAR",
                            "source_inbox_id": continuation_id,
                            "message_id": answer.1.id,
                        },
                    }),
                },
                None,
            )
            .await?;
        let second_post = || PostMessage {
            body: second_answer.clone(),
            attachments: vec![],
            options: None,
            answers: Some(second_card.id),
            spoken: false,
            task_id: None,
            reply_to: None,
            share_output: false,
            run_on: None,
            shell: None,
            quote: Some(json!({ "text": "second answer quote" })),
            changes: None,
        };
        let second_result = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(second_post()),
        )
        .await
        .map_err(|status| anyhow::anyhow!("second answer post_message returned {status}"))?;
        assert_eq!(second_result.0, StatusCode::CREATED);
        let second_visible_event: Value = sqlx::query_scalar(
            "SELECT payload FROM world_events WHERE type = 'message.created' AND payload->>'message_id' = $1",
        )
        .bind(second_result.1.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert!(second_visible_event.get("clarification_handoff").is_none());
        let duplicate = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(second_post()),
        )
        .await;
        assert!(matches!(duplicate, Err(StatusCode::CONFLICT)));
        let second_continuations: Vec<Value> = sqlx::query_scalar(
            "SELECT payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message'
               AND payload->>'clarification_continuation' = $2",
        )
        .bind(agent)
        .bind(second_card.id.to_string())
        .fetch_all(state.db.pool())
        .await?;
        assert_eq!(second_continuations.len(), 1);
        let second_continuation = &second_continuations[0];
        let second_handoff = &second_continuation["clarification_handoff"];
        let canonical_brief = loka_shared::quests::clarification_exchange(
            second_handoff.get("request").and_then(Value::as_str),
            second_handoff["question"].as_str().unwrap(),
            second_handoff["answer"].as_str().unwrap(),
            second_continuation,
        );
        for marker in [
            original_tail,
            "Which environment should I use?",
            answer_tail,
            second_question,
            second_answer_tail,
            "unbound original quote",
            "unbound answer quote",
            "second answer quote",
        ] {
            assert_eq!(canonical_brief.matches(marker).count(), 1, "{marker}");
        }
        assert!(!canonical_brief.contains("SECOND_ROUND_VISIBLE_PREVIEW_MUST_NOT_APPEAR"));
        assert_eq!(second_continuation["attachments"].as_array().unwrap().len(), 1);
        assert_eq!(second_continuation["attachments"][0]["id"], json!(upload.id));
        assert_eq!(second_continuation["files"][0]["text"], "private original attachment");
        let second_bytes: Vec<u8> = sqlx::query_scalar("SELECT bytes FROM world_uploads WHERE id = $1")
            .bind(second_continuation["attachments"][0]["id"].as_str().unwrap().parse::<Uuid>()?)
            .fetch_one(state.db.pool())
            .await?;
        assert_eq!(second_bytes.as_slice(), upload_bytes);

        let legacy_card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "Can I recover the old message reference?",
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "Legacy preview",
                            "message_id": original.1.id,
                        },
                    }),
                },
                None,
            )
            .await?;
        let (status, _) = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: "Recover it".into(),
                attachments: vec![],
                options: None,
                answers: Some(legacy_card.id),
                spoken: false,
                task_id: None,
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: None,
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("legacy answer post_message returned {status}"))?;
        assert_eq!(status, StatusCode::CREATED);
        let legacy: Value = sqlx::query_scalar(
            "SELECT payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message'
               AND payload->>'clarification_continuation' = $2",
        )
        .bind(agent)
        .bind(legacy_card.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert!(legacy["clarification_handoff"]["request"].as_str().unwrap().contains(original_tail));
        assert!(legacy["clarification_handoff"]["request"].as_str().unwrap().contains("unbound original quote"));
        assert_eq!(legacy["attachments"][0]["id"], json!(upload.id));
        assert_eq!(legacy["attachments"][0]["url"], json!(format!("/api/world/uploads/{}", upload.id)));

        let root = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "user",
                    author_user_id: Some(user),
                    author_agent_id: None,
                    body: "Thread root",
                    session_id: None,
                    run_id: None,
                    meta: Value::Null,
                },
                None,
            )
            .await?;
        state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "THREAD_FINAL_REQUIREMENT",
                    session_id: None,
                    run_id: None,
                    meta: Value::Null,
                },
                Some(root.id),
            )
            .await?;
        let thread_upload = state.world.insert_upload("text/plain", "thread.txt", b"thread attachment", Some(user)).await?;
        let thread_source = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: String::new(),
                attachments: vec![thread_upload.id],
                options: None,
                answers: None,
                spoken: false,
                task_id: None,
                reply_to: Some(root.id),
                share_output: false,
                run_on: None,
                shell: None,
                quote: None,
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("thread source post_message returned {status}"))?;
        let (thread_source_inbox, thread_source_payload): (i64, Value) = sqlx::query_as(
            "SELECT id, payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message' AND payload->>'message_id' = $2
             ORDER BY id DESC LIMIT 1",
        )
        .bind(agent)
        .bind(thread_source.1.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        assert_eq!(thread_source_payload["reply_to"], json!(root.id));
        assert!(thread_source_payload["thread"].as_str().unwrap().contains("THREAD_FINAL_REQUIREMENT"));
        sqlx::query("DELETE FROM agent_inbox WHERE id = $1")
            .bind(thread_source_inbox)
            .execute(state.db.pool())
            .await?;
        state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "LATER_THREAD_CHANGE_MUST_NOT_APPEAR",
                    session_id: None,
                    run_id: None,
                    meta: Value::Null,
                },
                Some(root.id),
            )
            .await?;
        let thread_card = state
            .world
            .insert_reply(
                NewMessage {
                    agent_id: agent,
                    author_kind: "agent",
                    author_user_id: None,
                    author_agent_id: Some(agent),
                    body: "Which final requirement should I use?",
                    session_id: None,
                    run_id: None,
                    meta: json!({
                        "kind": "ask",
                        "choices": [],
                        "clarify_request": {
                            "request": "Attachment-only thread request",
                            "message_id": thread_source.1.id,
                        },
                    }),
                },
                None,
            )
            .await?;
        let (status, _) = post_message(
            State(state.clone()),
            Extension(UserId(user)),
            Extension(Role::Write),
            Extension(viewer.clone()),
            Path(agent),
            Json(PostMessage {
                body: "Use the attached final requirement".into(),
                attachments: vec![],
                options: None,
                answers: Some(thread_card.id),
                spoken: false,
                task_id: None,
                reply_to: None,
                share_output: false,
                run_on: None,
                shell: None,
                quote: None,
                changes: None,
            }),
        )
        .await
        .map_err(|status| anyhow::anyhow!("thread answer post_message returned {status}"))?;
        assert_eq!(status, StatusCode::CREATED);
        let thread_continuation: Value = sqlx::query_scalar(
            "SELECT payload FROM agent_inbox
             WHERE agent_id = $1 AND kind = 'message'
               AND payload->>'clarification_continuation' = $2",
        )
        .bind(agent)
        .bind(thread_card.id.to_string())
        .fetch_one(state.db.pool())
        .await?;
        let thread_request = thread_continuation["clarification_handoff"]["request"].as_str().unwrap();
        assert!(thread_request.contains("Attachment-only thread request"));
        assert!(thread_request.contains("THREAD_FINAL_REQUIREMENT"));
        assert!(thread_request.contains(&root.id.simple().to_string()[..8]));
        assert!(!thread_request.contains("LATER_THREAD_CHANGE_MUST_NOT_APPEAR"));
        assert_eq!(thread_continuation["attachments"][0]["id"], json!(thread_upload.id));
        assert_eq!(thread_continuation["files"][0]["text"], "thread attachment");

        let mut tx = state.db.pool().begin().await?;
        let mismatched = clarification_source_resources(
            &mut tx,
            &json!({ "source_inbox_id": source_inbox_id, "message_id": thread_source.1.id }),
            agent,
            user,
            viewer.org,
            None,
        )
        .await?;
        assert_eq!(mismatched, json!({}));
        let wrong_actor = clarification_source_resources(
            &mut tx,
            &json!({ "source_inbox_id": source_inbox_id, "message_id": original.1.id }),
            agent,
            Uuid::new_v4(),
            viewer.org,
            None,
        )
        .await?;
        assert_eq!(wrong_actor, json!({}));
        let wrong_task = clarification_source_resources(
            &mut tx,
            &json!({ "source_inbox_id": source_inbox_id, "message_id": original.1.id }),
            agent,
            user,
            viewer.org,
            Some(caller_task),
        )
        .await?;
        assert_eq!(wrong_task, json!({}));
        drop(tx);

        let numeric_seq = state
            .world
            .emit(
                NewEvent::new("message.updated")
                    .agent(agent)
                    .actor(Some(user))
                    .payload(json!({ "message_id": 42, "body": "Edited channel requirement", "task_id": Value::Null })),
                Some((agent, "message")),
            )
            .await?;
        let numeric_inbox: i64 = sqlx::query_scalar("SELECT id FROM agent_inbox WHERE event_seq = $1")
            .bind(numeric_seq)
            .fetch_one(state.db.pool())
            .await?;
        let assignment_seq = state
            .world
            .emit(
                NewEvent::new("task.updated")
                    .agent(agent)
                    .actor(Some(user))
                    .task(Some(caller_task))
                    .payload(json!({ "task_id": caller_task, "brief": "Preserve this assignment snapshot" })),
                Some((agent, "task.assigned")),
            )
            .await?;
        let assignment_inbox: i64 = sqlx::query_scalar("SELECT id FROM agent_inbox WHERE event_seq = $1")
            .bind(assignment_seq)
            .fetch_one(state.db.pool())
            .await?;
        let mut tx = state.db.pool().begin().await?;
        let numeric = clarification_source_resources(
            &mut tx,
            &json!({ "source_inbox_id": numeric_inbox, "message_id": 42 }),
            agent,
            user,
            viewer.org,
            None,
        )
        .await?;
        assert_eq!(numeric["body"], "Edited channel requirement");
        let assignment = clarification_source_resources(
            &mut tx,
            &json!({ "source_inbox_id": assignment_inbox, "task_id": caller_task }),
            agent,
            user,
            viewer.org,
            Some(caller_task),
        )
        .await?;
        assert!(assignment.get("attachments").is_some());
        drop(tx);

        state
            .world
            .emit(
                NewEvent::new("message.created")
                    .agent(agent)
                    .actor(Some(user))
                    .payload(source_payload),
                None,
            )
            .await?;
        let mut tx = state.db.pool().begin().await?;
        let ambiguous = clarification_source_resources(
            &mut tx,
            &json!({ "message_id": original.1.id }),
            agent,
            user,
            viewer.org,
            None,
        )
        .await?;
        assert_eq!(ambiguous, json!({}));
        Ok(())
    }
}

#[cfg(test)]
mod message_route_tests {
    use super::super::*;

    #[test]
    fn structured_fields_route_before_the_shell_prefix() {
        let card = Some(Uuid::new_v4());
        assert_eq!(message_route(card, None, "!rm -rf ~"), MessageRoute::Structured, "a bang-prefixed answer is an answer, checked as a card answer");
        assert_eq!(message_route(None, card, "!rm -rf ~"), MessageRoute::Structured, "a bang-prefixed correction is a correction, checked as one");
        assert_eq!(message_route(card, card, "!ls"), MessageRoute::Structured);
        assert_eq!(message_route(None, None, "! ls -la "), MessageRoute::Shell("ls -la"), "a plain bang message still runs as a shell command");
        assert_eq!(message_route(None, None, "!"), MessageRoute::Shell(""), "an empty command is refused by the caller");
        assert_eq!(message_route(None, None, "hello !there"), MessageRoute::Plain);
    }

    #[test]
    fn corrections_reach_only_the_room_lead_or_answer_target() {
        let lead = Uuid::new_v4();
        let target = Uuid::new_v4();
        let question = loka_shared::quest_questions::ChangeableQuestion {
            question_id: Uuid::new_v4(),
            agent_id: target,
            task_id: Some(Uuid::new_v4()),
            lead_agent_id: Some(lead),
        };
        assert!(correction_agent_allowed(lead, &question));
        assert!(correction_agent_allowed(target, &question));
        assert!(!correction_agent_allowed(Uuid::new_v4(), &question));
    }

    #[test]
    fn run_access_enforces_owner_and_explicit_room_grant_even_for_admins() {
        let org = Uuid::new_v4();
        let other_org = Uuid::new_v4();
        let owner = Uuid::new_v4();
        let outsider = Uuid::new_v4();
        let viewer_owner = Viewer { user: owner, org: Some(org), role: Role::Write, org_role: None, instance_admin: false };
        let viewer_outsider = Viewer { user: outsider, org: Some(org), role: Role::Write, org_role: None, instance_admin: false };
        let viewer_admin = Viewer { user: outsider, org: Some(org), role: Role::Admin, org_role: None, instance_admin: true };
        let viewer_other_org = Viewer { user: owner, org: Some(other_org), role: Role::Admin, org_role: None, instance_admin: false };

        assert!(run_access_allowed(&viewer_owner, Some(org), Some(owner), "quick", false, false, None));
        assert!(run_access_allowed(&viewer_owner, Some(org), Some(owner), "turn", false, false, None));
        assert!(!run_access_allowed(&viewer_other_org, Some(org), Some(owner), "task", true, true, None));
        assert!(!run_access_allowed(&viewer_outsider, Some(org), Some(owner), "task", true, false, None));
        assert!(!run_access_allowed(&viewer_admin, Some(org), Some(owner), "task", true, false, None));
        assert!(run_access_allowed(&viewer_outsider, Some(org), Some(owner), "task", true, true, None));
        assert!(!run_access_allowed(&viewer_admin, Some(org), Some(owner), "quick", false, false, None));
        assert!(!run_access_allowed(&viewer_admin, Some(org), Some(owner), "direct", false, false, None));
        assert!(!run_access_allowed(&viewer_admin, Some(org), Some(owner), "turn", false, false, None));
        assert!(!run_access_allowed(&viewer_outsider, Some(org), Some(owner), "turn", false, false, None));
        assert!(run_access_allowed(&viewer_outsider, Some(org), Some(owner), "aside", false, false, Some(outsider)));
        assert!(!run_access_allowed(&viewer_admin, Some(org), Some(owner), "aside", false, false, Some(owner)));
    }

    #[test]
    fn visible_event_blocks_run_live_for_non_owners_and_admins() {
        let owner = Uuid::new_v4();
        let admin = Uuid::new_v4();
        let agent = Uuid::new_v4();
        let org = Uuid::new_v4();
        let event = loka_shared::signals::wire(
            NewEvent::new(loka_shared::live_stream::EVENT)
                .agent(agent)
                .actor(Some(owner))
                .payload(json!({ "kind": "thinking", "delta": "reasoning" })),
            Some(org),
        )
        .unwrap();
        let owner_agents = HashSet::from([agent]);
        let empty = HashSet::new();
        assert!(visible_event(event.clone(), owner, &[], &owner_agents, false, &empty, &empty, &empty).is_some());
        assert!(visible_event(event, admin, &[], &empty, true, &empty, &empty, &empty).is_none());
    }

    #[tokio::test]
    async fn mounted_run_text_and_events_routes_reject_same_org_admin_and_allow_owner() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        use axum::routing::get;
        let state = super::message_task_tests::state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Own', 'write', $2) RETURNING id",
        )
        .bind(format!("run-auth-own-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let admin: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Adm', 'admin', $2) RETURNING id",
        )
        .bind(format!("run-auth-adm-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        for (uid, role) in [(owner, "member"), (admin, "admin")] {
            sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
                .bind(loka_shared::orgs::DEFAULT_ORG)
                .bind(uid)
                .bind(role)
                .execute(state.db.pool())
                .await?;
        }
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id, visibility)
             VALUES ($1, 'Sec', 'claude', 'sonnet', $2, $3, 'private') RETURNING id",
        )
        .bind(format!("run-auth-{tag}"))
        .bind(owner)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let session_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, role, status, backend, model)
             VALUES ($1, 'main', 'active', 'claude', 'sonnet') RETURNING id",
        )
        .bind(agent)
        .fetch_one(state.db.pool())
        .await?;
        let run = state
            .world
            .create_run(loka_shared::world::NewRun {
                session_id,
                agent_id: agent,
                task_id: None,
                kind: "turn",
                prompt: "secret owner prompt",
                request: None,
                fork_from: None,
                status: "running",
                timeout_secs: 300,
            })
            .await?;
        let admin_viewer = Viewer { user: admin, org: Some(loka_shared::orgs::DEFAULT_ORG), role: Role::Admin, org_role: None, instance_admin: true };
        let owner_viewer = Viewer { user: owner, org: Some(loka_shared::orgs::DEFAULT_ORG), role: Role::Write, org_role: None, instance_admin: false };
        let make_app = |viewer: Viewer| {
            axum::Router::new()
                .route("/world/runs/{id}/text", get(run_text))
                .route("/world/runs/{id}/events", get(run_events))
                .layer(axum::Extension(viewer))
                .with_state(state.clone())
        };
        let client = reqwest::Client::new();
        for (viewer, expected) in [(admin_viewer, StatusCode::FORBIDDEN), (owner_viewer, StatusCode::OK)] {
            let app = make_app(viewer);
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
            let addr = listener.local_addr()?;
            let serving = tokio::spawn(async move { axum::serve(listener, app).await });
            for path in [format!("/world/runs/{}/text", run.id), format!("/world/runs/{}/events", run.id)] {
                let res = client.get(format!("http://{addr}{path}")).send().await?;
                assert_eq!(res.status(), expected, "unexpected status for {path}");
            }
            serving.abort();
        }
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(state.db.pool()).await?;
        for uid in [owner, admin] {
            sqlx::query("DELETE FROM org_members WHERE user_id = $1").bind(uid).execute(state.db.pool()).await?;
            sqlx::query("DELETE FROM users WHERE id = $1").bind(uid).execute(state.db.pool()).await?;
        }
        Ok(())
    }

    #[test]
    fn transcript_owner_auth_is_strictly_owner_of_both_agent_and_runner() {
        let owner = Uuid::new_v4();
        let other = Uuid::new_v4();
        let org = Uuid::new_v4();
        let owner_viewer = Viewer { user: owner, org: Some(org), role: Role::Write, org_role: None, instance_admin: false };
        let admin_viewer = Viewer { user: other, org: Some(org), role: Role::Admin, org_role: Some(loka_shared::orgs::OrgRole::Admin), instance_admin: true };
        let guest_viewer = Viewer { user: other, org: Some(org), role: Role::Read, org_role: None, instance_admin: false };

        assert!(transcript_owner_allowed(&owner_viewer, Some(owner), Some(owner)));
        assert!(!transcript_owner_allowed(&owner_viewer, Some(owner), Some(other)));
        assert!(!transcript_owner_allowed(&owner_viewer, Some(owner), None));
        assert!(!transcript_owner_allowed(&owner_viewer, Some(other), Some(owner)));
        assert!(!transcript_owner_allowed(&admin_viewer, Some(owner), Some(owner)));
        assert!(!transcript_owner_allowed(&guest_viewer, Some(owner), Some(owner)));
    }

    #[test]
    fn layer2_redaction_masks_agent_secrets_and_preserves_uuids() {
        use loka_shared::transcripts::{TranscriptBlock, TranscriptResponse, TranscriptState};
        let uuid = "550e8400-e29b-41d4-a716-446655440000";
        let mut secrets = std::collections::BTreeMap::new();
        secrets.insert("API_KEY".into(), "agent-only-secret-xyz".into());
        secrets.insert("TENANT_ID".into(), uuid.into());
        let mut resp = TranscriptResponse {
            state: TranscriptState::Ok,
            device: None,
            items: vec![TranscriptBlock::Submessage {
                id: "s1".into(),
                seq: 1,
                ts: None,
                text: format!("tenant={uuid} key=agent-only-secret-xyz"),
                phase: None,
            }],
            next_cursor: None,
            prev_cursor: None,
            has_more: false,
        };
        redact_transcript_layer2(&mut resp, &secrets);
        let json = serde_json::to_string(&resp).unwrap();
        assert!(!json.contains("agent-only-secret-xyz"));
        assert!(json.contains(uuid));
    }

    #[test]
    fn transcript_http_response_always_sets_private_no_store() {
        let ok = transcript_http_response(StatusCode::OK, Json(json!({"state": "offline"})));
        assert_eq!(ok.headers().get(axum::http::header::CACHE_CONTROL).and_then(|v| v.to_str().ok()), Some("private, no-store"));
        let denied = transcript_http_response(StatusCode::FORBIDDEN, StatusCode::FORBIDDEN);
        assert_eq!(denied.headers().get(axum::http::header::CACHE_CONTROL).and_then(|v| v.to_str().ok()), Some("private, no-store"));
        assert!(parse_thinking_flag(None));
        assert!(parse_thinking_flag(Some("1")));
        assert!(parse_thinking_flag(Some("true")));
        assert!(!parse_thinking_flag(Some("0")));
        assert!(!parse_thinking_flag(Some("false")));
    }

    #[tokio::test]
    async fn mounted_run_transcript_enforces_owner_auth_offline_and_layer2_redaction() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        use axum::routing::get;
        let state = super::message_task_tests::state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Own', 'write', $2) RETURNING id",
        )
        .bind(format!("tr-own-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let admin: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Adm', 'admin', $2) RETURNING id",
        )
        .bind(format!("tr-adm-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        for (uid, role) in [(owner, "member"), (admin, "admin")] {
            sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING")
                .bind(loka_shared::orgs::DEFAULT_ORG)
                .bind(uid)
                .bind(role)
                .execute(state.db.pool())
                .await?;
        }
        let reg = state
            .runners
            .register(
                owner,
                &loka_shared::runners::CreateRunner {
                    name: format!("mac-{tag}"),
                    platform: "macos".into(),
                },
            )
            .await?;
        let runner_id = reg.runner.id;
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id, visibility, runner_id)
             VALUES ($1, 'Tr', 'claude', 'sonnet', $2, $3, 'private', $4) RETURNING id",
        )
        .bind(format!("tr-agent-{tag}"))
        .bind(owner)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .bind(runner_id)
        .fetch_one(state.db.pool())
        .await?;
        let session_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_sessions (agent_id, role, status, backend, model, runner_id)
             VALUES ($1, 'main', 'active', 'claude', 'sonnet', $2) RETURNING id",
        )
        .bind(agent)
        .bind(runner_id)
        .fetch_one(state.db.pool())
        .await?;
        let run = state
            .world
            .create_run(loka_shared::world::NewRun {
                session_id,
                agent_id: agent,
                task_id: None,
                kind: "turn",
                prompt: "hello",
                request: None,
                fork_from: None,
                status: "completed",
                timeout_secs: 300,
            })
            .await?;
        state
            .world
            .set_run_transcript_pointer(
                run.id,
                Some("claude"),
                Some("550e8400-e29b-41d4-a716-446655440000"),
                Some(&loka_shared::transcripts::TranscriptSpan::byte_range(0, 512)),
            )
            .await?;
        sqlx::query("UPDATE session_runs SET runner_id = $2 WHERE id = $1")
            .bind(run.id)
            .bind(runner_id)
            .execute(state.db.pool())
            .await?;

        let make_app = |viewer: Viewer| {
            axum::Router::new()
                .route("/world/runs/{id}/transcript", get(run_transcript))
                .layer(axum::Extension(viewer))
                .with_state(state.clone())
        };
        let client = reqwest::Client::new();

        let admin_viewer = Viewer { user: admin, org: Some(loka_shared::orgs::DEFAULT_ORG), role: Role::Admin, org_role: Some(loka_shared::orgs::OrgRole::Admin), instance_admin: true };
        let owner_viewer = Viewer { user: owner, org: Some(loka_shared::orgs::DEFAULT_ORG), role: Role::Write, org_role: None, instance_admin: false };

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
        let addr = listener.local_addr()?;
        let admin_app = make_app(admin_viewer);
        let serving = tokio::spawn(async move { let _ = axum::serve(listener, admin_app).await; });
        let denied = client.get(format!("http://{addr}/world/runs/{}/transcript?limit=50&thinking=1", run.id)).send().await?;
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        assert_eq!(denied.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("private, no-store"));
        serving.abort();

        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
        let addr = listener.local_addr()?;
        let owner_app = make_app(owner_viewer);
        let serving = tokio::spawn(async move { let _ = axum::serve(listener, owner_app).await; });
        let offline = client.get(format!("http://{addr}/world/runs/{}/transcript?limit=50&thinking=1", run.id)).send().await?;
        assert_eq!(offline.status(), StatusCode::OK);
        assert_eq!(offline.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("private, no-store"));
        let offline_body: Value = offline.json().await?;
        assert_eq!(offline_body["state"], "offline");
        assert_eq!(offline_body["device"]["id"], runner_id.to_string());

        let fetcher = transcript_fetcher(state.clone());
        let admin_fetch = fetcher
            .fetch(loka_agent::mcp::TranscriptFetchRequest {
                run_id: run.id,
                viewer_user_id: admin,
                cursor: Some("tail".into()),
                limit: 50,
                include_thinking: true,
            })
            .await;
        assert_eq!(admin_fetch, Err(loka_agent::mcp::TranscriptFetchError::Forbidden));
        let offline_fetch = fetcher
            .fetch(loka_agent::mcp::TranscriptFetchRequest {
                run_id: run.id,
                viewer_user_id: owner,
                cursor: Some("tail".into()),
                limit: 50,
                include_thinking: true,
            })
            .await
            .expect("offline transcript response");
        assert_eq!(offline_fetch.state, loka_shared::transcripts::TranscriptState::Offline);

        let (conn, mut rx) = state.runner_rpc.register_runner(runner_id);
        let hub = state.runner_rpc.clone();
        let responder = tokio::spawn(async move {
            while let Some(raw) = rx.recv().await {
                let req: Value = serde_json::from_str(&raw).unwrap();
                let cursor = req["args"]["cursor"].as_str().map(str::to_string);
                let reply = json!({
                    "id": req["id"],
                    "ok": {
                        "state": "ok",
                        "items": [{
                            "kind": "thinking",
                            "id": "th-1",
                            "seq": 1,
                            "text": "thinking ok 550e8400-e29b-41d4-a716-446655440000"
                        }],
                        "prev_cursor": cursor,
                        "has_more": false
                    }
                });
                hub.on_runner_frame(runner_id, conn, &reply.to_string());
            }
        });
        let ok = client.get(format!("http://{addr}/world/runs/{}/transcript?limit=50&thinking=1", run.id)).send().await?;
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.headers().get("cache-control").and_then(|v| v.to_str().ok()), Some("private, no-store"));
        let ok_body: Value = ok.json().await?;
        assert_eq!(ok_body["state"], "ok");
        assert_eq!(ok_body["items"][0]["kind"], "thinking");
        let ok_fetch = fetcher
            .fetch(loka_agent::mcp::TranscriptFetchRequest {
                run_id: run.id,
                viewer_user_id: owner,
                cursor: Some("tail".into()),
                limit: 50,
                include_thinking: true,
            })
            .await
            .expect("online transcript response");
        assert_eq!(ok_fetch.state, loka_shared::transcripts::TranscriptState::Ok);
        assert_eq!(ok_fetch.prev_cursor.as_deref(), Some("tail"));
        state.runner_rpc.runner_gone(runner_id, conn);
        responder.abort();
        serving.abort();
        sqlx::query("DELETE FROM agent_profiles WHERE id = $1").bind(agent).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM world_runners WHERE id = $1").bind(runner_id).execute(state.db.pool()).await?;
        for uid in [owner, admin] {
            sqlx::query("DELETE FROM org_members WHERE user_id = $1").bind(uid).execute(state.db.pool()).await?;
            sqlx::query("DELETE FROM users WHERE id = $1").bind(uid).execute(state.db.pool()).await?;
         }
         Ok(())
     }

    #[tokio::test]
    async fn quick_start_and_send_accept_persist_return_and_forward_attachments() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = message_task_tests::state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let owner: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Ana', 'write', $2) RETURNING id",
        )
        .bind(format!("quick-att-owner-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let stranger: Uuid = sqlx::query_scalar(
            "INSERT INTO users (email, name, world_role, active_org_id) VALUES ($1, 'Bo', 'write', $2) RETURNING id",
        )
        .bind(format!("quick-att-stranger-{tag}@example.test"))
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        for uid in [owner, stranger] {
            sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member') ON CONFLICT DO NOTHING")
                .bind(loka_shared::orgs::DEFAULT_ORG)
                .bind(uid)
                .execute(state.db.pool())
                .await?;
        }
        let runner_id = state
            .runners
            .register(owner, &loka_shared::runners::CreateRunner { name: format!("Mac {tag}"), platform: "macos".into() })
            .await?
            .runner
            .id;
        state.runners.heartbeat(runner_id, &json!({ "tools": ["claude"], "quick": true })).await?;
        let agent_id: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id, runner_id)
             VALUES ($1, 'Pri', 'claude', 'sonnet', $2, $3, $4) RETURNING id",
        )
        .bind(format!("quick-att-agent-{tag}"))
        .bind(owner)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .bind(runner_id)
        .fetch_one(state.db.pool())
        .await?;
        sqlx::query(
            "INSERT INTO agent_sessions (agent_id, role, backend, model, cli_session_id, status)
             VALUES ($1, 'main', 'claude', 'sonnet', $2, 'active')",
        )
        .bind(agent_id)
        .bind(format!("main-cli-{tag}"))
        .execute(state.db.pool())
        .await?;
        let viewer = Viewer {
            user: owner,
            org: Some(loka_shared::orgs::DEFAULT_ORG),
            role: Role::Write,
            org_role: Some(loka_shared::orgs::OrgRole::Member),
            instance_admin: false,
        };
        let png = state.world.insert_upload("image/png", "screen.png", b"\x89PNG\r\n\x1a\n", Some(owner)).await?;
        let csv = state.world.insert_upload("text/csv", "sales.csv", b"day,total\nmon,99\n", Some(owner)).await?;
        let pdf = state.world.insert_upload("application/pdf", "brief.pdf", b"%PDF-1.7\n", Some(owner)).await?;
        let foreign = state.world.insert_upload("image/png", "foreign.png", b"\x89PNG\r\n\x1a\n", Some(stranger)).await?;

        let bad_body: crate::routes::quick::StartQuick = serde_json::from_value(json!({
            "text": "",
            "attachments": [foreign.id]
        }))?;
        let refused = crate::routes::quick::start(
            State(state.clone()),
            Extension(viewer.clone()),
            Path(agent_id),
            Json(bad_body),
        )
        .await
        .expect_err("foreign upload must be rejected");
        assert_eq!(refused.0, StatusCode::BAD_REQUEST);

        let start_body: crate::routes::quick::StartQuick = serde_json::from_value(json!({
            "text": "",
            "attachments": [png.id, csv.id]
        }))?;
        let (start_status, Json(started)) = crate::routes::quick::start(
            State(state.clone()),
            Extension(viewer.clone()),
            Path(agent_id),
            Json(start_body),
        )
        .await
        .expect("attachment-only quick start succeeds");
        assert_eq!(start_status, StatusCode::CREATED);
        let session_id: Uuid = started["session_id"].as_str().unwrap().parse()?;
        let start_run_id: Uuid = started["run_id"].as_str().unwrap().parse()?;
        assert_eq!(started["message"]["body"], "");
        assert_eq!(started["message"]["meta"]["attachments"].as_array().unwrap().len(), 2);

        let (start_prompt, start_request): (String, Option<Value>) = sqlx::query_as(
            "SELECT prompt, request FROM session_runs WHERE id = $1",
        )
        .bind(start_run_id)
        .fetch_one(state.db.pool())
        .await?;
        assert!(start_prompt.contains("(1 image attached, you can see it)"));
        assert!(start_prompt.contains("[attached file sales.csv]\n```\nday,total\nmon,99\n\n```"));
        assert_eq!(start_request.as_ref().and_then(|r| r["attachments"].as_array()).map(Vec::len), Some(2));

        let send_body: crate::routes::quick::QuickPost = serde_json::from_value(json!({
            "text": "",
            "attachments": [pdf.id]
        }))?;
        let (send_status, Json(sent)) = crate::routes::quick::send(
            State(state.clone()),
            Extension(viewer.clone()),
            Path(session_id),
            Json(send_body),
        )
        .await
        .expect("attachment-only quick send succeeds");
        assert_eq!(send_status, StatusCode::CREATED);
        let send_run_id: Uuid = sent["run_id"].as_str().unwrap().parse()?;
        assert_eq!(sent["message"]["meta"]["attachments"][0]["id"], json!(pdf.id));
        let send_payloads = state.world.run_answer_payloads(send_run_id).await?;
        assert_eq!(send_payloads.len(), 1);
        assert_eq!(send_payloads[0]["attachments"][0]["id"], json!(pdf.id));

        let Json(history) = crate::routes::quick::read(
            State(state.clone()),
            Extension(viewer.clone()),
            Path(session_id),
        )
        .await
        .expect("quick read returns persisted attachments");
        let messages = history["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["meta"]["attachments"].as_array().unwrap().len(), 2);
        assert_eq!(messages[1]["meta"]["attachments"][0]["id"], json!(pdf.id));
        assert_eq!(history["title"], "screen.png");
        Ok(())
    }
 }
