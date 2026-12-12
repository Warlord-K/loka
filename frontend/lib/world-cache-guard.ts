export type AgentAccessScope = "none" | "read" | "use" | "manage";

export type MessageWindowMode = "latest" | { around: string };

export interface ScopedReadTicket {
  readonly scopeTag: string;
  readonly generation: number;
  readonly resourceKey: string;
  readonly startSeq: number;
  invalidated: boolean;
}

export interface AgentStatusPatch {
  seq: number;
  status: string;
  status_detail: string | null;
}

export interface AgentJobPatch {
  seq: number;
  activity?: string | null;
  status?: string;
  waiting?: string | null;
}

export interface AgentPatchableJob {
  run_id: string;
  activity?: string | null;
  status: string;
  waiting?: string | null;
}

export interface AgentPatchable {
  id: string;
  status: string;
  status_detail: string | null;
  jobs?: AgentPatchableJob[] | null;
}

export interface SseWatermarkStore {
  scopeTag: () => string;
  generation: () => number;
  currentSeq: () => number;
  resetScope: (scope: string | null, generation: number) => string;
  beginRead: (resourceKey: string) => ScopedReadTicket;
  recordEvent: (seq: number, resourceKeys?: readonly string[]) => void;
  recordAgentStatusPatch: (seq: number, agentId: string, status: string, statusDetail: string | null) => void;
  recordAgentJobPatch: (
    seq: number,
    agentId: string,
    runId: string,
    patch: { activity?: string | null; status?: string; waiting?: string | null },
  ) => void;
  invalidateResource: (resourceKey: string) => void;
  invalidateAll: () => void;
  canCommit: (ticket: ScopedReadTicket) => boolean;
  hasNewerEvent: (ticket: ScopedReadTicket) => boolean;
  reconcileAgents: <T extends AgentPatchable>(
    ticket: ScopedReadTicket,
    fresh: T[],
  ) => { commit: boolean; data: T[]; unmatchedJobPatch: boolean };
}

export function worldScopeTag(scope: string | null, generation: number): string {
  return `${scope ?? "anon"}#g${generation}`;
}

export function accessScopeTag(access: { read: boolean; use: boolean; manage: boolean }): AgentAccessScope {
  if (access.manage) return "manage";
  if (access.use) return "use";
  if (access.read) return "read";
  return "none";
}

