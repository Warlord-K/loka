"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { scrollWithin } from "@/lib/scroll";
import Glide from "./glide";
import { Keycap } from "./keycap";
import { EASE_SMOOTH } from "./motion";

export interface MentionCandidate {
  key: string;
  handle: string;
  label: string;
  hint: string;
  icon: ReactNode;
  member?: boolean;
  section?: string;
}

export function mentionHandle(name: string): string {
  return name.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
}

const LIMIT = 8;

const PICKER_MOTION = {
  initial: { opacity: 0, transform: "translateY(6px) scale(0.98)" },
  animate: { opacity: 1, transform: "translateY(0px) scale(1)", transition: { type: "spring", bounce: 0, visualDuration: 0.18, opacity: { duration: 0.12, ease: "linear" } } },
  exit: { opacity: 0, transform: "translateY(4px) scale(0.985)", transition: { duration: 0.12, ease: EASE_SMOOTH } },
} as const;

function grouped(list: MentionCandidate[]): MentionCandidate[] {
  const order: string[] = [];
  const bySection = new Map<string, MentionCandidate[]>();
  for (const c of list) {
    const key = c.section ?? "";
    if (!bySection.has(key)) {
      bySection.set(key, []);
      order.push(key);
    }
    bySection.get(key)!.push(c);
  }
  return order.flatMap((key) => bySection.get(key)!);
}

function activeQuery(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const match = /(^|\s)@([a-zA-Z0-9]*)$/.exec(before);
  if (!match) return null;
  return { start: caret - match[2].length - 1, query: match[2].toLowerCase() };
}

export function useMentionPicker({
  value,
  onChange,
  inputRef,
  candidates,
}: {
  value: string;
  onChange: (value: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  candidates: MentionCandidate[];
}) {
  const [moved, setMoved] = useState(0);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setMoved((n) => n + 1));
    };
    el.addEventListener("click", later);
    el.addEventListener("keyup", later);
    el.addEventListener("focus", later);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("click", later);
      el.removeEventListener("keyup", later);
      el.removeEventListener("focus", later);
    };
  }, [inputRef]);

  const placeCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = placeCaret.current;
    const node = inputRef.current;
    if (at === null || !node || node.value !== value) return;
    placeCaret.current = null;
    node.focus();
    node.setSelectionRange(at, at);
  }, [value, inputRef]);

  const el = inputRef.current;
  const caret = el && el.value === value ? (el.selectionStart ?? value.length) : value.length;
  const active = useMemo(() => activeQuery(value, Math.min(caret, value.length)), [value, caret, moved]);
  const matches = useMemo(() => {
    if (!active) return [];
    const q = active.query;
    const scored = candidates
      .map((c) => {
        const label = c.label.toLowerCase();
        const score = !q
          ? 1
          : c.handle.startsWith(q)
            ? 3
            : label.split(/\s+/).some((w) => w.startsWith(q))
              ? 2
              : c.handle.includes(q) || label.includes(q)
                ? 1
                : 0;
        return { c, score: score + (c.member ? 0.5 : 0) };
      })
      .filter((s) => s.score > 0.5 || (!q && s.score > 0));
    scored.sort((a, b) => b.score - a.score || a.c.label.localeCompare(b.c.label));
    return grouped(scored.slice(0, LIMIT).map((s) => s.c));
  }, [active, candidates]);

  const open = !!active && matches.length > 0 && dismissed !== active.start;

  useEffect(() => setIndex(0), [active?.query, active?.start]);

  const pick = useCallback(
    (candidate: MentionCandidate) => {
      if (!active) return;
      const before = value.slice(0, active.start);
      const after = value.slice(active.start + 1 + active.query.length).replace(/^\s*/, "");
      const inserted = `${before}@${candidate.handle} `;
      placeCaret.current = inserted.length;
      onChange(`${inserted}${after}`);
      setMoved((n) => n + 1);
    },
    [active, value, onChange],
  );

  const onKey = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open) return false;
      if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
        e.preventDefault();
        setIndex((i) => (i + 1) % matches.length);
        return true;
      }
      if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
        e.preventDefault();
        setIndex((i) => (i - 1 + matches.length) % matches.length);
        return true;
      }
      if ((e.key === "Tab" || e.key === "Enter") && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        pick(matches[Math.min(index, matches.length - 1)]);
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (active) setDismissed(active.start);
        return true;
      }
      return false;
    },
    [open, matches, index, pick, active],
  );

  const shown = useRef<MentionCandidate[]>([]);
  if (open) shown.current = matches;
  const rows = open ? matches : shown.current;
  const selected = Math.min(index, Math.max(rows.length - 1, 0));
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    scrollWithin(listRef.current?.querySelector('[aria-selected="true"]'), { block: "nearest" });
  }, [open, selected]);
  const sectioned = rows.some((c) => c.section);

  const popover = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="mentions"
          {...PICKER_MOTION}
          className="absolute inset-x-0 bottom-full z-30 mb-2 origin-bottom overflow-hidden rounded-xl border-2 border-w-ink bg-w-paper text-w-text shadow-[0_4px_0_rgb(var(--w-ink)),0_18px_40px_-16px_rgb(0_0_0/0.45)]"
        >
          <div
            ref={listRef}
            role="listbox"
            aria-label="Mention someone"
            className="relative max-h-[min(22rem,45vh)] overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:thin]"
          >
            <Glide target='[role="option"][aria-selected="true"]' className="rounded-lg bg-w-sand shadow-[inset_0_0_0_1px_rgb(var(--w-line2))] duration-150" />
            {rows.map((c, i) => (
              <Fragment key={c.key}>
                {sectioned && c.section && c.section !== rows[i - 1]?.section && (
                  <p className={cn("relative z-[1] px-2.5 pb-1 text-w-2xs font-semibold text-w-muted", i === 0 ? "pt-1" : "pt-2.5")}>{c.section}</p>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === selected}
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== selected && setIndex(i)}
                  onClick={() => pick(c)}
                  className="relative z-[1] flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left outline-none"
                >
                  <span className="flex shrink-0">{c.icon}</span>
                  <span className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="min-w-0 max-w-[70%] shrink-0 truncate text-w-sm font-semibold text-w-strong">{c.label}</span>
                    <span className="min-w-0 flex-1 truncate text-w-xs text-w-muted">@{c.handle}</span>
                  </span>
                  {c.hint && (
                    <span className="hidden max-w-[45%] shrink-0 truncate text-w-2xs text-w-faint @[26rem]/composer:block">{c.hint}</span>
                  )}
                </button>
              </Fragment>
            ))}
          </div>
          <div className="flex items-center gap-3 border-t-2 border-dashed border-w-line2 px-3 py-1.5 text-w-3xs font-medium text-w-muted">
            <span className="flex items-center gap-1"><Keycap size="sm">↑</Keycap><Keycap size="sm">↓</Keycap> to move</span>
            <span className="flex items-center gap-1"><Keycap size="sm">Tab</Keycap> to mention</span>
            <span className="ml-auto hidden items-center gap-1 @[22rem]/composer:flex"><Keycap size="sm">Esc</Keycap> to close</span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return { popover, onKey };
}
