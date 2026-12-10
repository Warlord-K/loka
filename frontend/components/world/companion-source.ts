import type { DragEvent, HTMLAttributes, KeyboardEvent, MouseEvent } from "react";
import type { LinkedMessage } from "./message-links";

export const COMPANION_SOURCE_EVENT = "world:companion-source";
export const COMPANION_SOURCE_DRAG = "application/x-loka-companion-source";

export type CompanionSource =
  | { kind: "report" | "quest" | "agent" | "channel"; id: string; title?: string; canvas?: boolean }
  | { kind: "thread"; scope: "channel" | "agent"; scopeId: string; rootId: string; title?: string }
  | { kind: "patch"; id: string; title: string; summary: string }
  | { kind: "web"; url: string; title?: string }
  | { kind: "message"; link: LinkedMessage };

export type CompanionSourceEvent =
  | { type: "menu"; source: CompanionSource; trigger: HTMLElement; x: number; y: number; onPlaced?: () => void }
  | { type: "open"; source: CompanionSource; onPlaced?: () => void; center?: boolean }
  | { type: "drag"; source: CompanionSource; onPlaced?: () => void }
  | { type: "end" };

export function companionWebSource(url: string | undefined, title?: string): Extract<CompanionSource, { kind: "web" }> | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password ? { kind: "web", url: parsed.href, title } : null;
  } catch {
    return null;
  }
}

function dispatch(detail: CompanionSourceEvent): boolean {
  return !window.dispatchEvent(new CustomEvent<CompanionSourceEvent>(COMPANION_SOURCE_EVENT, { detail, cancelable: true }));
}

const acceptedDrags = new WeakSet<EventTarget>();

function openMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, source: CompanionSource, onPlaced?: () => void): void {
  const keyboard = "key" in event;
  if (keyboard && event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
  const nested = event.target && "closest" in event.target ? (event.target as Element).closest<HTMLElement>("button,a,[tabindex]") : null;
  const trigger = event.currentTarget.matches("button,a,[tabindex]") ? event.currentTarget : nested ?? event.currentTarget;
  const box = trigger.getBoundingClientRect();
  const x = keyboard ? box.left : event.clientX;
  const y = keyboard ? box.bottom : event.clientY;
  if (!dispatch({ type: "menu", source, trigger, x, y, ...(onPlaced ? { onPlaced } : {}) })) return;
  event.preventDefault();
  event.stopPropagation();
}

export function openCompanionSource(source: CompanionSource, onPlaced?: () => void, center = false): boolean {
  return dispatch({ type: "open", source, ...(onPlaced ? { onPlaced } : {}), ...(center ? { center } : {}) });
}

export function opensInNewTab(event: { metaKey: boolean; ctrlKey: boolean; button?: number }): boolean {
  return event.button === 1 || event.metaKey || event.ctrlKey;
}

export function startCompanionDrag(event: DragEvent<HTMLElement>, source: CompanionSource): boolean {
  if (!dispatch({ type: "drag", source })) return false;
  acceptedDrags.add(event.currentTarget);
  event.dataTransfer.setData(COMPANION_SOURCE_DRAG, "");
  return true;
}

export function endCompanionDrag(event: DragEvent<HTMLElement>): void {
  if (!acceptedDrags.has(event.currentTarget)) return;
  acceptedDrags.delete(event.currentTarget);
  dispatch({ type: "end" });
}

export function companionSourceProps<T extends HTMLElement>(source: CompanionSource, drag?: (event: DragEvent<T>) => void, onPlaced?: () => void): HTMLAttributes<T> {
  return {
    draggable: true,
    onContextMenu: (event) => openMenu(event, source, onPlaced),
    onKeyDown: (event) => openMenu(event, source, onPlaced),
    onDragStart: (event) => {
      acceptedDrags.delete(event.currentTarget);
      drag?.(event);
      if (!dispatch({ type: "drag", source, ...(onPlaced ? { onPlaced } : {}) })) return;
      acceptedDrags.add(event.currentTarget);
      event.stopPropagation();
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData(COMPANION_SOURCE_DRAG, source.kind);
    },
    onDragEnd: (event) => {
      if (!acceptedDrags.has(event.currentTarget)) return;
      acceptedDrags.delete(event.currentTarget);
      event.stopPropagation();
      dispatch({ type: "end" });
    },
  };
}
