#[allow(unused_imports)]
use super::*;

#[tokio::test]
async fn agents_and_calls_read_activity_without_quiet_notes() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().read().await;
    let options = url.parse::<PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Feed') RETURNING id")
        .bind(format!("feed-{tag}"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, org_id) VALUES ($1, 'Feed', 'claude', 'sonnet', $2) RETURNING id")
        .bind(format!("feed-{tag}"))
        .bind(org)
        .fetch_one(&pool)
        .await?;
    let peer: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, org_id) VALUES ($1, 'Peer', 'claude', 'sonnet', $2) RETURNING id")
        .bind(format!("peer-{tag}"))
        .bind(org)
        .fetch_one(&pool)
        .await?;
    let elsewhere: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Elsewhere') RETURNING id")
        .bind(format!("elsewhere-{}", &tag[..20]))
        .fetch_one(&pool)
        .await?;
    let outsider: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, org_id) VALUES ($1, 'Outside', 'claude', 'sonnet', $2) RETURNING id")
        .bind(format!("outside-{tag}"))
        .bind(elsewhere)
        .fetch_one(&pool)
        .await?;
    for (kind, payload) in [
        ("task.finished", json!({ "tag": tag })),
        ("task.changed", json!({ "quiet": true, "tag": tag })),
        ("run.failed", json!({ "quiet": true, "tag": tag, "cause": "no_report" })),
        ("run.retrying", json!({ "quiet": true, "tag": tag })),
        ("milestones.updated", json!({ "quiet": true, "tag": tag })),
        ("message.created", json!({ "tag": tag })),
    ] {
        store.emit(NewEvent::new(kind).agent(agent).payload(payload), None).await?;
    }
    for other in [peer, outsider] {
        store
            .emit(NewEvent::new("run.failed").agent(other).payload(json!({ "quiet": true, "tag": tag, "cause": "no_report" })), None)
            .await?;
    }
    let kinds = |events: Vec<super::WorldEvent>| events.into_iter().map(|e| e.event_type).collect::<Vec<_>>();
    assert_eq!(kinds(store.agent_feed(None, Some(agent), &[], 10).await?), vec!["task.finished", "message.created"]);
    assert_eq!(kinds(store.agent_feed(None, Some(agent), &["task.".to_string()], 10).await?), vec!["task.finished", "task.changed"]);
    assert_eq!(kinds(store.agent_feed(None, Some(agent), &["run.failed".to_string()], 10).await?), vec!["run.failed"]);
    assert_eq!(kinds(store.agent_feed(None, Some(agent), &["run.retrying".to_string()], 10).await?), vec!["run.retrying"]);
    assert_eq!(kinds(store.agent_feed(None, Some(agent), &["milestones.updated".to_string()], 10).await?), vec!["milestones.updated"]);
    assert_eq!(kinds(store.agent_feed(Some(org), None, &["run.failed".to_string()], 10).await?), vec!["run.failed", "run.failed"]);
    assert!(store.agent_feed(Some(elsewhere), Some(agent), &["run.failed".to_string()], 10).await?.is_empty());
    assert_eq!(store.recent_events(Some(agent), 10).await?.len(), 6, "the raw reader behind the live stream still sees everything");
    Ok(())
}

