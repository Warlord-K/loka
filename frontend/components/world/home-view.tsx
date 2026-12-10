"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, ArrowSquareOut, ArrowUp, Check, CalendarCheck, CaretRight, ChatCircleDots, CheckCircle, Clock, ClockCounterClockwise, Eye, FileText, Lightbulb, ListChecks, MapTrifold, Question, Scroll, Sword, TerminalWindow, UsersThree, Wrench, X, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, type AgentSchedule, type Notifications, type WorldAgent, type WorldEvent } from "@/lib/world";
import { openReport, reportsApi, type ReportBrief } from "@/lib/reports";
import { OPEN_WORKSPACE } from "@/lib/workspace-layout";
import { awayFor, AWAY_AFTER_MS } from "@/lib/away";
import { homeComposerLayout } from "@/lib/home-composer";
import { canAutoFocusComposer } from "@/lib/focus-guard";
import { teachMeItems, type TeachMeKey } from "@/lib/teach-me";
import { useTabTitle } from "./tab-title";
import { AgentFace } from "./channel-ui";
import { WSelect } from "./controls";
import { Shimmer } from "./shimmer";
import { KeyHints } from "./keycap";
import { describeNotification } from "./panels";
import { RelativeTime } from "./relative-time";
import { SLOT_ICONS } from "./hud";
import type { UserProgress } from "./hud";
import { TodoNudgeActions, focusTodo } from "./todos-ui";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM, CHUNKY, FOCUS, PIXEL } from "./styles";
import { EASE_SMOOTH } from "./motion";
import { AWAY_DECIDED, type AwayState } from "./away-card";

export type HomeRecent = { key: string; label: string; detail?: string | null; icon: ReactNode; run: () => void };

type Lists = { pages: ReportBrief[]; workspaces: ReportBrief[] };
type RecentRow = { key: string; title: string; icon: ReactNode; meta: ReactNode; run: () => void };
type Upcoming = AgentSchedule & { at: string };

const AGENT_KEY = "world.home.agent";
const SEASONED_KEY = "world.home.seasoned";
const ROWS = 4;
const NEEDS_ROWS = 7;
const LINK = cn("rounded-md font-semibold underline underline-offset-4 transition-[text-decoration-color]", FOCUS, "focus-visible:ring-offset-0");

const STARTERS = [
  { label: "Catch me up", icon: ClockCounterClockwise, text: "Catch me up on what happened since I was last here, and tell me what needs me first." },
  { label: "Plan my day", icon: CalendarCheck, text: "Look at my open to-dos, quests and reminders and suggest a plan for today." },
  { label: "Start a quest", icon: Sword, text: "Start a quest to " },
] as const;

const FIRST_STARTERS = [
  { label: "What can you do?", icon: Question, text: "What can you do for me? Give me a few ideas that fit my work." },
  { label: "Set me up", icon: Wrench, text: "Help me set up Loka for my work. Ask me what I do first." },
  { label: "Start a quest", icon: Sword, text: "Start a quest to " },
] as const;

type Try = { key: string; title: string; line: string; icon: Icon; text?: string; town?: boolean };

const TRIES: Try[] = [
  { key: "quest", title: "Start a quest", line: "An agent takes a task and opens a pull request.", icon: Sword, text: "Start a quest to " },
  { key: "page", title: "Write a page", line: "Ask for a plan, a write-up or notes.", icon: FileText, text: "Write a page about " },
  { key: "workspace", title: "Open a workspace", line: "A shared board for notes and quests.", icon: SLOT_ICONS.Workspace, text: "Make a workspace for " },
  { key: "routine", title: "Set up a routine", line: "Have an agent check in on a schedule.", icon: Clock, text: "Every weekday at 9am, " },
  { key: "team", title: "Grow your team", line: "Add agents with their own skills.", icon: UsersThree, text: "Bring in a teammate who " },
  { key: "town", title: "Explore the town", line: "See your agents at work in Loka.", icon: MapTrifold, town: true },
];

const TEACH_ME_ICONS: Record<TeachMeKey, Icon> = {
  quest: Sword,
  rules: Scroll,
  schedules: Clock,
  pages: FileText,
  tools: TerminalWindow,
};

function readAgent(): string | null {
  try {
    return window.localStorage.getItem(AGENT_KEY);
  } catch {
    return null;
  }
}

function writeAgent(id: string) {
  try {
    window.localStorage.setItem(AGENT_KEY, id);
  } catch {}
}

function firstName(name: string | null): string {
  return name ? name.trim().split(" ")[0] : "";
}

function greeting(name: string | null, fresh: boolean): string {
  const first = firstName(name);
  if (fresh) return first ? `Welcome to Loka, ${first}` : "Welcome to Loka";
  const hour = new Date().getHours();
  const part = hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  return first ? `Good ${part}, ${first}` : `Good ${part}`;
}

