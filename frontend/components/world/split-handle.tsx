"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { startPaneResizeDrag } from "@/lib/pane-resize-drag";
import { cn } from "@/lib/utils";
import { DROP_HINT_MOTION } from "./motion";

export function SplitHandle({ dir, before, after, onDone, onCollapse, label }: { dir: "col" | "row"; before: number; after: number; onDone: (before: number, after: number) => void; onCollapse?: (side: "before" | "after") => void; label: string }) {
  const [dragging, setDragging] = useState(false);
  const [collapseHint, setCollapseHint] = useState<"before" | "after" | null>(null);
  const dragRef = useRef<ReturnType<typeof startPaneResizeDrag> | null>(null);
  useEffect(() => () => dragRef.current?.cancel(), []);
  const horizontal = dir === "col";
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    const handle = e.currentTarget;
    const prev = handle.previousElementSibling as HTMLElement | null;
    const next = handle.nextElementSibling as HTMLElement | null;
    if (!prev || !next) return;
    e.preventDefault();
    const prevRect = prev.getBoundingClientRect();
    const nextRect = next.getBoundingClientRect();
    const sizeA = horizontal ? prevRect.width : prevRect.height;
    const sizeB = horizontal ? nextRect.width : nextRect.height;
    const total = sizeA + sizeB;
    const weights = before + after;
    const from = horizontal ? e.clientX : e.clientY;
    const min = Math.min(140, total / 4);
    const collapseAt = onCollapse ? Math.min(96, min * 0.68) : 0;
    let a = before;
    let b = after;
    let collapse: "before" | "after" | null = null;
    let snapTimer: ReturnType<typeof setTimeout> | null = null;
    const elements = [prev, next];
    const declarations = elements.map((element) => ["flex-grow", "transition", "overflow"].map((property) => [property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)] as const));
    const restore = () => {
      if (snapTimer) clearTimeout(snapTimer);
      elements.forEach((element, index) => {
        for (const [property, value, priority] of declarations[index]) {
          if (value) element.style.setProperty(property, value, priority);
          else element.style.removeProperty(property);
        }
      });
    };
    const restoreOverflow = () => {
      elements.forEach((element, index) => {
        const [, value, priority] = declarations[index][2];
        if (value) element.style.setProperty("overflow", value, priority);
        else element.style.removeProperty("overflow");
      });
    };
    const animateSnap = () => {
      if (snapTimer) clearTimeout(snapTimer);
      prev.style.setProperty("transition", "flex-grow 180ms cubic-bezier(0.22, 1, 0.36, 1)");
      next.style.setProperty("transition", "flex-grow 180ms cubic-bezier(0.22, 1, 0.36, 1)");
      snapTimer = setTimeout(() => {
        prev.style.setProperty("transition", "none");
        next.style.setProperty("transition", "none");
      }, 190);
    };
    prev.style.setProperty("transition", "none");
    next.style.setProperty("transition", "none");
    setDragging(true);
    const preview = (position: number) => {
      const delta = position - from;
      const rawA = sizeA + delta;
      const rawB = total - rawA;
      if (onCollapse && rawA < collapseAt) {
        if (collapse !== "before") animateSnap();
        collapse = "before";
        setCollapseHint("before");
        prev.style.flexGrow = "0";
        prev.style.overflow = "hidden";
        next.style.flexGrow = String(weights);
        restoreOverflowFor(next, declarations[1][2]);
        return;
      }
      if (onCollapse && rawB < collapseAt) {
        if (collapse !== "after") animateSnap();
        collapse = "after";
        setCollapseHint("after");
        next.style.flexGrow = "0";
        next.style.overflow = "hidden";
        prev.style.flexGrow = String(weights);
        restoreOverflowFor(prev, declarations[0][2]);
        return;
      }
      if (collapse !== null) animateSnap();
      collapse = null;
      setCollapseHint(null);
      restoreOverflow();
      const nextA = Math.min(Math.max(rawA, min), total - min);
      a = (weights * nextA) / total;
      b = weights - a;
      prev.style.flexGrow = String(a);
      next.style.flexGrow = String(b);
    };
    const done = () => {
      if (snapTimer) clearTimeout(snapTimer);
      dragRef.current = null;
      setDragging(false);
      setCollapseHint(null);
    };
    dragRef.current = startPaneResizeDrag({
      target: handle,
      pointerId: e.pointerId,
      start: from,
      axis: horizontal ? "x" : "y",
      cursor: horizontal ? "col-resize" : "row-resize",
      preview,
      commit: () => {
        restore();
        if (collapse && onCollapse) flushSync(() => onCollapse(collapse!));
        else if (Math.abs(a - before) > Number.EPSILON) flushSync(() => onDone(a, b));
        done();
      },
      rollback: () => {
        restore();
        done();
      },
    });
  };
  const reset = () => onDone((before + after) / 2, (before + after) / 2);
  return (
    <div
      role="separator"
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-label={label}
      tabIndex={0}
      title={onCollapse ? "Drag to resize or cover a side, double-click to even out" : "Drag to resize, double-click to even out"}
      onPointerDown={start}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        const grow = horizontal ? "ArrowRight" : "ArrowDown";
        const shrink = horizontal ? "ArrowLeft" : "ArrowUp";
        if (e.key !== grow && e.key !== shrink) return;
        e.preventDefault();
        const step = ((before + after) / 20) * (e.key === grow ? 1 : -1);
        const a = Math.min(Math.max(before + step, (before + after) * 0.15), (before + after) * 0.85);
        onDone(a, before + after - a);
      }}
      className={cn(
        "group relative z-20 shrink-0 touch-none select-none outline-none",
        horizontal
          ? "w-0 cursor-col-resize before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-[''] after:pointer-events-none after:absolute after:inset-y-0 after:-left-px after:w-0.5 after:rounded-full after:opacity-0 after:scale-y-[0.4] after:transition-[opacity,transform,background-color] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-y-100 focus-visible:after:scale-y-100"
          : "h-0 w-full cursor-row-resize before:absolute before:inset-x-0 before:-top-1.5 before:h-3 before:content-[''] after:pointer-events-none after:absolute after:inset-x-0 after:-top-px after:h-0.5 after:rounded-full after:opacity-0 after:scale-x-[0.4] after:transition-[opacity,transform,background-color] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-x-100 focus-visible:after:scale-x-100",
        "hover:after:opacity-60 focus-visible:after:opacity-100",
        collapseHint ? "after:bg-w-ink" : "after:bg-w-teal",
        dragging && "after:scale-100 after:opacity-100",
      )}
    >
      <AnimatePresence>
        {collapseHint && (
          <motion.span
            key="collapse-pill"
            {...DROP_HINT_MOTION}
            className={cn(
              "pointer-events-none absolute z-30 whitespace-nowrap rounded-lg border-2 border-w-ink bg-w-paper px-2.5 py-1 text-w-2xs font-semibold text-w-strong shadow-[0_3px_0_rgb(var(--w-ink))]",
              horizontal
                ? collapseHint === "before"
                  ? "left-3 top-1/2 -translate-y-1/2"
                  : "right-3 top-1/2 -translate-y-1/2"
                : collapseHint === "before"
                  ? "left-1/2 top-3 -translate-x-1/2"
                  : "bottom-3 left-1/2 -translate-x-1/2",
            )}
          >
            Release to combine &amp; fill
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

function restoreOverflowFor(element: HTMLElement, entry: readonly [string, string, string]) {
  const [, value, priority] = entry;
  if (value) element.style.setProperty("overflow", value, priority);
  else element.style.removeProperty("overflow");
}
