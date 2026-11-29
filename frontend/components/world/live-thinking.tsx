"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { formatThoughtDuration, getLiveRun, type LiveBlock } from "@/lib/live-stream";
import { worldApi, WorldApiError, type TranscriptBlock, type TranscriptState } from "@/lib/world";
import { ConnectionMark } from "./connection-mark";
import { quoteProps } from "./quote";
import { Shimmer } from "./work-ui";

const PREF_KEY = "world.transcript.thinking";
const prefListeners = new Set<() => void>();
export const CHAT_THINKING_KEY = "world.chat.thinking";
const chatPrefListeners = new Set<() => void>();
function readPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(PREF_KEY) === "open";
  } catch {
    return false;
  }
}

export function setThinkingPref(open: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREF_KEY, open ? "open" : "closed");
  } catch {}
  for (const listener of prefListeners) listener();
}

function subscribePref(listener: () => void): () => void {
  prefListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PREF_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    prefListeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useThinkingPref(): [boolean, (open: boolean) => void] {
  const expanded = useSyncExternalStore(subscribePref, readPref, () => false);
  return [expanded, setThinkingPref];
}

export function readChatThinkingPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(CHAT_THINKING_KEY) === "on";
  } catch {
    return false;
  }
}

export function setChatThinkingPref(show: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CHAT_THINKING_KEY, show ? "on" : "off");
  } catch {}
  for (const listener of chatPrefListeners) listener();
}

