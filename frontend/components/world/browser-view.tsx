"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowsIn, ArrowsOut, Check, Cursor, Eye, PushPin, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, WorldApiError, type WorldAgent } from "@/lib/world";
import { coalesceWheel, endedLine, idleLine, keyFrame, mouseButton, modifiers, pagePoint, pageToReopen, siteLabel, startView, viewKey, viewLive, viewReducer, viewTitle, WATCH_BROWSER_EVENT, watchBrowser, withView, type BrowserHelpAsk, type ViewState, type WatchRequest, type WheelInput } from "@/lib/browser-view";
import { BROWSER_ENDED, BROWSER_REST_MS, EMBED_DRAG, browserTarget, embedDragData, pinTargetId, pinToWorkspace, tileProblem, watchPinTargets } from "@/lib/canvas-embeds";
import { MeaningIcon } from "@/lib/meaning-icons";
import { AgentFace } from "./channel-ui";
import { Shimmer } from "./shimmer";
import { POPOVER_LAYOUT_MOTION } from "./motion";
import { BTN_GHOST, BTN_PRIMARY_SM, BTN_SECONDARY_SM, ICON_BTN, PILL_INFO, PILL_NEUTRAL } from "./styles";

const MOVE_EVERY_MS = 16;
const VIEW_ICON_BTN = "grid h-8 w-8 shrink-0 place-items-center rounded-md text-w-text2 transition-colors duration-150 hover:bg-w-sand hover:text-w-strong";
const DOUBLE_CLICK_MS = 400;

export const HELP_DONE = "Done";
export const HELP_CANT = "I can't right now";

type Incoming = { type?: unknown; [key: string]: unknown };
type Reset = { type: "reset" };

function reducer(state: ViewState, message: Incoming | Reset) {
  return message.type === "reset" ? startView() : viewReducer(state, message);
}

export type OpenProblem = { message: string; code: string | null };

export type BrowserStream = {
  view: ViewState;
  problem: OpenProblem | null;
  send: (frame: Record<string, unknown>) => void;
  ready: () => boolean;
  retry: () => void;
  interacted: MutableRefObject<boolean>;
};

export function useBrowserStream(agentId: string, questId: string | null, hidden = false): BrowserStream {
  const [view, dispatch] = useReducer(reducer, undefined, startView);
  const [attempt, setAttempt] = useState(0);
  const [problem, setProblem] = useState<OpenProblem | null>(null);
  const [resting, setResting] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const interacted = useRef(false);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const held = useRef<Incoming | null>(null);
  const pending = useRef<Incoming | null>(null);
  const frame = useRef(0);
  const shownFrame = useRef(false);

  const cancelFrame = useCallback((hold: boolean) => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (hold && pending.current && !held.current) held.current = pending.current;
    pending.current = null;
  }, []);

  const flushFrame = useCallback((includeHeld = false) => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    const newest = includeHeld ? (held.current ?? pending.current) : pending.current;
    pending.current = null;
    if (includeHeld) held.current = null;
    if (!newest) return;
    if (hiddenRef.current && !includeHeld) held.current = newest;
    else {
      shownFrame.current = true;
      dispatch(newest);
    }
  }, []);

  const queueFrame = useCallback((message: Incoming) => {
    pending.current = message;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => flushFrame());
  }, [flushFrame]);

  useEffect(() => {
    if (hidden) {
      cancelFrame(true);
      const timer = window.setTimeout(() => setResting(true), BROWSER_REST_MS);
      return () => window.clearTimeout(timer);
    }
    setResting(false);
    const newest = held.current;
    held.current = null;
    if (newest) {
      shownFrame.current = true;
      dispatch(newest);
    }
  }, [hidden, cancelFrame]);

  useEffect(() => {
    if (resting) return;
    let gone = false;
    cancelFrame(false);
    dispatch({ type: "reset" });
    held.current = null;
    shownFrame.current = false;
    setProblem(null);
    void worldApi
      .openBrowserView(agentId, questId)
      .then((opened) => {
        if (gone) return;
        const ws = new WebSocket(opened.socket);
        socket.current = ws;
        ws.onopen = () => {
          if (!gone) dispatch({ type: "status", state: "connecting" });
        };
        ws.onmessage = (event) => {
          if (gone) return;
          try {
            const message = JSON.parse(String(event.data)) as Incoming;
            if (message.type === "frame") {
              if (typeof message.data !== "string" || !message.data) return;
              if (hiddenRef.current) held.current = message;
              else {
                held.current = null;
                if (!shownFrame.current) {
                  shownFrame.current = true;
                  dispatch(message);
                } else {
                  queueFrame(message);
                }
              }
              return;
            }
            if (message.type === "status" || message.type === "page" || message.type === "idle" || message.type === "error" || message.type === "bye" || message.type === "closed") flushFrame(true);
            dispatch(message);
          } catch {
            void 0;
          }
        };
        ws.onclose = () => {
          if (!gone) {
            flushFrame(true);
            dispatch({ type: "closed", reason: "closed" });
          }
        };
      })
      .catch((error: unknown) => {
        if (gone) return;
        setProblem({ message: error instanceof Error ? error.message : "Could not open this browser view.", code: error instanceof WorldApiError ? (error.code ?? null) : null });
      });
    return () => {
      gone = true;
      cancelFrame(false);
      const ws = socket.current;
      socket.current = null;
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "close" }));
        } catch {
          void 0;
        }
        ws.close();
      }
    };
  }, [agentId, questId, attempt, resting, cancelFrame, flushFrame, queueFrame]);

  const send = useCallback((frame: Record<string, unknown>) => {
    const ws = socket.current;
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(frame));
    if (frame.type !== "open") interacted.current = true;
  }, []);

  const ready = useCallback(() => socket.current?.readyState === WebSocket.OPEN, []);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return useMemo(() => ({ view, problem, send, ready, retry, interacted }), [view, problem, send, ready, retry]);
}

