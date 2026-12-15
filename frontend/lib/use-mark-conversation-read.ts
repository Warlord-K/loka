"use client";

import { useCallback, useEffect, useRef } from "react";
import { worldApi, type ConversationScope } from "./world";

export interface UseMarkConversationReadOptions {
  scope: ConversationScope;
  id: string | null;
  enabled: boolean;
  foreground: boolean;
  isForegroundNow?: () => boolean;
  readyKey: string | number | null;
  upToSeq?: number | null;
  onMarked?: (info: { scope: ConversationScope; id: string; upToSeq: number | null }) => void;
}

export function useMarkConversationRead(options: UseMarkConversationReadOptions) {
  const { scope, id, enabled, foreground, isForegroundNow, readyKey, upToSeq = null, onMarked } = options;
  const lastSentRef = useRef<string | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const pendingSeqRef = useRef<number | null>(null);
  const onMarkedRef = useRef(onMarked);
  onMarkedRef.current = onMarked;
  const isForegroundRef = useRef(isForegroundNow);
  isForegroundRef.current = isForegroundNow;
  const latestRef = useRef({ scope, id, enabled, foreground, readyKey, upToSeq });
  latestRef.current = { scope, id, enabled, foreground, readyKey, upToSeq };

  useEffect(() => {
    lastSentRef.current = null;
    inFlightRef.current = null;
    pendingSeqRef.current = null;
  }, [scope, id]);

  const flush = useCallback((explicitSeq?: number | null) => {
    const cur = latestRef.current;
    if (typeof explicitSeq === "number" && Number.isFinite(explicitSeq)) {
      pendingSeqRef.current = Math.max(pendingSeqRef.current ?? 0, explicitSeq);
    }
    if (!cur.enabled || !cur.id || cur.readyKey === null) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    const fg = isForegroundRef.current ? isForegroundRef.current() : cur.foreground;
    if (!fg) return;

    const seq =
      typeof pendingSeqRef.current === "number"
        ? Math.max(pendingSeqRef.current, cur.upToSeq ?? 0)
        : cur.upToSeq ?? null;
    const token = `${cur.scope}:${cur.id}:${String(cur.readyKey)}:${seq ?? ""}`;
    if (lastSentRef.current === token || inFlightRef.current === token) return;

    const targetScope = cur.scope;
    const targetId = cur.id;
    inFlightRef.current = token;
    void worldApi
      .seenConversation(targetScope, targetId, seq)
      .then((response) => {
        if (inFlightRef.current === token) inFlightRef.current = null;
        if (!response.ok) return;
        if (latestRef.current.scope !== targetScope || latestRef.current.id !== targetId) return;
        lastSentRef.current = token;
        if (seq !== null && pendingSeqRef.current !== null && pendingSeqRef.current <= seq) {
          pendingSeqRef.current = null;
        }
        onMarkedRef.current?.({ scope: targetScope, id: targetId, upToSeq: seq });
      })
      .catch(() => {
        if (inFlightRef.current === token) inFlightRef.current = null;
      });
  }, []);

  useEffect(() => {
    flush();
  }, [scope, id, enabled, foreground, readyKey, upToSeq, flush]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [flush]);

  const markSeq = useCallback(
    (seq: number | null | undefined) => {
      if (typeof seq === "number" && Number.isFinite(seq)) {
        pendingSeqRef.current = Math.max(pendingSeqRef.current ?? 0, seq);
      }
      flush();
    },
    [flush],
  );

  return { flush, markSeq };
}
