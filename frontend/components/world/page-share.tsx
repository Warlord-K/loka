"use client";

import { useState } from "react";
import { ArrowSquareOut, Check, Copy, Globe, LinkBreak } from "@phosphor-icons/react";
import { reportsApi } from "@/lib/reports";
import { useCopy } from "@/lib/copy";
import { cn } from "@/lib/utils";
import { PILL_INFO, PILL_NEUTRAL } from "./styles";
import { confirmAction } from "./confirm-dialog";

const ACTION = "inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-w-xs text-w-muted transition-colors hover:bg-w-sand hover:text-w-text disabled:opacity-60";

export function PageShare({ id, url, canManage, onChange }: { id: string; url: string | null; canManage: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useCopy();
  const toggle = async (on: boolean) => {
    if (!on && !(await confirmAction("Turn off the link? Anyone who has it will stop seeing this page.", { action: "Turn off", danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      const next = await reportsApi.share(id, on);
      if (on && next.url) void copy(next.url);
      onChange();
    } catch {
      setError(on ? "Could not make a link. Try again." : "Could not turn off the link. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-1">
      {url ? (
        <>
          <span className={cn(PILL_INFO, "py-1")}>
            <Globe size={11} weight="bold" />
            Anyone with the link
          </span>
          <button type="button" onClick={() => void copy(url)} className={ACTION} title={url}>
            {copied ? <Check size={13} weight="bold" className="text-w-ok" /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy link"}
          </button>
          <a href={url} target="_blank" rel="noreferrer" className={ACTION}>
            <ArrowSquareOut size={13} />
            Open
          </a>
          {canManage && (
            <button type="button" onClick={() => void toggle(false)} disabled={busy} className={cn(ACTION, "hover:text-w-danger")}>
              <LinkBreak size={13} />
              Turn off
            </button>
          )}
        </>
      ) : canManage ? (
        <button type="button" onClick={() => void toggle(true)} disabled={busy} className={cn(PILL_NEUTRAL, "py-1 transition-colors hover:border-w-ink")} title="Make a link anyone can open without signing in">
          <Globe size={11} weight="bold" />
          {busy ? "Making a link" : "Make a public link"}
        </button>
      ) : (
        <span className={cn(PILL_NEUTRAL, "py-1")}>No public link</span>
      )}
      {error && <span role="alert" className="text-w-xs text-w-danger">{error}</span>}
    </span>
  );
}
