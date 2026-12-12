"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { reportsApi } from "@/lib/reports";
import { cursorActivity } from "@/lib/canvas-cursors";
import { activeAgents, AGENT_HERE_MS, forgetPerson, hearPresence, hereLabel, nextExpiry, presenceSignal, pruneRoster, rosterList, seedRoster, type Roster } from "@/lib/here-now";
import { SIGNAL_EVENT, type WorldAgent, type WorldEvent } from "@/lib/world";
import { AgentFace, PersonAvatar } from "./channel-ui";
import { POPOVER_MOTION } from "./motion";
import { EASE, FOCUS } from "./styles";

const SHOWN = 4;

export function HereNow({ reportId, meId, agents }: { reportId: string; meId: string | null; agents: WorldAgent[] }) {
  const [roster, setRoster] = useState<Roster>(() => new Map());
  const [seenAgents, setSeenAgents] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const meRef = useRef(meId);
  meRef.current = meId;

  useEffect(() => {
    setRoster(new Map());
    setSeenAgents(new Map());
    let live = true;
    const seed = () =>
      reportsApi
        .here(reportId)
        .then((r) => live && setRoster((current) => seedRoster(current, r.here, meRef.current, Date.now())))
        .catch(() => undefined);
    void seed();
    const onSignal = (e: Event) => {
      const signal = presenceSignal((e as CustomEvent<WorldEvent>).detail, reportId, meRef.current);
      if (signal) setRoster((current) => hearPresence(current, signal, Date.now()));
    };
    const onEvent = (e: Event) => {
      const ev = (e as CustomEvent<WorldEvent>).detail;
      if (ev.type === "report.unshared" && ev.payload.report_id === reportId && typeof ev.payload.user_id === "string") {
        const gone = ev.payload.user_id;
        setRoster((current) => forgetPerson(current, gone));
        return;
      }
      const hit = cursorActivity(ev, reportId);
      if (hit) setSeenAgents((current) => new Map(current).set(hit.actor, Date.now()));
    };
    window.addEventListener(SIGNAL_EVENT, onSignal);
    window.addEventListener("world-event", onEvent);
    window.addEventListener("world-reconnected", seed);
    return () => {
      live = false;
      window.removeEventListener(SIGNAL_EVENT, onSignal);
      window.removeEventListener("world-event", onEvent);
      window.removeEventListener("world-reconnected", seed);
    };
  }, [reportId]);

  useEffect(() => {
    const now = Date.now();
    const pruned = pruneRoster(roster, now);
    if (pruned !== roster) {
      setRoster(pruned);
      return;
    }
    const waits = [nextExpiry(roster, now), ...[...seenAgents.values()].map((at) => Math.max(0, AGENT_HERE_MS - (now - at)))].filter((n): n is number => n !== null);
    if (!waits.length) return;
    const timer = window.setTimeout(() => setTick((n) => n + 1), Math.min(...waits) + 50);
    return () => window.clearTimeout(timer);
  }, [roster, seenAgents, tick]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  const people = rosterList(roster);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const working = activeAgents(seenAgents, Date.now()).map((id) => byId.get(id)).filter((a): a is WorldAgent => Boolean(a));
  if (!people.length && !working.length) return null;
  const label = people.length ? hereLabel(people) : `Agents at work: ${working.map((a) => a.name).join(", ")}`;

  return (
    <div ref={box} className="pointer-events-auto relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={label}
        title={label}
        className={cn("flex h-8 items-center gap-1.5 rounded-lg border-2 border-w-ink bg-w-paper/95 px-1.5 shadow-[0_3px_0_rgb(var(--w-ink))] transition-colors hover:bg-w-sand pointer-coarse:h-10", EASE, FOCUS)}
      >
        {people.length > 0 && (
          <span className="flex items-center -space-x-1.5">
            {people.slice(0, SHOWN).map((p) => (
              <PersonAvatar key={p.userId} id={p.userId} name={p.name} size={24} className="ring-2 ring-w-paper" />
            ))}
          </span>
        )}
        {people.length > SHOWN && <span className="text-w-2xs font-semibold tabular-nums text-w-text2">+{people.length - SHOWN}</span>}
        {working.length > 0 && (
          <span className={cn("flex items-center -space-x-1.5", people.length > 0 && "border-l-2 border-w-line pl-1.5")}>
            {working.slice(0, 3).map((a) => (
              <AgentFace key={a.id} agent={a} size={22} rounded="rounded-md" />
            ))}
          </span>
        )}
        <span className="hidden pr-1 text-w-xs font-semibold text-w-text2 @2xl/board:inline">{people.length ? `${people.length} here` : "Agents"}</span>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div {...POPOVER_MOTION} className="absolute right-0 top-full z-30 mt-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-lg border-2 border-w-ink bg-w-paper p-2 shadow-[0_3px_0_rgb(var(--w-ink))] motion-reduce:transition-none">
            {people.length > 0 && (
              <>
                <h3 className="px-1.5 pb-1 text-w-xs font-semibold text-w-muted">Here now</h3>
                <ul className="space-y-0.5">
                  {people.map((p) => (
                    <li key={p.userId} className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1">
                      <PersonAvatar id={p.userId} name={p.name} size={24} />
                      <span className="min-w-0 flex-1 truncate text-w-sm text-w-strong">{p.name}</span>
                      {p.tabs > 1 && <span className="shrink-0 text-w-2xs text-w-muted">{p.tabs} tabs</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {working.length > 0 && (
              <>
                <h3 className={cn("px-1.5 pb-1 text-w-xs font-semibold text-w-muted", people.length > 0 && "mt-2 border-t-2 border-w-line pt-2")}>Agents at work</h3>
                <ul className="space-y-0.5">
                  {working.map((a) => (
                    <li key={a.id} className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1">
                      <AgentFace agent={a} size={24} rounded="rounded-md" />
                      <span className="min-w-0 flex-1 truncate text-w-sm text-w-strong">{a.name}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
