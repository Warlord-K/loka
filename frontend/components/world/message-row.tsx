"use client";

import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChatsCircle, Quotes } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { messageTime } from "@/lib/world";
import { CopyButton, EditButton, MessageStamp } from "./chat-kit";
import { HIGHLIGHT, LinkButton } from "./message-links";
import { MessageMenu, MoreButton, hasMenuActions, hasOverflowActions, useMessageMenu } from "./message-menu";

export const MSG_IN = "origin-bottom-left motion-safe:animate-w-msg-in motion-reduce:animate-w-fade";
export const MSG_OUT = "origin-bottom-right motion-safe:animate-w-msg-in motion-reduce:animate-w-fade";
export const MESSAGE_BODY_INDENT = "ml-[3.125rem]";
export const MESSAGE_ROW_BODY_PAD = "pl-[4.125rem]";
export const SETTLED_ROW = "[content-visibility:auto] hover:[content-visibility:visible] focus-within:[content-visibility:visible] data-[menu=open]:[content-visibility:visible]";
export const MSG_SEND = "origin-bottom-right motion-safe:animate-w-msg-send motion-reduce:animate-w-fade";

const SETTLE_MS = 700;
const FRESH_MS = 1600;
const BURST = 3;

interface Arrivals {
  scope: string | null;
  known: Set<string>;
  last: string | null;
  since: number;
  fresh: Map<string, number>;
}

export function useFreshMessages(scope: string | null | undefined, ids: readonly string[], quiet?: (id: string) => boolean) {
  const ref = useRef<Arrivals | null>(null);
  const now = typeof performance === "undefined" ? 0 : performance.now();
  const key = scope ?? null;
  let s = ref.current;
  if (!s || s.scope !== key) {
    s = { scope: key, known: new Set(ids), last: ids[ids.length - 1] ?? null, since: now, fresh: new Map() };
    ref.current = s;
  } else {
    const lastAt = s.last ? ids.lastIndexOf(s.last) : -1;
    const added = ids.filter((id, i) => !s!.known.has(id) && i > lastAt);
    const burst = added.length > BURST || now - s.since < SETTLE_MS;
    for (const id of ids) s.known.add(id);
    if (!burst) for (const id of added) if (!quiet?.(id)) s.fresh.set(id, now);
    if (ids.length) s.last = ids[ids.length - 1];
  }
  const fresh = s.fresh;
  return (id: string) => {
    const at = fresh.get(id);
    return at !== undefined && now - at < FRESH_MS;
  };
}

export function ReplyButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Reply in thread"
      title="Reply in thread"
      className="rounded-md p-1 text-w-muted hover:bg-w-sand hover:text-w-strong"
    >
      <ChatsCircle size={12} weight="bold" />
    </button>
  );
}

export function QuoteButton({ onClick, label = "Quote in chat" }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="rounded-md p-1 text-w-muted hover:bg-w-sand hover:text-w-strong"
    >
      <Quotes size={12} weight="bold" />
    </button>
  );
}

export interface MessageActions {
  copy?: string;
  link?: string;
  onQuote?: () => void;
  onReply?: () => void;
  onEdit?: () => void;
  onRewind?: () => void;
  onDelete?: () => void;
  onSaveReport?: () => void;
}

