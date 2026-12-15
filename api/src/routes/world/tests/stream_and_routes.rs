#[allow(unused_imports)]
use super::*;

#[cfg(test)]
mod upload_range_tests {
    #[test]
    fn media_ranges_come_in_chunks() {
        let big = 10 * 1024 * 1024;
        assert_eq!(super::served_range("bytes=0-", big), Some((0, super::MEDIA_CHUNK - 1)));
        assert_eq!(super::served_range("bytes=100-200", big), Some((100, 200)));
        assert_eq!(super::served_range("bytes=-500", big), Some((big - 500, big - 1)));
        assert_eq!(super::served_range("bytes=0-", 10), Some((0, 9)));
        assert_eq!(super::served_range("bytes=10-", 10), None);
    }
}

#[cfg(test)]
mod disk_full_tests {
    use super::super::*;

    #[test]
    fn a_full_disk_answers_insufficient_storage() {
        let io = std::io::Error::from_raw_os_error(28);
        assert_eq!(internal(anyhow::Error::new(io).context("saving message")), StatusCode::INSUFFICIENT_STORAGE);
        let pg = anyhow::anyhow!("error returned from database: could not extend file \"base/16384/2619\": No space left on device");
        assert_eq!(internal(pg), StatusCode::INSUFFICIENT_STORAGE);
    }

    #[test]
    fn other_failures_stay_internal() {
        assert_eq!(internal(anyhow::anyhow!("pool timed out while waiting for an open connection")), StatusCode::INTERNAL_SERVER_ERROR);
        let io = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        assert_eq!(internal(anyhow::Error::new(io)), StatusCode::INTERNAL_SERVER_ERROR);
    }
}

#[cfg(test)]
mod stream_resume_tests {
    use super::super::*;
    use axum::http::{HeaderMap, HeaderValue};
    use futures_util::{Stream, StreamExt};