#[tokio::test]
async fn every_change_a_quest_card_shows_announces_itself() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let options = url.parse::<PgConnectOptions>()?.statement_cache_capacity(0);
    let pool = PgPoolOptions::new().max_connections(1).connect_with(options).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("status-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let agent: Uuid = sqlx::query_scalar("INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id) VALUES ($1, 'Pace', 'claude', 'sonnet', $2) RETURNING id")
        .bind(format!("pace-{tag}"))
        .bind(user)
        .fetch_one(&pool)
        .await?;
    let quest: Uuid = sqlx::query_scalar("INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'Stuck drawer', 'failed', $2) RETURNING id")
        .bind(user)
        .bind(agent)
        .fetch_one(&pool)
        .await?;
    let changes = || {
        let pool = pool.clone();
        async move {
            sqlx::query_as::<_, (Option<Uuid>, Value)>("SELECT agent_id, payload FROM world_events WHERE task_id = $1 AND type = 'task.changed' ORDER BY seq")
                .bind(quest)
                .fetch_all(&pool)
                .await
        }
    };
    let card = json!({ "task_id": quest, "quiet": true });
    assert_eq!(changes().await?, vec![(Some(agent), card.clone())], "a new quest shows up on boards");

    let session = Uuid::new_v4();
    insert_session(&pool, session, agent, "task", "failed", Some(quest), None, Some("cli-status"), None, None).await?;
    let failed = store.get_session(session).await?.expect("session");
    store.start_followup(&failed, "Try the drawer again", "Ana", false).await?;
    assert_eq!(changes().await?.last(), Some(&(Some(agent), card.clone())), "a follow-up that reopens a failed quest tells every open card");

    let seen = changes().await?.len();
    sqlx::query("UPDATE agent_tasks SET status = 'in_progress', title = 'Stuck drawer' WHERE id = $1").bind(quest).execute(&pool).await?;
    sqlx::query("UPDATE agent_tasks SET error_message = 'noise' WHERE id = $1").bind(quest).execute(&pool).await?;
    assert_eq!(changes().await?.len(), seen, "writes that change nothing a card shows say nothing");

    sqlx::query(
        "INSERT INTO world_events (type, agent_id, task_id, payload)
         SELECT 'run.activity', $1, $2, jsonb_build_object('quiet', true, 'line', n) FROM generate_series(1, 2000) n",
    )
    .bind(agent)
    .bind(quest)
    .execute(&pool)
    .await?;
    let before = changes().await?.len();
    sqlx::query("UPDATE agent_tasks SET pr_url = 'https://github.com/acme/app/pull/7' WHERE id = $1").bind(quest).execute(&pool).await?;
    assert_eq!(changes().await?.len(), before + 1);
    assert_eq!(changes().await?.last(), Some(&(Some(agent), card.clone())), "a PR link on the card");

    let before = changes().await?.len();
    sqlx::query("UPDATE agent_sessions SET plan_state = 'awaiting' WHERE id = $1").bind(session).execute(&pool).await?;
    assert_eq!(changes().await?.len(), before + 1);
    assert_eq!(changes().await?.last(), Some(&(Some(agent), card.clone())), "Needs you appears");
    let before = changes().await?.len();
    sqlx::query("UPDATE agent_sessions SET status = 'archived' WHERE id = $1").bind(session).execute(&pool).await?;
    assert_eq!(changes().await?.len(), before + 1, "archiving the waiting session clears Needs you");

    let before = changes().await?.len();
    let milestone: Uuid = sqlx::query_scalar("INSERT INTO task_milestones (task_id, title) VALUES ($1, 'Write the fix') RETURNING id")
        .bind(quest)
        .fetch_one(&pool)
        .await?;
    assert_eq!(changes().await?.len(), before + 1);
    assert_eq!(changes().await?.last(), Some(&(Some(agent), card.clone())));
    let before = changes().await?.len();
    sqlx::query("UPDATE task_milestones SET next_check_at = NOW(), data = '{\"sha\": \"abc\"}' WHERE id = $1").bind(milestone).execute(&pool).await?;
    assert_eq!(changes().await?.len(), before, "merge watch bookkeeping is not a card change");
    sqlx::query("UPDATE task_milestones SET status = 'done' WHERE id = $1").bind(milestone).execute(&pool).await?;
    assert_eq!(changes().await?.len(), before + 1, "a ticked milestone is");

    let before = changes().await?.len();
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE agent_tasks SET status = 'review', title = 'Drawer almost unstuck' WHERE id = $1").bind(quest).execute(&mut *tx).await?;
    sqlx::query("UPDATE agent_tasks SET status = 'done', title = 'Drawer unstuck' WHERE id = $1").bind(quest).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO task_milestones (task_id, title) VALUES ($1, 'Review'), ($1, 'Ship')").bind(quest).execute(&mut *tx).await?;
    tx.commit().await?;
    assert_eq!(changes().await?.len(), before + 1, "one change per quest per transaction");
    assert_eq!(changes().await?.last(), Some(&(Some(agent), card)));
    let org: Uuid = sqlx::query_scalar("SELECT org_id FROM agent_tasks WHERE id = $1").bind(quest).fetch_one(&pool).await?;
    let refetched = store.quests(user, org, 300).await?.into_iter().find(|task| task.id == quest).expect("quest on board");
    assert_eq!((refetched.status.as_str(), refetched.title.as_str()), ("done", "Drawer unstuck"));

    let bell: i64 = sqlx::query_scalar("SELECT count(*) FROM world_notifications n JOIN world_events e ON e.seq = n.event_seq WHERE e.task_id = $1 AND e.type = 'task.changed'")
        .bind(quest)
        .fetch_one(&pool)
        .await?;
    assert_eq!(bell, 0, "card changes are quiet");

    let rerouted: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id) VALUES ($1, 'Changing hands', 'todo', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let reroute_after: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM world_events").fetch_one(&pool).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE agent_tasks SET title = 'Changing hands now' WHERE id = $1").bind(rerouted).execute(&mut *tx).await?;
    sqlx::query("UPDATE agent_tasks SET assigned_agent_id = NULL WHERE id = $1").bind(rerouted).execute(&mut *tx).await?;
    tx.commit().await?;
    let rerouted_events = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE seq > $1 AND type = 'task.changed' AND task_id = $2 ORDER BY seq",
    )
    .bind(reroute_after)
    .bind(rerouted)
    .fetch_all(&pool)
    .await?;
    assert_eq!(rerouted_events.len(), 1);
    assert_eq!(rerouted_events[0].agent_id, None);
    assert_eq!(rerouted_events[0].payload, json!({ "task_id": rerouted, "quiet": true }));

    let doomed: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id) VALUES ($1, 'Temporary drawer', 'todo', $2, $3) RETURNING id",
    )
    .bind(user)
    .bind(agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let before_delete: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM world_events").fetch_one(&pool).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE agent_tasks SET title = 'Temporary drawer updated' WHERE id = $1").bind(doomed).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(doomed).execute(&mut *tx).await?;
    tx.commit().await?;
    let deleted = store
        .events_since_in(org, before_delete, 10)
        .await?
        .into_iter()
        .filter(|event| event.payload["task_id"] == json!(doomed))
        .collect::<Vec<_>>();
    assert_eq!(deleted.len(), 1, "an update followed by deletion delivers one invalidation");
    assert_eq!(deleted[0].event_type, "task.deleted");
    assert_eq!(deleted[0].task_id, None);
    assert_eq!(deleted[0].org_id, Some(org));
    assert_eq!(deleted[0].payload, json!({ "task_id": doomed }));
    Ok(())
}

