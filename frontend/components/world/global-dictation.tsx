"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Copy, WarningCircle } from "@phosphor-icons/react";
import { escapeTaken, takeEscape } from "@/lib/escape";
import { joinWords, padded } from "@/lib/dictation";
import { cn } from "@/lib/utils";
import { BOTTOM_TOAST_MOTION } from "./motion";
import { BTN_SECONDARY_SM } from "./styles";
import { TOAST_CARD, TOAST_INNER, TOAST_TILE, ToastDismissButton } from "./toast-kit";
import { PushToTalkKeys, TalkStatus, isDictationKey, isDictationRelease, useDictation } from "./voice-ui";
import type { DictationContext } from "./dictation-engine";

const TAP_MS = 350;
const NOTICE_MS = 6000;
const TEXT_INPUTS = new Set(["text", "search", "url", "email", "tel", ""]);

type Target =
  | { kind: "field"; el: HTMLInputElement | HTMLTextAreaElement; start: number; end: number }
  | { kind: "editable"; el: HTMLElement; range: Range | null }
  | { kind: "terminal"; el: HTMLElement };

type Notice = { kind: "copied" | "copy"; text: string } | { kind: "error"; text: string };

function isField(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type));
}

function focusedTarget(): Target | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return null;
  const term = el.closest(".xterm");
  if (term) return { kind: "terminal", el: term.querySelector<HTMLElement>("textarea") ?? el };
  if (isField(el)) {
    if (el.readOnly || el.disabled) return null;
    const end = el.value.length;
    return { kind: "field", el, start: el.selectionStart ?? end, end: el.selectionEnd ?? end };
  }
  if (el.isContentEditable) {
    const sel = window.getSelection();
    const range = sel && sel.rangeCount && el.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    return { kind: "editable", el, range };
  }
  return null;
}

function textAround(target: Target | null): DictationContext {
  if (!target) return {};
  if (target.kind === "field") return { before: target.el.value.slice(0, target.start), after: target.el.value.slice(target.end) };
  if (target.kind === "editable" && target.range) {
    const node = target.range.startContainer;
    const text = node.textContent ?? "";
    return node.nodeType === Node.TEXT_NODE ? { before: text.slice(0, target.range.startOffset), after: text.slice(target.range.endOffset) } : {};
  }
  return {};
}

function insertText(text: string): boolean {
  try {
    return document.execCommand("insertText", false, text);
  } catch {
    return false;
  }
}

