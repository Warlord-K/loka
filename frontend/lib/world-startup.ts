import type { WorldAgent, WorldItem } from "./world";

export type WorldStartupIdentity = {
  id: string;
  email_unverified?: boolean;
  org?: { id: string } | null;
};

export type WorldStartupSnapshot = {
  scope: string;
  agents: Promise<WorldAgent[] | null>;
  items: Promise<WorldItem[] | null>;
};

export type WorldScopeIdentity = { scope: string | null; generation: number };

export type WorldAgentLivePatches = {
  status: Map<string, Pick<WorldAgent, "status" | "status_detail">>;
  jobs: Map<string, Partial<Pick<NonNullable<WorldAgent["jobs"]>[number], "activity" | "status" | "waiting">>>;
};

export function worldStartupScope(me: WorldStartupIdentity | null): string | null {
  return me ? `${me.id}:${me.org?.id ?? ""}` : null;
}

export function nextWorldScopeIdentity(current: WorldScopeIdentity, scope: string | null): WorldScopeIdentity {
  return current.scope === scope ? current : { scope, generation: current.generation + 1 };
}

function read<T>(path: string): Promise<T | null> {
  return fetch(path, { cache: "no-store" })
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json() as Promise<T>;
    })
    .catch(() => null);
}

export function startWorldSnapshot(me: WorldStartupIdentity | null): WorldStartupSnapshot | null {
  if (!me?.org || me.email_unverified) return null;
  return {
    scope: worldStartupScope(me) as string,
    agents: read<WorldAgent[]>("/api/world/agents"),
    items: read<WorldItem[]>("/api/world/items"),
  };
}

export function mergeLiveAgentSnapshot(fresh: WorldAgent[], patches: WorldAgentLivePatches): WorldAgent[] {
  if (!patches.status.size && !patches.jobs.size) return fresh;
  return fresh.map((agent) => {
    const status = patches.status.get(agent.id);
    let jobsChanged = false;
    const jobs = agent.jobs?.map((job) => {
      const patch = patches.jobs.get(`${agent.id}:${job.run_id}`);
      if (!patch) return job;
      jobsChanged = true;
      return { ...job, ...patch };
    });
    if (!status && !jobsChanged) return agent;
    return {
      ...agent,
      ...(status ?? {}),
      ...(jobsChanged ? { jobs } : {}),
    };
  });
}
