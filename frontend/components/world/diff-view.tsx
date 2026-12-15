"use client";

import { Fragment } from "react";
import { FileText, GitPullRequest } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

export type DiffRow = { kind: "hunk" | "add" | "del" | "ctx"; text: string; old: number | null; new: number | null };

function lines(patch: string): string[] {
  const value = patch.replace(/\r\n/g, "\n").split("\n");
  if (value.at(-1) === "") value.pop();
  return value;
}

function row(raw: string): DiffRow {
  return {
    kind: raw.startsWith("@@") ? "hunk" : raw.startsWith("+") ? "add" : raw.startsWith("-") ? "del" : "ctx",
    text: raw.startsWith("@@") ? raw : raw.slice(1),
    old: null,
    new: null,
  };
}

export function parseDiff(patch: string, side: "LEFT" | "RIGHT", line: number | null): DiffRow[] {
  const raw = lines(patch);
  if (!raw.some((value) => value.startsWith("@@"))) {
    const rows = raw.map(row);
    if (line) {
      const counted = rows.filter((value) => (side === "LEFT" ? value.kind !== "add" : value.kind !== "del")).length;
      let current = line - counted + 1;
      for (const value of rows) {
        if (side === "LEFT" ? value.kind !== "add" : value.kind !== "del") {
          if (side === "LEFT") value.old = current++;
          else value.new = current++;
        }
      }
    }
    return rows;
  }

  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  let inHunk = false;
  for (const value of raw) {
    if (value.startsWith("@@")) {
      const match = value.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      rows.push(row(value));
      if (!match) {
        inHunk = false;
        continue;
      }
      oldNo = Number(match[1]);
      newNo = Number(match[3]);
      oldRemaining = match[2] === undefined ? 1 : Number(match[2]);
      newRemaining = match[4] === undefined ? 1 : Number(match[4]);
      inHunk = oldRemaining > 0 || newRemaining > 0;
      continue;
    }
    if (!inHunk || value === "\\ No newline at end of file") continue;
    const prefix = value[0];
    if (prefix !== " " && prefix !== "+" && prefix !== "-") continue;
    const next = row(value);
    if (next.kind !== "add") {
      next.old = oldNo++;
      oldRemaining--;
    }
    if (next.kind !== "del") {
      next.new = newNo++;
      newRemaining--;
    }
    rows.push(next);
    if (oldRemaining <= 0 && newRemaining <= 0) inHunk = false;
  }
  return rows;
}

function prUrl(pr: string | null | undefined): string | null {
  const match = pr?.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (match) return `https://github.com/${match[1]}/pull/${match[2]}/files`;
  return pr && /^https:\/\/github\.com\//.test(pr) ? pr : null;
}

export type DiffViewProps = {
  path: string;
  patch: string;
  summary?: string | null;
  side?: "LEFT" | "RIGHT" | null;
  line?: number | null;
  startLine?: number | null;
  pullRequest?: string | null;
};

const ADD_ROW = "bg-[color-mix(in_oklab,rgb(var(--w-ok))_9%,rgb(var(--w-field)))] dark:bg-[color-mix(in_oklab,rgb(var(--w-ok))_13%,rgb(var(--w-field)))]";
const DEL_ROW = "bg-[color-mix(in_oklab,rgb(var(--w-danger))_8%,rgb(var(--w-field)))] dark:bg-[color-mix(in_oklab,rgb(var(--w-danger))_13%,rgb(var(--w-field)))]";

