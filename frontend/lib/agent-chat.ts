import type { AgentMessage } from "./world";

const MESSAGE_CACHE_AGENTS = 8;
const MESSAGE_CACHE_BYTES = 6 * 1024 * 1024;
const MESSAGE_CACHE_MESSAGES = 150;

export interface AgentMessageCacheOptions {
  maxAgents?: number;
  maxBytes?: number;
  maxMessages?: number;
}

export interface AgentMessageCache {
  get: (agentId: string) => AgentMessage[] | undefined;
  set: (agentId: string, messages: AgentMessage[]) => void;
}

export interface RetainedCache<T> {
  delete: (key: string) => void;
  get: (key: string) => T | undefined;
  set: (key: string, value: T) => void;
}

function retainedBytes(value: unknown, seen: WeakSet<object>): number {
  if (typeof value === "string") return value.length * 2;
  if (typeof value === "number") return 8;
  if (typeof value === "boolean") return 4;
  if (value === null || value === undefined) return 4;
  if (typeof value !== "object") return 0;
  if (seen.has(value)) return 0;
  seen.add(value);
  if (Array.isArray(value)) return 24 + value.reduce((bytes, item) => bytes + 8 + retainedBytes(item, seen), 0);
  return Object.entries(value).reduce(
    (bytes, [key, item]) => bytes + 16 + key.length * 2 + retainedBytes(item, seen),
    32,
  );
}

export function createRetainedCache<T>(maxEntries: number, maxBytes: number): RetainedCache<T> {
  const entries = new Map<string, { bytes: number; value: T }>();
  let retained = 0;
  const drop = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    retained -= entry.bytes;
    entries.delete(key);
  };
  return {
    delete: drop,
    get: (key) => {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set: (key, value) => {
      drop(key);
      const bytes = retainedBytes(value, new WeakSet());
      if (bytes > maxBytes) return;
      entries.set(key, { bytes, value });
      retained += bytes;
      while (entries.size > maxEntries || retained > maxBytes) drop(entries.keys().next().value as string);
    },
  };
}

export function createAgentMessageCache(options: AgentMessageCacheOptions = {}): AgentMessageCache {
  const maxAgents = options.maxAgents ?? MESSAGE_CACHE_AGENTS;
  const maxBytes = options.maxBytes ?? MESSAGE_CACHE_BYTES;
  const maxMessages = options.maxMessages ?? MESSAGE_CACHE_MESSAGES;
  const cache = createRetainedCache<AgentMessage[]>(maxAgents, maxBytes);
  return {
    get: cache.get,
    set: (agentId, messages) => cache.set(agentId, messages.slice(-maxMessages)),
  };
}

export interface AgentProgressStep {
  id: number;
  text: string;
  startedAt: number;
  finishedAt: number | null;
}

export interface AgentProgressStore {
  clear: (agentId: string) => void;
  get: (agentId: string) => string | null;
  getSteps: (agentId: string) => readonly AgentProgressStep[];
  set: (agentId: string, text: string, now?: number) => void;
  subscribe: (agentId: string, listener: () => void) => () => void;
}

const MAX_PROGRESS_STEPS = 24;
const EMPTY_PROGRESS_STEPS: readonly AgentProgressStep[] = [];

export function createAgentProgressStore(): AgentProgressStore {
  const values = new Map<string, string>();
  const trails = new Map<string, AgentProgressStep[]>();
  const listeners = new Map<string, Set<() => void>>();
  let nextStepId = 1;
  const notify = (agentId: string) => listeners.get(agentId)?.forEach((listener) => listener());
  return {
    clear: (agentId) => {
      const hadValue = values.delete(agentId);
      const hadTrail = trails.delete(agentId);
      if (!hadValue && !hadTrail) return;
      notify(agentId);
    },
    get: (agentId) => values.get(agentId) ?? null,
    getSteps: (agentId) => trails.get(agentId) ?? EMPTY_PROGRESS_STEPS,
    set: (agentId, text, now = Date.now()) => {
      const clean = text.trim();
      if (!clean) return;
      if (values.get(agentId) === clean) return;
      values.set(agentId, clean);
      const prev = trails.get(agentId) ?? [];
      const updated = prev.map((step, idx) =>
        idx === prev.length - 1 && step.finishedAt === null ? { ...step, finishedAt: now } : step,
      );
      updated.push({ id: nextStepId++, text: clean, startedAt: now, finishedAt: null });
      trails.set(agentId, updated.length > MAX_PROGRESS_STEPS ? updated.slice(-MAX_PROGRESS_STEPS) : updated);
      notify(agentId);
    },
    subscribe: (agentId, listener) => {
      const group = listeners.get(agentId) ?? new Set<() => void>();
      group.add(listener);
      listeners.set(agentId, group);
      return () => {
        group.delete(listener);
        if (!group.size) listeners.delete(agentId);
      };
    },
  };
}

export function latestMessageCreatedAt(messages: AgentMessage[]): string | undefined {
  let latest: string | undefined;
  for (const message of messages) if (!latest || message.created_at > latest) latest = message.created_at;
  return latest;
}

export function mergeMessageDelta(current: AgentMessage[], fresh: AgentMessage[]): AgentMessage[] {
  if (!fresh.length) return current;
  const known = new Map(current.map((message) => [message.id, message]));
  const merged = new Map(known);
  for (const message of fresh) {
    const old = known.get(message.id);
    merged.set(message.id, old && JSON.stringify(old) === JSON.stringify(message) ? old : message);
  }
  const next = [...merged.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return next.length === current.length && next.every((message, index) => message === current[index]) ? current : next;
}
