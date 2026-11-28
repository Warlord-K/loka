"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import {
  worldApi,
  WorldApiError,
  type TranscriptBlock,
  type TranscriptDevice,
  type TranscriptState,
} from "@/lib/world";
import { ConnectionMark } from "./connection-mark";
import { Shimmer } from "./work-ui";

const PAGE_LIMIT = 40;

type ToolBlock = Extract<TranscriptBlock, { kind: "tool" }>;

function isEmptyInput(input: unknown): boolean {
  if (input === null || input === undefined) return true;
  if (typeof input === "string") return input.trim().length === 0;
  if (typeof input === "object" && !Array.isArray(input)) {
    return Object.keys(input as Record<string, unknown>).length === 0;
  }
  return false;
}

function mergeToolBlock(earlier: ToolBlock, later: ToolBlock): ToolBlock {
  const tool = earlier.tool && earlier.tool !== "tool_result" ? earlier.tool : later.tool;
  const input = !isEmptyInput(earlier.input) ? earlier.input : later.input;
  return {
    ...earlier,
    tool,
    intent: earlier.intent ?? later.intent,
    input,
    output: later.output ?? earlier.output,
    duration_ms: later.duration_ms ?? earlier.duration_ms,
    is_error: later.is_error ?? earlier.is_error,
    truncated: earlier.truncated || later.truncated ? true : undefined,
  };
}

export function mergeTranscriptBlocks(
  existing: TranscriptBlock[],
  incoming: TranscriptBlock[],
  position: "prepend" | "append",
): TranscriptBlock[] {
  const combined = position === "prepend" ? [...incoming, ...existing] : [...existing, ...incoming];
  const out: TranscriptBlock[] = [];
  const toolIndex = new Map<string, number>();
  const seenNonTool = new Set<string>();

  for (const block of combined) {
    if (block.kind === "tool") {
      const priorIdx = toolIndex.get(block.id);
      if (priorIdx !== undefined) {
        const prior = out[priorIdx];
        if (prior && prior.kind === "tool") {
          out[priorIdx] = mergeToolBlock(prior, block);
        }
        continue;
      }
      toolIndex.set(block.id, out.length);
      out.push(block);
      continue;
    }
    const key = `${block.kind}:${block.id}`;
    if (seenNonTool.has(key)) continue;
    seenNonTool.add(key);
    out.push(block);
  }
  return out;
}

export type GroupedTranscriptItem =
  | { kind: "tools"; id: string; tools: ToolBlock[] }
  | { kind: "block"; id: string; block: Exclude<TranscriptBlock, { kind: "tool" }> };

export function groupTranscriptBlocks(blocks: TranscriptBlock[]): GroupedTranscriptItem[] {
  const out: GroupedTranscriptItem[] = [];
  for (const block of blocks) {
    if (block.kind === "tool") {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "tools") {
        prev.tools.push(block);
      } else {
        out.push({ kind: "tools", id: `tools:${block.id}`, tools: [block] });
      }
    } else {
      out.push({ kind: "block", id: `${block.kind}:${block.id}`, block });
    }
  }
  return out;
}

export interface RunTranscriptHook {
  state: TranscriptState | "idle" | "forbidden";
  device: TranscriptDevice | null;
  blocks: TranscriptBlock[];
  prevCursor: string | null;
  nextCursor: string | null;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  retry: () => void;
  loadEarlier: () => void;
  loadMore: () => void;
}