export function DiffView({ path, patch, summary, side: givenSide, line, startLine, pullRequest }: DiffViewProps) {
  const side = givenSide === "LEFT" ? "LEFT" : "RIGHT";
  const rows = patch ? parseDiff(patch, side, line ?? null) : [];
  const first = startLine ?? line ?? null;
  const last = line ?? null;
  const marked = (value: DiffRow) => {
    const number = side === "LEFT" ? value.old : value.new;
    return number !== null && first !== null && last !== null && number >= first && number <= last;
  };
  const link = prUrl(pullRequest);
  const filename = path.split("/").pop() || path;
  const pullNumber = pullRequest?.match(/(?:#|\/pull\/)(\d+)(?:\/files)?$/)?.[1];
  const location = last ? (startLine ? `L${startLine}-${last}` : `L${last}`) : null;
  return (
    <div className="overflow-hidden rounded-lg border border-w-line2 bg-w-field">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b border-w-line2 bg-w-sand/55 px-2.5 py-1.5 text-w-xs text-w-text2">
        <FileText size={13} weight="bold" className="shrink-0 text-w-muted" />
        <span className="min-w-0 truncate font-mono" title={path}>{filename}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          {location && <span className="shrink-0 font-mono tabular-nums text-w-muted">{location}</span>}
          {link && (
            <a
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
              aria-label={`Open ${pullRequest} on GitHub`}
              title={pullRequest ?? undefined}
              className="inline-flex min-w-0 shrink items-center gap-1 rounded-md border border-w-line2 bg-w-card px-1.5 py-0.5 font-sans text-w-2xs font-semibold text-w-link outline-hidden hover:bg-w-aqua focus-visible:ring-2 focus-visible:ring-w-teal"
            >
              <GitPullRequest size={11} weight="bold" className="shrink-0" />
              <span>{pullNumber ? `#${pullNumber}` : "PR"}</span>
            </a>
          )}
        </span>
      </div>
      {rows.length > 0 ? (
        <div
          className="overflow-x-auto outline-hidden scrollbar-thin focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-w-teal"
          role="region"
          aria-label={`Code changes in ${path || "review comment"}`}
          tabIndex={0}
        >
          <table className="w-full min-w-max border-collapse font-mono text-w-xs leading-[1.45]">
            <tbody>
              {rows.map((value, index) => (
                <Fragment key={index}>
                  {value.kind === "hunk" ? (
                    <tr className="bg-w-card text-w-link">
                      <td colSpan={4} className="px-2.5 py-1 text-w-2xs">{value.text}</td>
                    </tr>
                  ) : (
                    <tr className={cn(value.kind === "ctx" && "bg-w-field", value.kind === "add" && ADD_ROW, value.kind === "del" && DEL_ROW)}>
                      <td
                        className={cn(
                          "sticky left-0 z-2 w-10 min-w-10 select-none bg-inherit px-1.5 text-right tabular-nums",
                          value.kind === "add" ? "text-w-ok/80" : value.kind === "del" ? "text-w-danger/80" : "text-w-faint",
                          marked(value) ? "shadow-[inset_3px_0_0_rgb(var(--w-gold))]" : value.kind === "add" ? "shadow-[inset_3px_0_0_rgb(var(--w-ok)/0.7)]" : value.kind === "del" && "shadow-[inset_3px_0_0_rgb(var(--w-danger)/0.7)]",
                        )}
                      >
                        {value.old ?? ""}
                      </td>
                      <td className={cn("sticky left-10 z-2 w-10 min-w-10 select-none bg-inherit px-1.5 text-right tabular-nums", value.kind === "add" ? "text-w-ok/80" : value.kind === "del" ? "text-w-danger/80" : "text-w-faint")}>{value.new ?? ""}</td>
                      <td className={cn("sticky left-20 z-2 w-5 min-w-5 select-none bg-inherit text-center", value.kind === "add" ? "text-w-ok" : value.kind === "del" ? "text-w-danger" : "text-transparent")}>
                        {value.kind === "add" ? "+" : value.kind === "del" ? "-" : " "}
                      </td>
                      <td className="whitespace-pre pr-3 text-w-strong">{value.text}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-3 py-2.5 text-w-xs text-w-muted">No diff lines came with this comment.</p>
      )}
      {summary && <p className="whitespace-pre-wrap wrap-break-word border-t border-w-line2 bg-w-card px-3 py-2.5 text-w-sm leading-relaxed text-w-text">{summary}</p>}
    </div>
  );
}