export function createSseWatermarkStore(initialScope: string | null = null, initialGeneration = 0): SseWatermarkStore {
  let scope = initialScope;
  let gen = initialGeneration;
  let seq = 0;
  const watermarks = new Map<string, number>();
  const statusPatches = new Map<string, AgentStatusPatch>();
  const jobPatches = new Map<string, AgentJobPatch>();
  const inFlight = new Set<ScopedReadTicket>();

  const tag = () => worldScopeTag(scope, gen);

  const invalidateAll = () => {
    for (const ticket of inFlight) ticket.invalidated = true;
    inFlight.clear();
  };

  const resetScope = (nextScope: string | null, nextGeneration: number): string => {
    invalidateAll();
    scope = nextScope;
    gen = nextGeneration;
    seq = 0;
    watermarks.clear();
    statusPatches.clear();
    jobPatches.clear();
    return tag();
  };

  const beginRead = (resourceKey: string): ScopedReadTicket => {
    const ticket: ScopedReadTicket = {
      scopeTag: tag(),
      generation: gen,
      resourceKey,
      startSeq: seq,
      invalidated: false,
    };
    inFlight.add(ticket);
    return ticket;
  };

  const recordEvent = (eventSeq: number, resourceKeys: readonly string[] = []) => {
    if (eventSeq <= 0) return;
    if (eventSeq > seq) seq = eventSeq;
    for (const key of resourceKeys) {
      const prev = watermarks.get(key) ?? 0;
      if (eventSeq > prev) watermarks.set(key, eventSeq);
    }
  };

  const recordAgentStatusPatch = (eventSeq: number, agentId: string, status: string, statusDetail: string | null) => {
    if (eventSeq <= 0) return;
    recordEvent(eventSeq, ["agents"]);
    const prev = statusPatches.get(agentId);
    if (!prev || eventSeq >= prev.seq) {
      statusPatches.set(agentId, { seq: eventSeq, status, status_detail: statusDetail });
    }
  };

  const recordAgentJobPatch = (
    eventSeq: number,
    agentId: string,
    runId: string,
    patch: { activity?: string | null; status?: string; waiting?: string | null },
  ) => {
    if (eventSeq <= 0) return;
    recordEvent(eventSeq, ["agents"]);
    const key = `${agentId}:${runId}`;
    const prev = jobPatches.get(key);
    if (!prev || eventSeq >= prev.seq) {
      jobPatches.set(key, { ...(prev ?? {}), ...patch, seq: eventSeq });
    }
  };

  const invalidateResource = (resourceKey: string) => {
    for (const ticket of inFlight) {
      if (ticket.resourceKey === resourceKey) ticket.invalidated = true;
    }
  };

  const canCommit = (ticket: ScopedReadTicket): boolean => {
    inFlight.delete(ticket);
    return !ticket.invalidated && ticket.generation === gen && ticket.scopeTag === tag();
  };

  const hasNewerEvent = (ticket: ScopedReadTicket): boolean => {
    const latest = watermarks.get(ticket.resourceKey) ?? 0;
    return latest > ticket.startSeq;
  };

  const reconcileAgents = <T extends AgentPatchable>(
    ticket: ScopedReadTicket,
    fresh: T[],
  ): { commit: boolean; data: T[]; unmatchedJobPatch: boolean } => {
    if (!canCommit(ticket)) {
      return { commit: false, data: fresh, unmatchedJobPatch: false };
    }
    const newerStatus = new Map<string, AgentStatusPatch>();
    for (const [agentId, patch] of statusPatches.entries()) {
      if (patch.seq > ticket.startSeq) newerStatus.set(agentId, patch);
    }
    const newerJobs = new Map<string, AgentJobPatch>();
    for (const [key, patch] of jobPatches.entries()) {
      if (patch.seq > ticket.startSeq) newerJobs.set(key, patch);
    }
    if (!newerStatus.size && !newerJobs.size) {
      return { commit: true, data: fresh, unmatchedJobPatch: false };
    }
    const matchedJobKeys = new Set<string>();
    const data = fresh.map((agent) => {
      const status = newerStatus.get(agent.id);
      let jobsChanged = false;
      const jobs = agent.jobs?.map((job) => {
        const key = `${agent.id}:${job.run_id}`;
        const patch = newerJobs.get(key);
        if (!patch) return job;
        matchedJobKeys.add(key);
        jobsChanged = true;
        return {
          ...job,
          ...(patch.activity !== undefined ? { activity: patch.activity } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.waiting !== undefined ? { waiting: patch.waiting } : {}),
        };
      });
      if (!status && !jobsChanged) return agent;
      return {
        ...agent,
        ...(status ? { status: status.status, status_detail: status.status_detail } : {}),
        ...(jobsChanged ? { jobs } : {}),
      };
    });
    let unmatchedJobPatch = false;
    for (const key of newerJobs.keys()) {
      if (!matchedJobKeys.has(key)) {
        unmatchedJobPatch = true;
        break;
      }
    }
    return { commit: true, data, unmatchedJobPatch };
  };

  return {
    scopeTag: tag,
    generation: () => gen,
    currentSeq: () => seq,
    resetScope,
    beginRead,
    recordEvent,
    recordAgentStatusPatch,
    recordAgentJobPatch,
    invalidateResource,
    invalidateAll,
    canCommit,
    hasNewerEvent,
    reconcileAgents,
  };
}

function staleScopeAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Stale scoped read", "AbortError");
  }
  const error = new Error("Stale scoped read");
  error.name = "AbortError";
  return error;
}

export async function guardedResourceRead<T>(
  guard: SseWatermarkStore,
  resourceKey: string,
  read: (signal?: AbortSignal) => Promise<T>,
  options?: {
    signal?: AbortSignal;
    fallback?: () => T | undefined;
    onStillStale?: () => void;
  },
): Promise<T> {
  const ticket = guard.beginRead(resourceKey);
  const data = await read(options?.signal);
  const committable = guard.canCommit(ticket);
  const superseded = guard.hasNewerEvent(ticket);
  if (committable && !superseded) return data;
  if (ticket.scopeTag !== guard.scopeTag() || options?.signal?.aborted) {
    throw staleScopeAbortError();
  }

  const retryTicket = guard.beginRead(resourceKey);
  const retryData = await read(options?.signal);
  const retryCommit = guard.canCommit(retryTicket);
  const retrySuperseded = guard.hasNewerEvent(retryTicket);
  if (retryTicket.scopeTag !== guard.scopeTag() || options?.signal?.aborted) {
    throw staleScopeAbortError();
  }
  if (retryCommit && !retrySuperseded) return retryData;

  const cached = options?.fallback?.();
  if (cached !== undefined) {
    options?.onStillStale?.();
    return cached;
  }
  return retryData;
}
export interface TombstoneEntry {
  opId: string;
  expiresAt: number;
  acknowledged: boolean;
}

export interface ScopeClearEntry {
  opId: string;
  agentId?: string;
  tag?: string | null;
  all?: boolean;
  clearedAt: number;
  expiresAt: number;
  acknowledged: boolean;
}

export interface AnchorLike {
  id: string;
  agent_id?: string;
  input_tag?: string | null;
  created_at?: string;
}

