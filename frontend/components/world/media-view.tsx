"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowSquareOut, CaretDown, CaretLeft, CaretRight, DownloadSimple, FilmStrip, X } from "@phosphor-icons/react";
import { isDesktopApp } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import type { Attachment } from "@/lib/world";
import { MODAL_MOTION, SCRIM_MOTION } from "./motion";
import { ICON_BTN } from "./styles";
import { ZoomableImage } from "./zoomable-image";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];

export const isImage = (mime: string) => IMAGE_TYPES.includes(mime);
export const isVideo = (mime: string) => VIDEO_TYPES.includes(mime);
export const isMedia = (mime: string) => isImage(mime) || isVideo(mime);

export const mediaUrl = (a: Attachment) => a.url || `/api/world/uploads/${a.id}`;

export function mediaSummary(items: Attachment[]): string {
  const videos = items.filter((a) => isVideo(a.mime)).length;
  const pictures = items.length - videos;
  const part = (n: number, one: string, many: string) => (n === 0 ? null : n === 1 ? `1 ${one}` : `${n} ${many}`);
  return [part(pictures, "picture", "pictures"), part(videos, "video", "videos")].filter(Boolean).join(" and ");
}

const typesIntoField = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])");

export function Lightbox({ items, start = 0, onClose }: { items: Attachment[]; start?: number; onClose: () => void }) {
  const [at, setAt] = useState(Math.min(start, items.length - 1));
  const item = items[at] ?? items[0];
  const many = items.length > 1;
  const zoomKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typesIntoField(e.target) || document.querySelector("[cmdk-dialog]")) return;
      if (zoomKeys.current?.(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      } else if (many && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const step = e.key === "ArrowRight" ? 1 : -1;
        setAt((i) => (i + step + items.length) % items.length);
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === "Backspace" || e.key === "Delete") e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, many, items.length]);
  if (!item) return null;
  const url = mediaUrl(item);
  const desktop = isDesktopApp();
  return createPortal(
    <motion.div {...SCRIM_MOTION} className="fixed inset-0 z-[96] grid place-items-center bg-w-scrim/80 p-2 sm:p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={item.name || "Media"}>
      <motion.div {...MODAL_MOTION} className="relative flex h-full w-full flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="flex w-full items-center justify-end gap-1">
          <span className="mr-auto min-w-0 truncate text-w-sm text-w-onscrim">
            {item.name}
            {many && <span className="ml-2 tabular-nums opacity-70">{at + 1} of {items.length}</span>}
          </span>
          {many && (
            <>
              <button type="button" onClick={() => setAt((i) => (i - 1 + items.length) % items.length)} className={ICON_BTN} title="Previous" aria-label="Previous">
                <CaretLeft size={18} weight="bold" />
              </button>
              <button type="button" onClick={() => setAt((i) => (i + 1) % items.length)} className={ICON_BTN} title="Next" aria-label="Next">
                <CaretRight size={18} weight="bold" />
              </button>
            </>
          )}
          {desktop ? (
            <a href={url} download={item.name || true} className={ICON_BTN} title="Save to Downloads" aria-label="Save to Downloads">
              <DownloadSimple size={18} weight="bold" />
            </a>
          ) : (
            <a href={url} target="_blank" rel="noopener noreferrer" className={ICON_BTN} title="Open in a new tab" aria-label="Open in a new tab">
              <ArrowSquareOut size={18} weight="bold" />
            </a>
          )}
          <button type="button" onClick={onClose} className={ICON_BTN} aria-label="Close">
            <X size={18} weight="bold" />
          </button>
        </div>
        {isVideo(item.mime) ? (
          <div className="grid min-h-0 w-full flex-1 place-items-center" onClick={(e) => e.target === e.currentTarget && onClose()}>
            <video key={url} src={url} controls autoPlay playsInline className="max-h-full max-w-full rounded-lg border-2 border-w-ink bg-black" />
          </div>
        ) : (
          <ZoomableImage key={url} src={url} alt={item.name || "Picture"} keys={zoomKeys} onDismiss={onClose} />
        )}
      </motion.div>
    </motion.div>,
    document.body,
  );
}

const uploadTypes = new Map<string, string>();
const uploadProbes = new Map<string, Promise<string>>();

function uploadType(src: string): Promise<string> {
  let probe = uploadProbes.get(src);
  if (!probe) {
    probe = fetch(src, { method: "HEAD", credentials: "same-origin" })
      .then((r) => (r.ok ? (r.headers.get("content-type") ?? "").split(";")[0].trim() : ""))
      .catch(() => "")
      .then((mime) => {
        uploadTypes.set(src, mime);
        return mime;
      });
    uploadProbes.set(src, probe);
  }
  return probe;
}