function names(list: string[]): string {
  if (list.length <= 1) return list[0] ?? "";
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list[0]}, ${list[1]} and ${list.length - 2} more`;
}

function fade(index: number) {
  return {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH, delay: Math.min(index, 5) * 0.03 } },
  };
}

function openWorkspace(id: string) {
  window.dispatchEvent(new CustomEvent(OPEN_WORKSPACE, { detail: { id } }));
}

export function HomeView({
  meName,
  agents,
  mainId,
  notes,
  away,
  recent,
  progress,
  canWrite,
  active,
  onSend,
  onOpenAgent,
  onOpenNote,
  onSeeAllNotes,
  onSeeAway,
  onDismissAway,
  onDismissTeachMe,
  onRefreshProgress,
  onVisitTown,
}: {
  meName: string | null;
  agents: WorldAgent[];
  mainId: string | null;
  notes: Notifications;
  away: AwayState | null;
  recent: HomeRecent[];
  progress?: UserProgress | null;
  canWrite: boolean;
  active: boolean;
  onSend: (agentId: string, text: string) => Promise<void>;
  onOpenAgent: (id: string) => void;
  onOpenNote: (event: WorldEvent) => void;
  onSeeAllNotes: () => void;
  onSeeAway: () => void;
  onDismissAway: () => void;
  onDismissTeachMe?: () => void;
  onRefreshProgress?: () => void;
  onVisitTown: () => void;
}) {
  useTabTitle("Home");
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [startingFlow, setStartingFlow] = useState<string | null>(null);
  const [lists, setLists] = useState<Lists | null>(null);
  const [upcoming, setUpcoming] = useState<Upcoming[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [short, setShort] = useState(false);
  const [gone, setGone] = useState<Set<number>>(() => new Set());
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const [busyTodo, setBusyTodo] = useState<string | null>(null);
  const [failedTodo, setFailedTodo] = useState<string | null>(null);

  useEffect(() => {
    const onDecided = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) setDecided((cur) => (cur.has(id) ? cur : new Set(cur).add(id)));
    };
    window.addEventListener(AWAY_DECIDED, onDecided);
    return () => window.removeEventListener(AWAY_DECIDED, onDecided);
  }, []);
  const [seasoned, setSeasoned] = useState(false);
  useEffect(() => {
    setPicked(readAgent());
    try {
      if (window.localStorage.getItem(SEASONED_KEY) === "1") setSeasoned(true);
    } catch {}
  }, []);

  useEffect(() => {
    let live = true;
    const newest = (list: ReportBrief[]) => [...list].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    Promise.all([reportsApi.list({ kind: "doc", limit: 12 }).catch(() => []), reportsApi.list({ kind: "canvas", limit: 12 }).catch(() => [])]).then(([pages, boards]) => {
      if (!live) return;
      setLists({ pages: newest(pages).slice(0, 5), workspaces: newest(boards.filter((b) => !b.practice)).slice(0, 6) });
    });
    return () => {
      live = false;
    };
  }, []);

  const agentKey = agents.slice(0, 8).map((a) => a.id).join(",");
  useEffect(() => {
    if (!agentKey) return;
    let live = true;
    Promise.all(agentKey.split(",").map((id) => worldApi.schedules(id).catch(() => [] as AgentSchedule[]))).then((all) => {
      if (!live) return;
      const now = Date.now();
      const next = all
        .flat()
        .filter((s): s is Upcoming => s.enabled && s.kind !== "action" && !!s.next_run_at && Date.parse(s.next_run_at) > now - 60_000)
        .map((s) => ({ ...s, at: s.next_run_at as string }))
        .sort((a, b) => a.at.localeCompare(b.at));
      setUpcoming(next.slice(0, 4));
    });
    return () => {
      live = false;
    };
  }, [agentKey]);

  useEffect(() => {
    if (!active || !canWrite) return;
    if (window.matchMedia("(pointer: coarse)").matches) return;
    const id = window.setTimeout(() => {
      if (canAutoFocusComposer(field.current)) field.current?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(id);
  }, [active, canWrite]);

  const agentId = picked && agents.some((a) => a.id === picked) ? picked : mainId && agents.some((a) => a.id === mainId) ? mainId : agents[0]?.id ?? null;
  const agent = agents.find((a) => a.id === agentId) ?? null;
  const working = agents.filter((a) => a.jobs?.some((j) => j.status === "running"));

  const syncComposer = useCallback(() => {
    const el = field.current;
    const box = scrollRef.current;
    const boxHeight = box?.clientHeight ?? 0;
    const nextShort = boxHeight > 0 && boxHeight < 520;
    setShort((cur) => (cur === nextShort ? cur : nextShort));
    if (!el) return;
    if (el.clientWidth < 80) {
      el.style.height = "";
      el.style.maxHeight = "";
      return;
    }
    const prevTop = box?.scrollTop ?? 0;
    el.style.height = "auto";
    const { height, maxHeight } = homeComposerLayout({
      fieldWidth: el.clientWidth,
      scrollHeight: el.scrollHeight,
      boxHeight,
      viewportHeight: window.innerHeight,
    });
    el.style.maxHeight = maxHeight === null ? "" : `${maxHeight}px`;
    el.style.height = height === null ? "" : `${height}px`;
    if (box && box.scrollTop !== prevTop) box.scrollTop = prevTop;
  }, []);

  useLayoutEffect(() => {
    syncComposer();
  }, [text, active, agentId, syncComposer]);


  const wasActive = useRef(active);
  const hasUntried = Boolean(progress && !progress.teach_me_dismissed && progress.untried.length > 0);
  useEffect(() => {
    if (active && !wasActive.current && hasUntried && onRefreshProgress) {
      onRefreshProgress();
    }
    wasActive.current = active;
  }, [active, hasUntried, onRefreshProgress]);
  useEffect(() => {
    syncComposer();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => syncComposer()) : null;
    if (observer) {
      if (field.current) observer.observe(field.current);
      if (scrollRef.current) observer.observe(scrollRef.current);
    }
    window.addEventListener("resize", syncComposer);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncComposer);
    };
  }, [agentId, canWrite, syncComposer]);

  const asks = useMemo(() => {
    const open = new Map((notes.items ?? []).filter((i) => !i.cleared_at).map((i) => [i.seq, i.kind]));
    const events = notes.events.filter((e) => open.has(e.seq) && !gone.has(e.seq));
    const rank = (e: WorldEvent) => (open.get(e.seq) === "ask" ? 0 : 1);
    return [...events].sort((a, b) => rank(a) - rank(b) || b.seq - a.seq);
  }, [notes, gone]);
  const itemOf = useMemo(() => new Map((notes.items ?? []).map((i) => [i.seq, i] as const)), [notes]);
  const clearNote = (seq: number) => {
    const item = itemOf.get(seq);
    if (!item) return;
    setGone((prev) => new Set(prev).add(seq));
    void worldApi.clearNotes({ ids: [item.id] }).catch(() => setGone((prev) => {
      const next = new Set(prev);
      next.delete(seq);
      return next;
    }));
  };
  const approve = async (id: string) => {
    setBusyTodo(id);
    setFailedTodo(null);
    try {
      await worldApi.decideTodo(id, 0);
      setDecided((prev) => new Set(prev).add(id));
      window.dispatchEvent(new CustomEvent(AWAY_DECIDED, { detail: { id } }));
    } catch {
      setFailedTodo(id);
    } finally {
      setBusyTodo(null);
    }
  };
  const agentNames = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const looksNew = lists !== null && agents.length > 0 && !away && working.length === 0 && recent.length === 0 && lists.pages.length === 0 && lists.workspaces.length === 0 && agents.length <= 1;
  const fresh = !seasoned && looksNew;
  useEffect(() => {
    if (seasoned || lists === null || looksNew) return;
    setSeasoned(true);
    try {
      window.localStorage.setItem(SEASONED_KEY, "1");
    } catch {}
  }, [seasoned, lists, looksNew]);

  const send = async () => {
    const body = text.trim();
    if (!body || !agentId || sending) return;
    setSending(true);
    setFailed(false);
    try {
      await onSend(agentId, body);
      setText("");
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };

  const applyStarter = (value: string) => {
    setText(value);
    window.requestAnimationFrame(() => {
      const el = field.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(value.length, value.length);
    });
  };

  const pick = (id: string) => {
    setPicked(id);
    writeAgent(id);
  };
  const pickTry = (t: Try) => (t.town ? onVisitTown() : t.text && applyStarter(t.text));
  const teachMe = useMemo(() => (canWrite && agent ? teachMeItems(progress) : []), [canWrite, agent, progress]);
  const startTeachMe = async (key: string, prompt: string) => {
    if (!agentId || startingFlow || sending) return;
    setStartingFlow(key);
    setFailed(false);
    try {
      await onSend(agentId, prompt);
    } catch {
      setFailed(true);
    } finally {
      setStartingFlow(null);
    }
  };

  const summary = away?.summary ?? null;
  const awayStats = summary
    ? [
        { key: "quests", value: summary.quests.filter((q) => q.status === "done").length, label: "done" },
        { key: "review", value: summary.quests.filter((q) => q.status === "review" || q.status === "failed").length, label: "to review" },
        { key: "pages", value: summary.reports.length, label: summary.reports.length === 1 ? "page" : "pages" },
        { key: "messages", value: summary.messages.reduce((n, m) => n + m.messages, 0), label: "messages" },
      ].filter((s) => s.value > 0)
    : [];
  const awayLength = away ? awayFor(Math.max(AWAY_AFTER_MS, Date.now() - away.since)) : "";
  const todos = (away?.todos ?? []).filter((t) => !decided.has(t.id) || busyTodo === t.id);
  const doneTodos = (away?.todos ?? []).filter((t) => decided.has(t.id));
  const showAway = !!away && awayStats.length > 0;

  const needsTotal = todos.length + asks.length;
  const todoRows = todos.slice(0, NEEDS_ROWS);
  const askRows = asks.slice(0, Math.max(0, NEEDS_ROWS - todoRows.length));
  const needsMore = needsTotal - todoRows.length - askRows.length;

  const recentRows = useMemo(() => {
    const seen = new Set<string>();
    const rows: RecentRow[] = [];
    for (const item of recent) {
      rows.push({ key: item.key, title: item.label, icon: item.icon, meta: item.detail ?? null, run: item.run });
      seen.add(item.key.replace(/^tab:/, ""));
    }
    const library = [...(lists?.pages ?? []), ...(lists?.workspaces ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    for (const r of library) {
      const canvas = r.kind === "canvas";
      if (seen.has(canvas ? `report:${r.id}:canvas` : `report:${r.id}`) || seen.has(`report:${r.id}`)) continue;
      rows.push({
        key: `lib:${r.id}`,
        title: r.title,
        icon: canvas ? <SLOT_ICONS.Workspace size={15} weight="duotone" /> : <FileText size={15} weight="duotone" />,
        meta: <>{canvas ? "Workspace" : "Page"} · <RelativeTime at={r.updated_at} /></>,
        run: () => (canvas ? openWorkspace(r.id) : openReport(r.id, null, true)),
      });
    }
    return rows.slice(0, ROWS);
  }, [recent, lists]);

  const pages = lists?.pages ?? [];
  const boards = lists?.workspaces ?? [];
  const unused = TRIES.filter((t) => (t.key === "page" ? pages.length === 0 : t.key === "workspace" ? boards.length === 0 : t.key === "routine" ? !upcoming.length : t.key === "team" ? agents.length <= 2 : t.key === "quest"));
  const tries = fresh ? TRIES : lists !== null && recentRows.length < 2 ? unused.slice(0, ROWS - recentRows.length) : [];
  const next = upcoming[0] ?? null;
  const nextAgent = next ? byId.get(next.agent_id) : undefined;

  return (
    <div ref={scrollRef} className="@container/home flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-w-paper">
      <div className={cn("mx-auto flex w-full max-w-216 min-w-0 flex-1 flex-col px-3.5 @sm/home:px-4 @lg/home:px-6", short ? "pb-4 pt-3.5" : "pb-6 pt-5 @lg/home:pt-6 @2xl/home:pt-[clamp(1.25rem,5vh,3.5rem)]")}>
        <div className="w-full min-w-0">
          <motion.header {...fade(0)} className="@2xl/home:text-center">
            <h1 className={cn(PIXEL, "text-balance text-w-xl leading-tight text-w-strong @2xl/home:text-[1.75rem]")}>{greeting(meName, fresh)}</h1>
            <p className="mt-2 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-w-sm text-w-text2 @2xl/home:justify-center">
              {fresh ? (
                <span>{agent ? `${agent.name} is ready. Ask for anything, or pick something to try.` : "Your crew is ready. Pick something to try."}</span>
              ) : working.length > 0 ? (
                <button type="button" onClick={() => onOpenAgent(working[0].id)} className={cn("inline-flex min-w-0 max-w-full items-center gap-2 rounded-md", FOCUS, "focus-visible:ring-offset-0")}>
                  <span className="flex shrink-0 -space-x-1.5">
                    {working.slice(0, 3).map((a) => (
                      <AgentFace key={a.id} agent={a} size={20} rounded="rounded-md" className="ring-2 ring-w-paper" />
                    ))}
                  </span>
                  <Shimmer className="truncate">{`${names(working.map((a) => a.name))} ${working.length === 1 ? "is" : "are"} working`}</Shimmer>
                </button>
              ) : (
                <span>{agents.length ? "Everyone is free. Give them something to do." : "Ask your main agent to bring in a few teammates."}</span>
              )}
              {!fresh && next && (
                <>
                  <span aria-hidden className="hidden text-w-faint @md/home:inline">·</span>
                  <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("world:open-schedule", { detail: { agentId: next.agent_id, id: next.id } }))} title={nextAgent ? `${nextAgent.name}'s ${next.kind === "heartbeat" ? "heartbeat" : "routine"}` : undefined} className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md transition-colors hover:text-w-strong", FOCUS, "focus-visible:ring-offset-0")}>
                    <Clock size={14} weight="duotone" className="shrink-0" />
                    <span className="max-w-48 truncate">{next.name}</span>
                    <RelativeTime at={next.at} />
                  </button>
                </>
              )}
            </p>
          </motion.header>

          {canWrite && agent && (
            <motion.form
              {...fade(1)}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
              className={cn("@container/composer rounded-xl border-2 border-w-line2 bg-w-field shadow-[0_2px_0_rgb(var(--w-line2))] transition-[border-color,box-shadow] duration-150 ease-w-out focus-within:border-w-ink focus-within:shadow-[0_3px_0_rgb(var(--w-ink))] hover:border-w-ink/50 focus-within:hover:border-w-ink", short ? "mt-4" : "mt-5 @lg/home:mt-6")}
            >
              <label htmlFor="home-prompt" className="sr-only">
                Ask {agent.name}
              </label>
              <textarea
                id="home-prompt"
                ref={field}
                rows={2}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  if (failed) setFailed(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={fresh ? `Ask ${agent.name} for a quest, a page or a plan` : "What should your agents do next?"}
                className="block min-h-15 w-full resize-none overflow-y-auto bg-transparent px-3 pb-1 pt-3 text-w-base leading-relaxed text-w-strong outline-hidden placeholder:text-w-faint @sm/composer:px-4 @sm/composer:pt-3.5"
              />
              <div className="flex items-center gap-1.5 px-2 pb-2 pt-1 @sm/composer:gap-2 @sm/composer:px-2.5 @sm/composer:pb-2.5">
                <WSelect
                  size="sm"
                  ariaLabel="Send to"
                  value={agent.id}
                  onChange={pick}
                  options={agents.map((a) => ({ value: a.id, label: a.name, hint: a.id === mainId ? "Main" : undefined, icon: <AgentFace agent={a} size={16} rounded="rounded-[0.3rem]" /> }))}
                  className="w-auto min-w-0 max-w-[min(12rem,100%)] border-transparent bg-transparent shadow-none hover:bg-w-sand"
                />
                <AnimatePresence initial={false}>
                  {failed && (
                    <motion.span key="failed" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }} role="alert" className="min-w-0 truncate text-w-xs font-medium text-w-danger">
                      Could not send. Try again.
                    </motion.span>
                  )}
                </AnimatePresence>
                <KeyHints hints={[{ keys: ["Shift", "Enter"], label: "New line" }]} className="ml-auto hidden! @md/composer:inline-flex!" />
                <button
                  type="submit"
                  disabled={!text.trim() || sending}
                  aria-label={sending ? "Sending" : `Send to ${agent.name}`}
                  className={cn(CHUNKY, "ml-auto inline-flex h-8 shrink-0 items-center justify-center gap-1.5 bg-w-teal px-3 text-w-sm font-semibold text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))] hover:bg-w-teal2 active:translate-y-0.5 @md/composer:ml-2 pointer-coarse:h-10")}
                >
                  {sending ? <Shimmer>Sending</Shimmer> : <><ArrowUp size={14} weight="bold" />Send</>}
                </button>
              </div>
            </motion.form>
          )}

          <motion.div {...fade(2)} className="mt-3 flex flex-wrap gap-2 @2xl/home:justify-center">
            {canWrite && agent && (fresh ? FIRST_STARTERS : STARTERS).map((s) => (
              <Chip key={s.label} icon={s.icon} label={s.label} onClick={() => applyStarter(s.text)} />
            ))}
            {!fresh && <Chip icon={MapTrifold} label="Explore the town" onClick={onVisitTown} />}
          </motion.div>
        </div>

        <AnimatePresence initial={false}>
          {showAway && (
            <motion.div
              key="away"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH, delay: 0.1 } }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              className="mt-6 flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border-2 border-w-line bg-w-card/70 py-1.5 pl-3.5 pr-1.5"
            >
              <Eye size={16} weight="duotone" className="shrink-0 text-w-muted" />
              <span className="text-w-sm font-semibold text-w-strong">
                While you were away <span className="font-medium text-w-muted">· {awayLength}</span>
              </span>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-w-sm text-w-text2">
                {awayStats.map((s, i) => (
                  <span key={s.key} className="whitespace-nowrap">
                    {i > 0 && <span aria-hidden className="mr-2 text-w-faint">·</span>}
                    <span className="font-semibold tabular-nums text-w-strong">{s.value}</span> {s.label}
                  </span>
                ))}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                <button type="button" onClick={onSeeAway} className={cn(LINK, "px-1.5 py-1 text-w-xs text-w-text2 decoration-w-text2/30 hover:decoration-w-text2")}>
                  See all
                </button>
                <button type="button" onClick={onDismissAway} aria-label="Dismiss" className={cn("grid size-7 place-items-center rounded-md text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong", FOCUS, "focus-visible:ring-offset-0")}>
                  <X size={13} weight="bold" />
                </button>
              </span>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {teachMe.length > 0 && agent && (
            <motion.section
              key="teach-me"
              aria-labelledby="home-teach-me"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH, delay: 0.08 } }}
              exit={{ opacity: 0, transition: { duration: 0.12 } }}
              className="mt-6 rounded-xl border-2 border-w-line bg-w-card/70 p-3.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2">
                  <Lightbulb size={16} weight="duotone" className="mt-0.5 shrink-0 text-w-muted" />
                  <div>
                    <h2 id="home-teach-me" className="text-w-sm font-semibold text-w-strong">
                      Teach me
                    </h2>
                    <p className="text-w-xs text-w-muted">Pick a flow to try with {agent.name}.</p>
                  </div>
                </div>
                {onDismissTeachMe && (
                  <button
                    type="button"
                    onClick={onDismissTeachMe}
                    aria-label="Dismiss Teach me"
                    className={cn("grid size-7 shrink-0 place-items-center rounded-md text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong", FOCUS, "focus-visible:ring-offset-0")}
                  >
                    <X size={13} weight="bold" />
                  </button>
                )}
              </div>
              <ul className="mt-2.5 grid grid-cols-1 gap-1.5 @lg/home:grid-cols-2">
                {teachMe.map((item) => {
                  const FlowIcon = TEACH_ME_ICONS[item.key];
                  const activeItem = startingFlow === item.key;
                  return (
                    <li key={item.key}>
                      <button
                        type="button"
                        disabled={startingFlow !== null || sending}
                        onClick={() => void startTeachMe(item.key, item.prompt)}
                        className={cn(
                          "group/teach relative flex w-full items-center gap-2.5 rounded-lg border border-transparent px-2 py-2 text-left transition-colors duration-150 hover:border-w-line hover:bg-w-paper disabled:opacity-60",
                          FOCUS,
                          "focus-visible:ring-offset-0",
                        )}
                      >
                        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-w-sand text-w-text2 transition-colors duration-150 group-hover/teach:text-w-strong">
                          <FlowIcon size={14} weight="duotone" />
                        </span>
                        <span className="min-w-0 flex-1 pr-5">
                          <span className="block truncate text-w-sm font-medium text-w-text group-hover/teach:text-w-strong">
                            {activeItem ? <Shimmer>Starting</Shimmer> : item.title}
                          </span>
                          <span className="mt-0.5 block truncate text-w-2xs font-medium text-w-muted">{item.line}</span>
                        </span>
                        <CaretRight size={13} weight="bold" className="absolute right-2 top-1/2 -translate-y-1/2 text-w-muted opacity-0 transition-opacity duration-150 group-hover/teach:opacity-100 group-focus-visible/teach:opacity-100" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </motion.section>
          )}
        </AnimatePresence>

        {fresh && (
          <div className={cn("grid grid-cols-1 gap-x-10 gap-y-8 @2xl/home:grid-cols-2", short ? "mt-6" : "mt-10")}>
            {[
              { id: "home-start", title: "Get started", items: TRIES.slice(0, 3) },
              { id: "home-more", title: "Make it yours", items: TRIES.slice(3) },
            ].map((g, i) => (
              <motion.section key={g.id} {...fade(3 + i)} aria-labelledby={g.id}>
                <SectionHead id={g.id} title={g.title} />
                <ul className="-mx-1.5 mt-1">
                  {g.items.map((t) => (
                    <TryRow key={t.key} item={t} onClick={() => pickTry(t)} />
                  ))}
                </ul>
              </motion.section>
            ))}
          </div>
        )}

        <div className={cn("grid grid-cols-1 gap-x-10 gap-y-8 @2xl/home:grid-cols-2", fresh && "hidden", short ? "mt-5" : showAway ? "mt-6" : "mt-8")}>
          <motion.section {...fade(3)} aria-labelledby="home-needs">
            <SectionHead id="home-needs" title="Needs you" count={needsTotal} />
            {needsTotal === 0 && doneTodos.length === 0 ? (
              <div className="-mx-1.5 mt-1 flex items-center gap-2.5 rounded-lg px-1.5 py-1.5">
                <CheckCircle size={20} weight="duotone" className="shrink-0 text-w-ok" />
                <span className="min-w-0">
                  <span className="block text-w-sm font-medium text-w-text">You are all caught up</span>
                  <span className="block text-w-2xs font-medium text-w-muted">Questions and finished quests land here.</span>
                </span>
              </div>
            ) : (
              <ul className="-mx-1.5 mt-1">
                <AnimatePresence initial={false}>
                  {[...todoRows, ...doneTodos.filter((t) => !todoRows.includes(t))].slice(0, NEEDS_ROWS).map((todo) => {
                    const done = decided.has(todo.id);
                    return (
                      <motion.li key={`todo:${todo.id}`} layout="position" exit={{ opacity: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } }} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5">
                        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-w-lemon text-w-warn">
                          <ListChecks size={14} weight="duotone" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cn("line-clamp-2 text-w-sm font-medium leading-snug", done ? "text-w-text2" : "text-w-text")}>{todo.text}</span>
                          <span className="mt-1 block text-w-2xs font-medium leading-none text-w-warn">Waiting for your okay</span>
                        </span>
                        <AnimatePresence mode="popLayout" initial={false}>
                          {done ? (
                            <motion.span key="done" initial={{ opacity: 0, transform: "scale(0.8)" }} animate={{ opacity: 1, transform: "scale(1)" }} transition={{ type: "spring", duration: 0.3, bounce: 0.3 }} className="inline-flex max-w-[40%] shrink-0 items-center gap-1 text-w-xs font-semibold text-w-ok">
                              <Check size={13} weight="bold" className="shrink-0" />
                              <span className="truncate">{todo.action}</span>
                            </motion.span>
                          ) : (
                            <motion.button key="act" exit={{ opacity: 0, transform: "scale(0.9)", transition: { duration: 0.1 } }} type="button" disabled={busyTodo === todo.id} onClick={() => void approve(todo.id)} className={cn(BTN_SECONDARY_SM, "h-7! max-w-[40%] shrink-0 px-2!")}>
                              <span className="truncate">{busyTodo === todo.id ? <Shimmer>Sending</Shimmer> : failedTodo === todo.id ? "Try again" : todo.action}</span>
                            </motion.button>
                          )}
                        </AnimatePresence>
                      </motion.li>
                    );
                  })}
                  {askRows.map((e) => {
                    const who = e.agent_id ? byId.get(e.agent_id) : undefined;
                    const ask = itemOf.get(e.seq)?.kind === "ask";
                    return (
                      <NoteRow
                        key={e.seq}
                        event={e}
                        lead={who ? <AgentFace agent={who} size={24} rounded="rounded-md" /> : <span className="grid size-6 place-items-center rounded-md bg-w-sand text-w-text2"><ChatCircleDots size={14} weight="duotone" /></span>}
                        title={describeNotification(e, agentNames)}
                        ask={ask}
                        onOpen={() => {
                          if (!ask) clearNote(e.seq);
                          onOpenNote(e);
                        }}
                        onClear={ask ? undefined : () => clearNote(e.seq)}
                      />
                    );
                  })}
                </AnimatePresence>
              </ul>
            )}
            {needsMore > 0 && <MoreLink label={`${needsMore} more`} onClick={todos.length > todoRows.length ? onSeeAway : onSeeAllNotes} />}
          </motion.section>

          <motion.section {...fade(4)} aria-labelledby="home-recent">
            <SectionHead id="home-recent" title={recentRows.length ? "Recent" : "Things to try"} />
            {lists === null && recentRows.length === 0 ? null : (
              <ul className="-mx-1.5 mt-1">
                {recentRows.map((row) => (
                  <Row key={row.key} lead={<Glyph>{row.icon}</Glyph>} title={row.title} meta={row.meta ?? undefined} onClick={row.run} />
                ))}
                {tries.map((t) => (
                  <TryRow key={t.key} item={t} onClick={() => pickTry(t)} />
                ))}
              </ul>
            )}
          </motion.section>
        </div>
      </div>
    </div>
  );
}

function MoreLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-w-xs font-semibold text-w-text2 transition-colors hover:text-w-strong", FOCUS, "focus-visible:ring-offset-0")}>
      {label}
      <ArrowRight size={12} weight="bold" />
    </button>
  );
}

function TryRow({ item, onClick }: { item: Try; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className={cn("group/try relative flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors duration-150 hover:bg-w-sand/70", FOCUS, "focus-visible:ring-offset-0")}>
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-w-sand text-w-text2 transition-colors duration-150 group-hover/try:text-w-strong">
          <item.icon size={14} weight="duotone" />
        </span>
        <span className="min-w-0 flex-1 pr-5">
          <span className="block truncate text-w-sm font-medium text-w-text group-hover/try:text-w-strong">{item.title}</span>
          <span className="mt-0.5 block truncate text-w-2xs font-medium text-w-muted">{item.line}</span>
        </span>
        <CaretRight size={13} weight="bold" className="absolute right-2 top-1/2 -translate-y-1/2 text-w-muted opacity-0 transition-opacity duration-150 group-hover/try:opacity-100 group-focus-visible/try:opacity-100" />
      </button>
    </li>
  );
}

function Glyph({ children }: { children: ReactNode }) {
  return <span className="grid size-6 shrink-0 place-items-center text-w-text2">{children}</span>;
}

