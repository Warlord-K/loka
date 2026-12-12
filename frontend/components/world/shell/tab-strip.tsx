"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { EASE_SMOOTH } from "../motion";
import { slideAfterNewTabs } from "./helpers";
import { TAB_PILL } from "./types";

export function TabPill() {
  return <span aria-hidden className={cn(TAB_PILL, "motion-safe:animate-w-tab-pill")} />;
}

export function TabLabel({ label, still = false }: { label: string; still?: boolean }) {
  const measure = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const titleState = useRef<{ committed: string; animated: string | null }>({ committed: label, animated: null });
  const [settling, setSettling] = useState(false);
  useLayoutEffect(() => {
    const node = measure.current;
    if (!node) return;
    const measureNow = () => {
      const next = Math.ceil(parseFloat(getComputedStyle(node).width) || node.scrollWidth);
      setWidth((current) => (current === next ? current : next));
    };
    measureNow();
    const watch = new ResizeObserver(measureNow);
    watch.observe(node);
    return () => watch.disconnect();
  }, [label]);
  const changing = label !== titleState.current.committed;
  const animate = changing ? !still : titleState.current.animated === label;
  useEffect(() => {
    if (titleState.current.committed !== label) {
      titleState.current = { committed: label, animated: !still ? label : null };
      if (!still) {
        setSettling(true);
        const timer = window.setTimeout(() => setSettling(false), 210);
        return () => window.clearTimeout(timer);
      }
      setSettling(false);
    }
  }, [label, still]);
  return (
    <span className={cn("relative min-w-0 max-w-full overflow-hidden", width !== null && "transition-[width] duration-200 ease-w-out motion-reduce:transition-none")} style={width === null ? undefined : { width }}>
      <span ref={measure} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 w-max whitespace-nowrap">{label}</span>
      <span key={label} className={cn("block", (changing && !still) || settling ? "whitespace-nowrap" : "truncate", animate && "animate-w-title motion-reduce:animate-none")}>{label}</span>
    </span>
  );
}

export function TabStripScroll({
  focused = true,
  children,
}: {
  focused?: boolean;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const outer = useRef<HTMLDivElement>(null);
  const scrollerWidth = useRef<number | null>(null);
  const popped = useRef(new WeakSet<Element>());
  useLayoutEffect(() => {
    const track = inner.current;
    if (!track) return;
    const width = slideAfterNewTabs(track, popped.current, outer.current, scrollerWidth.current);
    if (width !== null) scrollerWidth.current = width;
  });
  const [edges, setEdges] = useState<{ can: boolean; left: boolean; right: boolean }>({ can: false, left: false, right: false });
  const sync = useCallback(() => {
    const el = scroller.current;
    const track = inner.current;
    if (!el || !track) return;
    let flowWidth = 0;
    let visibleCount = 0;
    const childrenList = track.children;
    for (let i = 0; i < childrenList.length; i++) {
      const node = childrenList[i] as HTMLElement;
      if (window.getComputedStyle(node).position === "absolute") continue;
      flowWidth += node.getBoundingClientRect().width;
      visibleCount++;
    }
    if (visibleCount > 1) {
      const gap = parseFloat(window.getComputedStyle(track).columnGap || "0") || 0;
      flowWidth += (visibleCount - 1) * gap;
    }
    const viewWidth = el.getBoundingClientRect().width;
    const canScroll = flowWidth > viewWidth + 6 && el.scrollWidth > el.clientWidth + 6;
    const left = canScroll && el.scrollLeft > 4;
    const right = canScroll && el.scrollLeft + viewWidth < flowWidth - 6;
    setEdges((cur) => (cur.can === canScroll && cur.left === left && cur.right === right ? cur : { can: canScroll, left, right }));
  }, []);
  useEffect(() => {
    const el = scroller.current;
    const track = inner.current;
    if (!el || !track) return;
    let frame = 0;
    let settleTimer = 0;
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        sync();
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(sync, 180);
      });
    };
    sync();
    scrollerWidth.current = el.getBoundingClientRect().width;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === el) scrollerWidth.current = entry.borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width;
      }
      schedule();
    });
    ro.observe(el);
    ro.observe(track);
    const mo = new MutationObserver(schedule);
    mo.observe(track, { childList: true, subtree: true, characterData: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [sync]);
  const nudge = (dir: -1 | 1) => {
    scroller.current?.scrollBy({ left: dir * 180, behavior: "smooth" });
  };
  return (
    <div ref={outer} className="relative flex min-w-0 max-w-full items-center gap-0.5">
      <AnimatePresence initial={false}>
        {edges.can && (
          <motion.button
            key="tab-scroll-left"
            type="button"
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: "1.375rem", transition: { duration: 0.15, ease: EASE_SMOOTH } }}
            exit={{ opacity: 0, width: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } }}
            onClick={() => nudge(-1)}
            disabled={!edges.left}
            tabIndex={edges.left ? 0 : -1}
            aria-label="Scroll tabs left"
            className={cn(
              "grid h-7 shrink-0 place-items-center overflow-hidden rounded-md text-w-text2 transition-[color,background-color,opacity] duration-150 ease-w-out hover:bg-w-card hover:text-w-strong disabled:pointer-events-none disabled:opacity-30!",
              !focused && "opacity-75",
            )}
          >
            <CaretLeft size={11} weight="bold" />
          </motion.button>
        )}
      </AnimatePresence>
      <div
        ref={scroller}
        data-tab-scroller=""
        onScroll={sync}
        className="flex min-w-0 items-center overflow-x-auto px-0.5 py-1 scrollbar-none [&::-webkit-scrollbar]:hidden"
      >
        <div ref={inner} className="relative flex items-center gap-1">
          {children}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {edges.can && (
          <motion.button
            key="tab-scroll-right"
            type="button"
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: "1.375rem", transition: { duration: 0.15, ease: EASE_SMOOTH } }}
            exit={{ opacity: 0, width: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } }}
            onClick={() => nudge(1)}
            disabled={!edges.right}
            tabIndex={edges.right ? 0 : -1}
            aria-label="Scroll tabs right"
            className={cn(
              "grid h-7 shrink-0 place-items-center overflow-hidden rounded-md text-w-text2 transition-[color,background-color,opacity] duration-150 ease-w-out hover:bg-w-card hover:text-w-strong disabled:pointer-events-none disabled:opacity-30!",
              !focused && "opacity-75",
            )}
          >
            <CaretRight size={11} weight="bold" />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
