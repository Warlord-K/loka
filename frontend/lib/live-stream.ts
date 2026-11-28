"use client";

import { useSyncExternalStore } from "react";
import type { AgentMessage, WorldEvent } from "./world";

export type LiveKind = "thinking" | "submessage" | "text";
export type LiveChatSurface = "main" | "aside" | "quick" | "thread";

export interface LiveBlock {
  id: number;
  kind: LiveKind;
  text: string;
  done: boolean;
  startedAtMs: number;
  durationMs: number | null;
  lastSeq: number;
}

export interface LiveRunState {
  runId: string;
  agentId: string;
  sessionId: string | null;
  taskId: string | null;
  runKind: string;
  chat: boolean;
  chatSurface: LiveChatSurface | null;
  quickSessionId: string | null;
  replyTo: string | null;
  blocks: LiveBlock[];
  startedAt: string;
  updatedAt: number;
  completedAt: number | null;
}

export interface LiveChatDraft {
  runId: string;
  text: string;
  thinking: LiveBlock | null;
  streaming: boolean;
  startedAt: string;
}

export interface LiveChatDraftOptions {
  surface: "main" | "aside" | "quick";
  quickSessionId?: string | null;
  persistedRunIds: ReadonlySet<string>;
}
const MAX_LIVE_RUNS = 64;
const MAX_STREAMED_IDS = 128;
const COMPLETED_TTL_MS = 4000;
const CONTROL_OPEN = /<!--\s*(?:actions|report|verdict|clarify)\b[\s\S]*?(?:-->|$)/gi;