    async fn state(url: &str) -> anyhow::Result<AppState> {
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

    async fn next_task_event<S, E>(body: &mut S, task: Uuid) -> anyhow::Result<Value>
    where
        S: Stream<Item = Result<axum::body::Bytes, E>> + Unpin,
        E: std::fmt::Display,
    {
        while let Some(chunk) = body.next().await {
            let text = String::from_utf8(chunk.map_err(|error| anyhow::anyhow!(error.to_string()))?.to_vec())?;
            for block in text.split("\n\n") {
                let Some(data) = block.lines().find_map(|line| line.strip_prefix("data: ")) else {
                    continue;
                };
                let event: Value = serde_json::from_str(data)?;
                if event["type"].as_str().is_some_and(|kind| kind.starts_with("task.")) && event["payload"]["task_id"] == json!(task) {
                    return Ok(event);
                }
            }
        }
        anyhow::bail!("world stream closed before the quest event")
    }

    async fn quest_visible(state: &AppState, viewer: &Viewer, task: Uuid) -> bool {
        list_quests(
            State(state.clone()),
            Extension(UserId(viewer.user)),
            Extension(viewer.role),
            Extension(viewer.clone()),
        )
        .await
        .is_ok_and(|Json(tasks)| tasks.iter().any(|candidate| candidate.id == task))
    }

    async fn room_status(state: &AppState, viewer: &Viewer, task: Uuid) -> Result<(), StatusCode> {
        quest_room(
            State(state.clone()),
            Extension(UserId(viewer.user)),
            Extension(viewer.clone()),
            Path(task),
            Query(RoomQuery { after: None, since: None, focus: None }),
        )
        .await
        .map(|_| ())
    }

    #[test]
    fn events_replayed_after_a_reconnect_say_so_and_live_ones_do_not() {
        let event = |seq: i64| loka_shared::world::WorldEvent {
            seq,
            event_type: "report.updated".into(),
            agent_id: None,
            session_id: None,
            run_id: None,
            task_id: None,
            actor_user_id: None,
            payload: json!({ "report_id": "r" }),
            created_at: chrono::Utc::now(),
            org_id: None,
            quest_scope: None,
        };
        let read = |seq: i64, head: Option<i64>| serde_json::from_str::<Value>(&wire_event(&event(seq), head).unwrap()).unwrap();
        assert_eq!(read(5, Some(9))["replayed"], json!(true));
        assert_eq!(read(9, Some(9))["replayed"], json!(true));
        assert!(read(10, Some(9)).get("replayed").is_none());
        assert!(read(5, None).get("replayed").is_none());
        assert_eq!(read(5, None)["type"], json!("report.updated"));
    }

    #[test]
    fn scoped_card_changes_route_without_exposing_the_hidden_subject() {
        let viewer = Uuid::new_v4();
        let other = Uuid::new_v4();
        let agent = Uuid::new_v4();
        let task = Uuid::new_v4();
        let event = loka_shared::world::WorldEvent {
            seq: 1,
            event_type: "task.changed".into(),
            agent_id: Some(agent),
            session_id: None,
            run_id: None,
            task_id: Some(task),
            actor_user_id: Some(other),
            payload: json!({ "task_id": task, "quiet": true }),
            created_at: chrono::Utc::now(),
            org_id: None,
            quest_scope: Some(json!({ "delivery": { "audience": [viewer] } })),
        };
        let routed = visible_event(
            event.clone(),
            viewer,
            &[agent],
            &HashSet::new(),
            false,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        )
        .expect("routed card change");
        assert_eq!((routed.agent_id, routed.actor_user_id, routed.task_id), (None, None, Some(task)));
        assert_eq!(routed.payload, event.payload);
        assert!(visible_event(
            event.clone(),
            other,
            &[agent],
            &HashSet::new(),
            false,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        )
        .is_none());
        let mut ordinary = event;
        ordinary.quest_scope = None;
        assert!(visible_event(
            ordinary,
            viewer,
            &[agent],
            &HashSet::new(),
            false,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        )
        .is_none());
    }

    #[test]
    fn room_events_require_room_and_part_access() {
        let viewer = Uuid::new_v4();
        let agent = Uuid::new_v4();
        let room = Uuid::new_v4();
        let part = Uuid::new_v4();
        let event = loka_shared::world::WorldEvent {
            seq: 1,
            event_type: "question.asked".into(),
            agent_id: Some(agent),
            session_id: None,
            run_id: None,
            task_id: Some(room),
            actor_user_id: None,
            payload: json!({ "room": { "task_id": room }, "part_task_id": part }),
            created_at: chrono::Utc::now(),
            org_id: None,
            quest_scope: None,
        };
        let rooms = HashSet::from([room]);
        let parts = HashSet::from([part]);
        assert!(visible_event(
            event.clone(),
            viewer,
            &[agent],
            &HashSet::new(),
            false,
            &HashSet::new(),
            &rooms,
            &parts,
        )
        .is_some());
        assert!(visible_event(
            event.clone(),
            viewer,
            &[agent],
            &HashSet::new(),
            false,
            &HashSet::new(),
            &HashSet::new(),
            &parts,
        )
        .is_none());
        assert!(visible_event(
            event,
            viewer,
            &[agent],
            &HashSet::new(),
            false,
            &HashSet::new(),
            &rooms,
            &HashSet::new(),
        )
        .is_none());
    }

    #[test]
    fn the_newest_of_the_query_and_the_last_event_id_header_wins() {
        let mut headers = HeaderMap::new();
        headers.insert("last-event-id", HeaderValue::from_static("41"));
        assert_eq!(last_seen(Some(7), &headers), Some(41));
        assert_eq!(last_seen(Some(90), &headers), Some(90));
        assert_eq!(last_seen(None, &headers), Some(41));
        assert_eq!(last_seen(Some(7), &HeaderMap::new()), Some(7));
    }

    #[test]
    fn a_missing_or_unreadable_last_event_id_starts_live() {
        let mut headers = HeaderMap::new();
        assert_eq!(last_seen(None, &headers), None);
        headers.insert("last-event-id", HeaderValue::from_static("abc"));
        assert_eq!(last_seen(None, &headers), None);
    }

    #[tokio::test]
    async fn visibility_changes_refresh_an_open_quest_stream_and_its_reads() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Visibility stream') RETURNING id")
            .bind(format!("visibility-stream-{}", &tag[..16]))
            .fetch_one(state.db.pool())
            .await?;
        let creator: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, active_org_id) VALUES ($1, 'Creator', $2) RETURNING id")
            .bind(format!("creator-{tag}@test.dev"))
            .bind(org)
            .fetch_one(state.db.pool())
            .await?;
        let viewer_user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, active_org_id) VALUES ($1, 'Viewer', $2) RETURNING id")
            .bind(format!("viewer-{tag}@test.dev"))
            .bind(org)
            .fetch_one(state.db.pool())
            .await?;
        for user in [creator, viewer_user] {
            sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member')")
                .bind(org)
                .bind(user)
                .execute(state.db.pool())
                .await?;
        }
        let agent: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, visibility, org_id)
             VALUES ($1, 'Visibility agent', 'claude', 'haiku', $2, 'public', $3) RETURNING id",
        )
        .bind(format!("visibility-agent-{tag}"))
        .bind(creator)
        .bind(org)
        .fetch_one(state.db.pool())
        .await?;
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
             VALUES ($1, 'Visibility quest', 'in_progress', $2, $3) RETURNING id",
        )
        .bind(creator)
        .bind(agent)
        .bind(org)
        .fetch_one(state.db.pool())
        .await?;
        let viewer = Viewer {
            user: viewer_user,
            org: Some(org),
            role: Role::Write,
            org_role: Some(loka_shared::orgs::OrgRole::Member),
            instance_admin: false,
        };
        assert!(quest_visible(&state, &viewer, task).await);
        assert_eq!(room_status(&state, &viewer, task).await, Ok(()));

        let mut listener = sqlx::postgres::PgListener::connect(&url).await?;
        listener.listen(loka_shared::world::CHANNEL_EVENTS).await?;
        let world_tx = state.world_tx.clone();
        let relay = tokio::spawn(async move {
            while let Ok(notification) = listener.recv().await {
                let _ = world_tx.send(loka_shared::world::EventWake::from_payload(notification.payload()));
            }
        });
        let response = stream(
            State(state.clone()),
            Extension(UserId(viewer_user)),
            Extension(viewer.clone()),
            Query(EventsQuery { after: None, agent_id: None, limit: None }),
            HeaderMap::new(),
        )
        .await
        .expect("world stream")
        .into_response();
        let mut body = response.into_body().into_data_stream();
        assert!(tokio::time::timeout(Duration::from_secs(1), body.next()).await.is_err());

        state
            .world
            .update_agent(agent, &AgentUpdate { visibility: Some("private".into()), ..Default::default() })
            .await?
            .expect("agent");
        let hidden = tokio::time::timeout(Duration::from_secs(5), next_task_event(&mut body, task)).await??;
        assert_eq!(hidden["agent_id"], Value::Null);
        assert_eq!(hidden["actor_user_id"], Value::Null);
        assert_eq!(hidden["payload"], json!({ "task_id": task, "quiet": true }));
        assert!(!quest_visible(&state, &viewer, task).await);
        assert_eq!(room_status(&state, &viewer, task).await, Err(StatusCode::FORBIDDEN));

        state
            .world
            .update_agent(agent, &AgentUpdate { visibility: Some("public".into()), ..Default::default() })
            .await?
            .expect("agent");
        let restored = tokio::time::timeout(Duration::from_secs(5), next_task_event(&mut body, task)).await??;
        assert_eq!(restored["agent_id"], Value::Null);
        assert_eq!(restored["actor_user_id"], Value::Null);
        assert_eq!(restored["payload"], json!({ "task_id": task, "quiet": true }));
        assert!(quest_visible(&state, &viewer, task).await);
        assert_eq!(room_status(&state, &viewer, task).await, Ok(()));

        let delete_after: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM world_events")
            .fetch_one(state.db.pool())
            .await?;
        let mut delete = state.db.pool().begin().await?;
        sqlx::query("SELECT world_emit_task_deleted(t, $2) FROM agent_tasks t WHERE t.id = $1")
            .bind(task)
            .bind(json!({ "reason": "Removed after handoff" }))
            .execute(&mut *delete)
            .await?;
        sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task).execute(&mut *delete).await?;
        delete.commit().await?;
        state
            .world
            .update_agent(agent, &AgentUpdate { visibility: Some("private".into()), ..Default::default() })
            .await?
            .expect("agent");
        let deleted = tokio::time::timeout(Duration::from_secs(5), next_task_event(&mut body, task)).await??;
        assert_eq!(deleted["type"], json!("task.deleted"));
        assert_eq!(deleted["agent_id"], Value::Null);
        assert_eq!(deleted["actor_user_id"], Value::Null);
        assert_eq!(deleted["payload"], json!({ "task_id": task, "quiet": true }));
        assert!(!quest_visible(&state, &viewer, task).await);
        assert_eq!(room_status(&state, &viewer, task).await, Err(StatusCode::NOT_FOUND));

        let Json(viewer_events) = list_events(
            State(state.clone()),
            Extension(UserId(viewer_user)),
            Extension(viewer.clone()),
            Query(EventsQuery { after: Some(delete_after), agent_id: None, limit: None }),
        )
        .await
        .expect("viewer events");
        let viewer_deleted = viewer_events.into_iter().find(|event| event.event_type == "task.deleted" && event.payload["task_id"] == json!(task)).expect("viewer deletion");
        assert_eq!((viewer_deleted.seq, viewer_deleted.agent_id, viewer_deleted.payload), (deleted["seq"].as_i64().expect("seq"), None, json!({ "task_id": task, "quiet": true })));

        let owner = Viewer {
            user: creator,
            org: Some(org),
            role: Role::Write,
            org_role: Some(loka_shared::orgs::OrgRole::Member),
            instance_admin: false,
        };
        let Json(owner_events) = list_events(
            State(state.clone()),
            Extension(UserId(creator)),
            Extension(owner),
            Query(EventsQuery { after: Some(delete_after), agent_id: None, limit: None }),
        )
        .await
        .expect("owner events");
        let owner_deleted = owner_events.into_iter().find(|event| event.event_type == "task.deleted" && event.payload["task_id"] == json!(task)).expect("owner deletion");
        assert_eq!((owner_deleted.seq, owner_deleted.agent_id, owner_deleted.payload), (deleted["seq"].as_i64().expect("seq"), Some(agent), json!({ "reason": "Removed after handoff", "task_id": task })));
        relay.abort();
        Ok(())
    }
}