function Chip({ icon: Glyph, label, onClick }: { icon: Icon; label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg border-2 border-w-line bg-w-card px-2.5 text-w-xs font-semibold text-w-text2 transition-[background-color,border-color,color] duration-150 hover:border-w-line2 hover:bg-w-sand hover:text-w-strong active:scale-[0.97] motion-reduce:active:scale-100", FOCUS, "focus-visible:ring-offset-0")}>
      <Glyph size={14} weight="duotone" />
      {label}
    </button>
  );
}

function SectionHead({ id, icon: Glyph, title, count, quiet, action }: { id: string; icon?: Icon; title: string; count?: number; quiet?: boolean; action?: { label: string; run: () => void } }) {
  return (
    <div className="flex h-7 items-center gap-2">
      {Glyph && <Glyph size={15} weight="duotone" className="shrink-0 text-w-muted" />}
      <h2 id={id} className="text-w-sm font-semibold text-w-strong">
        {title}
      </h2>
      {count !== undefined && count > 0 && <span className={cn("grid h-4.5 min-w-4.5 place-items-center rounded-[0.3rem] px-1.5 text-w-3xs font-semibold tabular-nums", quiet ? "bg-w-sand text-w-text2" : "bg-w-lemon text-w-warn")}>{count}</span>}
      {action && (
        <button type="button" onClick={action.run} className={cn("ml-auto inline-flex items-center gap-0.5 rounded-md text-w-xs font-semibold text-w-text2 transition-colors hover:text-w-strong", FOCUS, "focus-visible:ring-offset-0")}>
          {action.label}
          <ArrowRight size={12} weight="bold" />
        </button>
      )}
    </div>
  );
}

