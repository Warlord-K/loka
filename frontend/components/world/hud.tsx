"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Bell, Globe, BellRinging, BookOpenText, ChatsTeardrop, ClockCounterClockwise, CrownSimple, Hammer, Keyboard, Lightning, Microphone, Newspaper, Notepad, Palette, Scroll, SquaresFour, TerminalWindow, X, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import type { Progress } from "@/lib/loka";
import { AgentAvatar, usePortrait, type Portrait } from "./channel-ui";
import { PLAYER_LOOK } from "./engine";
import { BADGE, BAR_ICON, FOCUS, PIXEL } from "./styles";
import { GlyphTile, eventGlyph } from "./event-glyphs";
import { NOTICE_MOTION } from "./motion";
import { MENU } from "./controls";
import { Keycap } from "./keycap";

export type Role = "view" | "read" | "write" | "admin";

export interface Me {
  id: string;
  name: string | null;
  email: string | null;
  handle: string;
  role: Role;
  main_agent_id: string | null;
  status_emoji?: string | null;
  status_text?: string | null;
  mention_wakes_main?: boolean;
  before_big_work?: BeforeBigWork;
  new_art?: boolean;
  onboarding?: boolean;
}

export type BeforeBigWork = "ask_when_unclear" | "just_build" | "always_show_plan";

const RANK: Record<Role, number> = { view: 0, read: 1, write: 2, admin: 3 };

export function atLeast(me: Me | null, role: Role): boolean {
  return RANK[me?.role ?? "view"] >= RANK[role];
}

export const OPEN_ADMIN = "world:open-admin";

export type ProfileAction = "status" | "settings" | "progress" | "appearance" | "shortcuts" | "changelog";

const PROFILE_ITEM = cn(
  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-w-sm font-medium text-w-text2 outline-none transition-colors duration-100 hover:bg-w-sand hover:text-w-strong focus-visible:bg-w-sand focus-visible:text-w-strong",
);

