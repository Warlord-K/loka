"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useDragControls, useMotionValue, animate, type PanInfo } from "framer-motion";
import { DotsThreeOutline, MapTrifold, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { portraitRendering } from "./channel-ui";
import type { Slot } from "./hud";
import { EASE_SMOOTH } from "./motion";
import { FOCUS } from "./styles";

export function useMediaQuery(query: string, server = false): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => server,
  );
}

export const TAB_BAR_H = "calc(3.75rem + env(safe-area-inset-bottom))";

const SHEET_SPRING = { type: "spring", bounce: 0, visualDuration: 0.34 } as const;
const CLOSE_AT = 96;
const FLING = 520;

export function useSheetDismiss(open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

export function Sheet({
  open,
  onClose,
  label,
  title,
  children,
  className,
  bodyClassName,
  full = false,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  title?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  full?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useSheetDismiss(open, onClose);
  if (!mounted) return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <SheetBody key="sheet" onClose={onClose} label={label} title={title} className={className} bodyClassName={bodyClassName} full={full}>
          {children}
        </SheetBody>
      )}
    </AnimatePresence>,
    document.body,
  );
}

function SheetBody({ onClose, label, title, children, className, bodyClassName, full }: { onClose: () => void; label: string; title?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; full: boolean }) {
  const controls = useDragControls();
  const y = useMotionValue(0);
  const scroller = useRef<HTMLDivElement>(null);
  const end = (_: unknown, info: PanInfo) => {
    const projected = info.offset.y + (info.velocity.y / 1000) * (0.998 / (1 - 0.998));
    if (projected > CLOSE_AT * 2 || info.offset.y > CLOSE_AT * 1.5) onClose();
    else animate(y, 0, { ...SHEET_SPRING, velocity: info.velocity.y });
  };
  const startFromBody = (e: React.PointerEvent) => {
    const box = scroller.current;
    if (e.pointerType === "mouse" || !box || box.scrollTop > 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable=true], [data-no-sheet-drag]")) return;
    controls.start(e);
  };
  return (
    <div data-world-sheet className="fixed inset-0 z-[150] flex flex-col justify-end">
      <motion.button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH } }}
        exit={{ opacity: 0, transition: { duration: 0.18, ease: EASE_SMOOTH } }}
        className="absolute inset-0 cursor-default bg-w-scrim/45 backdrop-blur-[1px]"
      />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        drag="y"
        dragControls={controls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.04, bottom: 0.9 }}
        onDragEnd={end}
        style={{ y }}
        initial={{ y: "100%" }}
        animate={{ y: 0, transition: SHEET_SPRING }}
        exit={{ y: "100%", transition: { type: "spring", bounce: 0, visualDuration: 0.26 } }}
        className={cn(
          "relative flex w-full flex-col overflow-hidden rounded-t-[1.25rem] border-2 border-b-0 border-w-ink bg-w-paper text-w-text shadow-[0_-12px_40px_-12px_rgb(0_0_0/0.45)] motion-reduce:transition-none",
          full ? "h-[calc(100svh-2.5rem)]" : "max-h-[calc(100svh-2.5rem)]",
          className,
        )}
      >
        <div onPointerDown={(e) => controls.start(e)} className="shrink-0 cursor-grab touch-none select-none pb-1 pt-2 active:cursor-grabbing">
          <span aria-hidden className="mx-auto block h-1.5 w-10 rounded-full bg-w-line2" />
          {title && <div className="px-4 pb-1 pt-2">{title}</div>}
        </div>
        <div ref={scroller} onPointerDown={startFromBody} className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(1rem,env(safe-area-inset-bottom))]", bodyClassName)}>
          {children}
        </div>
      </motion.div>
    </div>
  );
}

export type TabSlot = Pick<Slot, "key" | "label" | "icon" | "image" | "badge" | "badgeLabel" | "onClick" | "hint">;

const TAB_ORDER = ["C", "Q", "L"];
const DESK_ONLY = new Set(["O", "I"]);

