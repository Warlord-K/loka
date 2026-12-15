"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileCode, X } from "@phosphor-icons/react";
import { boundedPatchBytes, fetchPatchUpload, parseGitPatch, type ParsedPatch } from "@/lib/patch-data";
import { cn } from "@/lib/utils";
import { DiffView } from "./diff-view";
import { BTN_SECONDARY_SM } from "./styles";
import { Shimmer } from "./work-ui";
import { companionSourceProps } from "./companion-source";

export const OPEN_PATCH = "world:open-patch";

export interface PatchPresentation {
  uploadId: string;
  title: string;
  summary: string;
}

export function requestPatch(presentation: PatchPresentation): boolean {
  return !window.dispatchEvent(new CustomEvent<PatchPresentation>(OPEN_PATCH, { detail: presentation, cancelable: true }));
}

const PUBLIC_ERRORS = new Set([
  "This patch is too large to open here.",
  "This patch has too many files to open here.",
  "This patch has too many lines to open here.",
  "This patch has an invalid file path.",
  "This file is not a supported unified git patch.",
  "This patch is missing or you no longer have access to it.",
  "Could not load this patch.",
]);

function statusLabel(status: string): string {
  return status === "added" ? "Added" : status === "deleted" ? "Deleted" : status === "renamed" ? "Renamed" : status === "binary" ? "Binary" : status === "metadata" ? "Metadata" : "Modified";
}

export function PatchViewer({ title, uploadId, summary }: PatchPresentation) {
  const [patch, setPatch] = useState<ParsedPatch | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setPatch(null);
    setSelected(0);
    setError(null);
    const load = async () => {
      try {
        const response = await fetchPatchUpload(uploadId, controller.signal);
        if (response.status === 401 || response.status === 403 || response.status === 404) throw new Error("This patch is missing or you no longer have access to it.");
        if (!response.ok) throw new Error("Could not load this patch.");
        const bytes = await boundedPatchBytes(response);
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        setPatch(parseGitPatch(text));
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error && PUBLIC_ERRORS.has(cause.message) ? cause.message : "Could not load this patch.");
      }
    };
    void load();
    return () => controller.abort();
  }, [uploadId]);

  const file = patch?.files[selected] ?? null;
  return (
    <section className="flex min-h-0 flex-1 flex-col bg-w-paper @container" aria-label={title}>
      <div className="border-b border-w-line bg-w-card px-3.5 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode size={16} weight="duotone" className="shrink-0 text-w-text2" aria-hidden />
          <h3 className="min-w-0 truncate text-w-sm font-semibold text-w-strong" title={title}>{title}</h3>
        </div>
        <p className="mt-1 text-w-xs leading-relaxed text-w-muted">{summary}</p>
        {patch && <p className="mt-2 text-w-2xs tabular-nums text-w-text2">{patch.files.length} {patch.files.length === 1 ? "file" : "files"} · <span className="text-w-ok">+{patch.additions}</span> · <span className="text-w-danger">-{patch.deletions}</span></p>}
      </div>
      {!patch && !error && <div className="grid flex-1 place-items-center p-6 text-w-sm text-w-muted"><Shimmer>Loading patch</Shimmer></div>}
      {error && <div className="grid flex-1 place-items-center p-6"><p role="alert" className="max-w-md text-center text-w-sm text-w-danger">{error}</p></div>}
      {patch && file && (
        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] @2xl:grid-cols-[minmax(11rem,15rem)_minmax(0,1fr)] @2xl:grid-rows-1">
          <nav aria-label="Changed files" className="max-h-40 min-h-0 overflow-y-auto border-b border-w-line bg-w-card p-2 scrollbar-thin @2xl:max-h-none @2xl:border-b-0 @2xl:border-r">
            {patch.files.map((item, index) => (
              <button
                key={item.id}
                type="button"
                aria-current={index === selected ? "true" : undefined}
                onClick={() => setSelected(index)}
                className={cn("mb-1 block w-full border-l-2 px-2 py-2 text-left outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-w-teal", index === selected ? "border-w-ink bg-w-sand text-w-strong" : "border-transparent text-w-text2 hover:bg-w-paper")}
              >
                <span className="block truncate font-mono text-w-2xs" title={item.path}>{item.path}</span>
                <span className="mt-0.5 flex items-center justify-between gap-2 text-w-3xs text-w-muted">
                  <span>{statusLabel(item.status)}</span>
                  <span className="shrink-0 tabular-nums"><span className="text-w-ok">+{item.additions}</span> <span className="text-w-danger">-{item.deletions}</span></span>
                </span>
              </button>
            ))}
          </nav>
          <div className="min-h-0 overflow-auto p-3 scrollbar-thin">
            {file.patch ? (
              <DiffView path={file.path} patch={file.patch} summary={file.detail} />
            ) : (
              <div className="rounded-lg border border-w-line bg-w-card p-5">
                <p className="font-mono text-w-xs text-w-strong">{file.path}</p>
                <p className="mt-2 text-w-sm text-w-muted">{file.detail ?? "This file has no text changes to display."}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function PatchCard(props: PatchPresentation) {
  const [fallback, setFallback] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const open = () => {
    if (!requestPatch(props)) setFallback(true);
  };
  useEffect(() => {
    if (!fallback) return;
    dialogRef.current?.showModal();
    closeRef.current?.focus();
  }, [fallback]);
  const close = () => dialogRef.current?.close();
  const source = { kind: "patch" as const, id: props.uploadId, title: props.title, summary: props.summary };
  return (
    <>
      <section {...companionSourceProps(source)} className="overflow-hidden rounded-xl border border-w-line2 bg-w-card shadow-[0_1px_0_rgb(var(--w-ink)/0.1)]" aria-label={props.title}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <span aria-hidden className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-[0.375rem] border border-w-teal/35 bg-w-aqua/55 text-w-link">
              <FileCode size={15} weight="duotone" />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-w-sm font-semibold text-w-strong" title={props.title}>{props.title}</h3>
              <p className="mt-0.5 text-w-xs leading-snug text-w-muted">{props.summary}</p>
            </div>
          </div>
          <button
            {...companionSourceProps(source)}
            ref={triggerRef}
            type="button"
            onClick={open}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[0.375rem] border border-w-teal bg-w-teal px-3 text-w-xs font-semibold text-w-paper shadow-[0_1px_0_rgb(var(--w-ink)/0.18)] transition-colors hover:bg-w-teal/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal"
          >
            <FileCode size={13} weight="bold" aria-hidden />
            Open patch
          </button>
        </div>
      </section>
      {fallback && createPortal(
        <dialog ref={dialogRef} aria-label={props.title} onClose={() => { setFallback(false); triggerRef.current?.focus(); }} className="fixed inset-4 z-120 m-auto h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-360 overflow-hidden rounded-xl border-2 border-w-ink bg-w-paper p-0 shadow-[0_6px_0_rgb(var(--w-ink))] backdrop:bg-w-ink/35 lg:inset-8 lg:h-[calc(100%-4rem)] lg:w-[calc(100%-4rem)]">
          <div className="relative flex h-full min-h-0 w-full">
            <PatchViewer {...props} />
            <button ref={closeRef} type="button" onClick={close} aria-label="Close patch" title="Close" className={cn(BTN_SECONDARY_SM, "absolute right-3 top-3 z-10 h-8 w-8 p-0")}>
              <X size={13} weight="bold" aria-hidden />
            </button>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  );
}
