"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ArrowCounterClockwise, ArrowsOut, BookOpenText, ChatsCircle, Check, Copy, DotsThree, DownloadSimple, ImageSquare, LinkSimple, PencilSimple, Quotes, Trash } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { useCopy } from "@/lib/copy";
import { absoluteUrl, copyImage, saveImage } from "@/lib/image-copy";
import { MENU } from "./controls";
import { Keycap, isMac } from "./keycap";
import Glide from "./glide";
import { messageUrl } from "./message-links";
import type { MessageActions } from "./message-row";

type Point = { x: number; y: number };

export type MenuImage = { url: string; name: string; open?: () => void };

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
  "group/item relative z-1 flex w-full cursor-pointer select-none items-center gap-2.5 rounded-lg py-1.5 pl-2 pr-1.5 text-left text-w-sm text-w-text2 outline-hidden transition-colors duration-100 data-highlighted:text-w-strong";

function plain(e: KeyboardEvent, key: string) {
  return !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === key;
}

function groups(actions: MessageActions, copyText: (t: string) => Promise<boolean>): Item[][] {
  const { copy, link, onQuote, onReply, onEdit, onRewind, onDelete, onSaveReport } = actions;
  const mod = isMac() ? "⌘" : "Ctrl";
  const talk: Item[] = [];
  if (onReply) talk.push({ key: "reply", label: "Reply in thread", icon: <ChatsCircle size={16} weight="bold" />, keys: ["R"], hotkey: (e) => plain(e, "r"), run: onReply });
  if (onQuote) talk.push({ key: "quote", label: "Quote", icon: <Quotes size={16} weight="bold" />, keys: ["Q"], hotkey: (e) => plain(e, "q"), run: onQuote });
  if (onSaveReport) talk.push({ key: "report", label: "Save as page", icon: <BookOpenText size={16} weight="bold" />, run: onSaveReport });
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

function imageGroup(image: MenuImage, copyText: (t: string) => Promise<boolean>): Item[] {
  const items: Item[] = [];
  if (image.open) items.push({ key: "image-open", label: "Open full size", icon: <ArrowsOut size={16} weight="bold" />, run: image.open });
  items.push({ key: "image-copy", label: "Copy image", icon: <ImageSquare size={16} weight="bold" />, run: () => copyImage(image.url), done: "Copied" });
  items.push({ key: "image-save", label: "Save image", icon: <DownloadSimple size={16} weight="bold" />, run: () => saveImage(image.url, image.name) });
  items.push({ key: "image-link", label: "Copy image link", icon: <LinkSimple size={16} weight="bold" />, run: () => copyText(absoluteUrl(image.url)), done: "Link copied" });
  return items;
}

function imageAt(target: HTMLElement): MenuImage | null {
  const host = target.closest<HTMLElement>("[data-menu-image]");
  const url = host?.dataset.menuImage;
  if (!host || !url) return null;
  const opener = host.matches("[data-menu-image-open]") ? host : host.querySelector<HTMLElement>("[data-menu-image-open]");
  return { url, name: host.dataset.menuImageName || "picture", open: opener ? () => opener.click() : undefined };
}

const OVERFLOW = new Set(["report", "rewind", "delete"]);

export function hasOverflowActions(actions: MessageActions): boolean {
  return !!(actions.onSaveReport || actions.onRewind || actions.onDelete);
}

export function hasMenuActions(actions?: MessageActions): boolean {
  if (!actions) return false;
  return !!(actions.copy?.trim() || actions.link || actions.onQuote || actions.onReply || actions.onEdit || actions.onRewind || actions.onDelete || actions.onSaveReport);
}

export function useMessageMenu() {
  const [at, setAt] = useState<Point | null>(null);
  const [image, setImage] = useState<MenuImage | null>(null);
  const [overflow, setOverflow] = useState(false);
  const onContextMenu = (e: MouseEvent, row: HTMLElement) => {
    if (e.shiftKey || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    if (target.closest("a[href], input, textarea, [contenteditable=true], video, .cm-editor, .xterm")) return;
    const picked = window.getSelection();
    if (picked && !picked.isCollapsed && row.contains(picked.anchorNode)) return;
    e.preventDefault();
    setImage(imageAt(target));
    setOverflow(false);
    setAt({ x: e.clientX, y: e.clientY });
  };
  const openFrom = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    setImage(null);
    setOverflow(window.matchMedia("(pointer: fine)").matches);
    setAt({ x: box.left, y: box.bottom + 4 });
  };
  return { at, image, overflow, onContextMenu, openFrom, close: () => setAt(null) };
}

export function useImageMenu() {
  const [at, setAt] = useState<Point | null>(null);
  const [image, setImage] = useState<MenuImage | null>(null);
  const onContextMenu = (e: ReactMouseEvent, next: MenuImage) => {
    e.stopPropagation();
    if (e.shiftKey || e.defaultPrevented) return;
    e.preventDefault();
    setImage(next);
    setAt({ x: e.clientX, y: e.clientY });
  };
  return { at, image, onContextMenu, close: () => setAt(null) };
}

export function ImageMenu({ at, image, onClose, className }: { at: Point | null; image: MenuImage | null; onClose: () => void; className?: string }) {
  const [, copyText] = useCopy(900);
  const kept = useRef<MenuImage | null>(image);
  if (at && image) kept.current = image;
  const shown = kept.current;
  return <ActionMenu at={at && image ? at : null} onClose={onClose} sections={shown ? [imageGroup(shown, copyText)] : []} label="Picture actions" className={className} />;
}

export function MessageMenu({ at, onClose, actions, image, overflow = false }: { at: Point | null; onClose: () => void; actions: MessageActions; image?: MenuImage | null; overflow?: boolean }) {
  const [, copyText] = useCopy(900);
  const kept = useRef<{ actions: MessageActions; image: MenuImage | null; overflow: boolean }>({ actions, image: image ?? null, overflow });
  if (at) kept.current = { actions, image: image ?? null, overflow };
  const all = groups(kept.current.actions, copyText);
  const shown = kept.current.overflow ? all.map((g) => g.filter((item) => OVERFLOW.has(item.key))).filter((g) => g.length > 0) : all;
  const sections = [...(kept.current.image ? [imageGroup(kept.current.image, copyText)] : []), ...shown];
  return <ActionMenu at={at} onClose={onClose} sections={sections} label="Message actions" />;
}

function ActionMenu({ at, onClose, sections, label, className }: { at: Point | null; onClose: () => void; sections: Item[][]; label: string; className?: string }) {
  const [done, setDone] = useState<string | null>(null);
  const [hi, setHi] = useState<string | null>(null);
  const closing = useRef<number | undefined>(undefined);
  const point = useRef<Point>({ x: 0, y: 0 });
  if (at) point.current = at;
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }),
      },
    }),
    [],
  );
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
          aria-label={label}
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
          className={cn(MENU, "relative w-[min(15rem,calc(100vw-1rem))] p-1 outline-hidden", className)}
        >
          <Glide target="[data-highlighted]" className={cn("rounded-lg", sections.flat().find((i) => i.key === hi)?.danger ? "bg-w-rose" : "bg-w-sand")} />
          {sections.map((items, i) => (
            <div key={items[0].key} role="group" className={cn(i > 0 && "mt-1 border-t border-w-line pt-1")}>
              {items.map((item) => {
                const ok = done === item.key;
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
                    className={cn(ROW, item.danger && "text-w-danger data-highlighted:text-w-danger")}
                  >
                    <span className={cn("grid size-5 shrink-0 place-items-center transition-colors", ok ? "text-w-ok" : item.danger ? "text-w-danger" : "text-w-muted group-data-highlighted/item:text-w-strong")}>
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

export function MoreButton({ onOpen, className }: { onOpen: (el: HTMLElement) => void; className?: string }) {
  return (
    <button
      type="button"
      aria-label="More actions"
      aria-haspopup="menu"
      title="More actions"
      onClick={(e) => onOpen(e.currentTarget)}
      className={cn("rounded-md p-0.5 text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong", className)}
    >
      <DotsThree size={12} weight="bold" />
    </button>
  );
}