#[cfg(test)]
mod milestone_route_tests {
    use super::super::*;

    async fn state(url: &str) -> anyhow::Result<AppState> {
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
    async fn explicit_check_retries_the_same_pr_after_it_closed() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let user: Uuid = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id")
            .bind(format!("route-{tag}@milestones.test"))
            .fetch_one(state.db.pool())
            .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member')")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(user)
            .execute(state.db.pool())
            .await?;
        sqlx::query("UPDATE users SET active_org_id = $2 WHERE id = $1")
            .bind(user)
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .execute(state.db.pool())
            .await?;
        let task: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_tasks (user_id, title, status, pr_url) VALUES ($1, 'Retry close', 'failed', 'https://github.com/o/r/pull/9') RETURNING id",
        )
        .bind(user)
        .fetch_one(state.db.pool())
        .await?;
        let store = MilestoneStore::new(state.world.pool().clone());
        let milestone = store
            .add(task, &[NewMilestone { title: "Merge it".into(), kind: "merge".into() }])
            .await?
            .pop()
            .expect("merge milestone");
        sqlx::query(
            "UPDATE task_milestones SET status = 'failed', detail = 'Closed without merging', data = jsonb_build_object('closed_pr_url', 'https://github.com/o/r/pull/9') WHERE id = $1",
        )
        .bind(milestone.id)
        .execute(state.db.pool())
        .await?;

