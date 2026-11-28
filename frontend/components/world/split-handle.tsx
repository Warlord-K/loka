"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { startPaneResizeDrag } from "@/lib/pane-resize-drag";
import { cn } from "@/lib/utils";

export function SplitHandle({ dir, before, after, onDone, onCollapse, label }: { dir: "col" | "row"; before: number; after: number; onDone: (before: number, after: number) => void; onCollapse?: (side: "before" | "after") => void; label: string }) {
  const [dragging, setDragging] = useState(false);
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
    const collapseAt = onCollapse ? Math.min(84, min * 0.6) : 0;
    let a = before;
    let b = after;
    let collapsed = false;
    const elements = [prev, next];
    const declarations = elements.map((element) => ["flex-grow", "transition", "overflow"].map((property) => [property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)] as const));
    const restoreLayout = () => {
      elements.forEach((element, index) => {
        for (const [property, value, priority] of declarations[index]) {
          if (property === "transition") continue;
          if (value) element.style.setProperty(property, value, priority);
          else element.style.removeProperty(property);
        }
      });
    };
    const restoreTransition = () => {
      elements.forEach((element, index) => {
        const [, value, priority] = declarations[index][1];
        if (value) element.style.setProperty("transition", value, priority);
        else element.style.removeProperty("transition");
      });
    };
    const restore = () => {
      restoreLayout();
      restoreTransition();
    };
    prev.style.setProperty("transition", "none");
    next.style.setProperty("transition", "none");
    setDragging(true);
    const done = () => {
      dragRef.current = null;
      setDragging(false);
    };
    const collapseNow = (side: "before" | "after", liveSize: number) => {
      if (collapsed || !onCollapse) return;
      collapsed = true;
      const liveShare = total > 0 ? Math.min(Math.max(liveSize / total, 0.04), 0.45) : 0.1;
      const activeDrag = dragRef.current;
      dragRef.current = null;
      activeDrag?.stop();
      done();
      const container = prev.parentElement;
      restoreLayout();
      container?.setAttribute("data-leave-share", String(liveShare));
      flushSync(() => onCollapse(side));
      container?.removeAttribute("data-leave-share");
      restoreTransition();
    };
    const preview = (position: number) => {
      if (collapsed) return;
      const delta = position - from;
      const rawA = sizeA + delta;
      const rawB = total - rawA;
      if (onCollapse && rawA < collapseAt) {
        collapseNow("before", Math.max(0, rawA));
        return;
      }
      if (onCollapse && rawB < collapseAt) {
        collapseNow("after", Math.max(0, rawB));
        return;
      }
      const minSize = weights >= 0.3 ? Math.max(min, (0.15 / weights) * total) : min;
      const bound = Math.min(minSize, total / 2);
      const nextA = Math.min(Math.max(rawA, bound), total - bound);
      a = (weights * nextA) / total;
      b = weights - a;
      prev.style.flexGrow = String(a);
      next.style.flexGrow = String(b);
    };
    dragRef.current = startPaneResizeDrag({
      target: handle,
      pointerId: e.pointerId,
      start: from,
      axis: horizontal ? "x" : "y",
      cursor: horizontal ? "col-resize" : "row-resize",
      preview,
      commit: () => {
        if (collapsed) return;
        prev.style.setProperty("transition", "none");
        next.style.setProperty("transition", "none");
        restoreLayout();
        if (Math.abs(a - before) > Number.EPSILON) flushSync(() => onDone(a, b));
        void prev.offsetWidth;
        void next.offsetWidth;
        restoreTransition();
        done();
      },
      rollback: () => {
        if (collapsed) return;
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
      title={onCollapse ? "Drag to resize or pull to an edge to close, double-click to even out" : "Drag to resize, double-click to even out"}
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
        "group relative z-20 shrink-0 touch-none select-none outline-hidden",
        horizontal
          ? "w-0 cursor-col-resize before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-[''] after:pointer-events-none after:absolute after:inset-y-0 after:-left-px after:w-0.5 after:rounded-full after:opacity-0 after:scale-y-[0.4] after:transition-[opacity,transform,translate,scale,rotate,background-color] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-y-100 focus-visible:after:scale-y-100"
          : "h-0 w-full cursor-row-resize before:absolute before:inset-x-0 before:-top-1.5 before:h-3 before:content-[''] after:pointer-events-none after:absolute after:inset-x-0 after:-top-px after:h-0.5 after:rounded-full after:opacity-0 after:scale-x-[0.4] after:transition-[opacity,transform,translate,scale,rotate,background-color] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-x-100 focus-visible:after:scale-x-100",
        "hover:after:opacity-60 focus-visible:after:opacity-100",
        "after:bg-w-teal",
        dragging && "after:scale-100 after:opacity-100",
      )}
    />
  );
}
