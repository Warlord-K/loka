"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { User, UsersThree } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { SEGMENT_SPRING } from "./motion";
import { SEGMENT, SEGMENT_OFF } from "./styles";
import type { TaskBrief, WorldAgent, WorldItem } from "@/lib/world";

export type ScopeView = "agents" | "tasks" | "lists" | "pages";

const VIEWS: ScopeView[] = ["agents", "tasks", "lists", "pages"];
const LEGACY_KEY = "world.everyone";
const keyFor = (view: ScopeView) => `${LEGACY_KEY}.${view}`;
const listeners = new Set<() => void>();
const cache = new Map<ScopeView, boolean>();

function read(view: ScopeView): boolean {
  const hit = cache.get(view);
  if (hit !== undefined) return hit;
  let value = false;
  try {
    const own = window.localStorage.getItem(keyFor(view));
    value = own === null ? window.localStorage.getItem(LEGACY_KEY) === "1" : own === "1";
  } catch {}
  cache.set(view, value);
  return value;
}

export function everyoneNow(view: ScopeView): boolean {
  return typeof window === "undefined" ? false : read(view);
}

export function setEveryone(view: ScopeView | "all", next: boolean) {
  for (const v of view === "all" ? VIEWS : [view]) {
    cache.set(v, next);
    try {
      window.localStorage.setItem(keyFor(v), next ? "1" : "0");
    } catch {}
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEveryone(view: ScopeView): boolean {
  return useSyncExternalStore(subscribe, () => read(view), () => false);
}

export function useEveryoneEverywhere(): boolean {
  return useSyncExternalStore(subscribe, () => VIEWS.every(read), () => false);
}

export function ownsAgent(agent: Pick<WorldAgent, "owner_user_id"> | undefined, meId: string | null | undefined): boolean {
  return !agent || !meId || !agent.owner_user_id || agent.owner_user_id === meId;
}

export function ownsItem(item: Pick<WorldItem, "owner_user_id">, meId: string | null | undefined): boolean {
  return !meId || !item.owner_user_id || item.owner_user_id === meId;
}

export function ownsQuest(task: TaskBrief, byId: Map<string, WorldAgent>, meId: string | null | undefined): boolean {
  if (!meId) return true;
  if (task.user_id === meId || task.assignee_user_id === meId) return true;
  const agent = task.assigned_agent_id ? byId.get(task.assigned_agent_id) : undefined;
  if (agent) return ownsAgent(agent, meId);
  return !task.user_id && !task.assignee_user_id;
}

const GLIDE = SEGMENT_SPRING;
const ENTER = {
  initial: { opacity: 0, transform: "scale(0.96)" },
  animate: { opacity: 1, transform: "scale(1)", transition: { type: "spring", bounce: 0, visualDuration: 0.2, opacity: { duration: 0.14, ease: "linear" } } },
  exit: { opacity: 0, transform: "scale(0.98)", transition: { duration: 0.1, ease: [0.23, 1, 0.32, 1] } },
} as const;

export function ScopeToggle({ view, others, className, labelClassName }: { view: ScopeView; others: number; className?: string; labelClassName?: string }) {
  const all = useEveryone(view);
  const id = useId();
  const [touched, setTouched] = useState(false);
  const shown = others > 0 || touched;
  const choose = (next: boolean) => {
    setTouched(true);
    if (next !== all) setEveryone(view, next);
  };
  const segment = (on: boolean) =>
    cn(
      "relative isolate inline-flex h-full select-none items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-w-xs font-semibold transition-[color,transform,translate,scale,rotate] duration-200 ease-w-out active:scale-[0.96] active:duration-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal motion-reduce:transform-none @md:px-2.5",
      on ? "text-w-oninvert" : SEGMENT_OFF,
    );
  const pill = (
    <motion.span layoutId={`scope-pill-${id}`} layoutDependency={all} transition={GLIDE} aria-hidden className="absolute inset-0 -z-10 rounded-md bg-w-invert" />
  );
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.div
          key="scope"
          {...ENTER}
          role="group"
          aria-label="Whose things to show"
          className={cn(SEGMENT, "h-8 shrink-0 origin-right items-stretch touch:h-10", className)}
        >
          <button type="button" aria-pressed={!all} onClick={() => choose(false)} title="Show only yours" className={segment(!all)}>
            {!all && pill}
            <User size={14} weight="bold" className="relative" />
            <span className={cn("relative", labelClassName)}>Mine</span>
          </button>
          <button
            type="button"
            aria-pressed={all}
            onClick={() => choose(true)}
            title={others ? `Show everyone's, ${others} more from your team` : "Show everyone's"}
            className={segment(all)}
          >
            {all && pill}
            <UsersThree size={14} weight="bold" className="relative" />
            <span className={cn("relative", labelClassName)}>Everyone&apos;s</span>
            {others > 0 && (
              <span className={cn("relative min-w-5 rounded px-1 text-center text-w-3xs font-semibold tabular-nums transition-colors duration-200", all ? "bg-w-oninvert/15 text-w-oninvert" : "bg-w-sand text-w-text2")}>
                {others}
              </span>
            )}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
