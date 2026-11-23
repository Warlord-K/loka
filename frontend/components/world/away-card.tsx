"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, CalendarDots, CheckCircle, ChatCircleDots, FileText, Scroll, WarningCircle } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, type WorldAgent } from "@/lib/world";
import { AWAY_AFTER_MS, LAST_SEEN_PREFIX, awayFor, awaySince, awayWorthShowing, questLine, routineLine, suggestedTodos, type AwaySummary, type SuggestedTodo } from "@/lib/away";
import { BTN_PRIMARY, BTN_SECONDARY_SM, MODAL, SCRIM } from "./styles";
import { MODAL_MOTION, SCRIM_MOTION } from "./motion";

const SEEN_EVERY_MS = 60_000;

function readSeen(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? Number(raw) : null;
  } catch {
    return null;
  }
}

function writeSeen(key: string) {
  try {
    window.localStorage.setItem(key, String(Date.now()));
  } catch {}
}

export function AwayCard({ meId, agents, ready }: { meId: string | null; agents: WorldAgent[]; ready: boolean }) {
  const [away, setAway] = useState<{ since: number; summary: AwaySummary | null; todos: SuggestedTodo[] } | null>(null);
  const [decided, setDecided] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!meId || !ready) return;
    const key = `${LAST_SEEN_PREFIX}${meId}`;
    const since = awaySince(readSeen(key), Date.now());
    writeSeen(key);
    let live = true;
    if (since !== null) {
      void Promise.all([worldApi.away(new Date(since).toISOString()).catch(() => null), worldApi.todos().catch(() => [])]).then(([summary, todos]) => {
        if (!live) return;
        const offered = suggestedTodos(todos);
        if (awayWorthShowing(summary, offered)) setAway({ since, summary, todos: offered });
      });
    }
    const beat = window.setInterval(() => {
      if (!document.hidden) writeSeen(key);
    }, SEEN_EVERY_MS);
    const onHide = () => writeSeen(key);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      live = false;
      window.clearInterval(beat);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
    };
  }, [meId, ready]);

  if (!away) return null;
  const name = (id: string | null) => agents.find((a) => a.id === id)?.name ?? "An agent";
  const close = () => setAway(null);
  const open = (event: string, detail: unknown) => {
    close();
    window.dispatchEvent(new CustomEvent(event, { detail }));
  };
  const approve = async (todo: SuggestedTodo) => {
    setBusy(todo.id);
    try {
      await worldApi.decideTodo(todo.id, 0);
      setDecided((cur) => new Set(cur).add(todo.id));
    } catch {
    } finally {
      setBusy(null);
    }
  };
  const summary = away.summary;
  const gone = awayFor(Math.max(AWAY_AFTER_MS, Date.now() - away.since));

  return (
    <motion.div {...SCRIM_MOTION} className={cn(SCRIM, "z-[60]")} onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <motion.section {...MODAL_MOTION} role="dialog" aria-label="While you were away" className={cn(MODAL, "max-h-[85vh] max-w-xl p-5")}>
        <h2 className="font-[family-name:var(--font-pixel)] text-w-lg">While you were away</h2>
        <p className="mt-0.5 text-w-sm text-w-text2">Here is what your agents did in the last {gone}.</p>

        {away.todos.length > 0 && (
          <Section icon={<CheckCircle size={16} weight="duotone" />} title="Waiting for your okay">
            {away.todos.map((todo) => (
              <li key={todo.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">{todo.text}</span>
                {decided.has(todo.id) ? (
                  <span className="text-w-sm text-w-text2">Done: {todo.action}</span>
                ) : (
                  <button type="button" disabled={busy === todo.id} onClick={() => void approve(todo)} className={BTN_SECONDARY_SM}>
                    {busy === todo.id ? "Sending..." : todo.action}
                  </button>
                )}
              </li>
            ))}
            <li>
              <button type="button" onClick={() => open("world:open-lists", undefined)} className="text-w-sm underline decoration-w-text/30 underline-offset-4 hover:decoration-w-text">
                See all your to-dos
              </button>
            </li>
          </Section>
        )}

        {summary && summary.quests.length > 0 && (
          <Section icon={<Scroll size={16} weight="duotone" />} title="Quests">
            {summary.quests.map((q) => (
              <li key={q.id} className="flex items-center gap-2">
                {q.status === "failed" ? <WarningCircle size={14} weight="bold" className="shrink-0 text-w-danger" /> : null}
                <button type="button" onClick={() => open("world:open-quest", { taskId: q.id, agentId: q.agent_id })} className="min-w-0 flex-1 truncate text-left underline decoration-w-text/30 underline-offset-4 hover:decoration-w-text">
                  {q.title}
                </button>
                <span className="shrink-0 text-w-sm text-w-text2">{questLine(q.status)}</span>
              </li>
            ))}
          </Section>
        )}

        {summary && summary.routines.length > 0 && (
          <Section icon={<CalendarDots size={16} weight="duotone" />} title="Routines and check-ins">
            {summary.routines.map((r) => (
              <li key={`${r.agent_id}:${r.name}`}>{routineLine(r, name(r.agent_id))}</li>
            ))}
          </Section>
        )}

        {summary && summary.reports.length > 0 && (
          <Section icon={<FileText size={16} weight="duotone" />} title="New reports">
            {summary.reports.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => open("world:open-report", { id: r.id })} className="text-left underline decoration-w-text/30 underline-offset-4 hover:decoration-w-text">
                  {r.title}
                </button>
              </li>
            ))}
          </Section>
        )}

        {summary && summary.messages.length > 0 && (
          <Section icon={<ChatCircleDots size={16} weight="duotone" />} title="Messages">
            {summary.messages.map((m) => (
              <li key={m.agent_id}>
                <button type="button" onClick={() => open("world:open-agent", { id: m.agent_id })} className="text-left underline decoration-w-text/30 underline-offset-4 hover:decoration-w-text">
                  {name(m.agent_id)} wrote {m.messages === 1 ? "once" : `${m.messages} times`}
                </button>
              </li>
            ))}
          </Section>
        )}

        <div className="mt-5 flex justify-end">
          <button type="button" onClick={close} className={BTN_PRIMARY}>
            Got it <ArrowRight size={14} weight="bold" />
          </button>
        </div>
      </motion.section>
    </motion.div>
  );
}

function Section({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="flex items-center gap-1.5 text-w-sm font-semibold text-w-text2">
        {icon}
        {title}
      </h3>
      <ul className="mt-1.5 space-y-1.5 text-w-base">{children}</ul>
    </section>
  );
}
