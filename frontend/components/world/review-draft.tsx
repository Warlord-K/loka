"use client";

import { type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Draft } from "@/lib/world";
import { DiffView } from "./diff-view";

const LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|<(https?:\/\/[^>|\s]+)(?:\|([^>\n]+))?>|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

export function LinkedText({ text, className }: { text: string; className?: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    const index = m.index ?? 0;
    if (index > at) parts.push(text.slice(at, index));
    const href = m[2] ?? m[3] ?? m[5];
    const label = m[1] ?? m[4] ?? m[5] ?? href;
    parts.push(
      <a
        key={index}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="break-all text-w-link underline decoration-w-teal/50 hover:decoration-w-link"
      >
        {label}
      </a>,
    );
    at = index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <p className={cn("whitespace-pre-wrap wrap-break-word", className)}>{parts}</p>;
}

export function ReviewDiff({ draft }: { draft: Draft }) {
  return (
    <DiffView
      path={draft.path ?? ""}
      patch={draft.diff ?? ""}
      side={draft.side === "LEFT" ? "LEFT" : "RIGHT"}
      line={draft.line ?? null}
      startLine={draft.start_line ?? null}
      pullRequest={draft.pr}
    />
  );
}