export function splitTabs(slots: TabSlot[]): { tabs: TabSlot[]; rest: TabSlot[] } {
  const tabs = TAB_ORDER.map((key) => slots.find((s) => s.key === key)).filter((s): s is TabSlot => Boolean(s));
  for (const s of slots) {
    if (tabs.length >= 3) break;
    if (!tabs.includes(s)) tabs.push(s);
  }
  return { tabs, rest: slots.filter((s) => !tabs.includes(s) && !DESK_ONLY.has(s.key)) };
}

function TabButton({ label, icon: Glyph, image, badge, active, onClick }: { label: string; icon: Icon; image?: TabSlot["image"]; badge?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={badge ? `${label}, ${badge} new` : label}
      className={cn("group relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 pt-1.5 outline-none", FOCUS, "focus-visible:ring-offset-0")}
    >
      <span className="relative grid h-8 w-12 place-items-center">
        {active && <motion.span layoutId="tab-mark" transition={{ type: "spring", bounce: 0, visualDuration: 0.28 }} aria-hidden className="absolute inset-0 rounded-xl border-2 border-w-ink bg-w-paper shadow-[0_2px_0_rgb(var(--w-ink))]" />}
        <span className={cn("relative transition-transform duration-150 ease-w-press group-active:scale-90 motion-reduce:transform-none", active ? "text-w-strong" : "text-w-text2")}>
          {image?.url ? <img src={image.url} alt="" className={cn("h-[1.25rem] w-auto", portraitRendering(image))} /> : <Glyph size={20} weight={active ? "fill" : "duotone"} />}
        </span>
        {badge ? (
          <span className="absolute -top-0.5 right-0.5 grid h-[1.0625rem] min-w-[1.0625rem] place-items-center rounded-md border-2 border-w-ink bg-w-alert px-0.5 text-w-3xs font-bold leading-none tabular-nums text-w-onalert">
            {badge > 99 ? "99+" : badge}
          </span>
        ) : null}
      </span>
      <span className={cn("max-w-full truncate px-0.5 text-w-2xs leading-tight", active ? "font-semibold text-w-strong" : "font-medium text-w-text2")}>{label}</span>
    </button>
  );
}

export function AppTabBar({
  slots,
  active,
  home,
  onHome,
  extra,
  hidden = false,
  homeLabel = "Loka",
}: {
  slots: TabSlot[];
  active: string | null;
  home: boolean;
  onHome: () => void;
  extra?: { key: string; label: string; icon: Icon; onClick: () => void; active?: boolean }[];
  hidden?: boolean;
  homeLabel?: string;
}) {
  const [more, setMore] = useState(false);
  const { tabs, rest } = splitTabs(slots);
  const moreActive = !home && !tabs.some((t) => t.key === active);
  const moreBadge = rest.reduce((sum, s) => sum + (s.badge ?? 0), 0);
  const pick = (fn?: () => void) => {
    setMore(false);
    fn?.();
  };
  return (
    <>
      <nav
        aria-label="Loka"
        inert={hidden}
        style={{ height: TAB_BAR_H }}
        className={cn(
          "absolute inset-x-0 bottom-0 z-[3] flex items-start border-t-2 border-w-line bg-w-paper px-1 pb-[env(safe-area-inset-bottom)] [background-image:linear-gradient(rgb(var(--w-sand)/0.5),rgb(var(--w-sand)/0.5))] transition-transform duration-300 ease-w-drawer motion-reduce:transition-none md:hidden",
          hidden && "translate-y-full",
        )}
      >
        <TabButton label={homeLabel} icon={MapTrifold} active={home} onClick={onHome} />
        {tabs.map((t) => (
          <TabButton key={t.key} label={t.label} icon={t.icon} image={t.image} badge={t.badge} active={active === t.key && !home} onClick={() => t.onClick?.()} />
        ))}
        <TabButton label="More" icon={DotsThreeOutline} badge={moreBadge} active={moreActive || more} onClick={() => setMore(true)} />
      </nav>
      <Sheet open={more} onClose={() => setMore(false)} label="More" title={<p className="text-w-base font-semibold text-w-strong">More</p>}>
        <div className="grid grid-cols-3 gap-2 px-3 pb-2 pt-1 min-[420px]:grid-cols-4">
          {rest.map((s) => (
            <MoreTile key={s.key} label={s.label} icon={s.icon} image={s.image} badge={s.badge} active={active === s.key && !home} onClick={() => pick(s.onClick)} />
          ))}
          {extra?.map((e) => (
            <MoreTile key={e.key} label={e.label} icon={e.icon} active={Boolean(e.active)} onClick={() => pick(e.onClick)} />
          ))}
        </div>
      </Sheet>
    </>
  );
}

