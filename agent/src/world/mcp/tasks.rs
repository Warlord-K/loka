#[allow(unused_imports)]
use super::*;

pub(super) fn quest_diff_session(sessions: &[SessionBrief]) -> Result<Uuid> {
    let candidates: Vec<_> = sessions
        .iter()
        .filter(|session| {
            session.role == "task"
                && session.working_dir.as_deref().is_some_and(|dir| !dir.trim().is_empty())
                && session.attempt_state.as_deref() != Some("lost")
        })
        .collect();
    let winners: Vec<_> = candidates.iter().copied().filter(|session| session.attempt_state.as_deref() == Some("won")).collect();
    if let [winner] = winners.as_slice() {
        return Ok(winner.id);
    }
    let ordinary: Vec<_> = candidates.iter().copied().filter(|session| session.attempt.is_none()).collect();
    if let Some(session) = ordinary.into_iter().max_by(|a, b| a.updated_at.cmp(&b.updated_at)) {
        return Ok(session.id);
    }
    match candidates.as_slice() {
        [only] => Ok(only.id),
        [] => bail!("that quest has no coding session with a folder to open"),
        _ => bail!("that quest has several active attempts; its changes can open after one attempt is selected"),
    }
}

pub(super) fn format_task_brief_line(
    t: &loka_shared::world::TaskBrief,
    agents: &[WorldAgent],
    people: &[loka_shared::access::Person],
    disk_waiting: bool,
) -> String {
    let mut state = t.status.clone();
    if t.plan_waiting {
        state = format!("{state}, {}", loka_shared::world::PLAN_WAITING_NOTE);
    }
    if disk_waiting {
        state = format!("{state}, {}", loka_shared::world::WAITING_FOR_DISK_NOTE);
    }
    if let Some(wait) = t.active_wait.as_ref() {
        let last = wait
            .last_checked_at
            .map(|dt| format!(", last {} UTC", dt.format("%H:%M")))
            .unwrap_or_default();
        state = format!(
            "{state}, waiting: \"{}\" ({} checks{last}, expires {} UTC)",
            short(&wait.reason, 60),
            wait.checks_run,
            wait.expires_at.format("%H:%M")
        );
    }
    let who = t
        .assigned_agent_id
        .and_then(|id| agents.iter().find(|a| a.id == id))
        .map(|a| a.name.clone())
        .or_else(|| {
            t.assignee_user_id.map(|uid| {
                people
                    .iter()
                    .find(|p| p.id == uid)
                    .map(person_label_with_handle)
                    .unwrap_or_else(|| "person".into())
            })
        })
        .unwrap_or_else(|| "unassigned".into());
    let pr = t.pr_url.as_ref().map(|u| format!(" PR {u}")).unwrap_or_default();
    let note = t
        .handoff_note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|n| format!(" :: handoff: {}", short(n, 120)))
        .unwrap_or_default();
    format!("- {} [{}] {} ({who}){pr}{note}", &t.id.to_string()[..8], state, t.title)
}

pub(super) fn time_limit_arg(args: &Value) -> Result<Option<i64>> {
    match args.get("time_limit_minutes") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f.ceil() as i64))
            .map(Some)
            .ok_or_else(|| anyhow!("time_limit_minutes must be a whole number of minutes")),
        Some(Value::String(t)) => t
            .trim()
            .parse::<i64>()
            .map(Some)
            .map_err(|_| anyhow!("time_limit_minutes must be a whole number of minutes")),
        _ => bail!("time_limit_minutes must be a whole number of minutes"),
    }
}

impl Server {
    pub(super) async fn start_task_preflight(&self, args: Value) -> String {
        let args = &args;
        let guide = start_task_guide(args);
        let Some(raw) = args.get("task_id").and_then(Value::as_str) else {
            return guide;
        };
        let id = match super::quests::start_target(&self.store, &self.caller, raw).await {
            Ok(id) => id,
            Err(problem) => return format!("This start_task would be refused and no run would be queued: {problem}"),
        };
        match self.store.resume_preview(self.caller.id, id).await {
            Err(error) => format!("This start_task would be refused and no run would be queued: could not read the quest ({error})."),
            Ok(plan) => match plan.problem() {
                Some(problem) => format!("This start_task would be refused and no run would be queued: {problem}."),
                None => format!("{guide}\n\nWith this action a run is queued: {}.", plan.describe()),
            },
        }
    }