export function BrowserStage({
  name,
  view,
  send,
  driving,
  status,
  corner,
  className,
}: {
  name: string;
  view: ViewState;
  send: (frame: Record<string, unknown>) => void;
  driving: boolean;
  status: ReactNode;
  corner?: ReactNode;
  className?: string;
}) {
  const stage = useRef<HTMLDivElement | null>(null);
  const keyboard = useRef<HTMLTextAreaElement | null>(null);
  const lastMove = useRef(0);
  const lastPress = useRef({ at: 0, x: 0, y: 0, clicks: 0 });
  const pendingWheel = useRef<WheelInput | null>(null);
  const wheelFrame = useRef<number | null>(null);
  const frameSize = useRef({ width: 0, height: 0 });
  frameSize.current = { width: view.frame?.width ?? 0, height: view.frame?.height ?? 0 };
  const live = viewLive(view);

  const point = useCallback((e: { clientX: number; clientY: number }) => {
    const box = stage.current?.getBoundingClientRect();
    if (!box) return null;
    return pagePoint({ x: e.clientX, y: e.clientY }, box, frameSize.current);
  }, []);

  const sendWheel = useCallback(() => {
    if (wheelFrame.current !== null) cancelAnimationFrame(wheelFrame.current);
    wheelFrame.current = null;
    const pending = pendingWheel.current;
    pendingWheel.current = null;
    if (pending) send({ type: "mouse", event: "mouseWheel", ...pending });
  }, [send]);

  const dropWheel = useCallback(() => {
    if (wheelFrame.current !== null) cancelAnimationFrame(wheelFrame.current);
    wheelFrame.current = null;
    pendingWheel.current = null;
  }, []);

  const queueWheel = useCallback(
    (next: WheelInput) => {
      const merged = coalesceWheel(pendingWheel.current, next);
      if (merged.flush) send({ type: "mouse", event: "mouseWheel", ...merged.flush });
      pendingWheel.current = merged.pending;
      if (wheelFrame.current === null) {
        wheelFrame.current = requestAnimationFrame(() => {
          wheelFrame.current = null;
          const pending = pendingWheel.current;
          pendingWheel.current = null;
          if (pending) send({ type: "mouse", event: "mouseWheel", ...pending });
        });
      }
    },
    [send],
  );

  useEffect(() => {
    const el = stage.current;
    if (!el || !driving) return;
    const onWheel = (e: WheelEvent) => {
      const at = point(e);
      if (!at) return;
      e.preventDefault();
      queueWheel({ x: at.x, y: at.y, dx: e.deltaX, dy: e.deltaY, modifiers: modifiers(e) });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      dropWheel();
    };
  }, [driving, dropWheel, point, queueWheel]);

  const grabKeys = useCallback(() => {
    keyboard.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (driving) grabKeys();
  }, [driving, grabKeys]);

  const press = (e: React.PointerEvent<HTMLDivElement>, event: "mousePressed" | "mouseReleased") => {
    if (!driving) return;
    const at = point(e);
    if (!at) return;
    e.preventDefault();
    grabKeys();
    sendWheel();
    if (event === "mousePressed") {
      requestAnimationFrame(grabKeys);
      e.currentTarget.setPointerCapture(e.pointerId);
      const last = lastPress.current;
      const again = e.timeStamp - last.at < DOUBLE_CLICK_MS && Math.abs(at.x - last.x) < 6 && Math.abs(at.y - last.y) < 6;
      lastPress.current = { at: e.timeStamp, x: at.x, y: at.y, clicks: again ? Math.min(last.clicks + 1, 3) : 1 };
    }
    send({ type: "mouse", event, x: at.x, y: at.y, button: mouseButton(e.button), clicks: lastPress.current.clicks, modifiers: modifiers(e) });
  };

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!driving || e.timeStamp - lastMove.current < MOVE_EVERY_MS) return;
    const at = point(e);
    if (!at) return;
    lastMove.current = e.timeStamp;
    send({ type: "mouse", event: "mouseMoved", x: at.x, y: at.y, button: e.buttons & 1 ? "left" : "none", modifiers: modifiers(e) });
  };

  const key = (e: React.KeyboardEvent<HTMLElement>, kind: "down" | "up") => {
    if (!driving || e.target instanceof HTMLButtonElement || e.nativeEvent.isComposing || e.key === "Process") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") return;
    e.preventDefault();
    e.stopPropagation();
    sendWheel();
    send(keyFrame(kind, e));
  };

  const paste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!driving) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    sendWheel();
    send({ type: "paste", text });
  };

  const typed = (e: { currentTarget: HTMLTextAreaElement; nativeEvent: Event }) => {
    const field = e.currentTarget;
    if ("isComposing" in e.nativeEvent && e.nativeEvent.isComposing) return;
    const text = field.value;
    field.value = "";
    if (driving && text) {
      sendWheel();
      send({ type: "paste", text });
    }
  };

  return (
    <div
      ref={stage}
      role="application"
      tabIndex={driving ? -1 : undefined}
      aria-label={driving ? `${name}'s browser, you are in control` : `${name}'s browser, watching only`}
      onPointerDown={(e) => press(e, "mousePressed")}
      onPointerUp={(e) => press(e, "mouseReleased")}
      onPointerMove={move}
      onMouseDown={(e) => driving && e.preventDefault()}
      onKeyDown={(e) => key(e, "down")}
      onKeyUp={(e) => key(e, "up")}
      onContextMenu={(e) => driving && e.preventDefault()}
      className={cn("relative w-full select-none bg-w-sand outline-hidden", driving ? "cursor-default ring-2 ring-inset ring-w-teal" : "cursor-not-allowed", className)}
    >
      <textarea
        ref={keyboard}
        aria-label={`Type into ${name}'s browser`}
        tabIndex={driving ? 0 : -1}
        disabled={!driving}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        onPaste={paste}
        onInput={typed}
        onCompositionEnd={typed}
        className="pointer-events-none absolute left-0 top-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0"
      />
      {view.frame && (
        <img
          src={view.frame.src}
          alt={`What ${name} sees in the browser`}
          draggable={false}
          className={cn("pointer-events-none h-full w-full object-contain", view.phase !== "live" && "opacity-40")}
        />
      )}
      {status && (
        <div className="absolute inset-0 grid place-items-center p-6 text-center">
          <div className="flex max-w-88 flex-col items-center gap-3">{status}</div>
        </div>
      )}
      {live && (
        <span className={cn("pointer-events-none absolute bottom-2 left-2", driving ? PILL_INFO : PILL_NEUTRAL)}>
          {driving ? <Cursor size={11} weight="bold" /> : <Eye size={11} weight="bold" />}
          {driving ? "You are in control" : "Watching"}
        </span>
      )}
      {corner && <div className="absolute bottom-2 right-2 flex items-center gap-1.5">{corner}</div>}
      {view.note && <p className="absolute inset-x-2 top-2 rounded-md bg-w-rose px-2 py-1 text-w-xs text-w-danger">{view.note}</p>}
    </div>
  );
}