export function useRunTranscript(runId: string, runStatus: string): RunTranscriptHook {
  const live = runStatus === "running" || runStatus === "queued";
  const [state, setState] = useState<TranscriptState | "idle" | "forbidden">("idle");
  const [device, setDevice] = useState<TranscriptDevice | null>(null);
  const [blocks, setBlocks] = useState<TranscriptBlock[]>([]);
  const [prevCursor, setPrevCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (live) return;
    let cancelled = false;
    setLoading(true);
    worldApi
      .runTranscript(runId, { cursor: "tail", limit: PAGE_LIMIT, thinking: true })
      .then((resp) => {
        if (cancelled || !mounted.current) return;
        setState(resp.state);
        setDevice(resp.device ?? null);
        setBlocks(resp.items);
        setPrevCursor(resp.prev_cursor ?? null);
        setNextCursor(resp.next_cursor ?? null);
        setHasMore(resp.has_more);
      })
      .catch((error) => {
        if (cancelled || !mounted.current) return;
        if (error instanceof WorldApiError && (error.status === 403 || error.status === 404)) {
          setState("forbidden");
        } else {
          setState("offline");
        }
      })
      .finally(() => {
        if (!cancelled && mounted.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId, live, runStatus, attempt]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  const loadEarlier = useCallback(() => {
    if (!prevCursor || loadingMore) return;
    setLoadingMore(true);
    worldApi
      .runTranscript(runId, { cursor: prevCursor, limit: PAGE_LIMIT, thinking: true })
      .then((resp) => {
        if (!mounted.current) return;
        if (resp.state === "ok") {
          setBlocks((prev) => mergeTranscriptBlocks(prev, resp.items, "prepend"));
          setPrevCursor(resp.prev_cursor ?? null);
          setHasMore(resp.has_more);
        } else {
          setState(resp.state);
          if (resp.device) setDevice(resp.device);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted.current) setLoadingMore(false);
      });
  }, [runId, prevCursor, loadingMore]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    worldApi
      .runTranscript(runId, { cursor: nextCursor, limit: PAGE_LIMIT, thinking: true })
      .then((resp) => {
        if (!mounted.current) return;
        if (resp.state === "ok") {
          setBlocks((prev) => mergeTranscriptBlocks(prev, resp.items, "append"));
          setNextCursor(resp.next_cursor ?? null);
          setHasMore(resp.has_more);
        } else {
          setState(resp.state);
          if (resp.device) setDevice(resp.device);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted.current) setLoadingMore(false);
      });
  }, [runId, nextCursor, loadingMore]);

  return {
    state,
    device,
    blocks,
    prevCursor,
    nextCursor,
    hasMore,
    loading,
    loadingMore,
    retry,
    loadEarlier,
    loadMore,
  };
}

export function TranscriptNotice({
  state,
  deviceName,
  onRetry,
  loading,
}: {
  state: TranscriptState;
  deviceName: string;
  onRetry?: () => void;
  loading?: boolean;
}) {
  if (state === "ok" || state === "unsupported") return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-w-line bg-w-paper/65 px-2.5 py-1.5 text-w-xs text-w-muted"
    >
      {state === "offline" && <ConnectionMark state="off" size={13} />}
      <span className="min-w-0 flex-1">
        {state === "offline"
          ? `Full reasoning stays on ${deviceName} (offline). Showing saved steps.`
          : state === "missing"
            ? `The local session file on ${deviceName} was cleaned up or rotated. Showing saved steps.`
            : `Cursor encrypted this chat store on ${deviceName}. Showing saved steps.`}
      </span>
      {state === "offline" && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={loading}
          className="shrink-0 font-medium text-w-link underline decoration-w-link/30 underline-offset-4 transition-[color,text-decoration-color] duration-150 hover:decoration-w-link disabled:opacity-60"
        >
          {loading ? <Shimmer>Retrying</Shimmer> : "Retry"}
        </button>
      )}
    </div>
  );
}

type ToolKind = "command" | "read" | "edit" | "search" | "web" | "helper" | "plan" | "other";

const TOOL_WORDS: Record<ToolKind, (n: number) => string> = {
  command: (n) => (n === 1 ? "ran a command" : `ran ${n} commands`),
  read: (n) => (n === 1 ? "read a file" : `read ${n} files`),
  edit: (n) => (n === 1 ? "edited a file" : `edited ${n} files`),
  search: (n) => (n === 1 ? "searched the code" : `searched ${n} times`),
  web: (n) => (n === 1 ? "looked something up" : `looked ${n} things up`),
  helper: (n) => (n === 1 ? "asked a helper" : `asked ${n} helpers`),
  plan: () => "updated the plan",
  other: (n) => (n === 1 ? "used a tool" : `used ${n} tools`),
};

function toolKind(tool: string): ToolKind {
  const t = tool.toLowerCase();
  if (/^(bash|shell|exec|exec_command|command|commandexecution|command_execution|run)$/.test(t)) return "command";
  if (/^(read|view|cat|notebookread)$/.test(t)) return "read";
  if (/^(edit|multiedit|write|delete|filechange|file_change|apply_patch|patch|notebookedit)$/.test(t)) return "edit";
  if (/^(grep|glob|search|find|ls|list)$/.test(t)) return "search";
  if (/^(webfetch|websearch|fetch|web_search)$/.test(t)) return "web";
  if (/^(agent|task)$/.test(t)) return "helper";
  if (/^(todowrite|todo|update_plan)$/.test(t)) return "plan";
  return "other";
}