    pub(super) async fn close_quest(&self, prefix: &str, delete: bool, reason: Option<&str>) -> Result<String> {
        let task = self.reachable_quest(prefix, "close").await?;
        let by = &self.caller.name;
        let (verb, dropped, running, archived) = if delete {
            let deleted = self.store.delete_task(task.id, by, reason).await?;
            let verb = match deleted.subtasks {
                0 => "Deleted".to_string(),
                n => format!("Deleted (with {n} closed subtasks)"),
            };
            (verb, deleted.dropped, deleted.running, deleted.archived)
        } else {
            let cancelled = self.store.cancel_task(task.id, by, reason).await?;
            let verb = if cancelled.was_open { "Cancelled" } else { "Already closed, cleaned up" };
            (verb.to_string(), cancelled.dropped, cancelled.running, cancelled.archived)
        };
        let coordinator = loka_agent::runner_server::RunnerCoordinator::new(self.db.clone(), self.store.clone());
        let mut stopped = 0;
        for run in &running {
            if coordinator.stop_run(*run, by).await? {
                stopped += 1;
            }
        }
        Ok(format!(
            "{verb} {} ({}). Dropped {dropped} queued runs, stopping {stopped} running, closed {archived} sessions.",
            &task.id.to_string()[..8],
            short(&task.title, 80)
        ))
    }

    pub(super) async fn reachable_quest(&self, prefix: &str, verb: &str) -> Result<loka_shared::world::TaskRef> {
        let task = super::quests::find_task(&self.store, self.caller.org_id, prefix, verb).await.map_err(|problem| anyhow!(problem))?;
        if task.assigned_agent_id != Some(self.caller.id) {
            if !self.can(powers::OVERSEE) {
                bail!("that quest is not yours; other agents' quests also need the oversee power");
            }
            let reachable = match task.assigned_agent_id {
                Some(id) => self
                    .store
                    .get_agent(id)
                    .await?
                    .is_some_and(|a| agent_manageable_by(self.caller.owner_user_id, a.owner_user_id)),
                None => {
                    self.caller.owner_user_id == Some(task.user_id)
                        || (task.assignee_user_id.is_some()
                            && (self.caller.owner_user_id == task.assignee_user_id || self.admin_reach().await))
                }
            };
            if !reachable {
                bail!("you can only {verb} quests of agents that work for the same person as you, or person-assigned tasks in your scope");
            }
        }
        Ok(task)
    }