export interface TombstoneStore {
  add: (ids: readonly string[], opId: string, now?: number, ttlMs?: number) => void;
  addScopeClear: (
    detail: { all?: boolean; agentId?: string; tag?: string | null },
    opId: string,
    now?: number,
    ttlMs?: number,
  ) => void;
  acknowledge: (opId: string, now?: number, graceMs?: number) => void;
  rollback: (opId: string) => void;
  removeIds: (ids: readonly string[]) => void;
  isDismissed: (item: AnchorLike, now?: number) => boolean;
  filterAnchors: <T extends AnchorLike>(items: readonly T[], now?: number) => T[];
  clear: () => void;
  size: () => number;
}

const DEFAULT_TOMBSTONE_TTL_MS = 20_000;
const DEFAULT_ACK_GRACE_MS = 4_000;

export function createTombstoneStore(): TombstoneStore {
  const byId = new Map<string, TombstoneEntry>();
  const scopeClears = new Map<string, ScopeClearEntry>();

  const prune = (now: number) => {
    for (const [id, entry] of byId.entries()) {
      if (entry.expiresAt <= now) byId.delete(id);
    }
    for (const [opId, entry] of scopeClears.entries()) {
      if (entry.expiresAt <= now) scopeClears.delete(opId);
    }
  };

  const add = (ids: readonly string[], opId: string, now = Date.now(), ttlMs = DEFAULT_TOMBSTONE_TTL_MS) => {
    prune(now);
    const expiresAt = now + ttlMs;
    for (const id of ids) {
      byId.set(id, { opId, expiresAt, acknowledged: false });
    }
  };

  const addScopeClear = (
    detail: { all?: boolean; agentId?: string; tag?: string | null },
    opId: string,
    now = Date.now(),
    ttlMs = DEFAULT_TOMBSTONE_TTL_MS,
  ) => {
    prune(now);
    scopeClears.set(opId, {
      opId,
      all: detail.all,
      agentId: detail.agentId,
      tag: detail.tag ? detail.tag.trim().toLowerCase() : null,
      clearedAt: now,
      expiresAt: now + ttlMs,
      acknowledged: false,
    });
  };

  const acknowledge = (opId: string, now = Date.now(), graceMs = DEFAULT_ACK_GRACE_MS) => {
    const graceUntil = now + graceMs;
    for (const [id, entry] of byId.entries()) {
      if (entry.opId === opId) {
        byId.set(id, { ...entry, acknowledged: true, expiresAt: Math.min(entry.expiresAt, graceUntil) });
      }
    }
    const clear = scopeClears.get(opId);
    if (clear) {
      scopeClears.set(opId, { ...clear, acknowledged: true, expiresAt: Math.min(clear.expiresAt, graceUntil) });
    }
  };

  const rollback = (opId: string) => {
    for (const [id, entry] of byId.entries()) {
      if (entry.opId === opId) byId.delete(id);
    }
    scopeClears.delete(opId);
  };

  const removeIds = (ids: readonly string[]) => {
    for (const id of ids) byId.delete(id);
  };

  const isDismissed = (item: AnchorLike, now = Date.now()): boolean => {
    prune(now);
    const direct = byId.get(item.id);
    if (direct && direct.expiresAt > now) return true;
    const itemMs = item.created_at ? Date.parse(item.created_at) : NaN;
    for (const clear of scopeClears.values()) {
      if (clear.expiresAt <= now) continue;
      if (Number.isFinite(itemMs) && itemMs > clear.clearedAt + 1000) continue;
      if (clear.all) return true;
      if (clear.agentId && item.agent_id === clear.agentId) {
        if (!clear.tag) return true;
        if ((item.input_tag ?? "").trim().toLowerCase() === clear.tag) return true;
      }
    }
    return false;
  };

  const filterAnchors = <T extends AnchorLike>(items: readonly T[], now = Date.now()): T[] => {
    prune(now);
    if (!byId.size && !scopeClears.size) return items as T[];
    let changed = false;
    const out: T[] = [];
    for (const item of items) {
      if (isDismissed(item, now)) {
        changed = true;
      } else {
        out.push(item);
      }
    }
    return changed ? out : (items as T[]);
  };

  const clear = () => {
    byId.clear();
    scopeClears.clear();
  };

  const size = () => byId.size + scopeClears.size;

  return { add, addScopeClear, acknowledge, rollback, removeIds, isDismissed, filterAnchors, clear, size };
}

export interface OptimisticSend<Id extends string | number = string> {
  clientId: string;
  targetKey: string;
  body: string;
  createdAt: string;
  status: "sending" | "failed";
  confirmedId?: Id | null;
  confirmedAt?: number;
  knownIds?: ReadonlySet<Id>;
  note?: string;
  reason?: string;
}

export interface ConfirmedSendMessage<Id extends string | number = string> {
  id: Id;
  body: string;
  created_at: string;
  author_kind?: string;
  author_user_id?: string | null;
}

