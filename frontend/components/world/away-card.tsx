"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, CalendarDots, CaretRight, Check, CheckCircle, ChatCircleDots, Eye, FileText, Heartbeat, ListChecks, Scroll, WarningCircle } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, type WorldAgent } from "@/lib/world";
import { AWAY_AFTER_MS, LAST_SEEN_PREFIX, awayFor, awaySince, awayWorthShowing, questLine, routineLine, suggestedTodos, type AwaySummary, type SuggestedTodo } from "@/lib/away";
import { BTN_PRIMARY, BTN_SECONDARY_SM, FOCUS, MODAL, PIXEL, SCRIM } from "./styles";
import { AgentFace } from "./channel-ui";
import { CloseButton } from "./settings-shell";
import { escapeTaken, takeEscape } from "@/lib/escape";
import { EASE_SMOOTH, MODAL_MOTION, SCRIM_MOTION } from "./motion";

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
  const [open, setOpen] = useState(false);
  const [decided, setDecided] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const measured = useRef<{ key: string; since: number | null } | null>(null);

  useEffect(() => {
    if (!meId || !ready) return;
    const key = `${LAST_SEEN_PREFIX}${meId}`;
    if (measured.current?.key !== key) measured.current = { key, since: awaySince(readSeen(key), Date.now()) };
    const since = measured.current.since;
    writeSeen(key);
    let live = true;
    if (since !== null) {
      void Promise.all([worldApi.away(new Date(since).toISOString()).catch(() => null), worldApi.todos().catch(() => [])]).then(([summary, todos]) => {
        if (!live) return;
        const offered = suggestedTodos(todos);
        if (!awayWorthShowing(summary, offered)) return;
        setAway({ since, summary, todos: offered });
        setOpen(true);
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

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || escapeTaken(e)) return;
      takeEscape(e);
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const agentOf = (id: string | null) => agents.find((a) => a.id === id) ?? null;
  const name = (id: string | null) => agentOf(id)?.name ?? "An agent";
  const close = () => setOpen(false);
  const go = (event: string, detail: unknown) => {
    close();
    window.dispatchEvent(new CustomEvent(event, { detail }));
  };
  const approve = async (todo: SuggestedTodo) => {
    setBusy(todo.id);
    setFailed(null);
    try {
      await worldApi.decideTodo(todo.id, 0);
      setDecided((cur) => new Set(cur).add(todo.id));
    } catch {
      setFailed(todo.id);
    } finally {
      setBusy(null);
    }
  };
  const summary = away?.summary ?? null;
  const gone = away ? awayFor(Math.max(AWAY_AFTER_MS, Date.now() - away.since)) : "";
  const finished = summary?.quests.filter((q) => q.status === "done").length ?? 0;
  const stats = [
    { label: finished === 1 ? "quest done" : "quests done", value: finished, icon: <Scroll size={15} weight="duotone" /> },
    { label: summary?.reports.length === 1 ? "new report" : "new reports", value: summary?.reports.length ?? 0, icon: <FileText size={15} weight="duotone" /> },
    { label: "messages", value: summary?.messages.reduce((n, m) => n + m.messages, 0) ?? 0, icon: <ChatCircleDots size={15} weight="duotone" /> },
    { label: "need you", value: (away?.todos.length ?? 0) - decided.size, icon: <ListChecks size={15} weight="duotone" />, warm: true },
  ];
  let order = 0;
  const next = () => order++;

  return (
    <AnimatePresence>
      {open && away && (
        <motion.div key="away" {...SCRIM_MOTION} className={cn(SCRIM, "z-[60]")} onPointerDown={(e) => e.target === e.currentTarget && close()}>
          <motion.section {...MODAL_MOTION} role="dialog" aria-modal aria-labelledby="away-title" className={cn(MODAL, "flex max-h-[min(85vh,44rem)] max-w-xl flex-col overflow-hidden")}>
            <header className="flex items-start gap-3 px-5 pb-3 pt-4">
              <span aria-hidden className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-lg border-2 border-w-ink bg-w-lemon text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))]">
                <Eye size={20} weight="duotone" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 id="away-title" className={cn(PIXEL, "text-w-xl leading-tight text-w-strong")}>
                  While you were away
                </h2>
                <p className="mt-1 text-w-sm font-medium text-w-text2">Here is what your agents did in the last {gone}.</p>
              </div>
              <CloseButton onClose={close} className="-mr-1.5 -mt-0.5" />
            </header>

            <div className="grid grid-cols-2 gap-2 px-5 sm:grid-cols-4">
              {stats.map((s, i) => (
                <motion.div
                  key={s.label}
                  initial={{ opacity: 0, transform: "translateY(6px)" }}
                  animate={{ opacity: 1, transform: "translateY(0px)" }}
                  transition={{ duration: 0.32, ease: EASE_SMOOTH, delay: 0.06 + i * 0.035 }}
                  className={cn("rounded-lg border-2 px-2.5 py-2", s.warm && s.value > 0 ? "border-w-warn/55 bg-w-lemon" : "border-w-line bg-w-card")}
                >
                  <span className={cn("flex items-center gap-1 text-w-xs font-medium", s.warm && s.value > 0 ? "text-w-warn" : "text-w-text2")}>
                    {s.icon}
                    <span className="truncate">{s.label}</span>
                  </span>
                  <span className={cn(PIXEL, "mt-1 block text-w-xl tabular-nums leading-none text-w-strong")}>{s.value}</span>
                </motion.div>
              ))}
            </div>

            <div className="mt-3 min-h-0 flex-1 overflow-y-auto border-t border-w-line px-5 pb-4 [scrollbar-width:thin]">
              {away.todos.length > 0 && (
                <Section index={next()} title="Waiting for your okay">
                  {away.todos.map((todo) => {
                    const done = decided.has(todo.id);
                    return (
                      <li key={todo.id} className={cn("mx-2 flex items-center gap-3 rounded-lg border-2 py-2 pl-3 pr-2 transition-colors duration-200", done ? "border-w-ok/40 bg-w-mint/60" : "border-w-line bg-w-card")}>
                        <span className={cn("min-w-0 flex-1 text-w-sm font-medium", done ? "text-w-text2" : "text-w-strong")}>{todo.text}</span>
                        <AnimatePresence mode="popLayout" initial={false}>
                          {done ? (
                            <motion.span
                              key="done"
                              initial={{ opacity: 0, transform: "scale(0.8)" }}
                              animate={{ opacity: 1, transform: "scale(1)" }}
                              transition={{ type: "spring", duration: 0.3, bounce: 0.3 }}
                              className="inline-flex shrink-0 items-center gap-1 text-w-xs font-semibold text-w-ok"
                            >
                              <Check size={13} weight="bold" />
                              {todo.action}
                            </motion.span>
                          ) : (
                            <motion.button
                              key="act"
                              exit={{ opacity: 0, transform: "scale(0.9)", transition: { duration: 0.1 } }}
                              type="button"
                              disabled={busy === todo.id}
                              onClick={() => void approve(todo)}
                              className={cn(BTN_SECONDARY_SM, "max-w-[45%] shrink-0")}
                            >
                              <span className="truncate">{busy === todo.id ? "Sending..." : failed === todo.id ? "Try again" : todo.action}</span>
                            </motion.button>
                          )}
                        </AnimatePresence>
                      </li>
                    );
                  })}
                </Section>
              )}

              {summary && summary.quests.length > 0 && (
                <Section index={next()} title="Quests">
                  {summary.quests.map((q) => (
                    <Row
                      key={q.id}
                      onClick={() => go("world:open-quest", { taskId: q.id, agentId: q.agent_id })}
                      lead={<QuestMark status={q.status} />}
                      title={q.title}
                      meta={questLine(q.status)}
                      tone={q.status === "failed" ? "danger" : q.status === "done" ? "ok" : undefined}
                    />
                  ))}
                </Section>
              )}

              {summary && summary.reports.length > 0 && (
                <Section index={next()} title="New reports">
                  {summary.reports.map((r) => {
                    const by = agentOf(r.author_agent_id);
                    return (
                      <Row
                        key={r.id}
                        onClick={() => go("world:open-report", { id: r.id })}
                        lead={by ? <AgentFace agent={by} size={32} rounded="rounded-lg" /> : <Tile><FileText size={16} weight="duotone" /></Tile>}
                        title={r.title}
                        meta={by ? by.name : undefined}
                      />
                    );
                  })}
                </Section>
              )}

              {summary && summary.messages.length > 0 && (
                <Section index={next()} title="Messages">
                  {summary.messages.map((m) => {
                    const who = agentOf(m.agent_id);
                    return (
                      <Row
                        key={m.agent_id}
                        onClick={() => go("world:open-agent", { id: m.agent_id })}
                        lead={who ? <AgentFace agent={who} size={32} rounded="rounded-lg" /> : <Tile><ChatCircleDots size={16} weight="duotone" /></Tile>}
                        title={name(m.agent_id)}
                        meta={m.messages === 1 ? "1 message" : `${m.messages} messages`}
                      />
                    );
                  })}
                </Section>
              )}

              {summary && summary.routines.length > 0 && (
                <Section index={next()} title="Routines and check-ins">
                  {summary.routines.map((r) => (
                    <li key={`${r.agent_id}:${r.name}`} className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-w-sm font-medium text-w-text">
                      <Tile>{r.heartbeat ? <Heartbeat size={16} weight="duotone" /> : <CalendarDots size={16} weight="duotone" />}</Tile>
                      <span className="min-w-0 flex-1 truncate">{routineLine(r, name(r.agent_id))}</span>
                    </li>
                  ))}
                </Section>
              )}
            </div>

            <footer className="flex items-center gap-3 border-t-2 border-w-line bg-w-sand/40 px-5 py-3">
              {away.todos.length > 0 && (
                <button type="button" onClick={() => go("world:open-lists", undefined)} className="text-w-sm font-medium text-w-text2 underline decoration-w-text2/30 underline-offset-4 transition-[text-decoration-color] hover:decoration-w-text2">
                  See all your to-dos
                </button>
              )}
              <button type="button" onClick={close} className={cn(BTN_PRIMARY, "ml-auto")}>
                Got it <ArrowRight size={14} weight="bold" />
              </button>
            </footer>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Section({ index, title, children }: { index: number; title: string; children: ReactNode }) {
  return (
    <motion.section
      initial={{ opacity: 0, transform: "translateY(8px)" }}
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      transition={{ duration: 0.36, ease: EASE_SMOOTH, delay: 0.12 + index * 0.05 }}
      className="mt-4"
    >
      <h3 className="text-w-sm font-semibold text-w-text">{title}</h3>
      <ul className="-mx-2 mt-1.5 space-y-0.5">{children}</ul>
    </motion.section>
  );
}

function Tile({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-w-sand text-w-text2">
      {children}
    </span>
  );
}

function QuestMark({ status }: { status: string }) {
  if (status === "done")
    return (
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-w-mint text-w-ok">
        <CheckCircle size={16} weight="duotone" />
      </span>
    );
  if (status === "failed")
    return (
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-w-rose text-w-danger">
        <WarningCircle size={16} weight="duotone" />
      </span>
    );
  return (
    <Tile>
      <Scroll size={16} weight="duotone" />
    </Tile>
  );
}

function Row({ onClick, lead, title, meta, tone }: { onClick: () => void; lead: ReactNode; title: string; meta?: string; tone?: "ok" | "danger" }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className={cn("group/row relative flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-w-sand/70", FOCUS)}
      >
        {lead}
        <span className="min-w-0 flex-1 truncate text-w-sm font-semibold text-w-strong">{title}</span>
        {meta && (
          <span
            className={cn(
              "shrink-0 text-w-xs font-semibold transition-transform duration-150 ease-w-out group-hover/row:-translate-x-5 group-focus-visible/row:-translate-x-5 motion-reduce:transition-none",
              tone === "danger" ? "text-w-danger" : tone === "ok" ? "text-w-ok" : "text-w-muted",
            )}
          >
            {meta}
          </span>
        )}
        <CaretRight size={14} weight="bold" className="absolute right-2 top-1/2 -translate-y-1/2 text-w-muted opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 group-focus-visible/row:opacity-100" />
      </button>
    </li>
  );
}