#[tokio::test]
async fn quest_card_events_keep_initial_and_final_viewers_separate() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(2).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Quest audience') RETURNING id")
        .bind(format!("quest-audience-{}", &tag[..16]))
        .fetch_one(&pool)
        .await?;
    let other_org: Uuid = sqlx::query_scalar("INSERT INTO orgs (slug, name) VALUES ($1, 'Other audience') RETURNING id")
        .bind(format!("other-audience-{}", &tag[..16]))
        .fetch_one(&pool)
        .await?;
    let person = |label: &'static str| {
        let pool = pool.clone();
        let tag = tag.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>("INSERT INTO users (email, name, world_role) VALUES ($1, $2, 'write') RETURNING id")
                .bind(format!("{label}-{tag}@test.dev"))
                .bind(label)
                .fetch_one(&pool)
                .await
        }
    };
    let creator = person("creator").await?;
    let previous = person("previous").await?;
    let final_owner = person("final").await?;
    let transient = person("transient").await?;
    let unrelated = person("unrelated").await?;
    let admin = person("admin").await?;
    let outsider = person("outsider").await?;
    for (member, role) in [
        (creator, "member"),
        (previous, "member"),
        (final_owner, "member"),
        (transient, "member"),
        (unrelated, "member"),
        (admin, "admin"),
    ] {
        sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)")
            .bind(org)
            .bind(member)
            .bind(role)
            .execute(&pool)
            .await?;
    }
    sqlx::query("INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, 'member')")
        .bind(other_org)
        .bind(outsider)
        .execute(&pool)
        .await?;
    let agent = |label: &'static str, owner: Option<Uuid>, visibility: &'static str, organization: Uuid| {
        let pool = pool.clone();
        let tag = tag.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO agent_profiles (slug, name, cli, model, owner_user_id, visibility, org_id)
                 VALUES ($1, $2, 'claude', 'haiku', $3, $4, $5) RETURNING id",
            )
            .bind(format!("{label}-{tag}"))
            .bind(label)
            .bind(owner)
            .bind(visibility)
            .bind(organization)
            .fetch_one(&pool)
            .await
        }
    };
    let previous_agent = agent("previous-agent", Some(previous), "private", org).await?;
    let final_agent = agent("final-agent", Some(final_owner), "private", org).await?;
    let transient_agent = agent("transient-agent", Some(transient), "private", org).await?;
    let ownerless_agent = agent("ownerless-agent", None, "private", org).await?;
    let public_agent = agent("public-agent", Some(previous), "public", org).await?;
    let ownerless_watcher = agent("ownerless-watcher", None, "public", org).await?;
    let previous_watcher = agent("previous-watcher", Some(previous), "public", org).await?;
    let final_watcher = agent("final-watcher", Some(final_owner), "public", org).await?;
    let transient_watcher = agent("transient-watcher", Some(transient), "public", org).await?;
    let creator_watcher = agent("creator-watcher", Some(creator), "public", org).await?;
    let unrelated_watcher = agent("unrelated-watcher", Some(unrelated), "public", org).await?;
    let admin_watcher = agent("admin-watcher", Some(admin), "public", org).await?;
    let outsider_watcher = agent("outsider-watcher", Some(outsider), "public", other_org).await?;
    let watchers = [
        previous_watcher,
        final_watcher,
        transient_watcher,
        creator_watcher,
        unrelated_watcher,
        admin_watcher,
        ownerless_watcher,
        outsider_watcher,
    ];
    for watcher in watchers {
        store.subscribe(watcher, &["task.deleted"]).await?;
    }
    let unrelated_viewer = crate::orgs::Viewer {
        user: unrelated,
        org: Some(org),
        role: crate::access::Role::Write,
        org_role: Some(crate::orgs::OrgRole::Member),
        instance_admin: false,
    };
    let visibility_agent = agent("visibility-agent", Some(previous), "private", org).await?;
    let visibility_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Visibility changes', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(visibility_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let visibility_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    store
        .update_agent(visibility_agent, &AgentUpdate { visibility: Some("public".into()), ..Default::default() })
        .await?;
    let became_public = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(visibility_after)
    .bind(visibility_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!((became_public.task_id, became_public.agent_id, became_public.org_id), (None, Some(visibility_agent), Some(org)));
    for viewer in [creator, previous, unrelated] {
        assert!(!crate::event_scope::private_from_admin(&became_public, viewer, &HashSet::new(), false));
    }
    assert!(!store.hidden_agents(&unrelated_viewer).await?.contains(&visibility_agent));

    let private_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    store
        .update_agent(visibility_agent, &AgentUpdate { visibility: Some("private".into()), ..Default::default() })
        .await?;
    let became_private = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(private_after)
    .bind(visibility_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(became_private.agent_id, Some(visibility_agent));
    for viewer in [creator, previous, unrelated] {
        assert!(!crate::event_scope::private_from_admin(&became_private, viewer, &HashSet::new(), false));
    }
    assert!(store.hidden_agents(&unrelated_viewer).await?.contains(&visibility_agent));

    let restored_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    store
        .update_agent(visibility_agent, &AgentUpdate { visibility: Some("public".into()), ..Default::default() })
        .await?;
    let restored = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(restored_after)
    .bind(visibility_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(restored.agent_id, Some(visibility_agent));
    assert!(!crate::event_scope::private_from_admin(&restored, unrelated, &HashSet::new(), false));
    assert!(!store.hidden_agents(&unrelated_viewer).await?.contains(&visibility_agent));

    store
        .update_agent(visibility_agent, &AgentUpdate { visibility: Some("private".into()), ..Default::default() })
        .await?;
    let transfer_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    assert_eq!(store.transfer_agent(visibility_agent, final_owner).await?, Ok((previous, Vec::new())));
    let transferred = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(transfer_after)
    .bind(visibility_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(transferred.agent_id, Some(visibility_agent));
    for viewer in [creator, previous, final_owner] {
        assert!(!crate::event_scope::private_from_admin(&transferred, viewer, &HashSet::new(), false));
    }
    assert!(crate::event_scope::private_from_admin(&transferred, unrelated, &HashSet::new(), false));

    let reassigned: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Repeated reassignment', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(previous_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let reassign_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE agent_tasks SET assigned_agent_id = $2 WHERE id = $1").bind(reassigned).bind(transient_agent).execute(&mut *tx).await?;
    sqlx::query("UPDATE agent_tasks SET assigned_agent_id = $2 WHERE id = $1").bind(reassigned).bind(final_agent).execute(&mut *tx).await?;
    tx.commit().await?;
    let reassigned_events = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(reassign_after)
    .bind(reassigned)
    .fetch_all(&pool)
    .await?;
    assert_eq!(reassigned_events.len(), 1);
    let reassigned_event = &reassigned_events[0];
    assert_eq!((reassigned_event.agent_id, reassigned_event.payload.clone()), (Some(final_agent), json!({ "task_id": reassigned, "quiet": true })));
    for viewer in [creator, previous, final_owner] {
        assert!(!crate::event_scope::private_from_admin(reassigned_event, viewer, &HashSet::new(), false));
    }
    for viewer in [transient, unrelated] {
        assert!(crate::event_scope::private_from_admin(reassigned_event, viewer, &HashSet::new(), false));
    }
    assert!(!crate::event_scope::private_from_admin(reassigned_event, admin, &HashSet::new(), true));

    let doomed: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Reassigned then deleted', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(previous_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let delete_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    let mut tx = pool.begin().await?;
    sqlx::query("UPDATE agent_tasks SET assigned_agent_id = $2 WHERE id = $1").bind(doomed).bind(transient_agent).execute(&mut *tx).await?;
    sqlx::query("UPDATE agent_tasks SET assigned_agent_id = $2 WHERE id = $1").bind(doomed).bind(final_agent).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(doomed).execute(&mut *tx).await?;
    tx.commit().await?;
    let events = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events
         WHERE seq > $1 AND type IN ('task.changed', 'task.deleted') AND payload->>'task_id' = $2::text ORDER BY seq",
    )
    .bind(delete_after)
    .bind(doomed)
    .fetch_all(&pool)
    .await?;
    assert_eq!(events.len(), 1);
    let deleted = &events[0];
    assert_eq!(deleted.event_type, "task.deleted");
    assert_eq!((deleted.agent_id, deleted.payload.clone()), (Some(final_agent), json!({ "task_id": doomed })));
    for (viewer, admin_role, visible) in [
        (creator, false, true),
        (previous, false, true),
        (final_owner, false, true),
        (transient, false, false),
        (unrelated, false, false),
        (admin, true, true),
        (outsider, false, false),
    ] {
        assert_eq!(!crate::event_scope::private_from_admin(deleted, viewer, &HashSet::new(), admin_role), visible);
    }
    let previous_view = crate::event_scope::card_invalidation_for_viewer(deleted.clone(), previous, false, false);
    assert_eq!((previous_view.seq, previous_view.agent_id, previous_view.payload), (deleted.seq, None, json!({ "task_id": doomed, "quiet": true })));
    let final_view = crate::event_scope::card_invalidation_for_viewer(deleted.clone(), final_owner, false, false);
    assert_eq!((final_view.seq, final_view.agent_id, final_view.payload), (deleted.seq, Some(final_agent), json!({ "task_id": doomed })));
    let outsider_allowed: bool = sqlx::query_scalar("SELECT world_quest_event_scope_allows_in($1, $2, $3)")
        .bind(deleted.quest_scope.clone())
        .bind(outsider)
        .bind(org)
        .fetch_one(&pool)
        .await?;
    assert!(!outsider_allowed);
    for (watcher, expected) in [
        (previous_watcher, 0),
        (final_watcher, 1),
        (transient_watcher, 0),
        (creator_watcher, 0),
        (unrelated_watcher, 0),
        (admin_watcher, 0),
        (ownerless_watcher, 0),
        (outsider_watcher, 0),
    ] {
        let delivered: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
        )
        .bind(watcher)
        .bind(doomed)
        .fetch_one(&pool)
        .await?;
        assert_eq!(delivered, expected, "watcher {watcher}");
    }
    assert!(serde_json::to_value(deleted)?.get("quest_scope").is_none());

    let ownerless_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Ownerless private quest', 'done', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(ownerless_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    assert_eq!(crate::db::Database::from_pool(pool.clone()).delete_task(ownerless_task, creator).await?, 1);
    let ownerless_event = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE type = 'task.deleted' AND payload->>'task_id' = $1::text",
    )
    .bind(ownerless_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!((ownerless_event.agent_id, ownerless_event.payload.clone()), (Some(ownerless_agent), json!({ "task_id": ownerless_task })));
    assert!(!crate::event_scope::private_from_admin(&ownerless_event, creator, &HashSet::new(), false));
    assert!(!crate::event_scope::private_from_admin(&ownerless_event, admin, &HashSet::new(), true));
    assert!(crate::event_scope::private_from_admin(&ownerless_event, unrelated, &HashSet::new(), false));
    let ownerless_deliveries: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = ANY($1) AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(watchers.to_vec())
    .bind(ownerless_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(ownerless_deliveries, 0);

    let removed_private_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Private agent removal', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(previous_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let private_removal_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    assert_eq!(store.delete_agent(previous_agent).await?, 1);
    assert_eq!(
        sqlx::query_scalar::<_, Option<Uuid>>("SELECT assigned_agent_id FROM agent_tasks WHERE id = $1")
            .bind(removed_private_task)
            .fetch_one(&pool)
            .await?,
        None
    );
    let private_removal_events = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events
         WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(private_removal_after)
    .bind(removed_private_task)
    .fetch_all(&pool)
    .await?;
    assert_eq!(private_removal_events.len(), 1);
    let private_removal = &private_removal_events[0];
    assert_eq!((private_removal.agent_id, private_removal.payload.clone()), (None, json!({ "task_id": removed_private_task, "quiet": true })));
    for viewer in [creator, previous] {
        assert!(!crate::event_scope::private_from_admin(private_removal, viewer, &HashSet::new(), false));
    }
    assert!(crate::event_scope::private_from_admin(private_removal, unrelated, &HashSet::new(), false));

    let removed_public_agent = agent("removed-public-agent", Some(final_owner), "public", org).await?;
    let removed_public_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Public agent removal', 'in_progress', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(removed_public_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let public_removal_after: i64 = sqlx::query_scalar("SELECT MAX(seq) FROM world_events").fetch_one(&pool).await?;
    assert_eq!(crate::db::Database::from_pool(pool.clone()).delete_agent_profile(removed_public_agent).await?, 1);
    assert_eq!(
        sqlx::query_scalar::<_, Option<Uuid>>("SELECT assigned_agent_id FROM agent_tasks WHERE id = $1")
            .bind(removed_public_task)
            .fetch_one(&pool)
            .await?,
        None
    );
    let public_removal_events = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events
         WHERE seq > $1 AND type = 'task.changed' AND payload->>'task_id' = $2::text",
    )
    .bind(public_removal_after)
    .bind(removed_public_task)
    .fetch_all(&pool)
    .await?;
    assert_eq!(public_removal_events.len(), 1);
    let public_removal = &public_removal_events[0];
    assert_eq!((public_removal.agent_id, public_removal.payload.clone()), (None, json!({ "task_id": removed_public_task, "quiet": true })));
    for viewer in [creator, previous, unrelated] {
        assert!(!crate::event_scope::private_from_admin(public_removal, viewer, &HashSet::new(), false));
    }
    assert!(!sqlx::query_scalar::<_, bool>("SELECT world_quest_event_scope_allows_in($1, $2, $3)")
        .bind(&public_removal.quest_scope)
        .bind(outsider)
        .bind(org)
        .fetch_one(&pool)
        .await?);
    assert_eq!(store.delete_agent(Uuid::new_v4()).await?, 0);

    let public_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id, org_id)
         VALUES ($1, 'Public quest before deletion', 'done', $2, $3) RETURNING id",
    )
    .bind(creator)
    .bind(public_agent)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2").bind(org).bind(previous).execute(&pool).await?;
    assert_eq!(crate::db::Database::from_pool(pool.clone()).delete_task(public_task, creator).await?, 1);
    let public_event = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE type = 'task.deleted' AND payload->>'task_id' = $1::text",
    )
    .bind(public_task)
    .fetch_one(&pool)
    .await?;
    sqlx::query("UPDATE agent_profiles SET visibility = 'private' WHERE id = $1").bind(public_agent).execute(&pool).await?;
    let viewer = |user| crate::orgs::Viewer {
        user,
        org: Some(org),
        role: crate::access::Role::Write,
        org_role: Some(crate::orgs::OrgRole::Member),
        instance_admin: false,
    };
    assert!(store.hidden_agents(&viewer(creator)).await?.contains(&public_agent));
    assert!(store.hidden_agents(&viewer(unrelated)).await?.contains(&public_agent));
    assert!(crate::event_scope::creator_can_refresh(&public_event, creator));
    assert!(!crate::event_scope::creator_can_refresh(&public_event, unrelated));
    let removed_owner_delivery: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(previous_watcher)
    .bind(public_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(removed_owner_delivery, 0);

    let chat_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, assignee_user_id, title, status, source, org_id)
         VALUES ($1, $2, 'Chat quest', 'in_progress', 'chat', $3) RETURNING id",
    )
    .bind(creator)
    .bind(final_owner)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    let chat_event = sqlx::query_as::<_, super::WorldEvent>(
        "SELECT * FROM world_events WHERE type = 'task.changed' AND payload->>'task_id' = $1::text",
    )
    .bind(chat_task)
    .fetch_one(&pool)
    .await?;
    assert!(!crate::event_scope::private_from_admin(&chat_event, creator, &HashSet::new(), false));
    assert!(crate::event_scope::private_from_admin(&chat_event, final_owner, &HashSet::new(), false));

    let removed_creator_task: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_tasks (user_id, title, status, org_id) VALUES ($1, 'Former member quest', 'done', $2) RETURNING id",
    )
    .bind(creator)
    .bind(org)
    .fetch_one(&pool)
    .await?;
    sqlx::query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2").bind(org).bind(creator).execute(&pool).await?;
    sqlx::query("DELETE FROM agent_tasks WHERE id = $1").bind(removed_creator_task).execute(&pool).await?;
    let removed_creator_delivery: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'task.deleted' AND payload->>'task_id' = $2::text",
    )
    .bind(creator_watcher)
    .bind(removed_creator_task)
    .fetch_one(&pool)
    .await?;
    assert_eq!(removed_creator_delivery, 0);
    Ok(())
}