export interface MatchRetryOptions {
  meId?: string | null;
  normalizeBody?: (body: string) => string;
}

export interface ReconcileOptimisticOptions extends MatchRetryOptions {
  refreshStartedAt?: number;
  nowMs?: number;
  maxAgeMs?: number;
}

const DEFAULT_OPTIMISTIC_MAX_AGE_MS = 15_000;

let mutationCounter = 0;

export function nextClientMutationId(prefix = "cm"): string {
  mutationCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${mutationCounter.toString(36)}`;
}

export function matchRetryConfirmedMessage<Id extends string | number, M extends ConfirmedSendMessage<Id>>(
  item: OptimisticSend<Id>,
  confirmed: readonly M[],
  claimedIds: ReadonlySet<Id>,
  options?: MatchRetryOptions,
): M | null {
  if (item.confirmedId !== undefined && item.confirmedId !== null) {
    return confirmed.find((m) => m.id === item.confirmedId) ?? null;
  }
  const normalize = options?.normalizeBody ?? ((value: string) => value.trim());
  const wanted = normalize(item.body);
  const since = Date.parse(item.createdAt) - 10_000;
  const meId = options?.meId;
  return (
    confirmed.find((m) => {
      if (claimedIds.has(m.id)) return false;
      if (item.knownIds?.has(m.id)) return false;
      if (m.author_kind && m.author_kind !== "user") return false;
      if (meId && m.author_user_id && m.author_user_id !== meId) return false;
      if (normalize(m.body) !== wanted) return false;
      const at = Date.parse(m.created_at);
      return !Number.isFinite(since) || !Number.isFinite(at) || at >= since;
    }) ?? null
  );
}

export function reconcileOptimisticSends<Id extends string | number, S extends OptimisticSend<Id>, M extends ConfirmedSendMessage<Id>>(
  pending: readonly S[],
  confirmed: readonly M[],
  options?: ReconcileOptimisticOptions,
): S[] {
  if (!pending.length) return pending as S[];
  const confirmedById = new Set<Id>(confirmed.map((m) => m.id));
  const claimedIds = new Set<Id>();
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_OPTIMISTIC_MAX_AGE_MS;
  const refreshStartedAt = options?.refreshStartedAt;
  let changed = false;
  const remaining: S[] = [];
  for (const item of pending) {
    if (item.confirmedId !== undefined && item.confirmedId !== null && confirmedById.has(item.confirmedId)) {
      claimedIds.add(item.confirmedId);
      changed = true;
      continue;
    }
    if (item.confirmedAt !== undefined && (item.confirmedId === null || (refreshStartedAt !== undefined && item.confirmedAt <= refreshStartedAt))) {
      changed = true;
      continue;
    }
    const matched = matchRetryConfirmedMessage(item, confirmed, claimedIds, options);
    if (matched) {
      claimedIds.add(matched.id);
      changed = true;
      continue;
    }
    const createdMs = Date.parse(item.createdAt);
    if (item.status === "sending" && Number.isFinite(createdMs) && nowMs - createdMs >= maxAgeMs) {
      changed = true;
      continue;
    }
    remaining.push(item);
  }
  return changed ? remaining : (pending as S[]);
}

export function markOptimisticSendConfirmed<Id extends string | number, S extends OptimisticSend<Id>>(
  pending: readonly S[],
  clientId: string,
  confirmedId: Id | null,
  confirmedAt = Date.now(),
): S[] {
  let changed = false;
  const next = pending.map((item) => {
    if (item.clientId !== clientId) return item;
    changed = true;
    return { ...item, confirmedId, confirmedAt };
  });
  return changed ? next : (pending as S[]);
}

export function failOptimisticSend<Id extends string | number, S extends OptimisticSend<Id>>(
  pending: readonly S[],
  clientId: string,
  reason: string,
): S[] {
  let changed = false;
  const next = pending.map((item) => {
    if (item.clientId !== clientId) return item;
    changed = true;
    return { ...item, status: "failed" as const, note: undefined, reason };
  });
  return changed ? next : (pending as S[]);
}

export function removeOptimisticSend<Id extends string | number, S extends OptimisticSend<Id>>(
  pending: readonly S[],
  clientId: string,
): S[] {
  const next = pending.filter((item) => item.clientId !== clientId);
  return next.length === pending.length ? (pending as S[]) : next;
}
export function appendUniqueDelta<T, K>(
  current: readonly T[] | undefined,
  delta: readonly T[],
  keyOf: (item: T) => K,
): T[] {
  if (current === undefined) return [...delta];
  if (delta.length === 0) return current as T[];
  const seen = new Set<K>(current.map(keyOf));
  let added: T[] | null = null;
  for (const item of delta) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!added) added = [...current];
    added.push(item);
  }
  return added ?? (current as T[]);
}
