"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ArrowCounterClockwise, BookOpenText, ChatsCircle, Check, Copy, DotsThree, LinkSimple, PencilSimple, Quotes, Trash } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { useCopy } from "@/lib/copy";
import { MENU } from "./controls";
import { Keycap, isMac } from "./keycap";
import Glide from "./glide";
import { messageUrl } from "./message-links";
import type { MessageActions } from "./message-row";

type Point = { x: number; y: number };

type Item = {
  key: string;
  label: string;
  icon: ReactNode;
  keys?: string[];
  hotkey?: (e: KeyboardEvent) => boolean;
  danger?: boolean;
  run: () => void | Promise<boolean>;
  done?: string;
};

const ROW =
  "group/item relative z-[1] flex w-full cursor-pointer select-none items-center gap-2.5 rounded-lg py-1.5 pl-2 pr-1.5 text-left text-w-sm text-w-text2 outline-none transition-colors duration-100 data-[highlighted]:text-w-strong";

function plain(e: KeyboardEvent, key: string) {
  return !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === key;
}

function groups(actions: MessageActions, copyText: (t: string) => Promise<boolean>): Item[][] {
  const { copy, link, onQuote, onReply, onEdit, onRewind, onDelete, onSaveReport } = actions;
  const mod = isMac() ? "⌘" : "Ctrl";
  const talk: Item[] = [];
  if (onReply) talk.push({ key: "reply", label: "Reply in thread", icon: <ChatsCircle size={16} weight="bold" />, keys: ["R"], hotkey: (e) => plain(e, "r"), run: onReply });
  if (onQuote) talk.push({ key: "quote", label: "Quote", icon: <Quotes size={16} weight="bold" />, keys: ["Q"], hotkey: (e) => plain(e, "q"), run: onQuote });
  if (onSaveReport) talk.push({ key: "report", label: "Save as report", icon: <BookOpenText size={16} weight="bold" />, run: onSaveReport });
  const share: Item[] = [];
  if (copy?.trim())
    share.push({
      key: "copy",
      label: "Copy text",
      icon: <Copy size={16} weight="bold" />,
      keys: [mod, "C"],
      hotkey: (e) => (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c",
      run: () => copyText(copy),
      done: "Copied",
    });
  if (link)
    share.push({ key: "link", label: "Copy link", icon: <LinkSimple size={16} weight="bold" />, keys: ["C"], hotkey: (e) => plain(e, "c"), run: () => copyText(messageUrl(link)), done: "Link copied" });
  const change: Item[] = [];
  if (onEdit) change.push({ key: "edit", label: "Edit", icon: <PencilSimple size={16} weight="bold" />, keys: ["E"], hotkey: (e) => plain(e, "e"), run: onEdit });
  if (onRewind) change.push({ key: "rewind", label: "Rewind to here", icon: <ArrowCounterClockwise size={16} weight="bold" />, run: onRewind });
  if (onDelete)
    change.push({
      key: "delete",
      label: "Delete",
      icon: <Trash size={16} weight="bold" />,
      keys: [isMac() ? "⌫" : "Del"],
      hotkey: (e) => !e.metaKey && !e.ctrlKey && (e.key === "Backspace" || e.key === "Delete"),
      danger: true,
      run: onDelete,
    });
  return [talk, share, change].filter((g) => g.length > 0);
}

export function hasMenuActions(actions?: MessageActions): boolean {
  if (!actions) return false;
  return !!(actions.copy?.trim() || actions.link || actions.onQuote || actions.onReply || actions.onEdit || actions.onRewind || actions.onDelete || actions.onSaveReport);
}

export function useMessageMenu() {
  const [at, setAt] = useState<Point | null>(null);
  const onContextMenu = (e: MouseEvent, row: HTMLElement) => {
    if (e.shiftKey || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    if (target.closest("a[href], input, textarea, [contenteditable=true], video, .cm-editor, .xterm")) return;
    const picked = window.getSelection();
    if (picked && !picked.isCollapsed && row.contains(picked.anchorNode)) return;
    e.preventDefault();
    setAt({ x: e.clientX, y: e.clientY });
  };
  const openFrom = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    setAt({ x: box.left, y: box.bottom + 4 });
  };
  return { at, onContextMenu, openFrom, close: () => setAt(null) };
}

export function MessageMenu({ at, onClose, actions }: { at: Point | null; onClose: () => void; actions: MessageActions }) {
  const [copied, copyText] = useCopy(900);
  const [done, setDone] = useState<string | null>(null);
  const [hi, setHi] = useState<string | null>(null);
  const closing = useRef<number | undefined>(undefined);
  const point = useRef<Point>({ x: 0, y: 0 });
  const kept = useRef<MessageActions>(actions);
  if (at) {
    point.current = at;
    kept.current = actions;
  }
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }),
      },
    }),
    [],
  );
  const sections = groups(at !== null ? actions : kept.current, copyText);
  const open = at !== null;

  useEffect(() => {
    if (open) {
      setDone(null);
      setHi(null);
    }
    return () => window.clearTimeout(closing.current);
  }, [open, at?.x, at?.y]);

  const choose = (item: Item) => {
    const result = item.run();
    if (!item.done) {
      onClose();
      return;
    }
    void Promise.resolve(result).then((ok) => {
      if (ok === false) return;
      setDone(item.key);
      window.clearTimeout(closing.current);
      closing.current = window.setTimeout(onClose, 520);
    });
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={2}
          collisionPadding={8}
          role="menu"
          aria-label="Message actions"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]"));
            if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
              e.preventDefault();
              const now = items.indexOf(document.activeElement as HTMLElement);
              const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : now < 0 ? (e.key === "ArrowDown" ? 0 : items.length - 1) : (now + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
              items[to]?.focus();
              return;
            }
            const hit = sections.flat().find((item) => item.hotkey?.(e.nativeEvent));
            if (!hit) return;
            e.preventDefault();
            choose(hit);
          }}
          tabIndex={-1}
          onPointerLeave={() => {
            setHi(null);
            const focused = document.activeElement as HTMLElement | null;
            if (focused?.closest("[role=menuitem]")) focused.blur();
          }}
          className={cn(MENU, "relative w-[min(15rem,calc(100vw-1rem))] p-1 outline-none")}
        >
          <Glide target="[data-highlighted]" className={cn("rounded-lg", sections.flat().find((i) => i.key === hi)?.danger ? "bg-w-rose" : "bg-w-sand")} />
          {sections.map((items, i) => (
            <div key={items[0].key} role="group" className={cn(i > 0 && "mt-1 border-t border-w-line pt-1")}>
              {items.map((item) => {
                const ok = done === item.key && copied;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="menuitem"
                    data-highlighted={hi === item.key ? "" : undefined}
                    onPointerMove={(e) => {
                      if (hi !== item.key) e.currentTarget.focus({ preventScroll: true });
                    }}
                    onFocus={() => setHi(item.key)}
                    onClick={() => choose(item)}
                    className={cn(ROW, item.danger && "text-w-danger data-[highlighted]:text-w-danger")}
                  >
                    <span className={cn("grid size-5 shrink-0 place-items-center transition-colors", ok ? "text-w-ok" : item.danger ? "text-w-danger" : "text-w-muted group-data-[highlighted]/item:text-w-strong")}>
                      {ok ? <Check size={16} weight="bold" className="motion-safe:animate-w-pop" /> : item.icon}
                    </span>
                    <span className={cn("min-w-0 flex-1 truncate", ok && "text-w-ok")}>{ok ? item.done : item.label}</span>
                    {item.keys && (
                      <span className="flex shrink-0 gap-0.5 opacity-80">
                        {item.keys.map((k) => (
                          <Keycap key={k} size="sm">
                            {k}
                          </Keycap>
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function MoreButton({ onOpen }: { onOpen: (el: HTMLElement) => void }) {
  return (
    <button
      type="button"
      aria-label="More actions"
      aria-haspopup="menu"
      title="More actions"
      onClick={(e) => onOpen(e.currentTarget)}
      className="rounded-md p-0.5 text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
    >
      <DotsThree size={12} weight="bold" />
    </button>
  );
}
