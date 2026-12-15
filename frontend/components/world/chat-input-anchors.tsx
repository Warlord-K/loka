"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import { getWorldScopeTag, useInputTagsQuery } from "@/lib/world-queries";
import {
  ArrowBendUpLeft,
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  CaretDown,
  CaretUp,
  Check,
  ClockCounterClockwise,
  Plus,
  Quotes,
  SlidersHorizontal,
  Trash,
  X,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, type AgentMessage, type ChatInputAnchor, type InputTag, type InputTagTone } from "@/lib/world";
import {
  INPUT_TAG_TONE_LABELS,
  INPUT_TAG_TONE_ORDER,
  INPUT_TAG_TONE_STYLES,
  MAX_RAIL_TICKS,
  anchorRelativeTime,
  anchorTagGroups,
  cleanAnchorLabel,
  computeAnchorRailTicks,
  cycleAnchor,
  dismissAllLabel,
  filterAnchorsByTag,
  messageApprovalChoice,
  resolveInputTag,
  sameAnchorRailTicks,
  sampleAnchorRailTicks,
  staleAnchorsOlderThan,
  type AnchorRailTick,
} from "@/lib/chat-input-anchors";
import { plainExcerpt } from "./message-links";
import { SettingsCard, SettingsGroup } from "./settings-shell";
import { SETUP_EVENT } from "./setup-hint";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM, FOCUS, INPUT, LIFT } from "./styles";
import { POPOVER_MOTION } from "./motion";

export const INPUT_TAGS_CHANGED = "world:input-tags-changed";

export function openInputTagsSettings() {
  window.dispatchEvent(new CustomEvent<string>(SETUP_EVENT, { detail: "world-input-tags" }));
}

export function useInputTags(enabled: boolean): InputTag[] {
  const queryClient = useQueryClient();
  const tags = useInputTagsQuery(enabled);
  useEffect(() => {
    if (!enabled) return;
    const onChanged = () => {
      void queryClient.invalidateQueries({ queryKey: qk.scoped(getWorldScopeTag()).inputTags() });
    };
    window.addEventListener(INPUT_TAGS_CHANGED, onChanged);
    return () => window.removeEventListener(INPUT_TAGS_CHANGED, onChanged);
  }, [enabled, queryClient]);
  return tags;
}

