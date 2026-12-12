"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CaretRight, Check, Copy, WarningCircle } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { useCopy } from "@/lib/copy";
import { ByteBudgetLru } from "@/lib/portrait-cache";
import { formatThoughtDuration, getLiveRun, type LiveBlock } from "@/lib/live-stream";
import { extractSourceChips, formatElapsedCompact, parseThoughtSteps, type ParsedThoughtStep } from "@/lib/thought-steps";
import { worldApi, WorldApiError, type TranscriptBlock, type TranscriptState, type WorldAgent } from "@/lib/world";
import { ConnectionMark } from "./connection-mark";
import { CollapsibleContent } from "./controls";
import { classifyToolKind, PhaseText, RaySpinner, ReasoningContent, RunActivitySummary, ToolKindTile, type ActivityToolKind } from "./agentic-ui";
import { AgentProfileAvatar } from "./profile-card";
import { quoteProps } from "./quote";
import { ThoughtMatrix, type RailBand } from "./thought-matrix";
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

type ThinkingBlock = Extract<TranscriptBlock, { kind: "thinking" }>;
type ToolBlock = Extract<TranscriptBlock, { kind: "tool" }>;
type SettledTimelineItem =
  | { kind: "thought"; id: string; step: ParsedThoughtStep; truncated?: boolean }
  | { kind: "tool"; id: string; tool: ToolBlock };

function formatToolPreview(tool: ToolBlock): string {
  if (tool.intent && tool.intent.trim()) return tool.intent.trim();
  const input = tool.input;
  if (typeof input === "string") return input.trim().slice(0, 120);
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    for (const key of ["command", "cmd", "file_path", "path", "pattern", "query", "url", "description"]) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 120);
    }
  }
  return "";
}

