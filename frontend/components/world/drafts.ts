"use client";

import { useCallback, useEffect, useId, useState } from "react";

const PREFIX = "world.draft.";
export const DRAFT_EVENT = "world:drafts";
const SYNC_EVENT = "world:draft-sync";
export const DRAFT_WRITE_DEBOUNCE_MS = 250;

const memory = new Map<string, string>();
const pendingWrites = new Map<string, string>();
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
let lifecycleBound = false;

function persistNow(key: string, value: string) {
  try {
    if (value.trim()) window.localStorage.setItem(PREFIX + key, value);
    else window.localStorage.removeItem(PREFIX + key);
  } catch {}
}

function bindLifecycleFlush() {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;
  const flush = () => flushDrafts();
  window.addEventListener("pagehide", flush);
  window.addEventListener("blur", flush);
}

export function flushDrafts(key?: string) {
  if (key !== undefined) {
    const timer = writeTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      writeTimers.delete(key);
    }
    if (pendingWrites.has(key)) {
      const value = pendingWrites.get(key)!;
      pendingWrites.delete(key);
      persistNow(key, value);
    }
    return;
  }
  for (const timer of writeTimers.values()) clearTimeout(timer);
  writeTimers.clear();
  for (const [pendingKey, value] of pendingWrites.entries()) {
    persistNow(pendingKey, value);
  }
  pendingWrites.clear();
}

export function resetDraftsForTests() {
  for (const timer of writeTimers.values()) clearTimeout(timer);
  writeTimers.clear();
  pendingWrites.clear();
  memory.clear();
}

export function readDraft(key: string): string {
  const held = memory.get(key);
  if (held !== undefined) return held;
  try {
    const stored = window.localStorage.getItem(PREFIX + key) ?? "";
    memory.set(key, stored);
    return stored;
  } catch {
    return "";
  }
}

export function saveDraft(key: string, value: string, source?: string) {
  const previous = readDraft(key);
  if (previous === value) return;
  const hadDraft = previous.trim().length > 0;
  const hasDraft = value.trim().length > 0;
  memory.set(key, value);
  bindLifecycleFlush();
  pendingWrites.set(key, value);
  clearTimeout(writeTimers.get(key));
  const timer = setTimeout(() => {
    writeTimers.delete(key);
    const latest = pendingWrites.get(key);
    if (latest !== undefined) {
      pendingWrites.delete(key);
      persistNow(key, latest);
    }
  }, DRAFT_WRITE_DEBOUNCE_MS);
  if (typeof timer === "object" && timer !== null && "unref" in timer && typeof timer.unref === "function") {
    timer.unref();
  }
  writeTimers.set(key, timer);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<{ key: string; source?: string }>(SYNC_EVENT, { detail: { key, source } }));
    if (hadDraft !== hasDraft) {
      window.dispatchEvent(new CustomEvent<string>(DRAFT_EVENT, { detail: key }));
    }
  }
}

export function useDraft(key: string): [string, (next: string | ((cur: string) => string)) => void] {
  const instanceId = useId();
  const [state, setState] = useState(() => ({ key, value: readDraft(key) }));
  const value = state.key === key ? state.value : readDraft(key);
  useEffect(() => {
    if (state.key !== key) setState({ key, value: readDraft(key) });
  }, [key, state.key]);
  useEffect(() => {
    const update = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string; source?: string }>).detail;
      if (!detail || detail.key !== key || detail.source === instanceId) return;
      const latest = readDraft(key);
      setState((cur) => (cur.key === key && cur.value === latest ? cur : { key, value: latest }));
    };
    window.addEventListener(SYNC_EVENT, update);
    return () => {
      window.removeEventListener(SYNC_EVENT, update);
      flushDrafts(key);
    };
  }, [key, instanceId]);
  const set = useCallback(
    (next: string | ((cur: string) => string)) => {
      const resolved = typeof next === "function" ? next(readDraft(key)) : next;
      saveDraft(key, resolved, instanceId);
      setState((cur) => (cur.key === key && cur.value === resolved ? cur : { key, value: resolved }));
    },
    [key, instanceId],
  );
  return [value, set];
}

export function useDraftKeys(keys: string[]): Set<string> {
  const joined = keys.join("|");
  const compute = useCallback(() => new Set(joined.split("|").filter((k) => k && readDraft(k).trim())), [joined]);
  const [found, setFound] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    setFound(compute());
    const update = () => setFound(compute());
    const external = (e: StorageEvent) => {
      if (e.key?.startsWith(PREFIX)) memory.delete(e.key.slice(PREFIX.length));
      update();
    };
    window.addEventListener(DRAFT_EVENT, update);
    window.addEventListener("storage", external);
    return () => {
      window.removeEventListener(DRAFT_EVENT, update);
      window.removeEventListener("storage", external);
    };
  }, [compute]);
  return found;
}