export function ProfileMenu({ me, progress, onAction }: { me: Me | null; progress: Progress | null; onAction: (action: ProfileAction) => void }) {
  const [open, setOpen] = useState(false);
  const portrait = usePortrait(PLAYER_LOOK, 4);
  const name = me?.name || me?.email?.split("@")[0] || "You";
  const status = Boolean(me?.status_emoji || me?.status_text);
  const pick = (action: ProfileAction) => {
    setOpen(false);
    onAction(action);
  };
  const items: { action: ProfileAction; label: string; icon: Icon; keys?: string }[] = [
    { action: "appearance", label: "Appearance", icon: Palette },
    { action: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
    { action: "changelog", label: "What's new", icon: Newspaper },
  ];
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" aria-label={`${name}, your profile`} className={cn(BAR_ICON, "pointer-events-auto relative overflow-hidden p-0")}>
          <AgentAvatar portrait={portrait} size="1.75rem" tall />
          {me?.status_emoji && <span aria-hidden className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-[0.3rem] border-[1.5px] border-w-ink bg-w-paper text-[0.6rem] leading-none">{me.status_emoji}</span>}
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
          }}
          className={cn(MENU, "w-72 p-1.5 outline-none")}
        >
          <button type="button" onClick={() => pick("status")} className={cn("flex w-full items-center gap-3 rounded-lg p-2 text-left transition-colors duration-100 hover:bg-w-sand", FOCUS, "focus-visible:ring-offset-0")}>
            <AgentAvatar portrait={portrait} size="2.75rem" tall />
            <span className="min-w-0 flex-1">
              <span className={cn(PIXEL, "block truncate text-w-lg leading-none text-w-strong")}>{name}</span>
              <span className="mt-1.5 block truncate text-w-xs text-w-muted">
                {status ? (
                  <>
                    {me?.status_emoji ? <span className="mr-1">{me.status_emoji}</span> : null}
                    {me?.status_text}
                  </>
                ) : (
                  "Set a status"
                )}
              </span>
            </span>
          </button>
          {progress && (
            <div className="mt-1 overflow-hidden rounded-lg border-2 border-w-line [&>button]:border-t-0">
              <XpRow progress={progress} onClick={() => pick("progress")} />
            </div>
          )}
          <div aria-hidden className="mx-1 my-1.5 h-0.5 rounded-full bg-w-line" />
          {items.map((item) => (
            <button key={item.action} type="button" onClick={() => pick(item.action)} className={PROFILE_ITEM}>
              <item.icon size={16} weight="bold" className="shrink-0 text-w-muted" />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.keys && <Keycap size="sm">{item.keys}</Keycap>}
            </button>
          ))}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function XpRow({ progress, onClick }: { progress: Progress; onClick: () => void }) {
  const span = Math.max(1, progress.next_level_xp - progress.level_xp);
  const into = Math.max(0, Math.min(span, progress.xp - progress.level_xp));
  const pct = Math.round((into / span) * 100);
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${progress.next_level_xp - progress.xp} xp to level ${progress.level + 1}`}
      className={cn("flex w-full items-center gap-2 border-t-2 border-w-line px-3 py-1.5 text-left transition-colors duration-200 hover:bg-w-sand/70", FOCUS, "focus-visible:ring-inset focus-visible:ring-offset-0")}
    >
      <span className={cn(PIXEL, "shrink-0 text-w-sm leading-none text-w-text")}>Lv {progress.level}</span>
      <span className="h-2.5 min-w-[4rem] flex-1 overflow-hidden rounded-[0.1875rem] border-[1.5px] border-w-ink bg-w-field p-px" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progress to the next level">
        <span className="block h-full rounded-[1px] bg-w-teal bg-[repeating-linear-gradient(90deg,transparent_0_5px,rgb(var(--w-ink)/0.18)_5px_6px)] transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </span>
      <span className={cn(PIXEL, "shrink-0 text-w-xs leading-none tabular-nums text-w-muted")}>{progress.xp} xp</span>
      {progress.streak_alive && progress.streak > 1 && <span className={cn(PIXEL, "shrink-0 text-w-xs leading-none text-w-warn")} title={`${progress.streak} day streak`}>{progress.streak}d</span>}
    </button>
  );
}

export interface Slot {
  key: string;
  label: string;
  hint?: string;
  icon: Icon;
  image?: Portrait | null;
  group?: number;
  badge?: number;
  badgeLabel?: string;
  tone?: "gold" | "teal" | "plain" | "live";
  onClick?: () => void;
  onPress?: () => void;
  onRelease?: () => void;
  onCancel?: () => void;
}

export function BellButton({ unread, onClick }: { unread: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Needs your attention (N)"
      aria-label={`Notifications, ${unread} unread`}
      className={cn(BAR_ICON, "relative")}
    >
      {unread ? <BellRinging key={unread} size={21} weight="duotone" className="origin-top text-w-alert motion-safe:animate-w-ring" /> : <Bell size={21} weight="duotone" className="text-w-text" />}
      {unread > 0 && (
        <span className={BADGE}>
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}

export interface Toast {
  id: number;
  text: string;
  kind?: string;
  onClick?: () => void;
  target?: string;
  card?: string;
  linkedOnly?: boolean;
  bell?: boolean;
  at?: number;
}

const TOAST_MS = { info: 5000, action: 7000, urgent: 10000 };

function toastLife(toast: Toast): number {
  if (toast.kind === "attention.requested") return TOAST_MS.urgent;
  return toast.onClick ? TOAST_MS.action : TOAST_MS.info;
}

function ToastCard({ toast, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  const [held, setHeld] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const left = useRef(toastLife(toast));
  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    if (held || hidden) return;
    const started = performance.now();
    const timer = window.setTimeout(() => dismiss(toast.id), Math.max(left.current, 0));
    return () => {
      window.clearTimeout(timer);
      left.current -= performance.now() - started;
    };
  }, [held, hidden, dismiss, toast.id]);
  return (
    <motion.div
      layout
      {...NOTICE_MOTION}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHeld(false);
      }}
      className="group/toast pointer-events-auto relative flex max-w-xl items-center gap-1 rounded-xl border-[3px] border-w-ink bg-w-paper p-1 text-w-base shadow-[0_4px_0_rgb(var(--w-ink))]"
    >
      <button
        type="button"
        onClick={() => {
          toast.onClick?.();
          dismiss(toast.id);
        }}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 pl-1 pr-2 text-left transition-colors duration-150",
          toast.onClick ? "hover:bg-w-sand/60" : "cursor-default",
          FOCUS,
        )}
      >
        <GlyphTile glyph={eventGlyph(toast.kind ?? "")} size={30} />
        <span className="line-clamp-4 min-w-0 break-words">{toast.text}</span>
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        title="Dismiss"
        onClick={() => dismiss(toast.id)}
        className={cn(
          "grid h-8 w-8 shrink-0 place-items-center self-center rounded-lg text-w-muted opacity-60 transition-[opacity,background-color,color,transform] duration-150 hover:bg-w-sand hover:text-w-strong hover:opacity-100 active:bg-w-line focus-visible:opacity-100 active:scale-90 group-hover/toast:opacity-100 motion-reduce:transform-none [@media(hover:none)]:opacity-100",
          FOCUS,
        )}
      >
        <X size={16} weight="bold" />
      </button>
    </motion.div>
  );
}

export function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <MotionConfig reducedMotion="user">
      <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 top-20 z-40 flex flex-col items-center gap-2 px-3">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <ToastCard key={t.id} toast={t} dismiss={dismiss} />
          ))}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

export const SLOT_ICONS = { Quick: Lightning, Quests: Scroll, Chat: ChatsTeardrop, History: ClockCounterClockwise, Workshop: Hammer, Main: CrownSimple, Talk: Microphone, Lists: Notepad, Reports: BookOpenText, Terminal: TerminalWindow, Workspace: SquaresFour, Browser: Globe };
