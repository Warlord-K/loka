"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createTrailingLoader, type TrailingLoader } from "@/lib/latest";

export interface TeamMember {
  team_id: string;
  member_kind: "agent" | "user";
  member_id: string;
  name: string;
  slug: string | null;
  emoji: string | null;
}

export interface TeamQuest {
  id: string;
  title: string;
  status: string;
  assigned_agent_id: string | null;
  pr_url: string | null;
  updated_at: string | null;
  parent_task_id: string | null;
}

export interface Team {
  id: string;
  owner_user_id: string;
  name: string;
  slug: string;
  purpose: string;
  rules: string;
  lead_agent_id: string | null;
  channel_id: string | null;
  channel_name: string | null;
  created_at: string;
  updated_at: string;
  members: TeamMember[];
  quests: TeamQuest[];
  open_quests: number;
  cost_today_usd: number;
  cost_week_usd: number;
}

export interface TeamDraft {
  name: string;
  purpose: string;
  rules: string;
  lead_agent_id: string | null;
  agent_ids: string[];
  user_ids: string[];
  channel?: string;
}

export const TEAMS_CHANGED = "world:teams-changed";
const NO_TEAMS: Team[] = [];

export class TeamRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    cache: method === "GET" ? "no-store" : undefined,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new TeamRequestError(text || `Request failed (${res.status})`, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function changed() {
  window.dispatchEvent(new CustomEvent(TEAMS_CHANGED));
}

export const teamsApi = {
  list: () => send<Team[]>("/api/world/teams", "GET"),
  get: (id: string) => send<Team>(`/api/world/teams/${id}`, "GET"),
  create: async (draft: TeamDraft) => {
    const team = await send<Team>("/api/world/teams", "POST", draft);
    changed();
    return team;
  },
  update: async (id: string, draft: TeamDraft, previous: Team) => {
    const beforeAgents = new Set(previous.members.filter((m) => m.member_kind === "agent").map((m) => m.member_id));
    const beforePeople = new Set(previous.members.filter((m) => m.member_kind === "user").map((m) => m.member_id));
    const afterAgents = new Set(draft.agent_ids);
    const afterPeople = new Set(draft.user_ids);
    const removedAgents = [...beforeAgents].filter((member) => !afterAgents.has(member));
    const removedPeople = [...beforePeople].filter((member) => !afterPeople.has(member));
    const team = await send<Team>(`/api/world/teams/${id}`, "PATCH", {
      name: draft.name === previous.name ? undefined : draft.name,
      purpose: draft.purpose === previous.purpose ? undefined : draft.purpose,
      rules: draft.rules === previous.rules ? undefined : draft.rules,
      lead: draft.lead_agent_id === previous.lead_agent_id ? undefined : draft.lead_agent_id,
      add_agent_ids: [...afterAgents].filter((member) => !beforeAgents.has(member)),
      remove_agent_ids: removedAgents,
      add_user_ids: [...afterPeople].filter((member) => !beforePeople.has(member)),
      remove_user_ids: removedPeople,
    });
    changed();
    return team;
  },
  remove: async (id: string) => {
    await send(`/api/world/teams/${id}`, "DELETE");
    changed();
  },
  createQuest: async (teamId: string, title: string, description: string) => {
    const task = await send<{ id: string }>("/api/tasks", "POST", { title, description, team_id: teamId, kind: "doc" });
    changed();
    return task;
  },
};

export function useTeams(scope: string | null) {
  const [snapshot, setSnapshot] = useState<{ scope: string | null; teams: Team[] }>({ scope: null, teams: [] });
  const loader = useRef<TrailingLoader | null>(null);
  const load = useCallback(() => {
    loader.current?.request();
  }, []);
  useEffect(() => {
    setSnapshot({ scope, teams: [] });
    if (!scope) return;
    let timer: number | null = null;
    let permissionsRevision = 0;
    const current = createTrailingLoader(
      () => {
        const revision = permissionsRevision;
        return teamsApi.list().then((teams) => ({ revision, teams }));
      },
      (next) => {
        if (next.revision === permissionsRevision) setSnapshot({ scope, teams: next.teams });
      },
      () => {},
    );
    loader.current = current;
    const schedule = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        current.request();
      }, 50);
    };
    const onEvent = (event: Event) => {
      const type = (event as CustomEvent<{ type?: string }>).detail?.type ?? "";
      if (type.startsWith("team.")) {
        permissionsRevision += 1;
        schedule();
      } else if (type === "task.finished" || type === "task.assigned" || type === "task.merged" || type === "task.cancelled") {
        schedule();
      }
    };
    const permissionsChanged = () => {
      permissionsRevision += 1;
      schedule();
    };
    current.request();
    window.addEventListener("world-event", onEvent);
    window.addEventListener(TEAMS_CHANGED, permissionsChanged);
    window.addEventListener("world-reconnected", permissionsChanged);
    return () => {
      current.stop();
      if (loader.current === current) loader.current = null;
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("world-event", onEvent);
      window.removeEventListener(TEAMS_CHANGED, permissionsChanged);
      window.removeEventListener("world-reconnected", permissionsChanged);
    };
  }, [scope]);
  return { teams: snapshot.scope === scope ? snapshot.teams : NO_TEAMS, reload: load };
}