const runs = new Map<string, LiveRunState>();
const streamedRunIds = new Set<string>();
const completedTimers = new Map<string, () => void>();
const listeners = new Set<() => void>();
let version = 0;
function emit() {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeLive(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLiveVersion(): number {
  return version;
}

export function stripControlBlocks(text: string): string {
  if (!text) return "";
  const cleaned = text.replace(CONTROL_OPEN, "");
  const trailing = cleaned.search(/<!(?:--?)?$/);
  return (trailing >= 0 ? cleaned.slice(0, trailing) : cleaned).trimEnd();
}

function asLiveKind(value: unknown): LiveKind | null {
  return value === "thinking" || value === "submessage" || value === "text" ? value : null;
}

function asChatSurface(value: unknown): LiveChatSurface | null {
  return value === "main" || value === "aside" || value === "quick" || value === "thread" ? value : null;
}

function inferChatSurface(runKind: string, chat: boolean, quickSessionId: string | null, replyTo: string | null): LiveChatSurface | null {
  if (!chat) return null;
  if (quickSessionId || runKind === "quick") return "quick";
  if (replyTo) return "thread";
  if (runKind === "aside") return "aside";
  if (runKind === "turn") return "main";
  return null;
}

function clearCompletedTimer(runId: string) {
  const cancel = completedTimers.get(runId);
  if (cancel) {
    cancel();
    completedTimers.delete(runId);
  }
}

export function applyLiveEvent(ev: WorldEvent): void {
  if (ev.type !== "run.live" || !ev.run_id || !ev.agent_id) return;
  const p = ev.payload ?? {};
  const kind = asLiveKind(p.kind);
  const blockId = typeof p.block_id === "number" ? p.block_id : null;
  const seq = typeof p.seq === "number" ? p.seq : null;
  if (!kind || blockId === null || seq === null) return;

  const delta = typeof p.delta === "string" ? p.delta : "";
  const done = p.done === true;
  const startedAtMs = typeof p.started_at_ms === "number" ? p.started_at_ms : 0;
  const durationMs = typeof p.duration_ms === "number" ? p.duration_ms : null;
  const runKind = typeof p.run_kind === "string" ? p.run_kind : "turn";
  const chat = p.chat === true;
  const quickSessionId = typeof p.quick_session_id === "string" ? p.quick_session_id : null;
  const replyTo = typeof p.reply_to === "string" ? p.reply_to : null;
  const explicitSurface = asChatSurface(p.chat_surface);

  const existing = runs.get(ev.run_id);
  const prevBlocks = existing?.blocks ?? [];
  const idx = prevBlocks.findIndex((b) => b.id === blockId);

  let nextBlocks: LiveBlock[];
  if (idx >= 0) {
    const prev = prevBlocks[idx];
    if (seq <= prev.lastSeq) return;
    const updated: LiveBlock = {
      ...prev,
      kind,
      text: delta ? prev.text + delta : prev.text,
      done: prev.done || done,
      durationMs: durationMs ?? prev.durationMs,
      lastSeq: seq,
    };
    nextBlocks = prevBlocks.slice();
    nextBlocks[idx] = updated;
  } else {
    if (!delta && !done) return;
    const created: LiveBlock = {
      id: blockId,
      kind,
      text: delta,
      done,
      startedAtMs,
      durationMs,
      lastSeq: seq,
    };
    nextBlocks = [...prevBlocks, created].sort((a, b) => a.id - b.id);
  }

  const nextQuick = quickSessionId ?? existing?.quickSessionId ?? null;
  const nextReply = replyTo ?? existing?.replyTo ?? null;
  const nextChat = chat || existing?.chat === true;
  const nextSurface = explicitSurface ?? existing?.chatSurface ?? inferChatSurface(runKind, nextChat, nextQuick, nextReply);

  const nextState: LiveRunState = {
    runId: ev.run_id,
    agentId: ev.agent_id,
    sessionId: ev.session_id ?? existing?.sessionId ?? null,
    taskId: ev.task_id ?? existing?.taskId ?? null,
    runKind,
    chat: nextChat,
    chatSurface: nextSurface,
    quickSessionId: nextQuick,
    replyTo: nextReply,
    blocks: nextBlocks,
    startedAt: existing?.startedAt ?? (ev.created_at || new Date().toISOString()),
    updatedAt: Date.now(),
    completedAt: existing?.completedAt ?? null,
  };

  runs.delete(ev.run_id);
  runs.set(ev.run_id, nextState);
  if (runs.size > MAX_LIVE_RUNS) {
    const oldest = runs.keys().next().value;
    if (oldest) {
      clearCompletedTimer(oldest);
      runs.delete(oldest);
    }
  }

  if (nextState.chat && nextBlocks.some((b) => b.kind === "text" && stripControlBlocks(b.text).trim().length > 0)) {
    streamedRunIds.add(ev.run_id);
    if (streamedRunIds.size > MAX_STREAMED_IDS) {
      const oldest = streamedRunIds.values().next().value;
      if (oldest) streamedRunIds.delete(oldest);
    }
  }
  emit();
}

export function markRunCompleted(runId: string | null | undefined, now = Date.now()): void {
  if (!runId) return;
  const existing = runs.get(runId);
  if (!existing) return;
  if (existing.completedAt !== null) return;
  const nextBlocks = existing.blocks.map((b) => (b.done ? b : { ...b, done: true }));
  runs.set(runId, { ...existing, blocks: nextBlocks, completedAt: now });
  clearCompletedTimer(runId);
  const timer = setTimeout(() => {
    completedTimers.delete(runId);
    if (runs.delete(runId)) emit();
  }, COMPLETED_TTL_MS);
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
  completedTimers.set(runId, () => clearTimeout(timer));
  emit();
}

export function settleCompletedRuns(
  agentId: string | null | undefined,
  options?: { quickSessionId?: string | null; surface?: LiveChatSurface },
): void {
  if (!agentId) return;
  let changed = false;
  for (const [runId, state] of runs.entries()) {
    if (state.agentId !== agentId || state.completedAt === null) continue;
    if (options?.surface && state.chatSurface !== options.surface) continue;
    if (options?.quickSessionId && state.quickSessionId !== options.quickSessionId) continue;
    clearCompletedTimer(runId);
    runs.delete(runId);
    changed = true;
  }
  if (changed) emit();
}

export function clearLiveRun(runId: string | null | undefined): void {
  if (!runId) return;
  clearCompletedTimer(runId);
  if (runs.delete(runId)) emit();
}

export function resetLiveStore(): void {
  for (const cancel of completedTimers.values()) cancel();
  completedTimers.clear();
  runs.clear();
  streamedRunIds.clear();
  emit();
}

export function wasRunStreamed(runId: string | null | undefined): boolean {
  return !!runId && streamedRunIds.has(runId);
}

export function getLiveRun(runId: string | null | undefined): LiveRunState | null {
  if (!runId) return null;
  return runs.get(runId) ?? null;
}

export function getLiveChatDraft(
  agentId: string,
  options: LiveChatDraftOptions,
): LiveChatDraft | null {
  if (!agentId) return null;
  if (options.surface === "quick" && !options.quickSessionId) return null;
  const now = Date.now();
  let picked: LiveRunState | null = null;
  for (const state of runs.values()) {
    if (state.agentId !== agentId || !state.chat) continue;
    if (state.completedAt !== null && now - state.completedAt > COMPLETED_TTL_MS) continue;
    if (options.persistedRunIds.has(state.runId)) continue;
    if (state.chatSurface !== options.surface) continue;
    if (options.surface === "quick") {
      if (state.quickSessionId !== options.quickSessionId) continue;
    } else if (options.surface === "main") {
      if (state.quickSessionId || state.replyTo) continue;
    }
    if (!picked || state.updatedAt >= picked.updatedAt) picked = state;
  }
  if (!picked) return null;
  const textParts = picked.blocks
    .filter((b) => b.kind === "text")
    .map((b) => stripControlBlocks(b.text))
    .filter((s) => s.trim().length > 0);
  const text = textParts.join("\n\n").trim();
  const thinkingBlocks = picked.blocks.filter((b) => b.kind === "thinking" && b.text.trim().length > 0);
  const thinking = thinkingBlocks.length ? thinkingBlocks[thinkingBlocks.length - 1] : null;
  if (!text && !thinking) return null;
  const streaming = picked.blocks.some((b) => !b.done);
  return { runId: picked.runId, text, thinking, streaming, startedAt: picked.startedAt };
}

export function stableMessageKey(
  message: Pick<AgentMessage, "id" | "author_kind" | "run_id">,
  seenRuns: Set<string>,
): string {
  if (message.author_kind === "agent" && message.run_id && !seenRuns.has(message.run_id)) {
    seenRuns.add(message.run_id);
    return `run:${message.run_id}`;
  }
  return message.id;
}

export function formatThoughtDuration(block: Pick<LiveBlock, "durationMs">): string {
  if (block.durationMs === null || block.durationMs < 1000) return "Thought for a moment";
  const seconds = Math.max(1, Math.round(block.durationMs / 1000));
  return `Thought for ${seconds}s`;
}

export function useLiveRun(runId: string | null | undefined): LiveRunState | null {
  useSyncExternalStore(subscribeLive, getLiveVersion, () => 0);
  return getLiveRun(runId);
}

export function useLiveChatDraft(
  agentId: string,
  options: LiveChatDraftOptions,
): LiveChatDraft | null {
  useSyncExternalStore(subscribeLive, getLiveVersion, () => 0);
  return getLiveChatDraft(agentId, options);
}