export function UploadMedia({ src, alt, className, deferProbe = false }: { src: string; alt: string; className?: string; deferProbe?: boolean }) {
  const cached = uploadTypes.get(src);
  const [resolved, setResolved] = useState<{ src: string; mime: string } | null>(() => (cached === undefined ? null : { src, mime: cached }));
  const [nearSrc, setNearSrc] = useState<string | null>(() => (deferProbe ? null : src));
  const placeholder = useRef<HTMLSpanElement>(null);
  const mime = cached ?? (resolved?.src === src ? resolved.mime : null);
  const deferred = deferProbe && nearSrc !== src && (mime === null || isVideo(mime));
  useEffect(() => {
    if (!deferred) return;
    const node = placeholder.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setNearSrc(src);
      return;
    }
    let live = true;
    const root = node.closest<HTMLElement>("[data-report-reader]");
    const observer = new IntersectionObserver(
      (entries) => {
        if (!live || !entries.some((entry) => entry.isIntersecting)) return;
        setNearSrc(src);
        observer.disconnect();
      },
      { root, rootMargin: "320px 0px" },
    );
    observer.observe(node);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [deferred, src]);
  useEffect(() => {
    if (mime !== null || deferred) return;
    let live = true;
    void uploadType(src).then((found) => live && setResolved({ src, mime: found }));
    return () => {
      live = false;
    };
  }, [deferred, mime, src]);
  if (deferred || mime === null) return <span ref={placeholder} aria-hidden className={cn("inline-block h-40 w-64 rounded-lg border-2 border-w-line bg-w-sand", className)} />;
  if (isVideo(mime)) return <video src={src} controls preload="metadata" playsInline aria-label={alt || "Video"} className={cn("bg-black", className)} />;
  return <ZoomImage src={src} alt={alt} className={className} />;
}

export function ZoomImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title={alt || "Open larger"} className="inline-block cursor-zoom-in align-top">
        <img src={src} alt={alt} loading="lazy" className={className} />
      </button>
      <AnimatePresence>{open && <Lightbox key="zoom" items={[{ id: src, mime: "image/png", name: alt, url: src }]} onClose={() => setOpen(false)} />}</AnimatePresence>
    </>
  );
}

const RATIOS = new Map<string, number>();

function Tile({ item, onOpen, single }: { item: Attachment; onOpen: () => void; single: boolean }) {
  const url = mediaUrl(item);
  const [loaded, setLoaded] = useState(false);
  const [ratio, setRatio] = useState<number | undefined>(() => RATIOS.get(url));
  const measure = (el: HTMLImageElement | null) => {
    if (!el?.complete || !el.naturalWidth) return;
    setLoaded(true);
    const r = el.naturalWidth / el.naturalHeight;
    RATIOS.set(url, r);
    setRatio(r);
  };
  if (isVideo(item.mime)) {
    return (
      <div className="relative">
        <video src={url} controls preload="metadata" playsInline className="aspect-video w-[min(20rem,100%)] rounded-lg border-2 border-w-ink bg-w-ink object-contain" />
        <button type="button" onClick={onOpen} className={cn(ICON_BTN, "absolute right-1 top-1 bg-w-paper/80")} title="Open larger" aria-label="Open larger">
          <ArrowSquareOut size={14} weight="bold" />
        </button>
      </div>
    );
  }
  const maxW = single ? 24 : 22;
  const maxH = single ? 18 : 10;
  const tileWidth = ratio ? Math.max(2.5, Math.min(maxW, maxH * ratio)) : undefined;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={item.name || "Picture"}
      className={cn(
        "group relative block shrink-0 cursor-zoom-in overflow-hidden rounded-lg border-2 border-w-ink bg-w-card outline-none transition-transform duration-150 ease-w-press focus-visible:ring-2 focus-visible:ring-w-teal active:scale-[0.98] motion-reduce:transform-none",
        !ratio && (single ? "h-48 w-[min(18rem,100%)] bg-w-sand/60" : "h-32 w-40 bg-w-sand/60"),
      )}
      style={
        ratio && tileWidth
          ? {
              width: `min(100%, ${tileWidth.toFixed(3)}rem)`,
              aspectRatio: String(ratio),
              minHeight: "2rem",
              maxHeight: `${maxH}rem`,
            }
          : undefined
      }
    >
      <img
        src={url}
        alt={item.name || "Attached picture"}
        loading="lazy"
        decoding="async"
        onLoad={(e) => measure(e.currentTarget)}
        ref={measure}
        className={cn(
          "block h-full w-full object-contain transition-opacity duration-300 ease-w-out",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
    </button>
  );
}

export function MediaGrid({ items, collapsed }: { items: Attachment[]; collapsed?: boolean }) {
  const [open, setOpen] = useState(!collapsed);
  const [zoom, setZoom] = useState<number | null>(null);
  if (!items.length) return null;
  const thumbs = items.filter((a) => isImage(a.mime)).slice(0, 3);
  return (
    <>
      {collapsed && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mt-1.5 flex items-center gap-2 rounded-lg border-2 border-w-line2 bg-w-field px-2 py-1 text-w-xs text-w-muted hover:text-w-text"
        >
          {!open && (
            <span className="flex -space-x-2">
              {thumbs.map((a) => (
                <img key={a.id} src={mediaUrl(a)} alt="" loading="lazy" className="size-6 rounded border border-w-ink bg-w-paper object-cover" />
              ))}
              {thumbs.length === 0 && <FilmStrip size={16} weight="duotone" />}
            </span>
          )}
          <span>{open ? "Hide" : `Show ${mediaSummary(items)}`}</span>
          <CaretDown size={12} weight="bold" className={cn("transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </button>
      )}
      {open && (
        <div className="mt-1.5 flex flex-wrap items-start gap-2">
          {items.map((a, i) => (
            <Tile key={a.id} item={a} single={items.length === 1} onOpen={() => setZoom(i)} />
          ))}
        </div>
      )}
      <AnimatePresence>{zoom !== null && <Lightbox key="zoom" items={items} start={zoom} onClose={() => setZoom(null)} />}</AnimatePresence>
    </>
  );
}