function MoreTile({ label, icon: Glyph, image, badge, active, onClick }: { label: string; icon: Icon; image?: TabSlot["image"]; badge?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-[5.25rem] flex-col items-center justify-center gap-1.5 rounded-xl border-2 px-1.5 py-2.5 text-center transition-[transform,background-color,border-color] duration-150 ease-w-press active:scale-[0.96] motion-reduce:transform-none",
        FOCUS,
        active ? "border-w-ink bg-w-card shadow-[0_2px_0_rgb(var(--w-ink))]" : "border-w-line bg-w-card/60",
      )}
    >
      <span className="grid h-9 w-9 place-items-center rounded-lg bg-w-sand text-w-strong">
        {image?.url ? <img src={image.url} alt="" className={cn("h-6 w-auto", portraitRendering(image))} /> : <Glyph size={20} weight="duotone" />}
      </span>
      <span className="line-clamp-2 text-w-xs font-semibold leading-tight text-w-text">{label}</span>
      {badge ? <span className="absolute right-1.5 top-1.5 grid h-[1.0625rem] min-w-[1.0625rem] place-items-center rounded-md border-2 border-w-ink bg-w-alert px-0.5 text-w-3xs font-bold leading-none tabular-nums text-w-onalert">{badge}</span> : null}
    </button>
  );
}

export function DragHandle({ onClose, className, panel: panelSelector = "[data-drag-sheet]" }: { onClose: () => void; className?: string; panel?: string }) {
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") return;
    const panel = e.currentTarget.closest<HTMLElement>(panelSelector);
    if (!panel) return;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const t0 = performance.now();
    let dy = 0;
    panel.style.transition = "none";
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      panel.style.transform = `translateY(${dy}px)`;
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      const speed = dy / Math.max(1, performance.now() - t0);
      panel.style.transition = "transform 260ms cubic-bezier(0.32, 0.72, 0, 1)";
      if (dy > CLOSE_AT || speed > FLING / 1000) {
        panel.style.transform = "translateY(100%)";
        window.setTimeout(onClose, 200);
      } else panel.style.transform = "";
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  return (
    <div onPointerDown={start} className={cn("shrink-0 cursor-grab touch-none select-none py-2 md:hidden", className)}>
      <span aria-hidden className="mx-auto block h-1.5 w-10 rounded-full bg-w-line2" />
    </div>
  );
}

export const SHEET_ON_PHONE =
  "max-md:inset-x-0 max-md:bottom-0 max-md:top-auto max-md:mx-0 max-md:flex max-md:w-full max-md:max-w-none max-md:flex-col max-md:rounded-b-none max-md:rounded-t-[1.25rem] max-md:border-x-2 max-md:border-b-0 max-md:border-t-2 max-md:shadow-[0_-12px_40px_-12px_rgb(0_0_0/0.45)] max-md:pb-[env(safe-area-inset-bottom)] max-md:data-[state=open]:animate-w-sheet-in max-md:data-[state=closed]:animate-w-sheet-out";