function StatusLine({ waiting, children }: { waiting: boolean; children: ReactNode }) {
  return waiting ? <Shimmer className="text-w-sm">{children}</Shimmer> : <p className="text-w-sm text-w-text2">{children}</p>;
}

const connecting = (view: ViewState) => view.phase === "starting" || view.phase === "connecting" || view.phase === "waiting";

const phaseLine = (view: ViewState) => (view.phase === "waiting" ? "Waiting for the first picture" : "Connecting to the Mac");

function ControlButton({ control, disabled, onToggle, className, compact = false }: { control: boolean; disabled: boolean; onToggle: () => void; className?: string; compact?: boolean }) {
  const label = control ? "In control" : "Take control";
  return (
    <button
      type="button"
      aria-pressed={control}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      title={compact ? label : undefined}
      className={cn(BTN_SECONDARY_SM, compact && "w-8 justify-center px-0 @[24rem]/bview:w-auto @[24rem]/bview:px-2.5", control && "bg-w-action text-w-onaction hover:bg-w-action-hover", className)}
    >
      <Cursor size={14} weight={control ? "fill" : "bold"} className="shrink-0" />
      <span className={cn(compact && "hidden @[24rem]/bview:inline")}>{label}</span>
    </button>
  );
}

const VIEW_WIDTH_KEY = "world.browserview.w";
const VIEW_MIN = 12;
const VIEW_MAX = 64;
const VIEW_DEFAULT = 20;