export const MessageToolbar = memo(function MessageToolbar({ actions, className }: { actions: MessageActions; className?: string }) {
  const { copy, link, onQuote, onReply, onEdit } = actions;
  const host = useRef<HTMLDivElement>(null);
  const menu = useMessageMenu();
  const handler = useRef(menu.onContextMenu);
  handler.current = menu.onContextMenu;
  const any = hasMenuActions(actions);
  useEffect(() => {
    const row = host.current?.parentElement;
    if (!row || !any) return;
    const listen = (e: MouseEvent) => handler.current(e, row);
    row.addEventListener("contextmenu", listen);
    return () => row.removeEventListener("contextmenu", listen);
  }, [any]);
  const [tucked, setTucked] = useState<number | null>(null);
  useEffect(() => {
    const bar = host.current;
    const row = bar?.parentElement;
    if (!bar || !row || !any) return;
    let clip: HTMLElement | null = null;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const edge = clip ? clip.getBoundingClientRect().top : 0;
      const rise = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const box = row.getBoundingClientRect();
      const room = Math.max(4, box.height - bar.offsetHeight - 4);
      setTucked(box.top - rise < edge + 2 ? Math.min(room, Math.max(4, edge - box.top + 4)) : null);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const enter = () => {
      if (!clip) {
        clip = row.parentElement;
        while (clip && !/(auto|scroll|hidden|clip)/.test(getComputedStyle(clip).overflowY)) clip = clip.parentElement;
      }
      clip?.addEventListener("scroll", onScroll, { passive: true });
      measure();
    };
    const leave = (e: Event) => {
      if (e.type === "focusout" && row.contains((e as FocusEvent).relatedTarget as Node | null)) return;
      if (e.type === "focusout" && row.matches(":hover")) return;
      clip?.removeEventListener("scroll", onScroll);
    };
    row.addEventListener("pointerenter", enter);
    row.addEventListener("focusin", enter);
    row.addEventListener("pointerleave", leave);
    row.addEventListener("focusout", leave);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      clip?.removeEventListener("scroll", onScroll);
      row.removeEventListener("pointerenter", enter);
      row.removeEventListener("focusin", enter);
      row.removeEventListener("pointerleave", leave);
      row.removeEventListener("focusout", leave);
    };
  }, [any]);
  const open = menu.at !== null;
  useEffect(() => {
    const row = host.current?.parentElement;
    if (!row) return;
    if (open) row.setAttribute("data-menu", "open");
    else row.removeAttribute("data-menu");
  }, [open]);
  if (!any) return null;
  return (
    <div
      ref={host}
      style={tucked === null ? undefined : { top: tucked }}
      className={cn(
        tucked === null && "-top-4",
        "pointer-events-none absolute right-4 z-10 flex items-center gap-0.5 rounded-lg border border-w-line2 bg-w-paper p-0.5 opacity-0 shadow-[0_6px_18px_rgb(var(--w-ink)/0.1)] transition-opacity duration-100 ease-w-out group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-data-[menu=open]:pointer-events-auto group-data-[menu=open]:opacity-100",
        "[&>button]:grid [&>button]:size-7 [&>button]:place-items-center [&>button]:p-0 [&>button]:opacity-100 [&>button]:outline-hidden [&>button]:transition-colors [&>button:focus-visible]:ring-2 [&>button:focus-visible]:ring-w-teal [&_svg]:h-3.75 [&_svg]:w-3.75 [&>button[aria-haspopup]]:text-w-text2 [&>button[aria-haspopup]_svg]:size-5",
        "pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:[&>button]:hidden pointer-coarse:[&>button:last-of-type]:grid pointer-coarse:[&>button:last-of-type]:size-8 pointer-coarse:top-1 pointer-coarse:right-2 pointer-coarse:border-transparent pointer-coarse:bg-transparent pointer-coarse:shadow-none pointer-coarse:group-data-[menu=open]:bg-w-sand",
        className,
      )}
    >
      {onReply && <ReplyButton onClick={onReply} />}
      {onQuote && <QuoteButton onClick={onQuote} />}
      {copy !== undefined && <CopyButton text={copy} />}
      {link && <LinkButton reference={link} />}
      {onEdit && <EditButton onClick={onEdit} />}
      <MoreButton onOpen={menu.openFrom} className={hasOverflowActions(actions) ? undefined : "pointer-fine:hidden!"} />
      <MessageMenu at={menu.at} onClose={menu.close} actions={actions} image={menu.image} overflow={menu.overflow} />
    </div>
  );
});

export const MessageAuthor = memo(function MessageAuthor({
  name,
  onOpen,
  renderName,
  agent,
  you,
  createdAt,
  editedAt,
  badges,
  children,
}: {
  name: string;
  onOpen?: () => void;
  renderName?: (label: string) => ReactNode;
  agent?: boolean;
  you?: boolean;
  createdAt: string;
  editedAt?: string | null;
  badges?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-w-md">
      {renderName ? (
        renderName(name)
      ) : onOpen ? (
        <button type="button" onClick={onOpen} className="font-semibold tracking-[-0.015em] text-w-strong transition-colors hover:text-w-link">
          {name}
        </button>
      ) : (
        <span className="font-semibold tracking-[-0.015em] text-w-strong">{name}</span>
      )}
      {agent && <span className="self-center rounded-[0.25rem] bg-w-sand px-1.5 py-px text-w-2xs font-medium text-w-muted">Agent</span>}
      {you && <span className="text-w-2xs font-medium text-w-faint">you</span>}
      {badges}
      <MessageStamp createdAt={createdAt} editedAt={editedAt} />
      {children}
    </p>
  );
});

export const MessageRow = memo(function MessageRow({
  id,
  first = true,
  createdAt,
  avatar,
  header,
  actions,
  editing,
  highlighted,
  flat,
  hover = true,
  fresh,
  settled = false,
  className,
  children,
}: {
  id?: string;
  first?: boolean;
  createdAt: string;
  avatar: ReactNode;
  header?: ReactNode;
  actions?: MessageActions;
  editing?: boolean;
  highlighted?: boolean;
  flat?: boolean;
  hover?: boolean;
  fresh?: "in" | "out" | false;
  settled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [timeShown, setTimeShown] = useState(false);
  const revealTime = useCallback(() => setTimeShown(true), []);
  return (
    <div
      data-message-id={id}
      onPointerEnter={!first && !timeShown ? revealTime : undefined}
      className={cn(
        "group relative flex select-text gap-3 px-4 font-normal text-w-md leading-[1.55] tracking-[-0.008em] in-data-scrolling:pointer-events-none data-[menu=open]:bg-w-sand/50",
        settled && cn(SETTLED_ROW, "[contain-intrinsic-size:auto_5.5rem]"),
        fresh === "in" && MSG_IN,
        fresh === "out" && MSG_OUT,
        hover && "hover:bg-w-sand/50",
        flat ? "py-1.5" : first ? "mt-3 pb-0.5 pt-1.5" : "py-0.5",
        highlighted && HIGHLIGHT,
        className,
      )}
    >
      <div className="relative w-9 shrink-0">
        {first ? (
          avatar
        ) : (
          <time dateTime={createdAt} className="invisible absolute right-0 top-0 whitespace-nowrap pt-1 text-right text-w-3xs tabular-nums text-w-faint group-hover:visible">
            {timeShown ? messageTime(createdAt) : null}
          </time>
        )}
      </div>
      <div className="min-w-0 max-w-[52rem] flex-1 pb-0.5">
        {first && header}
        {children}
      </div>
      {!editing && actions && <MessageToolbar actions={actions} />}
    </div>
  );
});
