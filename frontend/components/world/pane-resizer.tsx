"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { startPaneResizeDrag } from "@/lib/pane-resize-drag";
import { cn } from "@/lib/utils";

const PREFIX = "world.pane.";

function rootRem(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

function stored(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function resizeTarget(handle: HTMLElement, edge: "left" | "right" | "top"): HTMLElement | null {
  return (edge === "right" ? handle.previousElementSibling : handle.nextElementSibling) as HTMLElement | null;
}

function renderedPaneSize(handle: HTMLElement, edge: "left" | "right" | "top", fallback: number): number {
  const target = resizeTarget(handle, edge);
  if (!target) return fallback;
  const rect = target.getBoundingClientRect();
  const size = edge === "top" ? rect.height : rect.width;
  return size > 0 ? size / rootRem() : fallback;
}

export function usePaneWidth(key: string, initial: number, min: number, max: number) {
  const clamp = useCallback((v: number) => Math.min(max, Math.max(min, v)), [min, max]);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const saved = stored(key);
    if (saved !== null) setWidth(clamp(saved));
  }, [key, clamp]);
  const set = useCallback(
    (v: number | null) => {
      const next = v === null ? null : clamp(Math.round(v * 4) / 4);
      setWidth(next);
      try {
        if (next === null) window.localStorage.removeItem(PREFIX + key);
        else window.localStorage.setItem(PREFIX + key, String(next));
      } catch {}
    },
    [key, clamp],
  );
  const style = (width === null ? {} : { "--pane-w": `${width}rem` }) as CSSProperties;
  return { width: width ?? initial, custom: width !== null, set, min, max, style };
}

export function PaneResizer({
  pane,
  edge,
  label,
  className,
}: {
  pane: ReturnType<typeof usePaneWidth>;
  edge: "left" | "right" | "top";
  label: string;
  className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const [renderedDefault, setRenderedDefault] = useState<number | null>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef(pane);
  const dragRef = useRef<ReturnType<typeof startPaneResizeDrag> | null>(null);
  paneRef.current = pane;
  useEffect(() => () => dragRef.current?.cancel(), []);
  const measureDefault = useCallback(() => {
    const handle = handleRef.current;
    if (pane.custom || !handle) return;
    const next = renderedPaneSize(handle, edge, pane.width);
    setRenderedDefault((current) => current === next ? current : next);
  }, [edge, pane.custom, pane.width]);
  useLayoutEffect(() => {
    if (pane.custom) setRenderedDefault(null);
    else measureDefault();
  }, [pane.custom, measureDefault]);

  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const target = resizeTarget(handle, edge);
    if (!target) return;
    const rem = rootRem();
    const vertical = edge === "top";
    const from = vertical ? e.clientY : e.clientX;
    const rect = target.getBoundingClientRect();
    const base = (vertical ? rect.height : rect.width) / rem;
    const current = paneRef.current;
    const dimension = vertical ? "height" : "width";
    const minDimension = vertical ? "min-height" : "min-width";
    const maxDimension = vertical ? "max-height" : "max-width";
    const properties = [dimension, minDimension, maxDimension, "transition"];
    const declarations = properties.map((property) => [property, target.style.getPropertyValue(property), target.style.getPropertyPriority(property)] as const);
    const restore = () => {
      for (const [property, value, priority] of declarations) {
        if (value) target.style.setProperty(property, value, priority);
        else target.style.removeProperty(property);
      }
    };
    const valueAt = (position: number) => {
      const delta = (position - from) / rem;
      const value = edge === "right" ? base + delta : base - delta;
      return Math.min(current.max, Math.max(current.min, value));
    };
    target.style.setProperty("transition", "none");
    setDragging(true);
    const done = () => {
      dragRef.current = null;
      setDragging(false);
    };
    dragRef.current = startPaneResizeDrag({
      target: handle,
      pointerId: e.pointerId,
      start: from,
      axis: vertical ? "y" : "x",
      cursor: vertical ? "row-resize" : "col-resize",
      preview: (position) => {
        target.style.setProperty(minDimension, `${current.min}rem`);
        target.style.setProperty(maxDimension, `${current.max}rem`);
        target.style.setProperty(dimension, `${valueAt(position)}rem`);
      },
      commit: (position) => {
        const next = valueAt(position);
        restore();
        if (Math.round(next * 4) !== Math.round(base * 4)) flushSync(() => paneRef.current.set(next));
        done();
      },
      rollback: () => {
        restore();
        done();
      },
    });
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const grow = edge === "right" ? "ArrowRight" : edge === "top" ? "ArrowUp" : "ArrowLeft";
    const shrink = edge === "right" ? "ArrowLeft" : edge === "top" ? "ArrowDown" : "ArrowRight";
    const step = e.shiftKey ? 4 : 1;
    if (e.key === grow || e.key === shrink) {
      const base = pane.custom ? pane.width : renderedPaneSize(e.currentTarget, edge, pane.width);
      pane.set(base + (e.key === grow ? step : -step));
    } else if (e.key === "Home") pane.set(pane.min);
    else if (e.key === "End") pane.set(pane.max);
    else if (e.key === "Enter") pane.set(null);
    else return;
    e.preventDefault();
  };
  const ariaWidth = Math.min(pane.max, Math.max(pane.min, pane.custom ? pane.width : renderedDefault ?? pane.width));

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation={edge === "top" ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuenow={Math.round(ariaWidth * 16)}
      aria-valuemin={Math.round(pane.min * 16)}
      aria-valuemax={Math.round(pane.max * 16)}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onFocus={measureDefault}
      onPointerDown={start}
      onDoubleClick={() => pane.set(null)}
      onKeyDown={onKey}
      className={cn(
        "group relative z-10 shrink-0 touch-none select-none outline-none",
        edge === "top"
          ? "h-0 w-full cursor-row-resize before:absolute before:inset-x-0 before:-top-1.5 before:h-3 before:content-[''] after:pointer-events-none after:absolute after:inset-x-0 after:-top-px after:h-0.5 after:rounded-full after:bg-w-teal after:opacity-0 after:scale-x-[0.4] after:transition-[opacity,transform] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-x-100 focus-visible:after:scale-x-100"
          : "w-0 cursor-col-resize before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-[''] after:pointer-events-none after:absolute after:inset-y-0 after:-left-px after:w-0.5 after:rounded-full after:bg-w-teal after:opacity-0 after:scale-y-[0.4] after:transition-[opacity,transform] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-y-100 focus-visible:after:scale-y-100",
        "hover:after:opacity-60 focus-visible:after:opacity-100",
        dragging && "after:scale-100 after:opacity-100",
        className,
      )}
    />
  );
}