export function SheetDragLayer() {
  useEffect(() => {
    const phone = window.matchMedia("(max-width: 767px)");
    const onStart = (e: TouchEvent) => {
      if (!phone.matches || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      const sheet = target?.closest<HTMLElement>(".w-sheet");
      if (!sheet || target?.closest("input, textarea, select, [contenteditable=true], .cm-editor, .xterm")) return;
      const touch = e.touches[0];
      const nearTop = touch.clientY - sheet.getBoundingClientRect().top < 48;
      if (!nearTop && sheet.scrollTop > 0) return;
      const y0 = touch.clientY;
      const x0 = touch.clientX;
      const t0 = performance.now();
      let dy = 0;
      let state: "wait" | "drag" | "off" = "wait";
      const move = (ev: TouchEvent) => {
        const t = ev.touches[0];
        if (!t) return;
        dy = t.clientY - y0;
        if (state === "wait") {
          if (Math.abs(t.clientX - x0) > Math.abs(dy) || dy < -4 || (!nearTop && sheet.scrollTop > 0)) {
            state = "off";
            return;
          }
          if (dy < 8) return;
          state = "drag";
          sheet.style.transition = "none";
        }
        if (state !== "drag") return;
        ev.preventDefault();
        sheet.style.translate = `0 ${Math.max(0, dy)}px`;
      };
      const end = () => {
        window.removeEventListener("touchmove", move);
        window.removeEventListener("touchend", end);
        window.removeEventListener("touchcancel", end);
        if (state !== "drag") return;
        const speed = dy / Math.max(1, performance.now() - t0);
        sheet.style.transition = "translate 240ms cubic-bezier(0.32, 0.72, 0, 1)";
        if (dy > CLOSE_AT || speed > FLING / 1000) {
          sheet.style.translate = "0 100%";
          window.setTimeout(() => {
            sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            window.setTimeout(() => {
              if (sheet.isConnected) sheet.style.translate = "";
            }, 400);
          }, 180);
        } else sheet.style.translate = "";
      };
      window.addEventListener("touchmove", move, { passive: false });
      window.addEventListener("touchend", end);
      window.addEventListener("touchcancel", end);
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    return () => document.removeEventListener("touchstart", onStart);
  }, []);
  return null;
}

const NO_SWIPE = "input, textarea, select, [contenteditable=true], pre, table, .cm-editor, .xterm, [data-no-swipe], [role=tablist], .overflow-x-auto";

export function useSwipeAway(enabled: boolean, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!enabled || !node) return;
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(NO_SWIPE)) return;
      const t = e.touches[0];
      const x0 = t.clientX;
      const y0 = t.clientY;
      const t0 = performance.now();
      const width = node.getBoundingClientRect().width || window.innerWidth;
      let dx = 0;
      let state: "wait" | "drag" | "off" = "wait";
      const move = (ev: TouchEvent) => {
        const p = ev.touches[0];
        if (!p) return;
        dx = p.clientX - x0;
        const dy = p.clientY - y0;
        if (state === "wait") {
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
            state = "off";
            return;
          }
          if (dx < 10 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
          state = "drag";
          node.style.transition = "none";
        }
        if (state !== "drag") return;
        ev.preventDefault();
        const over = Math.max(0, dx);
        node.style.translate = `${over}px 0`;
        const scrim = node.parentElement?.querySelector<HTMLElement>("[data-swipe-scrim]");
        if (scrim) scrim.style.opacity = String(Math.max(0, 1 - over / width));
      };
      const end = () => {
        window.removeEventListener("touchmove", move);
        window.removeEventListener("touchend", end);
        window.removeEventListener("touchcancel", end);
        if (state !== "drag") return;
        const velocity = (dx / Math.max(1, performance.now() - t0)) * 1000;
        const projected = dx + (velocity / 1000) * (0.998 / (1 - 0.998));
        const scrim = node.parentElement?.querySelector<HTMLElement>("[data-swipe-scrim]");
        node.style.transition = "translate 260ms cubic-bezier(0.32, 0.72, 0, 1)";
        if (projected > width * 0.5 || dx > width * 0.35) {
          node.style.translate = `${width}px 0`;
          window.setTimeout(() => {
            close.current();
            window.setTimeout(() => {
              if (node.isConnected) node.style.translate = "";
            }, 400);
          }, 200);
        } else {
          node.style.translate = "";
          if (scrim) {
            scrim.style.transition = "opacity 260ms ease";
            scrim.style.opacity = "";
          }
        }
      };
      window.addEventListener("touchmove", move, { passive: false });
      window.addEventListener("touchend", end);
      window.addEventListener("touchcancel", end);
    };
    node.addEventListener("touchstart", onStart, { passive: true });
    return () => node.removeEventListener("touchstart", onStart);
  }, [enabled, node]);
  return setNode;
}