function PrLink({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className={cn(BTN_PRIMARY_SM, "h-7! gap-1 px-2!")}>
      PR
      <ArrowSquareOut size={12} weight="bold" />
    </a>
  );
}

function NoteRow({ event, lead, title, ask, className, onOpen, onClear }: { event: WorldEvent; lead: ReactNode; title: string; ask: boolean; className?: string; onOpen: () => void; onClear?: () => void }) {
  const pr = typeof event.payload.pr_url === "string" ? event.payload.pr_url : null;
  const todo = event.type === "todo.nudge" && typeof event.payload.todo_id === "string" ? event.payload.todo_id : null;
  return (
    <motion.li layout="position" exit={{ opacity: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } }} className={cn("group/note relative flex flex-wrap items-start gap-x-2.5 gap-y-2 rounded-lg px-1.5 py-1.5 transition-colors duration-150 hover:bg-w-sand/70", className)}>
      <span className="flex shrink-0 items-center pt-px">{lead}</span>
      <button type="button" onClick={onOpen} className={cn("min-w-0 flex-1 rounded-md text-left", FOCUS, "focus-visible:ring-offset-0")}>
        <span className="line-clamp-2 wrap-break-word text-w-sm font-medium leading-snug text-w-text group-hover/note:text-w-strong">{title}</span>
        <span className="mt-1 flex items-center gap-1.5 text-w-2xs font-medium leading-none text-w-muted">
          <RelativeTime at={event.created_at} />
          {ask && <span className="text-w-warn">· Waiting on you</span>}
        </span>
      </button>
      {(pr || onClear) && (
        <div className="flex shrink-0 items-center gap-1">
          {pr && <PrLink href={pr} />}
          {onClear && (
            <button type="button" onClick={onClear} aria-label="Clear" className={cn("grid size-7 place-items-center rounded-md text-w-muted opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-w-mint hover:text-w-ok focus-visible:opacity-100 group-hover/note:opacity-100 active:bg-w-ok/20 pointer-coarse:opacity-100", FOCUS, "focus-visible:ring-offset-0")}>
              <Check size={14} weight="bold" />
            </button>
          )}
        </div>
      )}
      {todo && (
        <div className="basis-full pl-8.5">
          <TodoNudgeActions todoId={todo} onOpen={() => focusTodo(todo)} />
        </div>
      )}
    </motion.li>
  );
}