function defaultViewWidth(): number {
  if (typeof window === "undefined") return VIEW_DEFAULT;
  if (window.matchMedia("(max-width: 767px)").matches) return 13;
  if (window.matchMedia("(max-width: 1279px)").matches) return 16;
  return VIEW_DEFAULT;
}

function readViewWidth(): number {
  try {
    const raw = Number(window.localStorage.getItem(VIEW_WIDTH_KEY));
    if (!Number.isFinite(raw) || raw < VIEW_MIN || raw > VIEW_MAX) return defaultViewWidth();
    return window.matchMedia("(max-width: 767px)").matches ? Math.min(raw, 16) : raw;
  } catch {
    return defaultViewWidth();
  }
}

function usePinTarget(): string | null {
  return useSyncExternalStore(watchPinTargets, () => pinTargetId("browser"), () => null);
}

function PinButton({ agentId, questId, questTitle }: { agentId: string; questId: string | null; questTitle: string | null }) {
  const target = usePinTarget();
  const [pinned, setPinned] = useState<string | null>(null);
  useEffect(() => {
    if (!pinned) return;
    const timer = window.setTimeout(() => setPinned(null), 1800);
    return () => window.clearTimeout(timer);
  }, [pinned]);
  if (!target) return null;
  const done = pinned === target;
  return (
    <button
      type="button"
      onClick={() => {
        if (pinToWorkspace({ embed: { kind: "browser", target: browserTarget(agentId, questId) }, ...(questTitle ? { caption: questTitle } : {}) })) setPinned(target);
      }}
      aria-label={done ? "Pinned to the workspace" : "Pin to workspace"}
      title="Pin to the open workspace"
      className={VIEW_ICON_BTN}
    >
      {done ? <Check size={14} weight="bold" /> : <PushPin size={14} weight="bold" />}
    </button>
  );
}

