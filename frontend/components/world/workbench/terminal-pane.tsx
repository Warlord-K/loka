"use client";

import { useMemo, type MutableRefObject } from "react";
import type { MessageQuote } from "../quote";
import { TerminalPanel, type TerminalReader, type TerminalSource } from "../terminal";

export function TerminalPane({
  sessionKey,
  meId,
  onHide,
  onError,
  readerRef,
  request = null,
  onRequestTaken,
  onQuote,
}: {
  sessionKey: string;
  meId: string | null;
  onHide: () => void;
  onError: (message: string) => void;
  readerRef?: MutableRefObject<TerminalReader | null>;
  request?: { id: number; command: string; shell?: string | null } | null;
  onRequestTaken?: (id: number) => void;
  onQuote?: (quote: MessageQuote) => void;
}) {
  const source = useMemo<TerminalSource>(() => ({ kind: "workshop", sessionKey }), [sessionKey]);
  const asked = useMemo(() => (request ? { id: request.id, command: request.command, shell: request.shell ?? null, runnerId: null } : null), [request]);
  return (
    <TerminalPanel
      meId={meId}
      source={source}
      onClose={onHide}
      readerRef={readerRef}
      request={asked}
      onTyped={(id) => onRequestTaken?.(id)}
      onQuote={onQuote ?? null}
      onNote={onError}
    />
  );
}
