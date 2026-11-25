"use client";

import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { startPaneResizeDrag } from "@/lib/pane-resize-drag";
import { cn } from "@/lib/utils";

export function SplitHandle({ dir, before, after, onDone, label }: { dir: "col" | "row"; before: number; after: number; onDone: (before: number, after: number) => void; label: string }) {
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
    const min = Math.min(160, total / 3);
    let a = before;
    let b = after;
    const elements = [prev, next];
    const declarations = elements.map((element) => ["flex-grow", "transition"].map((property) => [property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)] as const));
    const restore = () => {
      elements.forEach((element, index) => {
        for (const [property, value, priority] of declarations[index]) {
          if (value) element.style.setProperty(property, value, priority);
          else element.style.removeProperty(property);
        }
      });
    };
    prev.style.setProperty("transition", "none");
    next.style.setProperty("transition", "none");
    setDragging(true);
    const preview = (position: number) => {
      const delta = position - from;
      const nextA = Math.min(Math.max(sizeA + delta, min), total - min);
      a = (weights * nextA) / total;
      b = weights - a;
      prev.style.flexGrow = String(a);
      next.style.flexGrow = String(b);
    };
    const done = () => {
      dragRef.current = null;
      setDragging(false);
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
        if (Math.abs(a - before) > Number.EPSILON) flushSync(() => onDone(a, b));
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
      title="Drag to resize, double-click to even out"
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
        "group relative z-10 shrink-0 touch-none select-none outline-none",
        horizontal ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize",
        "after:pointer-events-none after:absolute after:rounded-full after:bg-w-teal after:opacity-0 after:transition-opacity after:duration-150 after:content-[''] hover:after:opacity-60 focus-visible:after:opacity-100",
        horizontal ? "after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2" : "after:inset-x-0 after:top-1/2 after:h-0.5 after:-translate-y-1/2",
        dragging && "after:opacity-100",
      )}
    />
  );
}