function BrowserView({ agent, questId, questTitle, help, expanded, onExpand, onClose }: { agent: WorldAgent; questId: string | null; questTitle: string | null; help: BrowserHelpAsk | null; expanded: boolean; onExpand: () => void; onClose: (interacted: boolean, answered: boolean) => void }) {
  const title = viewTitle(agent.name, { questId, questTitle });
  const stream = useBrowserStream(agent.id, questId);
  const { view, send, ready, interacted } = stream;
  const [control, setControl] = useState(Boolean(help));
  const [answered, setAnswered] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [reopened, setReopened] = useState(false);
  const problem = failed ?? stream.problem?.message ?? null;

  useEffect(() => {
    if (help) setControl(true);
  }, [help]);

  const reopen = answered ? null : pageToReopen(view, help, reopened);
  useEffect(() => {
    if (!reopen || !ready()) return;
    setReopened(true);
    send({ type: "open", url: reopen });
  }, [reopen, send, ready]);

  const live = viewLive(view);
  const driving = control && live && !answered;
  const [width, setWidth] = useState(VIEW_DEFAULT);
  const [resizing, setResizing] = useState(false);
  useEffect(() => setWidth(readViewWidth()), []);
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const startX = e.clientX;
    const startW = expanded ? Math.min(VIEW_MAX, (window.innerWidth - 32) / root) : width;
    if (expanded) onExpand();
    let next = startW;
    setResizing(true);
    const move = (ev: PointerEvent) => {
      next = Math.min(VIEW_MAX, Math.max(VIEW_MIN, startW + (startX - ev.clientX) / root, 0), (window.innerWidth - 32) / root);
      setWidth(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setResizing(false);
      try {
        window.localStorage.setItem(VIEW_WIDTH_KEY, String(Math.round(next * 4) / 4));
      } catch {}
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const answer = async (text: string) => {
    if (!help || sending) return;
    setSending(true);
    try {
      await worldApi.send(agent.id, text, [], undefined, help.cardId);
      setAnswered(text);
      setControl(false);
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "That did not go through. Try again.");
    } finally {
      setSending(false);
    }
  };

  const site = help ? siteLabel(help.site) : "";
  const line =
    problem ??
    (connecting(view)
      ? phaseLine(view)
      : view.phase === "idle"
        ? reopened && help
          ? `Opening ${siteLabel(help.site)}`
          : idleLine(agent.name, view.idle)
        : view.phase === "ended"
          ? endedLine(view.ended)
          : null);
  const status = line && (
    <>
      <StatusLine waiting={!problem && (connecting(view) || (view.phase === "idle" && reopened && !!help))}>{line}</StatusLine>
      {view.phase === "idle" && help?.url && (
        <button type="button" onClick={() => send({ type: "open", url: help.url })} className={BTN_SECONDARY_SM}>
          {`Open ${site}`}
        </button>
      )}
      {(view.phase === "ended" || problem) && (
        <button
          type="button"
          onClick={() => {
            setFailed(null);
            stream.retry();
          }}
          className={BTN_SECONDARY_SM}
        >
          Watch again
        </button>
      )}
    </>
  );

  return (
    <motion.section
      {...POPOVER_LAYOUT_MOTION}
      layout
      layoutDependency={expanded}
      aria-label={title}
      data-find-skip=""
      style={expanded ? undefined : { width: `min(${width}rem, calc(100vw - 2rem))` }}
      className={cn(
        "@container/bview group/bview pointer-events-auto relative flex flex-col overflow-hidden rounded-xl border-2 border-w-ink bg-w-paper text-w-text shadow-[0_4px_0_rgb(var(--w-ink))]",
        expanded && "w-[min(64rem,calc(100vw-2rem))]",
        resizing && "select-none",
      )}
    >
      <div
        role="separator"
        aria-label="Resize the browser"
        onPointerDown={startResize}
        onDoubleClick={() => {
          setWidth(defaultViewWidth());
          try {
            window.localStorage.removeItem(VIEW_WIDTH_KEY);
          } catch {}
        }}
        className="absolute left-0 top-0 z-20 h-5 w-5 cursor-nwse-resize rounded-br-md opacity-0 transition-opacity duration-150 before:absolute before:left-1 before:top-1 before:h-2 before:w-2 before:rounded-tl-sm before:border-l-2 before:border-t-2 before:border-w-text2 group-hover/bview:opacity-100 pointer-coarse:hidden"
      />
      <header
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "copy";
          e.dataTransfer.setData(EMBED_DRAG, embedDragData({ kind: "browser", target: browserTarget(agent.id, questId) }, questTitle ?? undefined));
        }}
        className="flex h-10 shrink-0 cursor-grab items-center gap-1.5 border-b border-w-line pl-2 pr-1 active:cursor-grabbing @[18rem]/bview:h-11 @[18rem]/bview:gap-2 @[18rem]/bview:pl-2.5 @[18rem]/bview:pr-1.5"
      >
        <AgentFace agent={agent} size={22} />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="truncate text-w-xs font-semibold text-w-strong">{title}</p>
          <p className="hidden truncate text-w-3xs text-w-muted @[20rem]/bview:block">{view.url ? view.url.replace(/^https?:\/\//, "") : view.phase === "live" ? "Live" : "Not browsing"}</p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <ControlButton compact control={control} disabled={!live || Boolean(answered)} onToggle={() => setControl((on) => !on)} className="mr-0.5" />
          <span className="hidden @[18rem]/bview:contents"><PinButton agentId={agent.id} questId={questId} questTitle={questTitle} /></span>
          <button type="button" onClick={onExpand} aria-label={expanded ? "Make smaller" : "Make larger"} className={VIEW_ICON_BTN}>
            {expanded ? <ArrowsIn size={14} weight="bold" /> : <ArrowsOut size={14} weight="bold" />}
          </button>
          <button type="button" onClick={() => onClose(interacted.current, answered !== null)} aria-label="Close" className={VIEW_ICON_BTN}>
            <X size={14} weight="bold" />
          </button>
        </div>
      </header>
      {help && (
        <div className="flex flex-wrap items-center gap-2 border-b border-w-line bg-w-aqua/60 px-2.5 py-2 text-w-sm">
          <p className="min-w-0 flex-1 text-w-text">
            {answered ? (answered === HELP_DONE ? `Thanks. ${agent.name} carries on.` : `Told ${agent.name}.`) : `Do the ${site} part here, then press Done.`}
          </p>
          {!answered && (
            <>
              <button type="button" disabled={sending} onClick={() => void answer(HELP_CANT)} className={BTN_GHOST}>
                {HELP_CANT}
              </button>
              <button type="button" disabled={sending} onClick={() => void answer(HELP_DONE)} className={BTN_PRIMARY_SM}>
                {HELP_DONE}
              </button>
            </>
          )}
        </div>
      )}
      <BrowserStage name={agent.name} view={view} send={send} driving={driving} status={status} className="aspect-video" />
    </motion.section>
  );
}

export function BrowserTile({ agentId, questId, name, hidden }: { agentId: string; questId: string | null; name: string; hidden: boolean }) {
  const stream = useBrowserStream(agentId, questId, hidden);
  const { view, send, retry } = stream;
  const [control, setControl] = useState(false);
  const live = viewLive(view);
  const driving = control && live && !hidden;

  useEffect(() => {
    if (!live || hidden) setControl(false);
  }, [live, hidden]);

  const trouble = stream.problem ? tileProblem(stream.problem.code, stream.problem.message) : null;
  const status = trouble ? (
    <>
      <p className="text-w-sm font-semibold text-w-strong">{trouble.title}</p>
      <p className="text-w-sm text-w-text2">{trouble.line}</p>
      {trouble.retry && (
        <button type="button" onClick={retry} className={cn(BTN_SECONDARY_SM, "nodrag")}>
          Try again
        </button>
      )}
    </>
  ) : view.phase === "ended" ? (
    <>
      <p className="text-w-sm font-semibold text-w-strong">{BROWSER_ENDED}</p>
      <button type="button" onClick={retry} className={cn(BTN_SECONDARY_SM, "nodrag")}>
        Watch again
      </button>
    </>
  ) : connecting(view) ? (
    <StatusLine waiting>{phaseLine(view)}</StatusLine>
  ) : view.phase === "idle" && !view.frame ? (
    <StatusLine waiting={false}>{idleLine(name, view.idle)}</StatusLine>
  ) : null;

  return (
    <div className={cn("flex h-full w-full flex-col bg-w-card", driving && "nowheel nodrag")}>
      <BrowserStage
        name={name}
        view={view}
        send={send}
        driving={driving}
        status={status}
        className="min-h-0 flex-1"
        corner={live && <ControlButton control={control} disabled={false} onToggle={() => setControl((on) => !on)} className="nodrag" />}
      />
      {view.url && (
        <p className="truncate border-t border-w-line px-2 py-1 text-w-2xs text-w-muted" title={view.url}>
          {view.url}
        </p>
      )}
    </div>
  );
}

export function BrowserViews({ agents }: { agents: WorldAgent[] }) {
  const [views, setViews] = useState<WatchRequest[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    const onWatch = (event: Event) => {
      const request = (event as CustomEvent<WatchRequest>).detail;
      if (!request?.agentId) return;
      setViews((list) => withView(list, request));
    };
    window.addEventListener(WATCH_BROWSER_EVENT, onWatch);
    return () => window.removeEventListener(WATCH_BROWSER_EVENT, onWatch);
  }, []);

  const close = (request: WatchRequest, interacted: boolean, answered: boolean) => {
    if (request.help && interacted && !answered) void worldApi.send(request.agentId, HELP_DONE, [], undefined, request.help.cardId).catch(() => {});
    setViews((list) => list.filter((view) => viewKey(view) !== viewKey(request)));
    setExpanded((key) => (key === viewKey(request) ? null : key));
  };

  return (
    <div className="pointer-events-none fixed right-3 top-[calc(var(--shell-top,3.25rem)+3.25rem)] z-55 flex max-h-[calc(100dvh-8rem-var(--shell-bottom,0rem))] max-w-[calc(100vw-1.5rem)] flex-row-reverse flex-wrap-reverse items-start justify-start gap-3 sm:right-4 md:top-[calc(var(--shell-top,3.25rem)+4rem)]">
      <AnimatePresence initial={false}>
        {[...views].reverse().map((request) => {
          const agent = agents.find((a) => a.id === request.agentId);
          if (!agent) return null;
          return (
            <BrowserView
              key={viewKey(request)}
              agent={agent}
              questId={request.questId ?? null}
              questTitle={request.questTitle ?? null}
              help={request.help ?? null}
              expanded={expanded === viewKey(request)}
              onExpand={() => setExpanded((key) => (key === viewKey(request) ? null : viewKey(request)))}
              onClose={(interacted, answered) => close(request, interacted, answered)}
            />
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function WatchBrowserButton({ agentId, questId, questTitle, className, iconOnly }: { agentId: string; questId?: string; questTitle?: string; className?: string; iconOnly?: boolean }) {
  const Icon = MeaningIcon.watchBrowser;
  return (
    <button
      type="button"
      onClick={() => watchBrowser({ agentId, questId, questTitle })}
      className={className ?? BTN_SECONDARY_SM}
      aria-label={iconOnly ? WATCH_LABEL : undefined}
      title="Watch this agent's browser live, and take over when it needs you"
    >
      <Icon size={iconOnly ? 18 : 14} weight="duotone" />
      {!iconOnly && WATCH_LABEL}
    </button>
  );
}

export const WATCH_LABEL = "Watch browser";

export function BrowserHelpButton({ agentId, cardId, help }: { agentId: string; cardId: string; help: { task_id?: string; title?: string; site: string; url: string } }) {
  const Icon = MeaningIcon.watchBrowser;
  return (
    <button
      type="button"
      onClick={() => watchBrowser({ agentId, questId: help.task_id, questTitle: help.title, help: { cardId, site: help.site, url: help.url } })}
      className={cn(BTN_PRIMARY_SM, "mt-2")}
    >
      <Icon size={14} weight="duotone" />
      {`Open the browser on ${siteLabel(help.site)}`}
    </button>
  );
}