function formatToolDetail(input: unknown): string {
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

function stepWeights(steps: readonly { length: number }[]): number[] | undefined {
  if (steps.length === 0) return undefined;
  const max = Math.max(1, ...steps.map((s) => s.length));
  return steps.map((s) => 0.25 + 0.7 * Math.min(1, s.length / max));
}

function ThoughtRailSteps({
  seed,
  steps,
  weights,
  truncated,
  quoteSource,
  quoteLabel,
}: {
  seed: string;
  steps: ParsedThoughtStep[];
  weights?: readonly number[];
  truncated?: boolean;
  quoteSource?: string;
  quoteLabel?: string;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [band, setBand] = useState<RailBand | null>(null);

  const measureBand = useCallback((index: number | null) => {
    setHovered(index);
    if (index === null || !listRef.current) {
      setBand(null);
      return;
    }
    const target = listRef.current.children[index] as HTMLElement | undefined;
    if (!target) {
      setBand(null);
      return;
    }
    const parentRect = listRef.current.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    setBand({ top: targetRect.top - parentRect.top, bottom: targetRect.bottom - parentRect.top });
  }, []);

  const hoveredRef = useRef<number | null>(null);
  hoveredRef.current = hovered;

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (hoveredRef.current !== null) measureBand(hoveredRef.current);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureBand]);

  return (
    <div
      {...(quoteSource ? quoteProps(quoteSource, quoteLabel ?? "Reasoning") : {})}
      className="mt-2 max-h-72 select-text overflow-y-auto overflow-x-hidden pr-1 pt-0.5"
    >
      <div className="grid min-w-0 grid-cols-[1.125rem_minmax(0,1fr)] gap-2 @sm/think:grid-cols-[1.5rem_minmax(0,1fr)] @sm/think:gap-2.5">
        <div className="self-stretch pt-0.5">
          <ThoughtMatrix mode="rail" seed={seed} weights={weights} activeBand={band} className="h-full w-full" />
        </div>
        <div ref={listRef} className="relative min-w-0 space-y-1.5" onMouseLeave={() => measureBand(null)}>
          {steps.map((step, index) => {
            const hot = hovered === index;
            return (
              <div
                key={step.id}
                onMouseEnter={() => measureBand(index)}
                className={cn(
                  "min-w-0 rounded-lg border px-2 py-1.5 transition-[border-color,background-color] duration-150 @sm/think:px-2.5",
                  hot ? "border-w-teal/40 bg-w-aqua/25" : "border-transparent hover:border-w-line/70 hover:bg-w-sand/35",
                )}
              >
                <p className={cn("wrap-break-word text-w-xs font-semibold transition-colors", hot ? "text-w-link" : "text-w-strong")}>
                  {step.title}
                </p>
                {step.detail && <ReasoningContent text={step.detail} className="mt-0.5 text-w-xs text-w-text2" />}
                {step.sources.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {step.sources.map((src) => (
                      <span
                        key={src}
                        className="max-w-full truncate rounded-[0.3125rem] border border-w-line bg-w-field px-1.5 py-px font-mono text-w-3xs text-w-muted"
                      >
                        {src}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {truncated && (
            <p className="px-2 pt-0.5 text-w-2xs text-w-faint @sm/think:px-2.5">Clipped to keep the page responsive.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function SettledToolStep({
  step,
  hot,
  onEnter,
  onExpandChange,
}: {
  step: ToolBlock;
  hot: boolean;
  onEnter: () => void;
  onExpandChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [copiedIn, copyIn] = useCopy();
  const [copiedOut, copyOut] = useCopy();
  const kind = useMemo(() => classifyToolKind(step.tool), [step.tool]);
  const preview = useMemo(() => formatToolPreview(step), [step]);
  const inputDetail = useMemo(() => formatToolDetail(step.input), [step.input]);
  const output = step.output?.trim() ?? "";
  const expandable = Boolean(inputDetail || output);

  const toggle = () => {
    if (!expandable) return;
    setOpen((was) => !was);
    window.requestAnimationFrame(onExpandChange);
  };

  return (
    <div
      onMouseEnter={onEnter}
      className={cn(
        "rounded-lg border px-2 py-1.5 transition-[border-color,background-color] duration-150",
        step.is_error
          ? "border-w-danger/35 bg-w-rose/25"
          : hot
            ? "border-w-teal/40 bg-w-aqua/25"
            : open
              ? "border-w-line2 bg-w-paper/80"
              : "border-transparent hover:border-w-line/70 hover:bg-w-sand/35",
      )}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expandable ? open : undefined}
        className={cn(
          "group flex w-full min-w-0 items-center gap-2 text-left text-w-2xs text-w-text2",
          expandable && "hover:text-w-strong",
          step.is_error && "text-w-danger",
        )}
      >
        <ToolKindTile kind={kind} size="xs" error={Boolean(step.is_error)} />
        <span className={cn("shrink-0 font-mono font-semibold", hot ? "text-w-link" : "text-w-strong")}>{step.tool}</span>
        {preview && <span className="min-w-0 flex-1 truncate font-mono text-w-muted">{preview}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {typeof step.duration_ms === "number" && (
            <span className="rounded-[0.3125rem] border border-w-line bg-w-field px-1 py-px font-mono text-w-3xs tabular-nums text-w-muted">
              {formatMs(step.duration_ms)}
            </span>
          )}
          {step.is_error ? (
            <WarningCircle size={11} weight="fill" aria-hidden className="text-w-danger" />
          ) : output ? (
            <Check size={11} weight="bold" aria-hidden className="text-w-ok" />
          ) : null}
          {expandable && (
            <CaretRight
              size={10}
              weight="bold"
              aria-hidden
              className={cn(
                "text-w-faint transition-transform duration-200 ease-w-out group-hover:text-w-strong motion-reduce:transition-none",
                open && "rotate-90 text-w-text2",
              )}
            />
          )}
        </span>
      </button>
      {expandable && (
        <CollapsibleContent open={open}>
          <div className="mt-2 space-y-2 border-t border-w-line/70 pt-2">
            {inputDetail && (
              <div>
                <div className="mb-1 flex items-center justify-between text-w-2xs font-medium text-w-muted">
                  <span>Arguments</span>
                  <button
                    type="button"
                    onClick={() => void copyIn(inputDetail)}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium normal-case tracking-normal text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
                  >
                    {copiedIn ? <Check size={10} weight="bold" className="text-w-ok" /> : <Copy size={10} weight="bold" />}
                    {copiedIn ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="max-h-48 select-text overflow-auto whitespace-pre-wrap wrap-break-word rounded-lg border border-w-line bg-w-card p-2 font-mono text-w-2xs leading-relaxed text-w-text2">
                  {inputDetail}
                </pre>
              </div>
            )}
            {output && (
              <div>
                <div className="mb-1 flex items-center justify-between text-w-2xs font-medium text-w-muted">
                  <span>{step.is_error ? "Error" : "Result"}</span>
                  <button
                    type="button"
                    onClick={() => void copyOut(output)}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium normal-case tracking-normal text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
                  >
                    {copiedOut ? <Check size={10} weight="bold" className="text-w-ok" /> : <Copy size={10} weight="bold" />}
                    {copiedOut ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre
                  className={cn(
                    "max-h-56 select-text overflow-auto whitespace-pre-wrap wrap-break-word rounded-lg border p-2 font-mono text-w-2xs leading-relaxed",
                    step.is_error ? "border-w-danger/35 bg-w-rose/35 text-w-text" : "border-w-line bg-w-card text-w-text2",
                  )}
                >
                  {output}
                </pre>
              </div>
            )}
          </div>
        </CollapsibleContent>
      )}
    </div>
  );
}

function SettledTimelinePanel({
  seed,
  items,
  weights,
  quoteSource,
  quoteLabel,
  incomplete,
}: {
  seed: string;
  items: SettledTimelineItem[];
  weights?: readonly number[];
  quoteSource: string;
  quoteLabel: string;
  incomplete?: boolean;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [band, setBand] = useState<RailBand | null>(null);

  const measureBand = useCallback((index: number | null) => {
    setHovered(index);
    if (index === null || !listRef.current) {
      setBand(null);
      return;
    }
    const target = listRef.current.children[index] as HTMLElement | undefined;
    if (!target) {
      setBand(null);
      return;
    }
    const parentRect = listRef.current.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    setBand({ top: targetRect.top - parentRect.top, bottom: targetRect.bottom - parentRect.top });
  }, []);

  const hoveredRef = useRef<number | null>(null);
  hoveredRef.current = hovered;

  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (hoveredRef.current !== null) measureBand(hoveredRef.current);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureBand]);

  return (
    <div
      {...quoteProps(quoteSource, quoteLabel)}
      className="max-h-80 select-text overflow-y-auto overflow-x-hidden pr-1"
    >
      <div className="grid min-w-0 grid-cols-[1.125rem_minmax(0,1fr)] gap-2 @sm/think:grid-cols-[1.5rem_minmax(0,1fr)] @sm/think:gap-2.5">
        <div className="self-stretch pt-0.5">
          <ThoughtMatrix mode="rail" seed={seed} weights={weights} activeBand={band} className="h-full w-full" />
        </div>
        <div ref={listRef} className="relative min-w-0 space-y-1.5" onMouseLeave={() => measureBand(null)}>
          {items.map((item, index) => {
            const hot = hovered === index;
            if (item.kind === "tool") {
              return (
                <SettledToolStep
                  key={item.id}
                  step={item.tool}
                  hot={hot}
                  onEnter={() => measureBand(index)}
                  onExpandChange={() => measureBand(index)}
                />
              );
            }
            return (
              <div
                key={item.id}
                onMouseEnter={() => measureBand(index)}
                className={cn(
                  "min-w-0 rounded-lg border px-2 py-1.5 transition-[border-color,background-color] duration-150 @sm/think:px-2.5",
                  hot ? "border-w-teal/40 bg-w-aqua/25" : "border-transparent hover:border-w-line/70 hover:bg-w-sand/35",
                )}
              >
                <p className={cn("wrap-break-word text-w-xs font-semibold transition-colors", hot ? "text-w-link" : "text-w-strong")}>
                  {item.step.title}
                </p>
                {item.step.detail && <ReasoningContent text={item.step.detail} className="mt-0.5 text-w-xs text-w-text2" />}
                {item.step.sources.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {item.step.sources.map((src) => (
                      <span
                        key={src}
                        className="max-w-full truncate rounded-[0.3125rem] border border-w-line bg-w-field px-1.5 py-px font-mono text-w-3xs text-w-muted"
                      >
                        {src}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {incomplete && (
            <p className="px-2 pt-0.5 text-w-2xs text-w-faint @sm/think:px-2.5">Showing reasoning from the most recent steps.</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function LiveThinkingBlock({
  block,
  answerStarted = false,
  agent,
  onOpenAgent,
  className,
  quoteSource,
  quoteLabel,
}: {
  block: LiveBlock;
  answerStarted?: boolean;
  agent?: WorldAgent | null;
  onOpenAgent?: (id: string) => void;
  className?: string;
  quoteSource?: string;
  quoteLabel?: string;
}) {
  const [prefExpanded, setPref] = useThinkingPref();
  const [open, setOpen] = useState<boolean>(prefExpanded);
  useEffect(() => {
    setOpen(prefExpanded);
  }, [prefExpanded]);
  const [copied, copy] = useCopy();
  const mountStartRef = useRef<number>(Date.now());
  const originMs = block.startedAtMs > 0 ? block.startedAtMs : mountStartRef.current;
  const [liveSecs, setLiveSecs] = useState<number>(() => Math.max(0, Math.floor((Date.now() - originMs) / 1000)));
  const text = block.text.trim();
  const steps = useMemo(() => parseThoughtSteps(text), [text]);
  const sources = useMemo(() => extractSourceChips(text, 6), [text]);
  const weights = useMemo(() => stepWeights(steps.map((s) => ({ length: s.title.length + s.detail.length }))), [steps]);
  const settled = block.done || answerStarted;

  useEffect(() => {
    if (settled) return;
    const sync = () => setLiveSecs(Math.max(0, Math.floor((Date.now() - originMs) / 1000)));
    sync();
    const id = window.setInterval(sync, 1000);
    return () => window.clearInterval(id);
  }, [settled, originMs]);

  if (!text) return null;

  const latestStep = steps[steps.length - 1];
  const seed = `live-${block.id}`;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    setPref(next);
  };

  if (!settled) {
    return (
      <div className={cn("@container/think mb-2.5 min-w-0 max-w-full", className)}>
        <div className="min-w-0 overflow-hidden rounded-xl border border-w-teal/40 bg-w-paper/75 px-2.5 py-2 shadow-[0_2px_0_rgb(var(--w-teal)/0.16)] transition-[border-color,background-color,box-shadow] duration-200 ease-w-out motion-safe:animate-w-fade @sm/think:px-3 @sm/think:py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {agent && (
              <AgentProfileAvatar
                agent={agent}
                size={20}
                rounded="rounded-[0.375rem]"
                onOpen={onOpenAgent ? () => onOpenAgent(agent.id) : undefined}
              />
            )}
            <button
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left text-w-xs @sm/think:gap-3"
            >
              <span className="min-w-0 flex-1">
                <ThoughtMatrix mode="live" seed={seed} energy={Math.min(0.24, (text.length % 400) / 1600)} className="h-6 w-full @sm/think:h-7" />
              </span>
              <span className="inline-flex shrink-0 items-baseline gap-1.5 leading-none">
                <Shimmer className="text-w-xs font-semibold leading-none text-w-strong">Thinking</Shimmer>
                <span className="font-mono text-w-xs font-medium leading-none tabular-nums text-w-muted">{formatElapsedCompact(liveSecs)}</span>
              </span>
              <CaretRight
                aria-hidden
                size={11}
                weight="bold"
                className={cn(
                  "shrink-0 text-w-faint transition-transform duration-200 ease-w-out group-hover:text-w-strong motion-reduce:transition-none",
                  open && "rotate-90 text-w-text2",
                )}
              />
            </button>
            {open && (
              <button
                type="button"
                onClick={() => void copy(text)}
                aria-label="Copy reasoning"
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
              >
                {copied ? <Check size={11} weight="bold" className="text-w-ok" /> : <Copy size={11} weight="bold" />}
                <span className="hidden @sm/think:inline">{copied ? "Copied" : "Copy"}</span>
              </button>
            )}
          </div>
          {!open && latestStep && (
            <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2 text-w-xs">
              <PhaseText text={latestStep.title} live={false} className="min-w-0 flex-1 font-medium text-w-muted" />
              {steps.length > 1 && (
                <span className="shrink-0 font-mono text-w-3xs tabular-nums text-w-faint">
                  {steps.length} steps
                </span>
              )}
            </div>
          )}
          {!open && sources.length > 0 && (
            <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
              {sources.slice(0, 4).map((src) => (
                <span
                  key={src}
                  className="max-w-full truncate rounded-[0.3125rem] border border-w-line bg-w-field px-1.5 py-px font-mono text-w-3xs text-w-text2 motion-safe:animate-w-fade"
                >
                  {src}
                </span>
              ))}
              {sources.length > 4 && (
                <span className="shrink-0 rounded-[0.3125rem] border border-w-line bg-w-sand/70 px-1.5 py-px font-mono text-w-3xs text-w-muted">
                  +{sources.length - 4} more
                </span>
              )}
            </div>
          )}
          <CollapsibleContent open={open}>
            <ThoughtRailSteps
              seed={seed}
              steps={steps}
              weights={weights}
              quoteSource={quoteSource}
              quoteLabel={quoteLabel}
            />
          </CollapsibleContent>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("@container/think mb-2 min-w-0 max-w-full", className)}>
      <div
        className={cn(
          "min-w-0 max-w-full overflow-hidden rounded-xl transition-[border-color,background-color,box-shadow] duration-200 ease-w-out motion-safe:animate-w-fade",
          open
            ? "border border-w-line2 bg-w-card/90 shadow-[0_2px_0_rgb(var(--w-ink)/0.08)]"
            : "inline-block border border-transparent hover:border-w-line/80 hover:bg-w-sand/55",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5 px-2.5 py-1.5">
          {agent && (
            <AgentProfileAvatar
              agent={agent}
              size={18}
              rounded="rounded-[0.3125rem]"
              onOpen={onOpenAgent ? () => onOpenAgent(agent.id) : undefined}
            />
          )}
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left text-w-xs text-w-muted transition-colors hover:text-w-strong"
          >
            <span
              className={cn(
                "shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-w-out motion-reduce:transition-none",
                open ? "w-0 opacity-0" : "w-8 opacity-75 group-hover:opacity-100",
              )}
            >
              <ThoughtMatrix mode="compact" seed={seed} weights={weights} className="h-3.5 w-full" />
            </span>
            <span className="shrink-0 font-medium text-w-text2 group-hover:text-w-strong">{formatThoughtDuration(block)}</span>
            {steps.length > 1 && (
              <>
                <span aria-hidden className="shrink-0 text-w-faint">·</span>
                <span className="shrink-0 text-w-muted">{steps.length} steps</span>
              </>
            )}
            {!open && steps.length === 1 && latestStep?.title && latestStep.title !== "Reasoning" && (
              <>
                <span aria-hidden className="hidden shrink-0 text-w-faint @sm/think:inline">·</span>
                <span className="hidden min-w-0 truncate text-w-muted @sm/think:inline">{latestStep.title}</span>
              </>
            )}
            <CaretRight
              aria-hidden
              size={11}
              weight="bold"
              className={cn(
                "shrink-0 text-w-faint transition-transform duration-200 ease-w-out group-hover:text-w-strong motion-reduce:transition-none",
                open && "ml-auto rotate-90 text-w-text2",
              )}
            />
          </button>
          {open && (
            <button
              type="button"
              onClick={() => void copy(text)}
              aria-label="Copy reasoning"
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
            >
              {copied ? <Check size={11} weight="bold" className="text-w-ok" /> : <Copy size={11} weight="bold" />}
              <span className="hidden @sm/think:inline">{copied ? "Copied" : "Copy"}</span>
            </button>
          )}
        </div>
        <CollapsibleContent open={open} contentClassName="px-2.5 pb-2.5 @sm/think:px-3">
          <ThoughtRailSteps
            seed={seed}
            steps={steps}
            weights={weights}
            quoteSource={quoteSource}
            quoteLabel={quoteLabel}
          />
        </CollapsibleContent>
      </div>
    </div>
  );
}

export function TranscriptThinkingBlock({
  block,
  agent,
  onOpenAgent,
  quoteSource,
  quoteLabel,
  className,
}: {
  block: ThinkingBlock;
  agent?: WorldAgent | null;
  onOpenAgent?: (id: string) => void;
  quoteSource?: string;
  quoteLabel?: string;
  className?: string;
}) {
  const [prefExpanded] = useThinkingPref();
  const [open, setOpen] = useState<boolean>(prefExpanded);
  const [copied, copy] = useCopy();
  useEffect(() => {
    setOpen(prefExpanded);
  }, [prefExpanded]);
  const text = block.text.trim();
  const steps = useMemo(() => parseThoughtSteps(text), [text]);
  const weights = useMemo(() => stepWeights(steps.map((s) => ({ length: s.title.length + s.detail.length }))), [steps]);
  if (!text) return null;

  const seed = `tx-${block.id}`;
  const lead = steps[0]?.title;

  return (
    <div className={cn("@container/think my-1.5 min-w-0 max-w-full", className)}>
      <div
        className={cn(
          "min-w-0 max-w-full overflow-hidden rounded-xl transition-[border-color,background-color,box-shadow] duration-200 ease-w-out motion-safe:animate-w-fade",
          open
            ? "border border-w-line2 bg-w-card/90 shadow-[0_2px_0_rgb(var(--w-ink)/0.08)]"
            : "inline-block border border-transparent hover:border-w-line/80 hover:bg-w-sand/55",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5 px-2.5 py-1.5">
          {agent && (
            <AgentProfileAvatar
              agent={agent}
              size={18}
              rounded="rounded-[0.3125rem]"
              onOpen={onOpenAgent ? () => onOpenAgent(agent.id) : undefined}
            />
          )}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left text-w-xs text-w-muted transition-colors hover:text-w-strong"
          >
            <span
              className={cn(
                "shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-w-out motion-reduce:transition-none",
                open ? "w-0 opacity-0" : "w-8 opacity-75 group-hover:opacity-100",
              )}
            >
              <ThoughtMatrix mode="compact" seed={seed} weights={weights} className="h-3.5 w-full" />
            </span>
            <span className="shrink-0 font-medium text-w-text2 group-hover:text-w-strong">{formatThoughtLabel(block.duration_ms)}</span>
            {steps.length > 1 ? (
              <>
                <span aria-hidden className="shrink-0 text-w-faint">·</span>
                <span className="shrink-0 text-w-muted">{steps.length} steps</span>
              </>
            ) : lead ? (
              <>
                <span aria-hidden className="hidden shrink-0 text-w-faint @sm/think:inline">·</span>
                <span className="hidden min-w-0 truncate text-w-muted @sm/think:inline">{lead}</span>
              </>
            ) : null}
            <CaretRight
              aria-hidden
              size={11}
              weight="bold"
              className={cn(
                "shrink-0 text-w-faint transition-transform duration-200 ease-w-out group-hover:text-w-strong motion-reduce:transition-none",
                open && "ml-auto rotate-90 text-w-text2",
              )}
            />
          </button>
          {open && (
            <button
              type="button"
              onClick={() => void copy(text)}
              aria-label="Copy reasoning"
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
            >
              {copied ? <Check size={11} weight="bold" className="text-w-ok" /> : <Copy size={11} weight="bold" />}
              <span className="hidden @sm/think:inline">{copied ? "Copied" : "Copy"}</span>
            </button>
          )}
        </div>
        <CollapsibleContent open={open} contentClassName="px-2.5 pb-2.5 @sm/think:px-3">
          <ThoughtRailSteps
            seed={seed}
            steps={steps}
            weights={weights}
            truncated={Boolean(block.truncated)}
            quoteSource={quoteSource}
            quoteLabel={quoteLabel}
          />
        </CollapsibleContent>
      </div>
    </div>
  );
}

interface SettledThoughtEntry {
  state: TranscriptState | "forbidden";
  deviceName?: string;
  blocks: ThinkingBlock[];
  timeline: SettledTimelineItem[];
  toolCounts: Partial<Record<ActivityToolKind, number>>;
  toolCount: number;
  hydrated: boolean;
  incomplete?: boolean;
}

const MAX_SETTLED_CACHE = 48;
const MAX_SETTLED_BYTES = 2 * 1024 * 1024;
const MAX_SETTLED_BLOCKS = 64;
const MAX_SETTLED_CHARS = 120_000;
const MAX_SETTLED_PAGES = 20;
const SETTLED_PAGE_LIMIT = 50;
const settledCache = new ByteBudgetLru<SettledThoughtEntry>({
  maxBytes: MAX_SETTLED_BYTES,
  maxEntries: MAX_SETTLED_CACHE,
});

function settledEntryBytes(entry: SettledThoughtEntry): number {
  let chars = entry.deviceName?.length ?? 0;
  for (const b of entry.blocks) chars += b.text.length + b.id.length;
  for (const item of entry.timeline) {
    if (item.kind === "tool") {
      chars += item.tool.tool.length + (item.tool.output?.length ?? 0) + (item.tool.intent?.length ?? 0);
    }
  }
  return chars * 2 + (entry.blocks.length + entry.timeline.length) * 64 + 128;
}

function rememberSettled(runId: string, entry: SettledThoughtEntry) {
  settledCache.set(runId, entry, settledEntryBytes(entry));
}

function buildTimelineFromBlocks(blocks: readonly ThinkingBlock[]): SettledTimelineItem[] {
  const out: SettledTimelineItem[] = [];
  for (const block of blocks) {
    const parsed = parseThoughtSteps(block.text);
    for (const step of parsed) {
      out.push({ kind: "thought", id: `${block.id}:${step.id}`, step, truncated: Boolean(block.truncated) });
    }
  }
  return out;
}

export function SettledThinkingDisclosure({
  runId,
  agentName,
  deviceName,
  agent,
  onOpenAgent,
}: {
  runId: string;
  agentName: string;
  deviceName?: string | null;
  agent?: WorldAgent | null;
  onOpenAgent?: (id: string) => void;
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
        (b, i): ThinkingBlock => ({
          kind: "thinking",
          id: `live-${b.id}-${i}`,
          seq: i + 1,
          text: b.text,
          duration_ms: b.durationMs,
        }),
      );
    if (liveThinking.length === 0) return null;
    return {
      state: "ok",
      deviceName: deviceName ?? undefined,
      blocks: liveThinking,
      timeline: buildTimelineFromBlocks(liveThinking),
      toolCounts: {},
      toolCount: 0,
      hydrated: false,
    };
  });

  const hydrate = useCallback(async () => {
    setLoading(true);
    try {
      let cursor: string | undefined = "tail";
      let state: TranscriptState = "ok";
      let resolvedName: string | undefined = deviceName ?? undefined;
      let collected: ThinkingBlock[] = [];
      let collectedTimeline: SettledTimelineItem[] = [];
      let collectedChars = 0;
      const toolCounts: Partial<Record<ActivityToolKind, number>> = {};
      let toolCount = 0;
      const seenIds = new Set<string>();
      const seenToolIds = new Set<string>();
      const seenCursors = new Set<string>();
      let pages = 0;
      let incomplete = false;

      while (cursor && pages < MAX_SETTLED_PAGES && collected.length < MAX_SETTLED_BLOCKS && collectedChars < MAX_SETTLED_CHARS) {
        if (seenCursors.has(cursor)) break;
        seenCursors.add(cursor);
        pages += 1;
        const resp = await worldApi.runTranscript(runId, { cursor, limit: SETTLED_PAGE_LIMIT, thinking: true });
        state = resp.state;
        if (resp.device?.name) resolvedName = resp.device.name;
        if (resp.state !== "ok") break;

        const keptPageBlocks: ThinkingBlock[] = [];
        const keptPageTimeline: SettledTimelineItem[] = [];

        for (let i = resp.items.length - 1; i >= 0; i -= 1) {
          const item = resp.items[i];
          if (item.kind === "tool") {
            if (seenToolIds.has(item.id)) continue;
            seenToolIds.add(item.id);
            const kind = classifyToolKind(item.tool);
            toolCounts[kind] = (toolCounts[kind] ?? 0) + 1;
            toolCount += 1;
            keptPageTimeline.unshift({ kind: "tool", id: `tool:${item.id}:${item.seq}`, tool: item });
            continue;
          }
          if (item.kind === "thinking" && item.text.trim().length > 0 && !seenIds.has(item.id)) {
            if (collected.length + keptPageBlocks.length >= MAX_SETTLED_BLOCKS || collectedChars >= MAX_SETTLED_CHARS) {
              incomplete = true;
              continue;
            }
            seenIds.add(item.id);
            const remaining = MAX_SETTLED_CHARS - collectedChars;
            let block = item;
            if (item.text.length > remaining) {
              block = { ...item, text: item.text.slice(-remaining), truncated: true };
              collectedChars = MAX_SETTLED_CHARS;
              incomplete = true;
            } else {
              collectedChars += item.text.length;
            }
            keptPageBlocks.unshift(block);
            const parsed = parseThoughtSteps(block.text);
            for (let s = parsed.length - 1; s >= 0; s -= 1) {
              keptPageTimeline.unshift({
                kind: "thought",
                id: `${block.id}:${parsed[s].id}`,
                step: parsed[s],
                truncated: Boolean(block.truncated),
              });
            }
          }
        }

        if (keptPageBlocks.length > 0) {
          collected = [...keptPageBlocks, ...collected];
        }
        if (keptPageTimeline.length > 0) {
          collectedTimeline = [...keptPageTimeline, ...collectedTimeline];
        }
        cursor = resp.prev_cursor ?? undefined;
        if (cursor && (pages >= MAX_SETTLED_PAGES || collected.length >= MAX_SETTLED_BLOCKS || collectedChars >= MAX_SETTLED_CHARS)) {
          incomplete = true;
        }
      }

      const keepLive = state === "unsupported" && !!entry?.blocks.length;
      const next: SettledThoughtEntry = {
        state: keepLive ? "ok" : state,
        deviceName: resolvedName,
        blocks: keepLive ? entry.blocks : collected,
        timeline: keepLive ? entry.timeline : collectedTimeline,
        toolCounts: keepLive ? entry.toolCounts : toolCounts,
        toolCount: keepLive ? entry.toolCount : toolCount,
        hydrated: true,
        incomplete,
      };
      if (state !== "offline") rememberSettled(runId, next);
      setEntry(next);
    } catch (error) {
      if (error instanceof WorldApiError && (error.status === 403 || error.status === 404)) {
        const hidden: SettledThoughtEntry = {
          state: "forbidden",
          blocks: [],
          timeline: [],
          toolCounts: {},
          toolCount: 0,
          hydrated: true,
        };
        rememberSettled(runId, hidden);
        setEntry(hidden);
      } else {
        setEntry({
          state: "offline",
          deviceName: deviceName ?? undefined,
          blocks: [],
          timeline: [],
          toolCounts: {},
          toolCount: 0,
          hydrated: true,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [runId, deviceName, entry]);

  const timeline = entry?.timeline ?? [];
  const weights = useMemo(
    () =>
      stepWeights(
        timeline.map((item) => ({
          length:
            item.kind === "tool"
              ? 120 + (item.tool.output?.length ?? 0) / 4
              : item.step.title.length + item.step.detail.length,
        })),
      ),
    [timeline],
  );

  if (entry && (entry.state === "forbidden" || entry.state === "unsupported")) return null;
  if (entry && entry.state === "ok" && entry.blocks.length === 0 && entry.toolCount === 0 && !open) return null;

  const thinkingBlocks = entry?.blocks ?? [];
  const toolCounts = entry?.toolCounts ?? {};
  const toolCount = entry?.toolCount ?? 0;
  const totalDurationMs = thinkingBlocks.reduce((sum, block) => sum + (block.duration_ms ?? 0), 0);
  const thoughtLabel = totalDurationMs >= 1000 ? formatThoughtLabel(totalDurationMs) : thinkingBlocks.length > 0 ? "Reasoning" : null;
  const label = [thoughtLabel, toolCount > 0 ? `${toolCount} ${toolCount === 1 ? "action" : "actions"}` : null].filter(Boolean).join(" · ") || "Work log";
  const resolvedDevice = entry?.deviceName || deviceName || "your device";

  const onToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !entry?.hydrated && !loading) {
      void hydrate();
    }
  };

  return (
    <div className="@container/think mb-2 min-w-0 max-w-full">
      <div
        className={cn(
          "min-w-0 max-w-full overflow-hidden rounded-xl text-w-xs text-w-text2 transition-[border-color,background-color,box-shadow] duration-200 ease-w-out",
          open
            ? "border border-w-line2 bg-w-card/90 shadow-[0_2px_0_rgb(var(--w-ink)/0.08)]"
            : "inline-block border border-transparent hover:border-w-line/80 hover:bg-w-sand/55",
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5 px-2.5 py-1.5">
          {agent && (
            <AgentProfileAvatar
              agent={agent}
              size={18}
              rounded="rounded-[0.3125rem]"
              onOpen={onOpenAgent ? () => onOpenAgent(agent.id) : undefined}
            />
          )}
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left text-w-xs text-w-muted transition-colors hover:text-w-strong"
          >
            {loading ? (
              <span aria-hidden className="grid size-4.5 shrink-0 place-items-center overflow-hidden rounded-[0.3125rem] border border-w-teal/40 bg-w-aqua/70">
                <RaySpinner size={11} className="size-3" />
              </span>
            ) : (
              <span
                className={cn(
                  "shrink-0 overflow-hidden transition-[width,opacity] duration-200 ease-w-out motion-reduce:transition-none",
                  open ? "w-0 opacity-0" : "w-8 opacity-75 group-hover:opacity-100",
                )}
              >
                <ThoughtMatrix mode="compact" seed={runId} weights={weights} className="h-3.5 w-full" />
              </span>
            )}
            <span className="min-w-0 truncate font-medium text-w-text2 group-hover:text-w-strong">{label}</span>
            <CaretRight
              aria-hidden
              size={11}
              weight="bold"
              className={cn(
                "shrink-0 text-w-faint transition-transform duration-200 ease-w-out group-hover:text-w-strong motion-reduce:transition-none",
                open && "ml-auto rotate-90 text-w-text2",
              )}
            />
          </button>
        </div>
        <CollapsibleContent open={open} contentClassName="px-2.5 pb-2.5 @sm/think:px-3">
          <div className="space-y-2 text-w-xs leading-relaxed text-w-text2">
            {loading ? (
              <div className="flex items-center gap-2 py-1">
                <ThoughtMatrix mode="live" seed={runId} className="h-5 w-28 shrink-0" />
                <Shimmer>Loading reasoning</Shimmer>
              </div>
            ) : entry?.state === "ok" && (timeline.length > 0 || toolCount > 0) ? (
              <>
                {toolCount > 0 && <RunActivitySummary counts={toolCounts} />}
                {timeline.length > 0 && (
                  <SettledTimelinePanel
                    seed={runId}
                    items={timeline}
                    weights={weights}
                    quoteSource={`run:${runId}`}
                    quoteLabel={`${agentName}'s reasoning`}
                    incomplete={entry.incomplete}
                  />
                )}
              </>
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
        </CollapsibleContent>
      </div>
    </div>
  );
}