#[tokio::test]
async fn cancelled_work_runs_fail_their_quest_so_it_can_be_resumed() -> anyhow::Result<()> {
    let Some(url) = crate::test_db::url().await? else {
        return Ok(());
    };
    let _db = steer_db().write().await;
    let pool = PgPoolOptions::new().max_connections(test_connections()).connect(&url).await?;
    let store = WorldStore::new(pool.clone());
    let tag = Uuid::new_v4().simple().to_string();
    let user: Uuid = sqlx::query_scalar("INSERT INTO users (email, name, world_role) VALUES ($1, 'Ana', 'write') RETURNING id")
        .bind(format!("ana-{tag}@test.dev"))
        .fetch_one(&pool)
        .await?;
    let new_agent = |name: String| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>("INSERT INTO agent_profiles (slug, name, cli, model) VALUES ($1, 'Cut', 'codex', 'gpt') RETURNING id")
                .bind(name)
                .fetch_one(&pool)
                .await
        }
    };
    let agent = new_agent(format!("cut-{tag}")).await?;
    let other = new_agent(format!("old-{tag}")).await?;
    let quest = |status: &'static str, assignee: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO agent_tasks (user_id, title, status, assigned_agent_id) VALUES ($1, 'stuck', $3, $2) RETURNING id",
            )
            .bind(user)
            .bind(assignee)
            .bind(status)
            .fetch_one(&pool)
            .await
        }
    };
    struct Case {
        name: &'static str,
        kind: &'static str,
        asked_by: Option<serde_json::Value>,
        quest_status: &'static str,
        run_status: &'static str,
        handed_off: bool,
        session_status: &'static str,
        later: Option<&'static str>,
        moves: bool,
    }
    let compare = Some(serde_json::json!({ "compare": [Uuid::new_v4()] }));
    let case = |name, kind| Case {
        name,
        kind,
        asked_by: None,
        quest_status: "in_progress",
        run_status: "cancelled",
        handed_off: false,
        session_status: "active",
        later: None,
        moves: true,
    };
    let cases = [
        case("task", "task"),
        case("followup", "followup"),
        case("publish", "publish"),
        Case { asked_by: compare, ..case("compare review", "review") },
        Case { moves: false, ..case("automatic review", "review") },
        Case { asked_by: Some(serde_json::json!({ "manual": true })), moves: false, ..case("manual review", "review") },
        Case { run_status: "failed", moves: false, ..case("failed run", "task") },
        Case { run_status: "timed_out", moves: false, ..case("timed out run", "followup") },
        Case { quest_status: "done", moves: false, ..case("done quest", "task") },
        Case { quest_status: "cancelled", moves: false, ..case("cancelled quest", "task") },
        Case { later: Some("queued"), moves: false, ..case("newer queued run", "task") },
        Case { later: Some("running"), moves: false, ..case("newer running run", "task") },
        Case { later: Some("completed"), moves: false, ..case("newer finished run", "task") },
        Case { handed_off: true, moves: false, ..case("handed off", "task") },
        Case { session_status: "archived", moves: false, ..case("archived session", "task") },
    ];
    let mut expected = Vec::new();
    for (index, case) in cases.into_iter().enumerate() {
        let agent = new_agent(format!("case-{index}-{tag}")).await?;
        let task = quest(case.quest_status, agent).await?;
        let session = Uuid::new_v4();
        let parent = Uuid::new_v4();
        let is_review = case.kind == "review";
        insert_session(&pool, parent, agent, "task", "active", Some(task), None, Some("cli-task"), None, None).await?;
        insert_session(
            &pool,
            session,
            agent,
            if is_review { "review" } else { "task" },
            case.session_status,
            Some(task),
            is_review.then_some(parent),
            Some("cli-run"),
            None,
            case.asked_by.clone(),
        )
        .await?;
        let run = insert_run(&pool, session, if case.handed_off { other } else { agent }, Some(task), case.kind, case.run_status, None).await?;
        sqlx::query("UPDATE session_runs SET error = 'Organization suspended', created_at = NOW() - INTERVAL '1 minute' WHERE id = $1")
            .bind(run)
            .execute(&pool)
            .await?;
        if let Some(later) = case.later {
            insert_run(&pool, parent, agent, Some(task), "followup", later, None).await?;
        }
        expected.push((task, agent, case.name, case.quest_status, case.moves, run));
    }
    let racing_other = quest("in_progress", agent).await?;
    let racing_session = Uuid::new_v4();
    let racing_sibling = Uuid::new_v4();
    insert_session(&pool, racing_session, agent, "task", "active", Some(racing_other), None, Some("cli-a"), None, None).await?;
    insert_session(&pool, racing_sibling, agent, "task", "active", Some(racing_other), None, Some("cli-b"), None, None).await?;
    insert_run(&pool, racing_session, agent, Some(racing_other), "task", "cancelled", None).await?;
    insert_run(&pool, racing_sibling, agent, Some(racing_other), "task", "running", None).await?;
    expected.push((racing_other, agent, "sibling attempt still running", "in_progress", false, Uuid::nil()));

    let carrying_task = quest("in_progress", agent).await?;
    let carrying_session = Uuid::new_v4();
    insert_session(&pool, carrying_session, agent, "task", "active", Some(carrying_task), None, Some("cli-carry"), None, None).await?;
    let completed = insert_run(&pool, carrying_session, agent, Some(carrying_task), "followup", "completed", None).await?;
    let carrying = insert_run(&pool, carrying_session, agent, Some(carrying_task), "followup", "queued", None).await?;
    let newer = insert_run(&pool, carrying_session, agent, Some(carrying_task), "followup", "queued", None).await?;
    sqlx::query("UPDATE session_runs SET started_at = NOW(), finished_at = clock_timestamp() WHERE id = $1")
        .bind(completed)
        .execute(&pool)
        .await?;
    assert!(store.withdraw_queued(newer, "Ana").await?);
    assert!(store.withdraw_queued(carrying, "Ana").await?);
    let marker: Option<Uuid> = sqlx::query_scalar("SELECT carries_on FROM session_runs WHERE id = $1").bind(carrying).fetch_one(&pool).await?;
    assert_eq!(marker, Some(completed), "withdrawing the older run last leaves its carry marker behind the newer cancelled row");
    expected.push((carrying_task, agent, "older withdrawal still carrying on", "in_progress", false, Uuid::nil()));

    let settled = store.settle_cancelled_work().await?;
    for (task, agent, name, before, moves, run) in expected.clone() {
        let (status, error): (String, Option<String>) = sqlx::query_as("SELECT status, error_message FROM agent_tasks WHERE id = $1")
            .bind(task)
            .fetch_one(&pool)
            .await?;
        assert_eq!(status, if moves { "failed" } else { before }, "{name}");
        assert_eq!(settled.contains(&task), moves, "{name}");
        let events: Vec<serde_json::Value> = sqlx::query_scalar("SELECT payload FROM world_events WHERE task_id = $1 AND type = 'run.failed'")
            .bind(task)
            .fetch_all(&pool)
            .await?;
        assert_eq!(events.len(), usize::from(moves), "{name}");
        let announced: Vec<serde_json::Value> = sqlx::query_scalar("SELECT payload FROM world_events WHERE task_id = $1 AND type = 'task.changed'")
            .bind(task)
            .fetch_all(&pool)
            .await?;
        assert_eq!(announced.len(), 1 + usize::from(moves), "{name}: a quest that turns failed tells every open card");
        assert!(announced.iter().all(|payload| payload == &serde_json::json!({ "task_id": task, "quiet": true })), "{name}");
        if moves {
            assert!(error.as_deref().is_some_and(|e| e.contains("was cancelled") && e.contains("Organization suspended")), "{name}");
            assert_eq!(events[0]["cause"], "cancelled", "{name}");
            assert_eq!(events[0]["task_id"], task.to_string(), "{name}");
            let cause: Option<String> = sqlx::query_scalar("SELECT cause FROM session_runs WHERE id = $1").bind(run).fetch_one(&pool).await?;
            assert_eq!(cause.as_deref(), Some("cancelled"), "{name}");
            let woken: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_inbox WHERE agent_id = $1 AND kind = 'run.failed' AND payload->>'task_id' = $2")
                .bind(agent)
                .bind(task.to_string())
                .fetch_one(&pool)
                .await?;
            assert_eq!(woken, 1, "{name}");
        }
    }
    let again = store.settle_cancelled_work().await?;
    assert!(again.is_empty(), "{again:?}");
    let (resume_task, resume_agent) = expected.iter().find(|row| row.4).map(|row| (row.0, row.1)).expect("a quest moved");
    let resumed = store.resume_task_session(resume_agent, resume_task, "Fea", Some("pick it back up")).await?;
    assert!(matches!(resumed, TaskResume::Resumed { .. } | TaskResume::Fresh));
    Ok(())
}