        let Json(result) = check_milestones(State(state.clone()), Extension(UserId(user)), Extension(Role::Write), Path(task))
            .await
            .map_err(|status| anyhow::anyhow!("check failed with {status}"))?;

        assert_eq!(result["queued"], json!(true));
        let rearmed = store.get(milestone.id).await?.expect("rearmed milestone");
        assert_eq!(rearmed.status, "active");
        assert_eq!(rearmed.detail.as_deref(), Some("Waiting for review"));
        assert!(rearmed.next_check_at.is_some());

        sqlx::query(
            "UPDATE task_milestones SET status = 'skipped', detail = 'No pull request was opened', next_check_at = NULL WHERE id = $1",
        )
        .bind(milestone.id)
        .execute(state.db.pool())
        .await?;
        let Json(result) = check_milestones(State(state.clone()), Extension(UserId(user)), Extension(Role::Write), Path(task))
            .await
            .map_err(|status| anyhow::anyhow!("check failed with {status}"))?;
        assert_eq!(result["queued"], json!(true));
        let rearmed = store.get(milestone.id).await?.expect("late PR skip rearmed");
        assert_eq!((rearmed.status.as_str(), rearmed.detail.as_deref()), ("active", Some("Waiting for review")));
        assert!(rearmed.next_check_at.is_some());

        sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(task).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM org_members WHERE user_id = $1").bind(user).execute(state.db.pool()).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(state.db.pool()).await?;
        Ok(())
    }

    #[tokio::test]
    async fn notifications_seen_preserves_fyi_on_legacy_seq_and_requires_explicit_all() -> anyhow::Result<()> {
        let Some(url) = loka_shared::test_db::url().await? else {
            return Ok(());
        };
        let state = state(&url).await?;
        let tag = Uuid::new_v4().simple().to_string();
        let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, world_role) VALUES ($1, 'admin') RETURNING id")
            .bind(format!("seen-{tag}@test.dev"))
            .fetch_one(state.db.pool())
            .await?;
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')")
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .bind(user)
            .execute(state.db.pool())
            .await?;
        sqlx::query("UPDATE users SET active_org_id = $2 WHERE id = $1")
            .bind(user)
            .bind(loka_shared::orgs::DEFAULT_ORG)
            .execute(state.db.pool())
            .await?;
        let agent_a: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, 'SeenA', 'claude', 'haiku', $2, $3) RETURNING id",
        )
        .bind(format!("seen-a-{tag}"))
        .bind(user)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let agent_b: Uuid = sqlx::query_scalar(
            "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, org_id) VALUES ($1, 'SeenB', 'claude', 'haiku', $2, $3) RETURNING id",
        )
        .bind(format!("seen-b-{tag}"))
        .bind(user)
        .bind(loka_shared::orgs::DEFAULT_ORG)
        .fetch_one(state.db.pool())
        .await?;
        let viewer = Viewer {
            user,
            org: Some(loka_shared::orgs::DEFAULT_ORG),
            role: Role::Admin,
            org_role: Some(loka_shared::orgs::OrgRole::Owner),
            instance_admin: false,
        };
        let ask_id = Uuid::new_v4();
        state
            .world
            .emit(
                loka_shared::world::NewEvent::new("attention.requested")
                    .agent(agent_a)
                    .payload(json!({ "text": "Approve?", "message_id": ask_id })),
                None,
            )
            .await?;
        state
            .world
            .emit(
                loka_shared::world::NewEvent::new("message.created")
                    .agent(agent_a)
                    .payload(json!({ "author_kind": "agent", "body": "FYI A" })),
                None,
            )
            .await?;
        let seq_b = state
            .world
            .emit(
                loka_shared::world::NewEvent::new("message.created")
                    .agent(agent_b)
                    .payload(json!({ "author_kind": "agent", "body": "FYI B" })),
                None,
            )
            .await?;
        assert_eq!(state.world.notifications(user, Some(loka_shared::orgs::DEFAULT_ORG), 50, false).await?.unread, 3);

        let legacy_seq: notifications::Seen = serde_json::from_value(json!({ "seq": seq_b }))?;
        let status = notifications_seen(State(state.clone()), Extension(UserId(user)), Extension(viewer.clone()), Json(legacy_seq))
            .await
            .map_err(|s| anyhow::anyhow!("unexpected status {s}"))?;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            state.world.notifications(user, Some(loka_shared::orgs::DEFAULT_ORG), 50, false).await?.unread,
            3,
            "legacy {{seq}} payload from shipped iOS/Watch clients must never clear FYI items",
        );

        let empty: notifications::Seen = serde_json::from_value(json!({}))?;
        let err = notifications_seen(State(state.clone()), Extension(UserId(user)), Extension(viewer.clone()), Json(empty))
            .await
            .unwrap_err();
        assert_eq!(err, StatusCode::BAD_REQUEST);
        assert_eq!(state.world.notifications(user, Some(loka_shared::orgs::DEFAULT_ORG), 50, false).await?.unread, 3);

        let legacy_agent: notifications::Seen = serde_json::from_value(json!({ "agent_id": agent_a }))?;
        let status = notifications_seen(State(state.clone()), Extension(UserId(user)), Extension(viewer.clone()), Json(legacy_agent))
            .await
            .map_err(|s| anyhow::anyhow!("unexpected status {s}"))?;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert_eq!(
            state.world.notifications(user, Some(loka_shared::orgs::DEFAULT_ORG), 50, false).await?.unread,
            2,
            "legacy {{agent_id}} clears only that agent's FYI while preserving ask and other agents",
        );

        let explicit_all: notifications::Seen = serde_json::from_value(json!({ "scope": "all", "seq": seq_b }))?;
        let status = notifications_seen(State(state.clone()), Extension(UserId(user)), Extension(viewer), Json(explicit_all))
            .await
            .map_err(|s| anyhow::anyhow!("unexpected status {s}"))?;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let remaining = state.world.notifications(user, Some(loka_shared::orgs::DEFAULT_ORG), 50, false).await?;
        assert_eq!(remaining.items.iter().map(|i| i.kind.as_str()).collect::<Vec<_>>(), vec!["ask"]);

        sqlx::query("DELETE FROM agent_profiles WHERE id = ANY($1)")
            .bind(vec![agent_a, agent_b])
            .execute(state.db.pool())
            .await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(user).execute(state.db.pool()).await?;
        Ok(())
    }
}