function deliver(target: Target | null, text: string): boolean {
  if (!target || !target.el.isConnected) return false;
  if (target.kind === "terminal") {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    target.el.focus();
    target.el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    return true;
  }
  const around = textAround(target);
  const words = padded(around.before ?? "", around.after ?? "", text);
  if (!words) return true;
  target.el.focus();
  if (target.kind === "field") {
    const { el, start, end } = target;
    el.setSelectionRange(start, end);
    if (insertText(words)) return true;
    el.setRangeText(words, start, end, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  if (target.range) {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(target.range);
  }
  return insertText(words);
}

export function GlobalDictation() {
  const target = useRef<Target | null>(null);
  const pressedAt = useRef(0);
  const [holding, setHolding] = useState(false);
  const [preview, setPreview] = useState<{ firm: string; provisional: string }>({ firm: "", provisional: "" });
  const [notice, setNotice] = useState<Notice | null>(null);
  const { state, error, start, stop, cancel, clearError } = useDictation({
    context: () => textAround(target.current),
    onText: (firm, provisional) => setPreview({ firm, provisional }),
    onDone: (text) => {
      const into = target.current;
      target.current = null;
      setPreview({ firm: "", provisional: "" });
      if (!text) return;
      if (deliver(into, text)) return;
      navigator.clipboard.writeText(text).then(
        () => setNotice({ kind: "copied", text }),
        () => setNotice({ kind: "copy", text }),
      );
    },
    onCancel: () => {
      target.current = null;
      pressedAt.current = 0;
      setHolding(false);
      setPreview({ firm: "", provisional: "" });
    },
  });
  const busy = state !== "idle";
  const live = useRef({ busy, start, stop, cancel });
  live.current = { busy, start, stop, cancel };

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      const now = live.current;
      if (e.key === "Escape" && now.busy && !escapeTaken(e)) {
        takeEscape(e);
        e.stopPropagation();
        now.cancel();
        return;
      }
      if (!isDictationKey(e)) return;
      if (!now.busy && e.target instanceof Element && e.target.closest("[data-composer-shell]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (now.busy) {
        pressedAt.current = 0;
        setHolding(false);
        now.stop();
        return;
      }
      setNotice(null);
      target.current = focusedTarget();
      pressedAt.current = performance.now();
      setHolding(true);
      now.start();
    };
    const onUp = (e: KeyboardEvent) => {
      if (!pressedAt.current || !isDictationRelease(e)) return;
      const held = performance.now() - pressedAt.current >= TAP_MS;
      pressedAt.current = 0;
      setHolding(false);
      if (held) live.current.stop();
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
    };
  }, []);

  useEffect(() => {
    if (error) setNotice({ kind: "error", text: error });
  }, [error]);

  useEffect(() => {
    if (!notice || notice.kind === "copy") return;
    const t = window.setTimeout(() => {
      setNotice(null);
      clearError();
    }, NOTICE_MS);
    return () => window.clearTimeout(t);
  }, [notice, clearError]);

  const dismiss = () => {
    setNotice(null);
    clearError();
  };
  const heard = joinWords(preview.firm, preview.provisional);
  const show = busy || notice !== null;
  return (
    <MotionConfig reducedMotion="user">
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] md:bottom-[max(1.5rem,calc(1rem+env(safe-area-inset-bottom)))] z-95 flex justify-center px-4">
        <AnimatePresence>
          {show && (
            <motion.div key="global-dictation" {...BOTTOM_TOAST_MOTION} className={cn(TOAST_CARD, "pointer-events-auto w-full max-w-[min(32rem,calc(100vw-2rem))]")}>
              {!busy && notice && <ToastDismissButton onClick={dismiss} />}
              <div className={cn(TOAST_INNER, "p-2")}>
                {busy ? (
                  <>
                    <TalkStatus
                      state={state}
                      onCancel={cancel}
                      hint={
                        holding ? (
                          <>
                            Release <PushToTalkKeys /> to add the words
                          </>
                        ) : (
                          <>
                            Press <PushToTalkKeys /> again to add the words
                          </>
                        )
                      }
                      className="w-full px-1 py-0.5"
                    />
                    {heard && (
                      <p className="mt-1 line-clamp-3 px-1 text-w-sm text-w-text2">
                        {preview.firm}
                        {preview.firm && preview.provisional ? " " : ""}
                        <span className="text-w-quiet">{preview.provisional}</span>
                      </p>
                    )}
                  </>
                ) : notice?.kind === "error" ? (
                  <div role="alert" className="flex items-center gap-2.5 pr-6">
                    <span className={cn(TOAST_TILE, "bg-w-rose text-w-danger")}>
                      <WarningCircle size={15} weight="duotone" />
                    </span>
                    <span className="min-w-0 flex-1 text-w-sm font-medium text-w-strong">{notice.text}</span>
                  </div>
                ) : notice ? (
                  <div role="status" className="flex items-center gap-2.5 pr-6">
                    <span className={cn(TOAST_TILE, "bg-w-mint text-w-ok")}>
                      <Copy size={15} weight="duotone" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-w-sm font-semibold text-w-strong">{notice.kind === "copied" ? "Copied what you said" : "Nothing to type into"}</span>
                      <span className="block truncate text-w-xs text-w-muted">{notice.text}</span>
                    </span>
                    {notice.kind === "copy" && (
                      <button
                        type="button"
                        className={BTN_SECONDARY_SM}
                        onClick={() => {
                          void navigator.clipboard.writeText(notice.text).then(() => setNotice({ kind: "copied", text: notice.text }));
                        }}
                      >
                        Copy
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