function summarizeTools(tools: ToolBlock[]): string {
  const counts = new Map<ToolKind, number>();
  for (const call of tools) {
    const kind = toolKind(call.tool);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const order: ToolKind[] = ["command", "read", "edit", "search", "web", "helper", "plan", "other"];
  const text = order
    .filter((k) => counts.has(k))
    .map((k) => TOOL_WORDS[k](counts.get(k) ?? 0))
    .join(", ");
  return text ? text[0].toUpperCase() + text.slice(1) : "Worked";
}

function formatInputPreview(tool: ToolBlock): string {
  if (tool.intent && tool.intent.trim()) return tool.intent.trim();
  const input = tool.input;
  if (typeof input === "string") return input.trim().slice(0, 140);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    for (const key of ["command", "cmd", "file_path", "path", "pattern", "query", "url", "description"]) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 140);
    }
  }
  return "";
}

function formatInputDetail(input: unknown): string {
  if (input === null || input === undefined) return "";
  if (typeof input === "string") return input.trim();
  if (typeof input === "object" && !Array.isArray(input) && Object.keys(input as Record<string, unknown>).length === 0) {
    return "";
  }
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 10000) return `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)}s`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

function TranscriptStepRow({ step }: { step: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const preview = useMemo(() => formatInputPreview(step), [step]);
  const inputDetail = useMemo(() => formatInputDetail(step.input), [step.input]);
  const output = step.output?.trim() ?? "";
  const expandable = Boolean(inputDetail || output);
  const label = preview ? `${step.tool} ${preview}` : step.tool;

  return (
    <li className="rounded-md px-1.5 py-0.5">
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        aria-expanded={expandable ? open : undefined}
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5 text-left font-mono text-w-2xs text-w-text2",
          expandable && "hover:text-w-strong",
          step.is_error && "text-w-danger",
        )}
      >
        <span
          className={cn(
            "shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
            !expandable && "opacity-0",
          )}
        >
          <CaretRight size={9} weight="bold" />
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {typeof step.duration_ms === "number" && (
          <span className="shrink-0 tabular-nums text-w-faint">{formatMs(step.duration_ms)}</span>
        )}
      </button>
      {expandable && open && (
        <div className="ml-4 mt-1 space-y-1.5">
          {inputDetail && (
            <pre className="max-h-60 select-text overflow-auto whitespace-pre-wrap wrap-break-word rounded-md border border-w-line/70 bg-w-card p-2 font-mono text-w-2xs text-w-text2">
              {inputDetail}
            </pre>
          )}
          {output && (
            <pre
              className={cn(
                "max-h-72 select-text overflow-auto whitespace-pre-wrap wrap-break-word rounded-md border p-2 font-mono text-w-2xs",
                step.is_error
                  ? "border-w-danger/35 bg-w-rose/40 text-w-text"
                  : "border-w-line/70 bg-w-card text-w-text2",
              )}
            >
              {output}
            </pre>
          )}
          {step.truncated && (
            <p className="text-w-2xs text-w-faint">Clipped to keep the page responsive.</p>
          )}
        </div>
      )}
    </li>
  );
}

export function TranscriptToolGroup({ tools }: { tools: ToolBlock[] }) {
  const [open, setOpen] = useState(false);
  const summary = useMemo(() => summarizeTools(tools), [tools]);

  return (
    <div className="text-w-xs text-w-muted">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-w-sand/70 hover:text-w-text2"
      >
        <span className="truncate">{summary}</span>
        <span className={cn("shrink-0 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")}>
          <CaretRight size={10} weight="bold" />
        </span>
      </button>
      {open && (
        <ol className="ml-1 mt-1 max-h-96 space-y-0.5 overflow-auto border-l-2 border-w-line pl-2">
          {tools.map((step) => (
            <TranscriptStepRow key={`${step.id}:${step.seq}`} step={step} />
          ))}
        </ol>
      )}
    </div>
  );
}