function Row({ lead, title, sub, meta, action, wrap, className, onClick }: { lead: ReactNode; title: string; sub?: ReactNode; meta?: ReactNode; action?: ReactNode; wrap?: boolean; className?: string; onClick: () => void }) {
  const button = (
      <button type="button" onClick={onClick} title={wrap ? undefined : title} className={cn("group/row relative flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors duration-150 hover:bg-w-sand/70", FOCUS, "focus-visible:ring-offset-0")}>
        <span className="flex shrink-0 items-center self-start pt-px">{lead}</span>
        <span className="min-w-0 flex-1">
          <span className={cn("text-w-sm font-medium text-w-text group-hover/row:text-w-strong", wrap ? "line-clamp-2" : "block truncate")}>{title}</span>
          {sub && <span className="mt-0.5 block truncate text-w-2xs font-medium text-w-muted">{sub}</span>}
        </span>
        {meta && <span className="shrink-0 self-start pt-0.5 text-w-2xs font-medium text-w-muted transition-opacity duration-150 group-hover/row:opacity-0">{meta}</span>}
        <CaretRight size={13} weight="bold" className="absolute right-2 top-1/2 -translate-y-1/2 text-w-muted opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 group-focus-visible/row:opacity-100" />
      </button>
  );
  return (
    <li className={cn(action ? "flex items-center gap-1" : undefined, className)}>
      {action ? (
        <>
          <div className="min-w-0 flex-1">{button}</div>
          {action}
        </>
      ) : (
        button
      )}
    </li>
  );
}