function subscribeChatPref(listener: () => void): () => void {
  chatPrefListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === CHAT_THINKING_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    chatPrefListeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useChatThinkingPref(): [boolean, (show: boolean) => void] {
  const show = useSyncExternalStore(subscribeChatPref, readChatThinkingPref, () => false);
  return [show, setChatThinkingPref];
}

export function formatThoughtLabel(durationMs?: number | null): string {
  return formatThoughtDuration({ durationMs: durationMs ?? null });
}

export function LiveThinkingBlock({
  block,
  className,
  quoteSource,
  quoteLabel,
}: {
  block: LiveBlock;
  className?: string;
  quoteSource?: string;
  quoteLabel?: string;
}) {
  const [prefExpanded, setPref] = useThinkingPref();
  const [open, setOpen] = useState<boolean>(prefExpanded);
  useEffect(() => {
    setOpen(prefExpanded);
  }, [prefExpanded]);
  const text = block.text.trim();
  if (!text) return null;

  const toggle = () => {
    const next = !open;
    setOpen(next);
    setPref(next);
  };

  return (
    <div className={cn("my-1 text-w-xs text-w-text2", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="group flex items-center gap-1.5 rounded-md py-0.5 text-left text-w-xs text-w-muted transition-colors hover:text-w-text"
      >
        <CaretRight
          aria-hidden
          size={11}
          weight="bold"
          className={cn("shrink-0 transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")}
        />
        {block.done ? (
          <span>{formatThoughtDuration(block)}</span>
        ) : (
          <Shimmer>Thinking</Shimmer>
        )}
      </button>
      {!open && !block.done && (
        <p className="mt-0.5 line-clamp-2 border-l-2 border-w-line pl-2.5 text-w-xs leading-snug text-w-muted">
          {text}
        </p>
      )}
      {open && (
        <div
          {...(quoteSource ? quoteProps(quoteSource, quoteLabel ?? "Reasoning") : {})}
          className="mt-1 max-h-72 select-text overflow-y-auto whitespace-pre-wrap wrap-break-word border-l-2 border-w-line pl-2.5 text-w-xs leading-relaxed text-w-text2"
        >
          {text}
        </div>
      )}
    </div>
  );
}

export function TranscriptThinkingBlock({
  block,
  quoteSource,
  quoteLabel,
  className,
}: {
  block: Extract<TranscriptBlock, { kind: "thinking" }>;
  quoteSource?: string;
  quoteLabel?: string;
  className?: string;
}) {
  const [prefExpanded] = useThinkingPref();
  const [open, setOpen] = useState<boolean>(prefExpanded);
  useEffect(() => {
    setOpen(prefExpanded);
  }, [prefExpanded]);
  const text = block.text.trim();
  if (!text) return null;

  return (
    <div className={cn("my-1 text-w-xs text-w-text2", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="group flex items-center gap-1.5 rounded-md py-0.5 text-left text-w-xs text-w-muted transition-colors hover:text-w-text"
      >
        <CaretRight
          aria-hidden
          size={11}
          weight="bold"
          className={cn("shrink-0 transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")}
        />
        <span>{formatThoughtLabel(block.duration_ms)}</span>
      </button>
      {open && (
        <div
          {...(quoteSource ? quoteProps(quoteSource, quoteLabel ?? "Reasoning") : {})}
          className="mt-1 max-h-72 select-text overflow-y-auto whitespace-pre-wrap wrap-break-word border-l-2 border-w-line pl-2.5 text-w-xs leading-relaxed text-w-text2"
        >
          {text}
          {block.truncated && (
            <p className="mt-1.5 text-w-2xs text-w-faint">Clipped to keep the page responsive.</p>
          )}
        </div>
      )}
    </div>
  );
}

interface SettledThoughtEntry {
  state: TranscriptState | "forbidden";
  deviceName?: string;
  blocks: Extract<TranscriptBlock, { kind: "thinking" }>[];
  incomplete?: boolean;
}

const settledCache = new Map<string, SettledThoughtEntry>();
const MAX_SETTLED_CACHE = 128;
const MAX_SETTLED_PAGES = 20;
const SETTLED_PAGE_LIMIT = 50;
function rememberSettled(runId: string, entry: SettledThoughtEntry) {
  if (settledCache.size >= MAX_SETTLED_CACHE) {
    const oldest = settledCache.keys().next().value;
    if (oldest) settledCache.delete(oldest);
  }
  settledCache.set(runId, entry);
}

export function SettledThinkingDisclosure({
  runId,
  agentName,
  deviceName,
}: {
  runId: string;
  agentName: string;
  deviceName?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [entry, setEntry] = useState<SettledThoughtEntry | null>(() => {
    const cached = settledCache.get(runId);
    if (cached) return cached;
    const live = getLiveRun(runId);
    if (!live) return null;
    const liveThinking = live.blocks
      .filter((b) => b.kind === "thinking" && b.text.trim().length > 0)
      .map(
        (b, i): Extract<TranscriptBlock, { kind: "thinking" }> => ({
          kind: "thinking",
          id: `live-${b.id}-${i}`,
          seq: i + 1,
          text: b.text,
          duration_ms: b.durationMs,
        }),
      );
    if (liveThinking.length === 0) return null;
    return { state: "ok", deviceName: deviceName ?? undefined, blocks: liveThinking };
  });

  const hydrate = useCallback(async () => {
    setLoading(true);
    try {
      let cursor: string | undefined = "tail";
      let state: TranscriptState = "ok";
      let resolvedName: string | undefined = deviceName ?? undefined;
      let collected: Extract<TranscriptBlock, { kind: "thinking" }>[] = [];
      const seenIds = new Set<string>();
      const seenCursors = new Set<string>();
      let pages = 0;
      let incomplete = false;

      while (cursor && pages < MAX_SETTLED_PAGES) {
        if (seenCursors.has(cursor)) break;
        seenCursors.add(cursor);
        pages += 1;
        const resp = await worldApi.runTranscript(runId, { cursor, limit: SETTLED_PAGE_LIMIT, thinking: true });
        state = resp.state;
        if (resp.device?.name) resolvedName = resp.device.name;
        if (resp.state !== "ok") break;
        const pageThinking = resp.items.filter(
          (item): item is Extract<TranscriptBlock, { kind: "thinking" }> =>
            item.kind === "thinking" && item.text.trim().length > 0 && !seenIds.has(item.id),
        );
        for (const block of pageThinking) seenIds.add(block.id);
        if (pageThinking.length > 0) {
          collected = [...pageThinking, ...collected];
        }
        cursor = resp.prev_cursor ?? undefined;
        if (cursor && pages >= MAX_SETTLED_PAGES) {
          incomplete = true;
        }
      }

      const next: SettledThoughtEntry = {
        state,
        deviceName: resolvedName,
        blocks: collected,
        incomplete,
      };
      if (state !== "offline") rememberSettled(runId, next);
      setEntry(next);
    } catch (error) {
      if (error instanceof WorldApiError && (error.status === 403 || error.status === 404)) {
        const hidden: SettledThoughtEntry = { state: "forbidden", blocks: [] };
        rememberSettled(runId, hidden);
        setEntry(hidden);
      } else {
        setEntry({ state: "offline", deviceName: deviceName ?? undefined, blocks: [] });
      }
    } finally {
      setLoading(false);
    }
  }, [runId, deviceName]);
  if (entry && (entry.state === "forbidden" || entry.state === "unsupported")) return null;
  if (entry && entry.state === "ok" && entry.blocks.length === 0 && !open) return null;

  const totalDurationMs = entry?.blocks.reduce((sum, b) => sum + (b.duration_ms ?? 0), 0) ?? 0;
  const label = totalDurationMs >= 1000 ? formatThoughtLabel(totalDurationMs) : "Thought";
  const resolvedDevice = entry?.deviceName || deviceName || "your device";

  const onToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !entry && !loading) {
      void hydrate();
    }
  };

  return (
    <div className="mb-1 text-w-xs text-w-text2">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group flex items-center gap-1.5 rounded-md py-0.5 text-left text-w-xs text-w-muted transition-colors hover:text-w-text"
      >
        <CaretRight
          aria-hidden
          size={11}
          weight="bold"
          className={cn("shrink-0 transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")}
        />
        <span>{label}</span>
      </button>
      {open && (
        <div className="mt-1 border-l-2 border-w-line pl-2.5 text-w-xs leading-relaxed text-w-text2">
          {loading ? (
            <Shimmer>Loading reasoning</Shimmer>
          ) : entry?.state === "ok" && entry.blocks.length > 0 ? (
            <div
              {...quoteProps(`run:${runId}`, `${agentName}'s reasoning`)}
              className="max-h-72 select-text space-y-2 overflow-y-auto whitespace-pre-wrap wrap-break-word"
            >
              {entry.blocks.map((block) => (
                <div key={block.id}>{block.text.trim()}</div>
              ))}
              {entry.incomplete && (
                <p className="text-w-2xs text-w-faint">Showing reasoning from the most recent steps.</p>
              )}
            </div>
          ) : entry?.state === "offline" ? (
            <div className="flex flex-wrap items-center gap-2 text-w-muted">
              <ConnectionMark state="off" size={12} />
              <span>Full reasoning stays on {resolvedDevice} (offline).</span>
              <button
                type="button"
                onClick={() => void hydrate()}
                className="font-medium text-w-link underline decoration-w-link/30 underline-offset-4 hover:decoration-w-link"
              >
                Retry
              </button>
            </div>
          ) : entry?.state === "missing" ? (
            <p className="text-w-muted">The local session file on {resolvedDevice} was cleaned up or rotated.</p>
          ) : entry?.state === "encrypted" ? (
            <p className="text-w-muted">Cursor encrypted this chat store on {resolvedDevice}.</p>
          ) : entry?.incomplete ? (
            <p className="text-w-muted">No reasoning in the most recent steps of this reply.</p>
          ) : (
            <p className="text-w-muted">No reasoning was recorded for this reply.</p>
          )}
        </div>
      )}
    </div>
  );
}