export const ChatAnchorBar = memo(function ChatAnchorBar({
  anchors,
  tags,
  activeId,
  onJump,
  onQuote,
  onDismiss,
  onDismissAll,
  onDismissOlder,
}: {
  anchors: readonly ChatInputAnchor[];
  tags: readonly InputTag[];
  activeId: string | null;
  onJump: (anchor: ChatInputAnchor) => void;
  onQuote: (anchor: ChatInputAnchor) => void;
  onDismiss: (anchor: ChatInputAnchor) => void;
  onDismissAll?: (tag: string | null) => void;
  onDismissOlder?: (anchors: readonly ChatInputAnchor[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const tagGroups = useMemo(() => anchorTagGroups(anchors, tags), [anchors, tags]);
  const effectiveTag = selectedTag && tagGroups.some((g) => g.tag.slug === selectedTag) ? selectedTag : null;
  const filtered = useMemo(() => filterAnchorsByTag(anchors, effectiveTag), [anchors, effectiveTag]);
  const list = filtered.length > 0 ? filtered : anchors;
  const stale = useMemo(() => staleAnchorsOlderThan(list), [list]);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (anchors.length === 0) return null;
  const active = list.find((a) => a.id === activeId) ?? list[0];
  const activeIndex = Math.max(0, list.findIndex((a) => a.id === active.id));
  const activeTag = resolveInputTag(active.input_tag, tags);
  const activeTone = activeTag ? INPUT_TAG_TONE_STYLES[activeTag.tone] : INPUT_TAG_TONE_STYLES.amber;

  const step = (direction: "prev" | "next") => {
    const target = cycleAnchor(list, active.id, direction);
    if (target) onJump(target);
  };

  return (
    <div
      ref={wrapRef}
      role="region"
      aria-label="Messages waiting for your input"
      className="relative z-20 shrink-0 border-b border-w-line bg-w-paper px-4 py-2 @lg:px-5"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-w-2xs font-semibold text-w-warn hover:bg-w-sand",
            open && "bg-w-sand",
            FOCUS,
          )}
        >
          <span>{anchors.length === 1 ? "1 waiting" : `${anchors.length} waiting`}</span>
          <CaretDown
            size={11}
            weight="bold"
            className={cn("transition-transform duration-150 ease-w-out motion-reduce:transition-none", open && "rotate-180")}
          />
        </button>
        <span aria-hidden="true" className="h-3 w-px shrink-0 bg-w-line2" />
        <button
          type="button"
          onClick={() => onJump(active)}
          className={cn(
            "flex min-w-0 flex-1 items-baseline gap-2 rounded-md py-0.5 text-left transition-colors duration-150 ease-w-out hover:text-w-strong motion-reduce:transition-none",
            FOCUS,
          )}
        >
          {activeTag && (
            <span className={cn("shrink-0 font-mono text-w-2xs font-medium", activeTone.text)}>
              {activeTag.label}
            </span>
          )}
          <span className="min-w-0 truncate text-w-xs font-medium text-w-strong">
            {cleanAnchorLabel(active.input_label)}
          </span>
        </button>
        {list.length > 1 ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <span className="mr-1 font-mono text-w-2xs text-w-muted">
              {activeIndex + 1}/{list.length}
            </span>
            <button
              type="button"
              aria-label="Previous waiting message"
              title="Previous waiting message"
              onClick={() => step("prev")}
              className={cn(
                "inline-flex h-6 w-6 items-center justify-center rounded-md text-w-text2 transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                FOCUS,
              )}
            >
              <CaretUp size={13} weight="bold" />
            </button>
            <button
              type="button"
              aria-label="Next waiting message"
              title="Next waiting message"
              onClick={() => step("next")}
              className={cn(
                "inline-flex h-6 w-6 items-center justify-center rounded-md text-w-text2 transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                FOCUS,
              )}
            >
              <CaretDown size={13} weight="bold" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onJump(active)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-w-2xs font-medium text-w-text2 transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
              FOCUS,
            )}
          >
            <ArrowDown size={11} weight="bold" />
            Jump
          </button>
        )}
      </div>

      <AnimatePresence>
        {open && (
          <motion.div
            {...POPOVER_MOTION}
            role="dialog"
            aria-label="Filter and jump to messages waiting for your input"
            className={cn(LIFT, "absolute inset-x-4 top-full mt-1.5 max-w-128 overflow-hidden rounded-lg bg-w-paper @lg:inset-x-5")}
          >
          <div className="flex items-center gap-2 border-b border-w-line/70 px-3 pt-2">
            {tagGroups.length > 0 ? (
              <div
                role="tablist"
                aria-label="Filter by tag"
                className="flex min-w-0 flex-1 items-center gap-3 overflow-x-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveTag === null}
                  onClick={() => setSelectedTag(null)}
                  className={cn(
                    "shrink-0 border-b-2 pb-1.5 text-w-xs font-medium transition-colors duration-150 ease-w-out motion-reduce:transition-none",
                    effectiveTag === null
                      ? "border-w-strong text-w-strong"
                      : "border-transparent text-w-muted hover:text-w-text",
                    FOCUS,
                  )}
                >
                  All <span className="ml-0.5 font-mono text-w-2xs text-w-muted">{anchors.length}</span>
                </button>
                {tagGroups.map(({ tag, count }) => {
                  const selected = effectiveTag === tag.slug;
                  const tone = INPUT_TAG_TONE_STYLES[tag.tone];
                  return (
                    <button
                      key={tag.slug}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setSelectedTag(tag.slug)}
                      className={cn(
                        "shrink-0 border-b-2 pb-1.5 text-w-xs font-medium transition-colors duration-150 ease-w-out motion-reduce:transition-none",
                        selected
                          ? cn("border-w-strong", tone.text)
                          : "border-transparent text-w-muted hover:text-w-text",
                        FOCUS,
                      )}
                    >
                      {tag.label} <span className="ml-0.5 font-mono text-w-2xs text-w-muted">{count}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="min-w-0 flex-1 pb-1.5 text-w-xs font-medium text-w-strong">
                All <span className="ml-0.5 font-mono text-w-2xs text-w-muted">{anchors.length}</span>
              </span>
            )}
            {onDismissAll && (
              <button
                type="button"
                onClick={() => {
                  const clearingTag = effectiveTag;
                  if (!clearingTag || list.length >= anchors.length) {
                    setOpen(false);
                  } else {
                    setSelectedTag(null);
                  }
                  onDismissAll(clearingTag);
                }}
                className={cn(
                  "mb-1.5 inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-w-2xs font-medium text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                  FOCUS,
                )}
              >
                <X size={11} weight="bold" />
                <span>{dismissAllLabel(effectiveTag, tags)}</span>
              </button>
            )}
          </div>

          <ul className="max-h-72 divide-y divide-w-line/50 overflow-y-auto">
            {list.map((anchor) => {
              const resolved = resolveInputTag(anchor.input_tag, tags);
              const tone = resolved ? INPUT_TAG_TONE_STYLES[resolved.tone] : INPUT_TAG_TONE_STYLES.amber;
              const snippet = plainExcerpt(anchor.excerpt);
              return (
                <li
                  key={anchor.id}
                  className="px-3 py-2.5 transition-colors duration-150 ease-w-out hover:bg-w-sand/45 motion-reduce:transition-none"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-2">
                      {resolved && (
                        <span className={cn("shrink-0 font-mono text-w-2xs font-medium", tone.text)}>
                          {resolved.label}
                        </span>
                      )}
                      <span className="truncate text-w-xs font-semibold text-w-strong">
                        {cleanAnchorLabel(anchor.input_label)}
                      </span>
                    </div>
                    <span className="shrink-0 text-w-2xs text-w-muted">
                      {anchorRelativeTime(anchor.created_at)}
                    </span>
                  </div>
                  {snippet && (
                    <p className="mt-0.5 line-clamp-1 text-w-xs text-w-text2">{snippet}</p>
                  )}
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onJump(anchor);
                      }}
                      className={cn(BTN_SECONDARY_SM, "h-6! px-2! text-w-2xs!")}
                    >
                      Jump
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onQuote(anchor);
                      }}
                      className={cn(BTN_SECONDARY_SM, "h-6! px-2! text-w-2xs!")}
                    >
                      <Quotes size={11} weight="bold" />
                      Quote & reply
                    </button>
                    <button
                      type="button"
                      onClick={() => onDismiss(anchor)}
                      className={cn(
                        "ml-auto inline-flex h-6 items-center gap-1 rounded-md px-2 text-w-2xs font-medium text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                        FOCUS,
                      )}
                    >
                      <X size={11} weight="bold" />
                      Dismiss
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="flex items-center justify-between gap-2 border-t border-w-line/60 bg-w-card/50 px-3 py-1.5">
            {stale.length > 0 && onDismissOlder ? (
              <button
                type="button"
                onClick={() => {
                  if (stale.length >= anchors.length) setOpen(false);
                  onDismissOlder(stale);
                }}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                  FOCUS,
                )}
              >
                <ClockCounterClockwise size={11} weight="bold" />
                Clear older than 7d ({stale.length})
              </button>
            ) : (
              <span className="text-w-2xs text-w-muted">Answering or quoting clears an anchor automatically.</span>
            )}
            <button
              onClick={() => {
                setOpen(false);
                openInputTagsSettings();
              }}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-w-2xs font-medium text-w-text2 transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                FOCUS,
              )}
            >
              <SlidersHorizontal size={11} weight="bold" />
              Manage tags
            </button>
          </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export const ChatAnchorMinimap = memo(function ChatAnchorMinimap({
  anchors,
  tags,
  loadedMessageIds,
  scrollContainer,
  activeId,
  onJump,
  onQuote,
  onDismiss,
}: {
  anchors: readonly ChatInputAnchor[];
  tags: readonly InputTag[];
  loadedMessageIds: readonly string[];
  scrollContainer: React.RefObject<HTMLDivElement | null>;
  activeId: string | null;
  onJump: (anchor: ChatInputAnchor) => void;
  onQuote: (anchor: ChatInputAnchor) => void;
  onDismiss: (anchor: ChatInputAnchor) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [measuredTicks, setMeasuredTicks] = useState<AnchorRailTick[] | null>(null);
  const closeTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
  }, []);

  const sampledAnchors = useMemo(
    () => sampleAnchorRailTicks(anchors, MAX_RAIL_TICKS, activeId),
    [anchors, activeId],
  );
  const fallbackTicks = useMemo(
    () => computeAnchorRailTicks(sampledAnchors, loadedMessageIds, undefined, 0, MAX_RAIL_TICKS, activeId),
    [sampledAnchors, loadedMessageIds, activeId],
  );
  const sampledSignature = useMemo(
    () => `${activeId ?? ""}|${sampledAnchors.map((a) => `${a.id}:${a.input_tag ?? ""}:${a.input_label ?? ""}`).join(",")}`,
    [sampledAnchors, activeId],
  );
  const loadedSignature = useMemo(
    () => `${loadedMessageIds.length}:${loadedMessageIds[0] ?? ""}:${loadedMessageIds[loadedMessageIds.length - 1] ?? ""}`,
    [loadedMessageIds],
  );
  const measureInputsRef = useRef({ sampledAnchors, loadedMessageIds, activeId });
  measureInputsRef.current = { sampledAnchors, loadedMessageIds, activeId };

  useEffect(() => {
    if (sampledAnchors.length === 0) {
      setMeasuredTicks(null);
      return;
    }
    let frame = 0;
    const runMeasure = () => {
      frame = 0;
      const el = scrollContainer.current;
      const { sampledAnchors: currentAnchors, loadedMessageIds: currentLoaded, activeId: currentActive } = measureInputsRef.current;
      if (!el || currentAnchors.length === 0) return;
      const totalHeight = el.scrollHeight;
      const offsets = new Map<string, number>();
      if (totalHeight > 0) {
        const boxRect = el.getBoundingClientRect();
        const scrollTop = el.scrollTop;
        for (const anchor of currentAnchors) {
          const node = el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`);
          if (node) {
            const rect = node.getBoundingClientRect();
            offsets.set(anchor.id, rect.top - boxRect.top + scrollTop + rect.height * 0.5);
          }
        }
      }
      const next = computeAnchorRailTicks(currentAnchors, currentLoaded, offsets, totalHeight, MAX_RAIL_TICKS, currentActive);
      setMeasuredTicks((prev) => (prev && sameAnchorRailTicks(prev, next) ? prev : next));
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(runMeasure);
    };
    schedule();
    const el = scrollContainer.current;
    const observer = el && typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    if (el) observer?.observe(el);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [scrollContainer, sampledSignature, loadedSignature, sampledAnchors.length]);

  const ticks = useMemo(() => {
    if (!measuredTicks || measuredTicks.length !== fallbackTicks.length) return fallbackTicks;
    for (let i = 0; i < measuredTicks.length; i += 1) {
      if (measuredTicks[i].anchor.id !== fallbackTicks[i].anchor.id) return fallbackTicks;
    }
    return measuredTicks;
  }, [measuredTicks, fallbackTicks]);
  if (ticks.length === 0) return null;
  const openHover = (id: string) => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setHoveredId(id);
  };
  const scheduleClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setHoveredId(null);
    }, 160);
  };

  const hoveredTick = hoveredId ? ticks.find((t) => t.anchor.id === hoveredId) ?? null : null;
  const hoveredTag = hoveredTick ? resolveInputTag(hoveredTick.anchor.input_tag, tags) : null;
  const hoveredTone = hoveredTag ? INPUT_TAG_TONE_STYLES[hoveredTag.tone] : INPUT_TAG_TONE_STYLES.amber;

  return (
    <aside
      aria-label="Needs-you chat anchor minimap"
      className="pointer-events-none absolute inset-y-4 right-1.5 z-20 hidden w-5 flex-col items-end justify-center @md:flex"
    >
      <div className="pointer-events-auto relative h-[min(22rem,78%)] w-5">
        <span aria-hidden="true" className="absolute inset-y-0 right-1.5 w-0.5 rounded-full bg-w-line/55" />
        {ticks.map((tick) => {
          const current = tick.anchor.id === activeId || tick.anchor.id === hoveredId;
          const resolved = resolveInputTag(tick.anchor.input_tag, tags);
          const tone = resolved ? INPUT_TAG_TONE_STYLES[resolved.tone] : INPUT_TAG_TONE_STYLES.amber;
          return (
            <button
              key={tick.anchor.id}
              type="button"
              aria-label={`Jump to ${resolved ? `${resolved.label}: ` : ""}${cleanAnchorLabel(tick.anchor.input_label)}`}
              style={{ top: `${(tick.position * 100).toFixed(2)}%` }}
              onMouseEnter={() => openHover(tick.anchor.id)}
              onMouseLeave={scheduleClose}
              onFocus={() => openHover(tick.anchor.id)}
              onBlur={scheduleClose}
              onClick={() => onJump(tick.anchor)}
              className={cn(
                "group absolute right-0 flex h-4 w-5 -translate-y-1/2 items-center justify-end pr-0.5 outline-hidden",
                FOCUS,
              )}
            >
              <span
                className={cn(
                  "block h-px w-3.5 origin-right transition-transform duration-150 ease-w-out motion-reduce:transition-none",
                  current ? cn("scale-x-100", tone.tickActive) : cn("scale-x-[0.7] group-hover:scale-x-100", tone.tick),
                )}
              />
            </button>
          );
        })}

        {hoveredTick && (
          <div
            role="dialog"
            aria-label={cleanAnchorLabel(hoveredTick.anchor.input_label)}
            style={{ top: `${(Math.min(0.84, Math.max(0.16, hoveredTick.position)) * 100).toFixed(2)}%` }}
            onMouseEnter={() => openHover(hoveredTick.anchor.id)}
            onMouseLeave={scheduleClose}
            className={cn(LIFT, "absolute right-full mr-2 w-72 -translate-y-1/2 rounded-lg bg-w-paper p-3")}
          >
            <div className="flex items-baseline justify-between gap-2">
              {hoveredTag ? (
                <span className={cn("font-mono text-w-2xs font-medium", hoveredTone.text)}>
                  {hoveredTag.label}
                </span>
              ) : (
                <span className="font-mono text-w-2xs font-medium text-w-warn">Needs you</span>
              )}
              <span className="shrink-0 text-w-2xs text-w-muted">
                {anchorRelativeTime(hoveredTick.anchor.created_at)}
              </span>
            </div>
            <p className="mt-0.5 truncate text-w-xs font-semibold text-w-strong">
              {cleanAnchorLabel(hoveredTick.anchor.input_label)}
            </p>
            {hoveredTick.anchor.excerpt && (
              <p className="mt-1 line-clamp-2 text-w-xs leading-snug text-w-text2">
                {plainExcerpt(hoveredTick.anchor.excerpt)}
              </p>
            )}
            <div className="mt-2.5 flex items-center gap-1.5 border-t border-w-line/60 pt-2">
              <button
                type="button"
                onClick={() => {
                  setHoveredId(null);
                  onJump(hoveredTick.anchor);
                }}
                className={cn(BTN_SECONDARY_SM, "h-6.5! px-2! text-w-2xs!")}
              >
                Jump
              </button>
              <button
                type="button"
                onClick={() => {
                  setHoveredId(null);
                  onQuote(hoveredTick.anchor);
                }}
                className={cn(BTN_SECONDARY_SM, "h-6.5! px-2! text-w-2xs!")}
              >
                <Quotes size={11} weight="bold" />
                Quote & reply
              </button>
              <button
                type="button"
                aria-label="Dismiss input request"
                onClick={() => {
                  setHoveredId(null);
                  onDismiss(hoveredTick.anchor);
                }}
                className={cn(
                  "ml-auto inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-w-2xs font-medium text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong motion-reduce:transition-none",
                  FOCUS,
                )}
              >
                <X size={11} weight="bold" />
                Dismiss
              </button>
            </div>
            <div className="mt-1.5 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setHoveredId(null);
                  openInputTagsSettings();
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded text-w-2xs text-w-muted transition-colors duration-150 ease-w-out hover:text-w-strong motion-reduce:transition-none",
                  FOCUS,
                )}
              >
                <SlidersHorizontal size={10} weight="bold" />
                Manage tags
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
});

export function MessageInputFooter({
  message,
  tags,
  busy = false,
  onQuote,
  onApprove,
  onDismiss,
}: {
  message: AgentMessage;
  tags: readonly InputTag[];
  busy?: boolean;
  onQuote: (message: AgentMessage) => void;
  onApprove?: (message: AgentMessage, answer: string) => void;
  onDismiss: (message: AgentMessage) => void;
}) {
  const approval = messageApprovalChoice(message);
  const label = cleanAnchorLabel(message.input_label);
  const resolved = resolveInputTag(message.input_tag, tags);
  const tone = resolved ? INPUT_TAG_TONE_STYLES[resolved.tone] : INPUT_TAG_TONE_STYLES.amber;

  return (
    <div
      data-needs-input-footer={message.id}
      className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-w-line/55 pt-2"
    >
      <span className={cn("mr-1 inline-flex min-w-0 items-center gap-1.5 text-w-2xs font-medium", tone.text)}>
        <ArrowBendUpLeft size={12} weight="bold" className="shrink-0" />
        {resolved && <span className="shrink-0 font-mono">{resolved.label}:</span>}
        <span className="truncate text-w-strong">{label}</span>
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => onQuote(message)}
        className={cn(BTN_SECONDARY_SM, "h-6.5! px-2! text-w-2xs!")}
      >
        <Quotes size={11} weight="bold" />
        Quote & reply
      </button>
      {approval && onApprove && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onApprove(message, approval.answer)}
          className={cn(BTN_SECONDARY_SM, "h-6.5! px-2! text-w-2xs!")}
        >
          <Check size={11} weight="bold" />
          {approval.label}
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => onDismiss(message)}
        className={cn(
          "ml-auto inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-w-2xs font-medium text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong disabled:opacity-50 motion-reduce:transition-none",
          FOCUS,
        )}
      >
        <X size={11} weight="bold" />
        Dismiss
      </button>
    </div>
  );
}

export function ChatAnchorUndoToast({
  label,
  onUndo,
  onClose,
}: {
  label: string;
  onUndo: () => void;
  onClose: () => void;
}) {
  return (
    <div
      role="status"
      className="pointer-events-auto absolute bottom-3 right-4 z-30 flex items-center gap-2 rounded-lg border border-w-line2 bg-w-paper px-3 py-1.5 text-w-xs text-w-text shadow-md"
    >
      <span className="max-w-48 truncate">Dismissed &ldquo;{cleanAnchorLabel(label)}&rdquo;</span>
      <button
        type="button"
        onClick={onUndo}
        className={cn(
          "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-w-xs font-semibold text-w-strong transition-colors duration-150 ease-w-out hover:bg-w-sand motion-reduce:transition-none",
          FOCUS,
        )}
      >
        <ArrowCounterClockwise size={12} weight="bold" />
        Undo
      </button>
      <button
        type="button"
        aria-label="Close notice"
        onClick={onClose}
        className={cn(
          "inline-flex h-5 w-5 items-center justify-center rounded text-w-muted hover:bg-w-sand hover:text-w-strong",
          FOCUS,
        )}
      >
        <X size={11} weight="bold" />
      </button>
    </div>
  );
}

export function InputTagsSettingsSection({ canWrite }: { canWrite: boolean }) {
  const [tags, setTags] = useState<InputTag[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newTone, setNewTone] = useState<InputTagTone>("amber");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");

  const notifyChanged = () => window.dispatchEvent(new Event(INPUT_TAGS_CHANGED));

  const load = useCallback(() => {
    void worldApi
      .inputTags()
      .then((list) => {
        setTags(list);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const addTag = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = newLabel.trim();
    if (!label || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await worldApi.createInputTag({ label, tone: newTone });
      setTags((cur) => [...cur, created]);
      setNewLabel("");
      notifyChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add that tag.");
    } finally {
      setSaving(false);
    }
  };

  const commitRename = async (tag: InputTag) => {
    const label = editLabel.trim();
    setEditingId(null);
    if (!label || label === tag.label) return;
    setError(null);
    try {
      const updated = await worldApi.updateInputTag(tag.id, { label });
      setTags((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
      notifyChanged();
    } catch {
      setError("Could not rename that tag.");
    }
  };

  const changeTone = async (tag: InputTag, tone: InputTagTone) => {
    if (tag.tone === tone) return;
    setError(null);
    setTags((cur) => cur.map((t) => (t.id === tag.id ? { ...t, tone } : t)));
    try {
      const updated = await worldApi.updateInputTag(tag.id, { tone });
      setTags((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
      notifyChanged();
    } catch {
      load();
      setError("Could not update that tag tone.");
    }
  };

  const move = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= tags.length) return;
    const next = [...tags];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setTags(next);
    try {
      const saved = await worldApi.reorderInputTags(next.map((t) => t.id));
      setTags(saved);
      notifyChanged();
    } catch {
      load();
    }
  };

  const remove = async (id: string) => {
    setError(null);
    setTags((cur) => cur.filter((t) => t.id !== id));
    try {
      await worldApi.deleteInputTag(id);
      notifyChanged();
    } catch {
      load();
      setError("Could not remove that tag.");
    }
  };

  return (
    <div id="world-input-tags">
      <SettingsGroup
        title="Needs-you tags"
        description="What agents can flag as needing you."
      >
        <SettingsCard rows>
          {loaded && tags.length === 0 && (
            <div className="px-4 py-3 text-w-sm text-w-muted">
              No tags yet.
            </div>
          )}
          {tags.map((tag, index) => {
            const tone = INPUT_TAG_TONE_STYLES[tag.tone];
            const editing = editingId === tag.id;
            return (
              <div key={tag.id} className="flex flex-wrap items-center gap-2.5 px-4 py-2.5">
                <span aria-hidden="true" className={cn("h-0.5 w-3 shrink-0 rounded-full", tone.swatch)} />
                {editing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void commitRename(tag);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5"
                  >
                    <input
                      autoFocus
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      onBlur={() => void commitRename(tag)}
                      aria-label={`Rename ${tag.label}`}
                      className={cn(INPUT, "h-7 min-w-0 flex-1 py-0 text-w-sm")}
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    disabled={!canWrite}
                    onClick={() => {
                      setEditingId(tag.id);
                      setEditLabel(tag.label);
                    }}
                    className={cn(
                      "min-w-0 flex-1 truncate rounded px-1 py-0.5 text-left text-w-sm font-medium text-w-strong transition-colors duration-150 ease-w-out hover:bg-w-sand disabled:hover:bg-transparent motion-reduce:transition-none",
                      FOCUS,
                    )}
                  >
                    {tag.label}
                  </button>
                )}
                <span className="shrink-0 font-mono text-w-2xs text-w-muted">{tag.slug}</span>
                {canWrite && (
                  <div className="flex shrink-0 items-center gap-1">
                    <div role="group" aria-label={`Tone for ${tag.label}`} className="mr-1 flex items-center gap-1">
                      {INPUT_TAG_TONE_ORDER.map((candidate) => {
                        const style = INPUT_TAG_TONE_STYLES[candidate];
                        const active = tag.tone === candidate;
                        return (
                          <button
                            key={candidate}
                            type="button"
                            aria-label={`${INPUT_TAG_TONE_LABELS[candidate]} tone`}
                            aria-pressed={active}
                            title={INPUT_TAG_TONE_LABELS[candidate]}
                            onClick={() => void changeTone(tag, candidate)}
                            className={cn(
                              "flex h-5 w-5 items-center justify-center rounded-md border transition-colors duration-150 ease-w-out motion-reduce:transition-none",
                              active ? "border-w-strong bg-w-sand" : "border-transparent hover:border-w-line2",
                              FOCUS,
                            )}
                          >
                            <span aria-hidden="true" className={cn("h-0.5 w-3 rounded-full", style.swatch)} />
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label={`Move ${tag.label} up`}
                      onClick={() => void move(index, -1)}
                      className={cn(
                        "inline-flex h-6 w-6 items-center justify-center rounded-md text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong disabled:opacity-30 motion-reduce:transition-none",
                        FOCUS,
                      )}
                    >
                      <ArrowUp size={12} weight="bold" />
                    </button>
                    <button
                      type="button"
                      disabled={index === tags.length - 1}
                      aria-label={`Move ${tag.label} down`}
                      onClick={() => void move(index, 1)}
                      className={cn(
                        "inline-flex h-6 w-6 items-center justify-center rounded-md text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-strong disabled:opacity-30 motion-reduce:transition-none",
                        FOCUS,
                      )}
                    >
                      <ArrowDown size={12} weight="bold" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${tag.label}`}
                      onClick={() => void remove(tag.id)}
                      className={cn(
                        "inline-flex h-6 w-6 items-center justify-center rounded-md text-w-muted transition-colors duration-150 ease-w-out hover:bg-w-sand hover:text-w-danger motion-reduce:transition-none",
                        FOCUS,
                      )}
                    >
                      <Trash size={12} weight="bold" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {canWrite && (
            <form onSubmit={(e) => void addTag(e)} className="flex flex-wrap items-center gap-2 bg-w-card/40 px-4 py-2.5">
              <input
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Add a tag (e.g. Slack reply, PR review)"
                aria-label="New Needs-you tag label"
                className={cn(INPUT, "h-8 min-w-44 flex-1 py-0 text-w-sm")}
              />
              <div role="group" aria-label="New tag tone" className="flex items-center gap-1">
                {INPUT_TAG_TONE_ORDER.map((candidate) => {
                  const style = INPUT_TAG_TONE_STYLES[candidate];
                  const active = newTone === candidate;
                  return (
                    <button
                      key={candidate}
                      type="button"
                      aria-label={`${INPUT_TAG_TONE_LABELS[candidate]} tone`}
                      aria-pressed={active}
                      title={INPUT_TAG_TONE_LABELS[candidate]}
                      onClick={() => setNewTone(candidate)}
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-md border transition-colors duration-150 ease-w-out motion-reduce:transition-none",
                        active ? "border-w-strong bg-w-sand" : "border-transparent hover:border-w-line2",
                        FOCUS,
                      )}
                    >
                      <span aria-hidden="true" className={cn("h-0.5 w-3 rounded-full", style.swatch)} />
                    </button>
                  );
                })}
              </div>
              <button
                type="submit"
                disabled={!newLabel.trim() || saving}
                className={cn(BTN_PRIMARY_SM, "h-8! shrink-0")}
              >
                <Plus size={12} weight="bold" />
                Add tag
              </button>
            </form>
          )}
        </SettingsCard>
        {error && <p className="mt-1.5 text-w-xs font-medium text-w-danger">{error}</p>}
      </SettingsGroup>
    </div>
  );
}