    pub(super) async fn call_tasks(&self, name: &str, args: &Value) -> Result<String> {
        let arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
        let need = |k: &str| arg(k).ok_or_else(|| anyhow!("{k} is required"));
        match name {
            "start_task" => Err(anyhow!(self.start_task_preflight(args.clone()).await)),
            "list_tasks" => {
                if arg("agent").is_some() && arg("person").is_some() {
                    bail!("pass either agent or person, not both");
                }
                let agent = match arg("agent") {
                    Some(n) => Some(self.agent(n).await?.id),
                    None => None,
                };
                let person = match arg("person") {
                    Some(n) => Some(self.resolve_org_person(n).await?.id),
                    None => None,
                };
                let closed = args.get("include_closed").and_then(Value::as_bool).unwrap_or(false);
                let tasks = if let Some(person_id) = person {
                    let owner = self.caller.owner_user_id;
                    let admin = self.admin_reach().await;
                    self.store
                        .person_tasks(self.caller.org_id, person_id, !closed, 30)
                        .await?
                        .into_iter()
                        .filter(|t| admin || owner == Some(person_id) || (owner.is_some() && t.user_id == owner))
                        .collect()
                } else {
                    match self.caller.owner_user_id {
                        Some(owner) => self.store.owner_tasks(owner, self.caller.org_id, agent, !closed, 30).await?,
                        None => self.store.agent_tasks(Some(agent.unwrap_or(self.caller.id)), !closed, 30).await?,
                    }
                };
                let names: Vec<WorldAgent> = self.store.list_agents_in(self.caller.org_id).await?;
                let people = match self.caller.org_id {
                    Some(org) => self.store.people_in(org).await?,
                    None => Vec::new(),
                };
                let task_ids: Vec<Uuid> = tasks.iter().map(|t| t.id).collect();
                let waiting = self.store.disk_waiting(loka_shared::world::DiskWaitKey::Quest, &task_ids).await?;
                let waits = self.store.active_quest_waits_for_tasks(&task_ids).await?;
                let persistent_summaries = self.store.persistent_summaries_for_tasks(&task_ids).await?;
                let tasks: Vec<_> = tasks
                    .into_iter()
                    .map(|mut t| {
                        t.active_wait = waits.get(&t.id).cloned();
                        t.persistent_summary = persistent_summaries.get(&t.id).cloned();
                        t
                    })
                    .collect();
                Ok(tasks
                    .into_iter()
                    .map(|t| format_task_brief_line(&t, &names, &people, waiting.contains(&t.id)))
                    .collect::<Vec<_>>()
                    .join("\n"))
            }
            "request_review" => {
                let (scope, owner) = self.session_scope();
                let session = self
                    .store
                    .find_session_for(scope, owner, need("session")?)
                    .await?
                    .ok_or_else(|| anyhow!("no such session; use my_sessions"))?;
                let reviewer = match arg("reviewer") {
                    Some(n) => Some(self.agent(n).await?),
                    None => None,
                };
                let choice = match arg("model") {
                    Some(model) => Some(ReviewerChoice::new(arg("cli"), model).map_err(|e| anyhow!(e))?),
                    None => None,
                };
                if let Some(cli) = choice.as_ref().and_then(|c| c.cli.as_deref()) {
                    let owner = self.store.get_agent(session.agent_id).await?.ok_or_else(|| anyhow!("agent vanished"))?;
                    self.ensure_cli_allowed(Some(cli), &owner).await?;
                }
                let run = self.store.request_review(&session, reviewer.as_ref(), choice.as_ref(), arg("focus"), self.caller.id).await?;
                let used = self.store.get_session(run.session_id).await?.map(|s| format!(" ({} {})", s.backend, s.model)).unwrap_or_default();
                Ok(format!("Review requested{used}. The verdict arrives as a review.finished event."))
            }
            "create_task" => {
                let person_target = match arg("person") {
                    Some(name) => {
                        if arg("agent").is_some() {
                            bail!("pass either agent or person, not both");
                        }
                        if arg("team").is_some() {
                            bail!("team quests must be assigned to an agent; omit team when assigning to a person");
                        }
                        let p = self.resolve_org_person(name).await?;
                        let owner = self.owner()?;
                        if p.id != owner {
                            self.require(powers::ASSIGN_OTHERS)?;
                        }
                        Some(p)
                    }
                    None => None,
                };
                let handoff_note = arg("handoff_note");
                if let Some(person) = person_target {
                    let owner = self.owner()?;
                    let title = need("title")?;
                    let description = need("description")?;
                    let split = match arg("part_of") {
                        Some(key) => {
                            let parent = self.store.part_parent(owner, self.caller.org_id, key).await?;
                            if parent.assigned_agent_id != Some(self.caller.id) && !self.can(powers::OVERSEE) {
                                bail!("quest {key} is not yours to split; ask its agent with message_agent");
                            }
                            Some(parent)
                        }
                        None => None,
                    };
                    let repo = arg("repo");
                    let task = self
                        .db
                        .create_task_full(
                            owner,
                            title,
                            Some(description),
                            repo,
                            "medium",
                            None,
                            None,
                            Some(person.id),
                            None,
                            None,
                            None,
                            None,
                            None,
                            None,
                            None,
                            Some(if repo.is_some() { "code" } else { "doc" }),
                            None,
                            None,
                            None,
                        )
                        .await?;
                    if task.org_id != self.caller.org_id {
                        sqlx::query("UPDATE agent_tasks SET org_id = $2 WHERE id = $1 AND assigned_agent_id IS NULL")
                            .bind(task.id)
                            .bind(self.caller.org_id)
                            .execute(self.store.pool())
                            .await?;
                    }
                    if let Some(note) = handoff_note {
                        self.store.set_task_handoff_note(task.id, Some(note)).await?;
                    }
                    let milestones: Vec<NewMilestone> = args
                        .get("milestones")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(|title| NewMilestone { title: title.to_string(), kind: "work".to_string() })
                        .collect();
                    if !milestones.is_empty() {
                        MilestoneStore::new(self.store.pool().clone()).add(task.id, &milestones).await?;
                    }
                    if let Some(parent) = &split {
                        sqlx::query("UPDATE agent_tasks SET parent_task_id = $2 WHERE id = $1")
                            .bind(task.id)
                            .bind(parent.id)
                            .execute(self.store.pool())
                            .await?;
                    }
                    self.store
                        .notify_person_task_assigned(
                            task.id,
                            &task.title,
                            person.id,
                            Some(owner),
                            Some(self.caller.id),
                            &self.caller.name,
                            "agent",
                            handoff_note,
                        )
                        .await?;
                    let part_note = match &split {
                        Some(parent) => format!(" It is a part of quest {} (\"{}\").", parent.id, parent.title),
                        None => String::new(),
                    };
                    return Ok(format!(
                        "Created task {} and assigned it to {}.{part_note} They were notified. Do not start_task a person's task.",
                        task.id,
                        person_label_with_handle(&person)
                    ));
                }
                let team = match arg("team") {
                    Some(key) => Some(super::teams_tools::resolve_team(&self.store, self.owner()?, self.caller.org_id, key).await?),
                    None => None,
                };
                let teammates: Vec<Uuid> = match &team {
                    Some(t) => self.store.team_members(t.id).await?.into_iter().filter(|m| m.member_kind == "agent").map(|m| m.member_id).collect(),
                    None => Vec::new(),
                };
                let in_team = teammates.contains(&self.caller.id);
                if team.is_some() && !in_team {
                    self.require(powers::TEAMS)?;
                }
                if team.as_ref().is_some_and(|t| t.lead_agent_id != Some(self.caller.id)) {
                    self.require(powers::ASSIGN_OTHERS)?;
                }
                let a = match (arg("agent"), &team) {
                    (Some(name), _) => self.agent(name).await?,
                    (None, Some(t)) => match self.store.pick_team_assignee(t, need("title")?, arg("description").unwrap_or("")).await? {
                        Some(id) => self.store.get_agent(id).await?.ok_or_else(|| anyhow!("that teammate is gone"))?,
                        None => bail!("team {} has no agents yet; add_team_members first", t.name),
                    },
                    (None, None) => self.caller.clone(),
                };
                let split = match (&team, arg("part_of")) {
                    (None, Some(key)) => {
                        let parent = self.store.part_parent(self.owner()?, self.caller.org_id, key).await?;
                        if parent.assigned_agent_id != Some(self.caller.id) && !self.can(powers::OVERSEE) {
                            bail!("quest {key} is not yours to split; ask its agent with message_agent");
                        }
                        Some(parent)
                    }
                    _ => None,
                };
                let part_of = match (&team, arg("part_of")) {
                    (Some(t), Some(key)) => Some(self.store.team_quest_parent(t, key).await?),
                    (None, Some(_)) => None,
                    (Some(t), None) if t.lead_agent_id == Some(self.caller.id) && a.id != self.caller.id => self.store.open_team_quest_of(t, self.caller.id).await?,
                    _ => None,
                };
                if let Some(t) = team.as_ref().filter(|_| !teammates.contains(&a.id)) {
                    bail!("{} is not on team {}; add_team_members first or leave agent empty", a.name, t.name);
                }
                if a.id != self.caller.id && !in_team && team.is_none() {
                    self.require(powers::ASSIGN_OTHERS)?;
                    if !agent_manageable_by(self.caller.owner_user_id, a.owner_user_id) {
                        bail!("{} works for someone else; message them or ask_aside instead", a.name);
                    }
                }
                let continue_from = match arg("continue_from") {
                    Some(key) => Some(self.store.resolve_continue_from(self.owner()?, self.caller.org_id, key).await?),
                    None => None,
                };
                let time_limit = time_limit_arg(args)?;
                let quest = loka_shared::quests::QuestChoice::from_args(args).and_then(|c| c.validate()).map_err(|e| anyhow!(e))?;
                let title = need("title")?;
                let description = need("description")?;
                let owner = self.owner()?;
                let (resolved_repo, inferred_repo) = match arg("repo") {
                    Some(explicit) => (Some(explicit.to_string()), false),
                    None => {
                        let accessible = self.store.accessible_repos(owner, self.caller.org_id).await.unwrap_or_default();
                        match loka_shared::git_names::infer_accessible_repo(&[title, description], &accessible) {
                            Some(found) => (Some(found), true),
                            None => (None, false),
                        }
                    }
                };
                let task = self
                    .db
                    .create_task_full(
                        owner,
                        title,
                        Some(description),
                        resolved_repo.as_deref(),
                        "medium",
                        None,
                        None,
                        None,
                        if team.is_some() || split.is_some() { None } else { Some(a.id) },
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        Some(if resolved_repo.is_some() { "code" } else { "doc" }),
                        None,
                        None,
                        None,
                    )
                    .await?;
                if let Some(note) = handoff_note {
                    self.store.set_task_handoff_note(task.id, Some(note)).await?;
                }
                let mut milestones: Vec<NewMilestone> = args
                    .get("milestones")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|title| NewMilestone { title: title.to_string(), kind: "work".to_string() })
                    .collect();
                if resolved_repo.is_some() && args.get("wait_for_merge").and_then(Value::as_bool).unwrap_or(true) {
                    milestones.push(NewMilestone { title: milestones::merge_title().to_string(), kind: "merge".to_string() });
                }
                if !milestones.is_empty() {
                    MilestoneStore::new(self.store.pool().clone()).add(task.id, &milestones).await?;
                }
                if let Some(minutes) = time_limit {
                    self.store.set_task_time_limit(task.id, Some(minutes)).await?;
                }
                self.store.set_quest_options(task.id, &quest).await?;
                if let Some(prior) = &continue_from {
                    self.store.set_continue_from(task.id, prior.id).await?;
                }
                if let Some(t) = &team {
                    self.store.assign_team_part(task.id, t, Some(a.id), part_of).await?;
                }
                if let Some(parent) = &split {
                    self.store.assign_part(task.id, a.id, parent).await?;
                }
                let part_note = match (&split, part_of) {
                    (Some(parent), _) => format!(" It is a part of quest {} (\"{}\"), which shows its parts and closes by itself once every part is finished. Never start_task that quest itself.", parent.id, parent.title),
                    (None, Some(p)) => format!(" It is a part of team quest {p}, which closes once every part is done."),
                    (None, None) => String::new(),
                };
                let repo_note = match (&resolved_repo, inferred_repo) {
                    (Some(repo), true) => format!(" Inferred repository {repo} from the task brief."),
                    (Some(_), false) => String::new(),
                    (None, _) => " No repo is set, so it starts in an empty folder with no checkout and no repo-scoped gh token yet; the quest can call attach_repo with a connected owner/name if it needs GitHub access.".to_string(),
                };
                let part_note = format!("{part_note}{repo_note}");
                Ok(if a.id == self.caller.id {
                    format!("Created task {} and assigned it to you.{part_note} Start it now with a start_task action on task_id {} in this reply.", task.id, task.id)
                } else {
                    format!("Created task {} and assigned it to {}.{part_note} {} starts it on their own, so do not start_task it yourself.", task.id, a.name, a.name)
                })
            }
            "pr_action" => {
                self.require(powers::SCHEDULES)?;
                let kind = pr_actions::ActionKind::parse(need("action")?).ok_or_else(|| anyhow!("action must be merge, delete_branch, close or rerun_checks"))?;
                let (repo, number) = loka_shared::watches::parse_pr_ref(need("pr")?).ok_or_else(|| anyhow!("pr must be a pull request URL or owner/repo#number"))?;
                let quest_id = match arg("quest") {
                    Some(quest) => quest.to_string(),
                    None => self
                        .store
                        .quest_for_pr(self.caller.org_id, &repo, number)
                        .await?
                        .ok_or_else(|| anyhow!("no quest owns {repo}#{number}; agents act only on pull requests Loka opened for a quest"))?
                        .to_string(),
                };
                let quest = self.reachable_quest(&quest_id, "act on").await?;
                let agent = match quest.assigned_agent_id {
                    Some(id) if id != self.caller.id => self.store.get_agent(id).await?.ok_or_else(|| anyhow!("the quest's agent is gone"))?,
                    _ => self.caller.clone(),
                };
                let on = match arg("on") {
                    None => None,
                    Some("finished" | "task.finished" | "approved" | "reviewed") => Some("task.finished"),
                    Some("merged" | "task.merged") => Some("task.merged"),
                    Some("closed" | "task.pr_closed") => Some("task.pr_closed"),
                    Some(other) => bail!("on must be finished, merged or closed, not {other}"),
                };
                let at = match arg("at") {
                    Some(t) if on.is_some() => bail!("give at or on, not both ({t})"),
                    Some(t) => Some(DateTime::parse_from_rfc3339(t)?.with_timezone(&Utc)),
                    None => None,
                };
                let mut spec = pr_actions::ActionSpec { kind, repo, number, sha: need("sha")?.to_ascii_lowercase(), check: arg("check").map(String::from), quiet_on_success: false };
                let facts = super::quests::pr_action_facts(&self.store, &agent, quest.id, &spec.repo).await?;
                if let Some(problem) = pr_actions::ownership_problem(&spec, &facts) {
                    bail!("Refused: {problem}");
                }
                if let Some(repo) = facts.quest_repo.clone() {
                    spec.repo = repo;
                }
                if kind == pr_actions::ActionKind::Merge && on.is_none() && at.is_none_or(|at| at <= Utc::now()) {
                    if let Some(problem) = pr_actions::merge_record_problem(&spec, &facts) {
                        bail!("Refused: {problem}. To merge once that is true, call pr_action with on finished after asking for a review.");
                    }
                }
                let owner = agent.owner_user_id.ok_or_else(|| anyhow!("the quest's agent has no owner"))?;
                let schedule = self
                    .store
                    .create_pr_action(pr_actions::NewAction {
                        user_id: owner,
                        agent_id: agent.id,
                        task_id: quest.id,
                        spec: &spec,
                        run_at: at,
                        on_event: on,
                        wait_days: args.get("wait_days").and_then(Value::as_i64),
                        note: arg("note"),
                    })
                    .await?;
                self.store
                    .emit(
                        NewEvent::new("action.scheduled").agent(agent.id).task(Some(quest.id)).payload(json!({
                            "schedule_id": schedule.id,
                            "action": spec.kind,
                            "repo": spec.repo,
                            "number": spec.number,
                            "sha": spec.sha,
                            "on": on,
                            "by": self.caller.name,
                            "line": format!("{} ({})", spec.title(), pr_actions::schedule_state(&schedule)),
                            "quiet": true,
                        })),
                        None,
                    )
                    .await?;
                let device = match agent.runner_id {
                    Some(id) => RunnerStore::new(self.store.pool().clone()).get_live(id).await?,
                    None => None,
                };
                let old_app = device
                    .filter(|runner| runner.capabilities.get("pr_actions").and_then(Value::as_bool) != Some(true))
                    .map(|runner| format!(" {} runs an older Loka app that cannot do this yet, so it waits until the app there updates.", runner.name))
                    .unwrap_or_default();
                let when = match on {
                    Some(_) => pr_actions::schedule_state(&schedule),
                    None if at.is_some_and(|at| at > Utc::now()) => pr_actions::schedule_state(&schedule),
                    None => "runs now, within seconds".to_string(),
                };
                Ok(format!(
                    "{} for {}: {when}. Loka checks the rules again right before acting and runs it on {}'s device without AI; you hear action.ran, action.skipped or action.failed. Cancel it with delete_schedule.{old_app} To show it to your person as a card with its live state, put this alone on a line:\nschedule:{}",
                    spec.title(),
                    quest.title,
                    agent.name,
                    schedule.id
                ))
            }
            "update_task" => {
                self.require(powers::MANAGE_QUESTS)?;
                let task = self.reachable_quest(need("task")?, "edit").await?;
                if arg("agent").is_some() && arg("person").is_some() {
                    bail!("pass either agent or person, not both");
                }
                let mut fields = std::collections::HashMap::new();
                if let Some(title) = arg("title") {
                    fields.insert("title".to_string(), json!(title));
                }
                if let Some(description) = args.get("description").and_then(Value::as_str) {
                    fields.insert("description".to_string(), json!(description));
                }
                let status = arg("status");
                if let Some(st) = status {
                    if !matches!(st, "todo" | "in_progress" | "review" | "done" | "failed") {
                        bail!("status must be todo, in_progress, review, done or failed; use cancel_task to cancel");
                    }
                }
                let agent_assignee = match arg("agent") {
                    Some(name) => {
                        let to = self.managed_agent(name).await?;
                        if to.id != self.caller.id && Some(to.id) != task.assigned_agent_id {
                            self.require(powers::ASSIGN_OTHERS)?;
                        }
                        Some(to)
                    }
                    None => None,
                };
                let person_assignee = match arg("person") {
                    Some(name) => {
                        let to = self.resolve_org_person(name).await?;
                        let owner = self.owner()?;
                        if to.id != owner && Some(to.id) != task.assignee_user_id {
                            self.require(powers::ASSIGN_OTHERS)?;
                        }
                        Some(to)
                    }
                    None => None,
                };
                let handoff_note: Option<Option<&str>> = match args.get("handoff_note") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(Value::String(s)) => {
                        let t = s.trim();
                        Some((!t.is_empty()).then_some(t))
                    }
                    Some(_) => bail!("handoff_note must be a string"),
                };
                let milestone_edit = ["add_milestones", "milestones", "check_merge"].iter().any(|k| args.get(*k).is_some_and(|v| !v.is_null()));
                let quest = loka_shared::quests::QuestChoice::from_args(args).and_then(|c| c.validate()).map_err(|e| anyhow!(e))?;
                if fields.is_empty() && status.is_none() && agent_assignee.is_none() && person_assignee.is_none() && handoff_note.is_none() && !milestone_edit && quest.is_empty() {
                    bail!("give title, description, agent, person, handoff_note, status, milestones or quest options");
                }
                self.store.set_quest_options(task.id, &quest).await?;
                if !fields.is_empty() {
                    self.db.update_task(task.id, task.user_id, &fields).await?;
                    if fields.contains_key("title") || fields.contains_key("description") {
                        if let Ok(Some(updated)) = self.db.get_task(task.id).await {
                            let _ = self.store.sync_queued_task_prompts(task.id, &updated.title, updated.description.as_deref()).await;
                        }
                    }
                }
                let mut stopped = 0;
                let assignee_edit = match (&agent_assignee, &person_assignee) {
                    (Some(a), _) => Some(loka_shared::world::QuestAssignee::Agent(a.id)),
                    (_, Some(p)) => Some(loka_shared::world::QuestAssignee::Person(p.id)),
                    (None, None) => None,
                };
                if status.is_some() || assignee_edit.is_some() {
                    let edit = loka_shared::world::QuestEdit {
                        status: status.map(String::from),
                        assignee: assignee_edit,
                    };
                    let edited = self.store.edit_quest_with(task.id, &edit, handoff_note, true, self.owner()?, &self.caller.name).await?;
                    let coordinator = loka_agent::runner_server::RunnerCoordinator::new(self.db.clone(), self.store.clone());
                    for run in &edited.running {
                        if coordinator.stop_run(*run, &self.caller.name).await? {
                            stopped += 1;
                        }
                    }
                } else if let Some(note) = handoff_note {
                    self.store.set_task_handoff_note(task.id, note).await?;
                }
                let mut done = vec![format!("Updated {} ({}).", &task.id.to_string()[..8], short(arg("title").unwrap_or(&task.title), 80))];
                if let Some(a) = &agent_assignee {
                    done.push(format!("{} has it now.", a.name));
                }
                if let Some(p) = &person_assignee {
                    done.push(format!("{} has it now and was notified.", person_label_with_handle(p)));
                }
                if milestone_edit {
                    done.push(self.edit_milestones(task.id, args).await?);
                }
                if stopped > 0 {
                    done.push(format!("Stopping {stopped} running."));
                }
                Ok(done.join(" "))
            }
            "approve_plan" => {
                self.require_owner_asked().await?;
                let task = self.reachable_quest(need("task")?, "approve the plan of").await?;
                let owner = self.owner()?;
                let by = self.store.user_display_name(owner).await?.unwrap_or_else(|| "Your owner".into());
                let label = format!("{} ({})", &task.id.to_string()[..8], short(&task.title, 80));
                match self.store.approve_plan(task.id, &by, &self.caller.name, arg("note").unwrap_or("")).await? {
                    loka_shared::quests::PlanApproval::Approved { .. } => Ok(format!(
                        "Approved the plan for {label}. Its session is building it now and reports back as usual. Tell your owner in one line that it is going."
                    )),
                    loka_shared::quests::PlanApproval::NotWaiting(why) => Ok(format!("Nothing to approve for {label}: {why}. Nothing was changed.")),
                }
            }
            "set_time_limit" => {
                let task = self.reachable_quest(need("task")?, "change").await?;
                let minutes = time_limit_arg(args)?;
                let secs = self.store.set_task_time_limit(task.id, minutes).await?;
                let limit = match secs {
                    Some(secs) => format!("{} minutes", secs / 60),
                    None => format!("the default {} minutes", loka_shared::world::default_task_timeout_secs() / 60),
                };
                Ok(format!(
                    "{} ({}) now runs for at most {limit} per run, counted from when each run started. A run already going picks it up within a minute.",
                    &task.id.to_string()[..8],
                    short(&task.title, 80)
                ))
            }
            "cancel_task" | "delete_task" => {
                self.require(powers::MANAGE_QUESTS)?;
                let mut ids: Vec<String> = args
                    .get("tasks")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
                    .collect();
                if let Some(one) = arg("task") {
                    ids.insert(0, one.to_string());
                }
                let mut seen = std::collections::HashSet::new();
                ids.retain(|id| seen.insert(id.to_lowercase()));
                if ids.is_empty() {
                    bail!("give task or tasks");
                }
                if ids.len() > 50 {
                    bail!("at most 50 tasks per call");
                }
                let delete = name == "delete_task";
                let mut lines = Vec::new();
                for id in &ids {
                    lines.push(match self.close_quest(id, delete, arg("reason")).await {
                        Ok(line) => format!("- {id}: {line}"),
                        Err(e) => format!("- {id}: not done, {e}"),
                    });
                }
                Ok(lines.join("\n"))
            }
            other => bail!("unknown tool {other}"),
        }
    }

}
