"use client";

import { useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import type { WorldAgent, WorldEvent } from "@/lib/world";
import { AgentFace } from "./channel-ui";
import { EASE_SMOOTH } from "./motion";
import { ThoughtMatrix } from "./thought-matrix";
import { Shimmer } from "./work-ui";

export const TYPING_EVENT = "world-typing";
const TTL_MS = 180_000;

interface Typist {
  agentId: string;
  name: string;
  channelId: string | null;
  replyTo: number | null;
  until: number;
}

let typists: Typist[] = [];
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let attached = false;

function publish(next: Typist[]) {
  if (next === typists) return;
  typists = next;
  schedulePrune();
  listeners.forEach((l) => l());
}

function schedulePrune() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!typists.length) return;
  const soonest = Math.min(...typists.map((t) => t.until));
  timer = setTimeout(() => publish(typists.filter((t) => t.until > Date.now())), Math.max(250, soonest - Date.now()));
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}

function without(match: (t: Typist) => boolean) {
  if (typists.some(match)) publish(typists.filter((t) => !match(t)));
}

function onTyping(ev: WorldEvent) {
  const agentId = ev.agent_id;
  if (!agentId) return;
  const channelId = str(ev.payload.channel_id);
  const replyTo = typeof ev.payload.reply_to === "number" ? ev.payload.reply_to : null;
  const same = (t: Typist) => t.agentId === agentId && t.channelId === channelId && t.replyTo === replyTo;
  if (ev.payload.typing !== true) return without(same);
  const typist = { agentId, channelId, replyTo, name: str(ev.payload.agent) ?? "An agent", until: Date.now() + TTL_MS };
  publish([...typists.filter((t) => !same(t)), typist]);
}

function onWorld(ev: WorldEvent) {
  const agentId = ev.agent_id;
  if (ev.type === "agent.progress" && agentId && typists.some((t) => t.agentId === agentId)) {
    publish(typists.map((t) => (t.agentId === agentId ? { ...t, until: Date.now() + TTL_MS } : t)));
    return;
  }
  if (ev.type === "message.created" && agentId && ev.payload.author_kind === "agent" && !ev.payload.author_agent_id) {
    return without((t) => t.agentId === agentId && t.channelId === null);
  }
  const author = str(ev.payload.author_agent_id);
  const channelId = str(ev.payload.channel_id);
  if (ev.type === "channel.message" && author && channelId) without((t) => t.agentId === author && t.channelId === channelId);
}

function attach() {
  if (attached || typeof window === "undefined") return;
  attached = true;
  window.addEventListener(TYPING_EVENT, (e) => onTyping((e as CustomEvent<WorldEvent>).detail));
  window.addEventListener("world-event", (e) => onWorld((e as CustomEvent<WorldEvent>).detail));
}

function subscribe(listener: () => void) {
  attach();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => typists;
const empty: Typist[] = [];
const serverSnapshot = () => empty;

export function typingText(names: string[]): string {
  if (names.length === 1) return `${names[0]} is typing`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing`;
  return `${names.length} agents are typing`;
}

function TypingWords({ names, owners }: { names: string[]; owners: (string | null)[] }) {
  const verb = names.length === 1 ? "is typing" : "are typing";
  return (
    <span className="min-w-0 truncate text-w-text2">
      {names.length <= 2 ? (
        names.map((name, i) => (
          <span key={name}>
            {i > 0 && " and "}
            {owners[i] && <span className="text-w-muted">{owners[i]}&apos;s </span>}
            <b className="font-semibold text-w-text">{name}</b>
          </span>
        ))
      ) : (
        <b className="font-semibold text-w-text">{names.length} agents</b>
      )}{" "}
      <Shimmer>{verb}</Shimmer>
    </span>
  );
}

export function TypingLine({ agentId, channelId, replyTo = null, agents, ownerOf, idle, className }: { agentId?: string; channelId?: string; replyTo?: number | null; agents?: WorldAgent[]; ownerOf?: (agentId: string) => string | null; idle?: React.ReactNode; className?: string }) {
  const all = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const here = all.filter((t) => (channelId ? t.channelId === channelId && t.replyTo === replyTo : t.channelId === null && t.agentId === agentId));
  const names = here.map((t) => t.name);
  const faces = agents ? here.map((t) => agents.find((a) => a.id === t.agentId)).filter((a): a is WorldAgent => !!a).slice(0, 3) : [];
  const owners = here.map((t) => ownerOf?.(t.agentId) ?? null);
  const key = names.map((n, i) => `${owners[i] ?? ""}:${n}`).join("|");
  const open = names.length > 0 || !!idle;
  return (
    <div role="status" aria-live="polite" className={cn("relative flex items-center overflow-hidden px-1 text-w-2xs transition-[height,margin] duration-150 ease-w-out", open ? cn("mt-1 h-6", className) : "mt-0 h-0")}>
      <AnimatePresence initial={false} mode="popLayout">
        {names.length === 0 && idle && (
          <motion.span key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="flex min-w-0 items-center">
            {idle}
          </motion.span>
        )}
        {names.length > 0 && (
          <motion.span
            key={key}
            initial={{ opacity: 0, transform: "translateY(4px)" }}
            animate={{ opacity: 1, transform: "translateY(0px)" }}
            exit={{ opacity: 0, transform: "translateY(-3px)" }}
            transition={{ duration: 0.2, ease: EASE_SMOOTH }}
            className="flex min-w-0 items-center gap-1.5"
          >
            {faces.length > 0 && (
              <span className="flex shrink-0 -space-x-1.5">
                {faces.map((agent) => (
                  <AgentFace key={agent.id} agent={agent} size={16} rounded="rounded-[0.3125rem]" className="ring-2 ring-w-paper" />
                ))}
              </span>
            )}
            <ThoughtMatrix mode="badge" badgeVariant="wave" className="size-3" />
            <TypingWords names={names} owners={owners} />
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}
