"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { MODAL_MOTION, SCRIM_MOTION } from "./motion";
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, MODAL, PIXEL, SCRIM } from "./styles";

export type ConfirmRequest = {
  title: string;
  body?: ReactNode;
  confirm: string;
  cancel?: string;
  danger?: boolean;
  onConfirm: () => void;
};

function Dialog({ request, onDone }: { request: ConfirmRequest; onDone: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    keep.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onDone();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [onDone]);
  return (
    <motion.div {...SCRIM_MOTION} className={cn(SCRIM, "z-[160]")} onPointerDown={(e) => e.target === e.currentTarget && onDone()}>
      <motion.div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={request.body ? bodyId : undefined}
        {...MODAL_MOTION}
        className={cn(MODAL, "max-w-sm origin-bottom p-5 sm:p-6")}
      >
        <h2 id={titleId} className={cn(PIXEL, "text-balance text-w-lg leading-tight text-w-strong")}>{request.title}</h2>
        {request.body && <div id={bodyId} className="mt-1.5 text-pretty text-w-sm leading-relaxed text-w-text2">{request.body}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <button ref={keep} type="button" onClick={onDone} className={BTN_SECONDARY}>
            {request.cancel ?? "Cancel"}
          </button>
          <button
            type="button"
            onClick={() => {
              request.onConfirm();
              onDone();
            }}
            className={request.danger ? BTN_DANGER : BTN_PRIMARY}
          >
            {request.confirm}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

export function ConfirmDialog({ request, onDone }: { request: ConfirmRequest | null; onDone: () => void }) {
  if (typeof document === "undefined") return null;
  return createPortal(<AnimatePresence>{request && <Dialog key={request.title} request={request} onDone={onDone} />}</AnimatePresence>, document.body);
}

type PendingConfirm = { text: string; action: string; danger: boolean; resolve: (ok: boolean) => void };
let showConfirm: ((next: PendingConfirm) => void) | null = null;

export function confirmAction(text: string, { action = "Continue", danger = false }: { action?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    if (!showConfirm) {
      resolve(window.confirm(text));
      return;
    }
    showConfirm({ text, action, danger, resolve });
  });
}

export function ConfirmHost() {
  const [open, setOpen] = useState<PendingConfirm | null>(null);
  const pending = useRef<PendingConfirm | null>(null);
  const settle = useCallback((ok: boolean) => {
    pending.current?.resolve(ok);
    pending.current = null;
    setOpen(null);
  }, []);
  const dismiss = useCallback(() => settle(false), [settle]);
  useEffect(() => {
    showConfirm = (next) => {
      pending.current?.resolve(false);
      pending.current = next;
      setOpen(next);
    };
    return () => {
      showConfirm = null;
      pending.current?.resolve(false);
    };
  }, []);
  const cut = open ? open.text.search(/[?.]\s/) : -1;
  const request = open && {
    title: cut > 0 ? open.text.slice(0, cut + 1) : open.text,
    body: cut > 0 ? open.text.slice(cut + 2) : undefined,
    confirm: open.action,
    danger: open.danger,
    onConfirm: () => settle(true),
  };
  return <ConfirmDialog request={request} onDone={dismiss} />;
}
