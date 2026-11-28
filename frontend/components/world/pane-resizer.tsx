"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { startPaneResizeDrag } from "@/lib/pane-resize-drag";
import { cn } from "@/lib/utils";

const PREFIX = "world.pane.";
const COLLAPSE_AT = 0.6;
const pendingSettles = new WeakMap<HTMLElement, { timer: number; restore: () => void }>();

function clearPendingSettle(target: HTMLElement | null) {
  if (!target) return;
  const entry = pendingSettles.get(target);
  if (!entry) return;
  window.clearTimeout(entry.timer);
  pendingSettles.delete(target);
  entry.restore();
}

function scheduleSettle(target: HTMLElement, delayMs: number, restore: () => void) {
  clearPendingSettle(target);
  const timer = window.setTimeout(() => {
    const current = pendingSettles.get(target);
    if (!current || current.timer !== timer) return;
    pendingSettles.delete(target);
    restore();
  }, delayMs);
  pendingSettles.set(target, { timer, restore });
}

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
  onCollapse,
}: {
  pane: ReturnType<typeof usePaneWidth>;
  edge: "left" | "right" | "top";
  label: string;
  className?: string;
  onCollapse?: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [willCollapse, setWillCollapse] = useState(false);
  const [renderedDefault, setRenderedDefault] = useState<number | null>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef(pane);
  const dragRef = useRef<ReturnType<typeof startPaneResizeDrag> | null>(null);
  const collapseRef = useRef(onCollapse);
  paneRef.current = pane;
  collapseRef.current = onCollapse;
  useLayoutEffect(() => {
    const handle = handleRef.current;
    if (handle) clearPendingSettle(resizeTarget(handle, edge));
  }, [edge]);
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
    clearPendingSettle(target);
    const rem = rootRem();
    const vertical = edge === "top";
    const from = vertical ? e.clientY : e.clientX;
    const rect = target.getBoundingClientRect();
    const base = (vertical ? rect.height : rect.width) / rem;
    const current = paneRef.current;
    const dimension = vertical ? "height" : "width";
    const minDimension = vertical ? "min-height" : "min-width";
    const maxDimension = vertical ? "max-height" : "max-width";
    const edgeSpaces = vertical
      ? ["padding-top", "padding-bottom", "border-top-width", "border-bottom-width"]
      : ["padding-left", "padding-right", "border-left-width", "border-right-width"];
    const properties = [dimension, minDimension, maxDimension, ...edgeSpaces, "transition", "opacity"];
    const declarations = properties.map((property) => [property, target.style.getPropertyValue(property), target.style.getPropertyPriority(property)] as const);
    const restoreLayout = () => {
      target.removeAttribute("data-pane-snap");
      for (const [property, value, priority] of declarations) {
        if (property === "transition") continue;
        if (value) target.style.setProperty(property, value, priority);
        else target.style.removeProperty(property);
      }
    };
    const restoreTransition = () => {
      const transitionDeclaration = declarations.find(([property]) => property === "transition");
      if (!transitionDeclaration) return;
      const [, value, priority] = transitionDeclaration;
      if (value) target.style.setProperty("transition", value, priority);
      else target.style.removeProperty("transition");
    };
    const restore = () => {
      restoreLayout();
      restoreTransition();
    };
    const restoreEdgeSpaces = () => {
      for (const [property, value, priority] of declarations) {
        if (!edgeSpaces.includes(property)) continue;
        if (value) target.style.setProperty(property, value, priority);
        else target.style.removeProperty(property);
      }
    };
    const zeroEdgeSpaces = () => {
      for (const property of edgeSpaces) target.style.setProperty(property, "0px", "important");
    };
    const rawAt = (position: number) => {
      const delta = (position - from) / rem;
      return edge === "right" ? base + delta : base - delta;
    };
    const collapsible = !!collapseRef.current;
    const valueAt = (position: number) => {
      const raw = rawAt(position);
      return Math.min(current.max, collapsible ? Math.max(0, raw) : Math.max(current.min, raw));
    };
    const collapsesAt = (position: number) => collapsible && rawAt(position) < current.min * COLLAPSE_AT;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const drawerCurve = "cubic-bezier(0.32, 0.72, 0, 1)";
    const snapTransition = [dimension, minDimension, ...edgeSpaces, "opacity"]
      .map((prop) => `${prop} ${prop === "opacity" ? "200ms" : "260ms"} ${drawerCurve}`)
      .join(", ");
    let wasShut = false;
    let snapTimer: number | null = null;
    const clearSnapTimer = () => {
      if (snapTimer === null) return;
      window.clearTimeout(snapTimer);
      snapTimer = null;
    };
    target.style.setProperty("transition", "none");
    setDragging(true);
    setWillCollapse(false);
    const done = () => {
      dragRef.current = null;
      setDragging(false);
      setWillCollapse(false);
    };
    dragRef.current = startPaneResizeDrag({
      target: handle,
      pointerId: e.pointerId,
      start: from,
      axis: vertical ? "y" : "x",
      cursor: vertical ? "row-resize" : "col-resize",
      preview: (position) => {
        const raw = rawAt(position);
        const shut = collapsesAt(position);
        const width = valueAt(position);
        const fade = collapsible && raw < current.min ? Math.max(0.55, Math.min(1, 0.55 + ((raw - current.min * COLLAPSE_AT) / (current.min * (1 - COLLAPSE_AT))) * 0.45)) : 1;
        if (shut !== wasShut) {
          wasShut = shut;
          clearSnapTimer();
          setWillCollapse(shut);
          if (!reduce) {
            target.setAttribute("data-pane-snap", "");
            target.style.setProperty("transition", snapTransition);
            void target.offsetWidth;
          }
          if (shut) {
            target.style.setProperty(minDimension, "0");
            target.style.setProperty(maxDimension, `${current.max}rem`);
            target.style.setProperty(dimension, "0rem");
            zeroEdgeSpaces();
            target.style.setProperty("opacity", "0");
          } else {
            restoreEdgeSpaces();
            target.style.setProperty(minDimension, "0");
            target.style.setProperty(maxDimension, `${current.max}rem`);
            target.style.setProperty(dimension, `${width}rem`);
            target.style.setProperty("opacity", String(fade));
            if (!reduce) {
              snapTimer = window.setTimeout(() => {
                snapTimer = null;
                target.removeAttribute("data-pane-snap");
                target.style.setProperty("transition", "none");
              }, 270);
            }
          }
          return;
        }
        if (shut) return;
        target.style.setProperty(minDimension, collapsible ? "0" : `${current.min}rem`);
        target.style.setProperty(maxDimension, `${current.max}rem`);
        target.style.setProperty(dimension, `${width}rem`);
        target.style.setProperty("opacity", String(fade));
      },
      commit: (position) => {
        clearSnapTimer();
        if (collapsesAt(position)) {
          if (reduce) {
            flushSync(() => collapseRef.current?.());
            done();
            restore();
            return;
          }
          target.setAttribute("data-pane-snap", "");
          target.style.setProperty("transition", snapTransition);
          target.style.setProperty(minDimension, "0");
          target.style.setProperty(dimension, "0rem");
          zeroEdgeSpaces();
          target.style.setProperty("opacity", "0");
          flushSync(() => collapseRef.current?.());
          done();
          scheduleSettle(target, 360, restore);
          return;
        }
        const raw = rawAt(position);
        const next = Math.min(current.max, Math.max(current.min, raw));
        if (collapsible && raw < current.min) {
          if (reduce) {
            restore();
            if (Math.round(next * 4) !== Math.round(base * 4)) flushSync(() => paneRef.current.set(next));
            done();
            return;
          }
          const settleTransition = `${dimension} 320ms ${drawerCurve}, opacity 260ms ${drawerCurve}`;
          target.setAttribute("data-pane-snap", "");
          target.style.setProperty("transition", settleTransition);
          void target.offsetWidth;
          restoreEdgeSpaces();
          target.style.setProperty(minDimension, "0");
          target.style.setProperty(maxDimension, `${current.max}rem`);
          target.style.setProperty(dimension, `${next}rem`);
          target.style.setProperty("opacity", "1");
          flushSync(() => paneRef.current.set(next));
          done();
          scheduleSettle(target, 340, restore);
          return;
        }
        target.style.setProperty("transition", "none");
        restoreLayout();
        if (Math.round(next * 4) !== Math.round(base * 4)) flushSync(() => paneRef.current.set(next));
        void target.offsetWidth;
        restoreTransition();
        done();
      },
      rollback: () => {
        clearSnapTimer();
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
      if (e.key === shrink && onCollapse && base <= pane.min) onCollapse();
      else pane.set(base + (e.key === grow ? step : -step));
    } else if (e.key === "Home") {
      if (onCollapse) onCollapse();
      else pane.set(pane.min);
    }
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
      title={onCollapse ? "Drag to resize or hide, double-click to reset" : "Drag to resize, double-click to reset"}
      onFocus={measureDefault}
      onPointerDown={start}
      onDoubleClick={() => pane.set(null)}
      onKeyDown={onKey}
      className={cn(
        "group relative z-10 shrink-0 touch-none select-none outline-hidden",
        edge === "top"
          ? "h-0 w-full cursor-row-resize before:absolute before:inset-x-0 before:-top-1.5 before:h-3 before:content-[''] after:pointer-events-none after:absolute after:inset-x-0 after:-top-px after:h-0.5 after:rounded-full after:bg-w-teal after:opacity-0 after:scale-x-[0.4] after:transition-[opacity,transform,translate,scale,rotate] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-x-100 focus-visible:after:scale-x-100"
          : "w-0 cursor-col-resize before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-[''] after:pointer-events-none after:absolute after:inset-y-0 after:-left-px after:w-0.5 after:rounded-full after:bg-w-teal after:opacity-0 after:scale-y-[0.4] after:transition-[opacity,transform,translate,scale,rotate] after:duration-200 after:ease-w-out after:content-[''] hover:after:scale-y-100 focus-visible:after:scale-y-100",
        "hover:after:opacity-60 focus-visible:after:opacity-100",
        dragging && "after:scale-100 after:opacity-100",
        willCollapse && (edge === "top" ? "after:-top-0.5 after:h-1 after:bg-w-coral" : "after:-left-0.5 after:w-1 after:bg-w-coral"),
        className,
      )}
    />
  );
}
