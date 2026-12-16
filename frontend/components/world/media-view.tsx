"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { ArrowSquareOut, ArrowsOut, Check, LinkSimple, Play, CaretDown, CaretLeft, CaretRight, DownloadSimple, FilmStrip, X } from "@phosphor-icons/react";
import { isDesktopApp } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { useCopy } from "@/lib/copy";
import type { Attachment } from "@/lib/world";
import { CollapsibleContent } from "./controls";
import { EASE_SMOOTH, SCRIM_MOTION } from "./motion";
import { clock, PreviewVideo, useNearViewport, VideoPlayer } from "./video-player";
import { ICON_BTN, MEDIA_FRAME, MEDIA_FRAME_INTERACTIVE } from "./styles";
import { ZoomableImage } from "./zoomable-image";
import { ImageMenu, useImageMenu } from "./message-menu";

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

type Origin = { x: number; y: number; w: number; h: number; at: number };

let lastOrigin: Origin | null = null;

if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target instanceof Element ? event.target.closest("img, video, [data-media-origin]") : null;
      if (!target) return;
      const box = target.getBoundingClientRect();
      if (box.width < 8 || box.height < 8) return;
      lastOrigin = { x: box.left, y: box.top, w: box.width, h: box.height, at: performance.now() };
    },
    true,
  );
}

function takeOrigin(): Origin | null {
  const origin = lastOrigin;
  lastOrigin = null;
  return origin && performance.now() - origin.at < 1500 ? origin : null;
}

function zoomFrom(origin: Origin | null) {
  if (!origin || typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return { initial: { opacity: 0, scale: 0.96 }, exit: { opacity: 0, scale: 0.97, transition: { duration: 0.16, ease: EASE_SMOOTH } } };
  }
  const pad = window.innerWidth < 640 ? 8 : 16;
  const top = pad + 44;
  const areaW = window.innerWidth - pad * 2;
  const areaH = window.innerHeight - top - pad;
  const fitW = Math.min(areaW, (areaH * origin.w) / origin.h);
  const scale = Math.max(0.05, origin.w / fitW);
  const x = origin.x + origin.w / 2 - window.innerWidth / 2;
  const y = origin.y + origin.h / 2 - (top + areaH / 2);
  return {
    initial: { opacity: 0.6, x, y, scale },
    exit: { opacity: 0, x, y, scale, transition: { duration: 0.24, ease: EASE_SMOOTH } },
  };
}

const ZOOM_IN = { type: "spring" as const, bounce: 0, visualDuration: 0.34 };

const typesIntoField = (target: EventTarget | null) => target instanceof HTMLElement && !!target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])");

export function Lightbox({ items, start = 0, onClose }: { items: Attachment[]; start?: number; onClose: () => void }) {
  const [at, setAt] = useState(Math.min(start, items.length - 1));
  const item = items[at] ?? items[0];
  const many = items.length > 1;
  const zoomKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null);
  const [zoom] = useState(() => zoomFrom(takeOrigin()));
  const menu = useImageMenu();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typesIntoField(e.target) || document.querySelector("[cmdk-dialog]")) return;
      if (e.target instanceof Element && e.target.closest("[role=menu]")) return;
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
  const picture = !isVideo(item.mime);
  return createPortal(
    <motion.div {...SCRIM_MOTION} className="fixed inset-0 z-96 grid place-items-center bg-w-scrim/80 p-2 sm:p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={item.name || "Media"}>
      <div className="relative flex h-full w-full flex-col items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.2, delay: 0.08, ease: EASE_SMOOTH } }} exit={{ opacity: 0, transition: { duration: 0.1 } }} className="flex w-full items-center justify-end gap-1">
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
          <a href={url} download={item.name || true} className={ICON_BTN} aria-label={desktop ? "Save to Downloads" : "Download"}>
            <DownloadSimple size={18} weight="bold" />
          </a>
          {!desktop && (
            <a href={url} target="_blank" rel="noopener noreferrer" className={ICON_BTN} title="Open in a new tab" aria-label="Open in a new tab">
              <ArrowSquareOut size={18} weight="bold" />
            </a>
          )}
          <button type="button" onClick={onClose} className={ICON_BTN} aria-label="Close">
            <X size={18} weight="bold" />
          </button>
        </motion.div>
        <motion.div
          initial={zoom.initial}
          animate={{ opacity: 1, x: 0, y: 0, scale: 1, transition: ZOOM_IN }}
          exit={zoom.exit}
          onContextMenu={picture ? (e) => menu.onContextMenu(e, { url, name: item.name || "picture" }) : undefined}
          className="flex min-h-0 w-full flex-1 flex-col items-center"
        >
          {isVideo(item.mime) ? (
            <div className="grid min-h-0 w-full flex-1 place-items-center @container-size" onClick={(e) => e.target === e.currentTarget && onClose()}>
              <VideoPlayer key={url} src={showUrl(item)} name={item.name || "Video"} keys={zoomKeys} fit />
            </div>
          ) : (
            <ZoomableImage key={url} src={showUrl(item)} alt={item.name || "Picture"} keys={zoomKeys} onDismiss={onClose} />
          )}
        </motion.div>
        <ImageMenu at={menu.at} image={menu.image} onClose={menu.close} className="z-100!" />
      </div>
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
  if (deferred || mime === null) return <span ref={placeholder} aria-hidden className={cn("inline-block h-40 w-64 bg-w-sand/60", MEDIA_FRAME, className)} />;
  if (isVideo(mime)) return <VideoPlayer src={src} name={alt || "Video"} autoPlay={false} className={className} videoClassName="w-full object-contain" />;
  return <ZoomImage src={src} alt={alt} className={className} />;
}

const RATIOS_MAX = 512;
type MediaDims = { ratio: number; naturalW?: number };
const MEDIA_DIMS = new Map<string, MediaDims>();

function rememberDims(url: string, ratio: number, naturalW?: number): void {
  MEDIA_DIMS.delete(url);
  MEDIA_DIMS.set(url, { ratio, naturalW });
  if (MEDIA_DIMS.size > RATIOS_MAX) {
    const oldest = MEDIA_DIMS.keys().next().value;
    if (oldest !== undefined) MEDIA_DIMS.delete(oldest);
  }
}

const LOCAL_MAX = 48;
const LOCAL_MEDIA = new Map<string, string>();

export function keepLocalMedia(item: Attachment, blobUrl: string): void {
  const prior = LOCAL_MEDIA.get(item.id);
  if (prior && prior !== blobUrl) URL.revokeObjectURL(prior);
  LOCAL_MEDIA.delete(item.id);
  LOCAL_MEDIA.set(item.id, blobUrl);
  while (LOCAL_MEDIA.size > LOCAL_MAX) {
    const [oldId, oldUrl] = LOCAL_MEDIA.entries().next().value as [string, string];
    LOCAL_MEDIA.delete(oldId);
    URL.revokeObjectURL(oldUrl);
  }
  if (!isImage(item.mime) || typeof Image === "undefined") return;
  const probe = new Image();
  probe.src = blobUrl;
  void probe
    .decode()
    .then(() => {
      if (probe.naturalWidth && probe.naturalHeight) rememberDims(mediaUrl(item), probe.naturalWidth / probe.naturalHeight, probe.naturalWidth);
    })
    .catch(() => {});
}

export function dropLocalMedia(id: string): void {
  const url = LOCAL_MEDIA.get(id);
  if (!url) return;
  LOCAL_MEDIA.delete(id);
  URL.revokeObjectURL(url);
}

export const isLocalMedia = (id: string, blobUrl: string) => LOCAL_MEDIA.get(id) === blobUrl;

export const showUrl = (a: Attachment) => LOCAL_MEDIA.get(a.id) ?? mediaUrl(a);

function clampRatio(ratio: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, ratio));
}

export function ZoomImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const menu = useImageMenu();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const near = useNearViewport(buttonRef);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [shown, setShown] = useState(false);
  const measure = (el: HTMLImageElement | null) => {
    if (!el?.complete || !el.naturalWidth) return;
    setShown(true);
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setBox((prev) =>
        prev && Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
          ? prev
          : { width: rect.width, height: rect.height },
      );
    }
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(true)}
        onContextMenu={(e) => menu.onContextMenu(e, { url: src, name: alt || "picture", open: () => setOpen(true) })}
        data-menu-image={src}
        data-menu-image-name={alt || "picture"}
        data-menu-image-open=""
        aria-label={alt ? `Open ${alt}` : "Open larger"}
        style={!near && box ? { width: `${box.width}px`, height: `${box.height}px` } : undefined}
        className={cn("inline-block max-w-full cursor-zoom-in align-top outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal", MEDIA_FRAME_INTERACTIVE)}
      >
        {near || !box ? (
          <img src={src} alt={alt} loading="lazy" decoding="async" ref={measure} onLoad={(e) => measure(e.currentTarget)} className={cn("block max-h-80 w-auto max-w-full object-contain", shown ? "animate-w-fade" : "opacity-0", className)} />
        ) : (
          <span aria-hidden className={cn("block h-full w-full bg-w-sand/40", className)} />
        )}
      </button>
      <ImageMenu at={menu.at} image={menu.image} onClose={menu.close} />
      <AnimatePresence>{open && <Lightbox key="zoom" items={[{ id: src, mime: "image/png", name: alt, url: src }]} onClose={() => setOpen(false)} />}</AnimatePresence>
    </>
  );
}

function Tile({ item, onOpen, single }: { item: Attachment; onOpen: () => void; single: boolean }) {
  const url = mediaUrl(item);
  const [local] = useState(() => LOCAL_MEDIA.get(item.id) ?? null);
  const src = local ?? url;
  const hostRef = useRef<HTMLDivElement>(null);
  const near = useNearViewport(hostRef);
  const [loaded, setLoaded] = useState(() => Boolean(local && MEDIA_DIMS.get(url)));
  const [dims, setDims] = useState<MediaDims | undefined>(() => MEDIA_DIMS.get(url));
  const menu = useImageMenu();
  useEffect(() => {
    if (!near && dims && !local) setLoaded(false);
  }, [near, dims, local]);
  const measure = (el: HTMLImageElement | null) => {
    if (!el?.complete || !el.naturalWidth || !el.naturalHeight) return;
    setLoaded(true);
    const ratio = el.naturalWidth / el.naturalHeight;
    rememberDims(url, ratio, el.naturalWidth);
    setDims((prev) =>
      prev && Math.abs(prev.ratio - ratio) < 0.005 && prev.naturalW === el.naturalWidth
        ? prev
        : { ratio, naturalW: el.naturalWidth },
    );
  };
  if (isVideo(item.mime)) return <VideoTile item={item} url={url} single={single} onOpen={onOpen} />;
  const maxW = single ? 32 : 20;
  const maxH = single ? 22 : 14;
  const displayRatio = dims ? clampRatio(dims.ratio, 0.35, 6) : undefined;
  const smallCap = dims?.naturalW && dims.naturalW < 256 ? Math.max(4, dims.naturalW / 16) : maxW;
  const tileWidth = displayRatio ? Math.max(4.5, Math.min(maxW, smallCap, maxH * displayRatio)) : undefined;
  const showImg = near || !dims || Boolean(local);
  const name = item.name || "picture";
  return (
    <div
      ref={hostRef}
      data-menu-image={url}
      data-menu-image-name={name}
      onContextMenu={(e) => menu.onContextMenu(e, { url, name, open: onOpen })}
      className="group/media relative max-w-full shrink-0"
      style={displayRatio && tileWidth ? { width: `${tileWidth.toFixed(3)}rem`, maxWidth: "100%" } : undefined}
    >
    <MediaActions url={url} name={name} onOpen={onOpen} />
    <ImageMenu at={menu.at} image={menu.image} onClose={menu.close} />
    <button
      type="button"
      data-menu-image-open=""
      onClick={onOpen}
      aria-label={item.name ? `Open ${item.name}` : "Open picture"}
      className={cn(
        "group block w-full shrink-0 cursor-zoom-in outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal",
        MEDIA_FRAME_INTERACTIVE,
        !loaded ? "bg-w-sand/45" : "bg-w-sand/20",
        !displayRatio && (single ? "h-48 w-80 max-w-full" : "h-36 w-44 max-w-full"),
      )}
      style={
        displayRatio
          ? {
              aspectRatio: String(displayRatio),
              minHeight: "3rem",
            }
          : undefined
      }
    >
      {showImg && (
        <img
          src={src}
          alt={item.name || "Attached picture"}
          loading={local ? "eager" : "lazy"}
          decoding="async"
          onLoad={(e) => measure(e.currentTarget)}
          ref={measure}
          className={cn("block h-full w-full object-contain", local ? null : loaded ? "animate-w-fade" : "opacity-0")}
        />
      )}
    </button>
    </div>
  );
}

const MEDIA_BTN = "grid size-7 place-items-center rounded-md text-w-text2 transition-colors duration-150 hover:bg-w-sand hover:text-w-strong focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal";

function MediaActions({ url, name, onOpen }: { url: string; name: string; onOpen: () => void }) {
  const [copied, copy] = useCopy();
  return (
    <span className="pointer-events-none absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-lg bg-w-paper/92 p-0.5 opacity-0 shadow-[0_2px_10px_var(--w-media-shadow-far)] ring-1 ring-inset ring-w-ink/15 backdrop-blur-xs transition-[opacity,transform,translate,scale,rotate] duration-150 ease-w-out transform-[translateY(-0.125rem)] group-focus-within/media:pointer-events-auto group-focus-within/media:opacity-100 group-focus-within/media:transform-none group-hover/media:pointer-events-auto group-hover/media:opacity-100 group-hover/media:transform-none motion-reduce:transform-none pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:transform-none">
      <a href={url} download={name} onClick={(e) => e.stopPropagation()} aria-label={`Download ${name}`} className={MEDIA_BTN}>
        <DownloadSimple size={15} weight="bold" />
      </a>
      <button type="button" onClick={(e) => { e.stopPropagation(); copy(new URL(url, window.location.origin).toString()); }} aria-label={copied ? "Link copied" : "Copy link"} className={MEDIA_BTN}>
        {copied ? <Check size={15} weight="bold" className="text-w-ok" /> : <LinkSimple size={15} weight="bold" />}
      </button>
      <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} aria-label="Open larger" className={MEDIA_BTN}>
        <ArrowsOut size={15} weight="bold" />
      </button>
    </span>
  );
}

function VideoTile({ item, url, single, onOpen }: { item: Attachment; url: string; single: boolean; onOpen: () => void }) {
  const [duration, setDuration] = useState(0);
  const [ratio, setRatio] = useState<number>(() => MEDIA_DIMS.get(url)?.ratio ?? 16 / 9);
  const displayRatio = clampRatio(ratio, 0.4, 4.5);
  const maxW = single ? 30 : 20;
  const maxH = single ? 20 : 13;
  const tileWidth = Math.max(9, Math.min(maxW, maxH * displayRatio));
  return (
    <span data-media-origin className="group/media relative inline-block max-w-full shrink-0" style={{ width: `${tileWidth.toFixed(3)}rem`, maxWidth: "100%" }}>
      <MediaActions url={url} name={item.name || "video"} onOpen={onOpen} />
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Play ${item.name || "video"}`}
        style={{ aspectRatio: String(displayRatio) }}
        className={cn(
          "group/play block w-full bg-w-ink text-left outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal",
          MEDIA_FRAME_INTERACTIVE,
        )}
      >
        <PreviewVideo
          src={showUrl(item)}
          onDuration={setDuration}
          onRatio={(r) => {
            rememberDims(url, r);
            setRatio(r);
          }}
          className="pointer-events-none h-full w-full object-contain"
        />
        <span aria-hidden className="absolute inset-0 bg-linear-to-t from-[rgb(var(--w-scrim)/0.78)] via-[rgb(var(--w-scrim)/0.1)] to-transparent" />
        <span aria-hidden className="absolute left-1/2 top-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl bg-[rgb(var(--w-scrim)/0.58)] text-w-onscrim shadow-[0_2px_10px_rgb(0_0_0/0.35)] ring-1 ring-inset ring-w-onscrim/25 backdrop-blur-xs transition-[background-color,color,box-shadow] duration-200 ease-w-out group-hover/play:bg-w-teal group-hover/play:text-w-strong group-hover/play:ring-w-ink/25 group-focus-visible/play:bg-w-teal group-focus-visible/play:text-w-strong">
          <Play size={18} weight="fill" className="translate-x-px" />
        </span>
        <span className="absolute inset-x-3 bottom-2.5 flex items-end justify-between gap-3">
          <span className="min-w-0 truncate text-w-sm font-semibold text-w-onscrim drop-shadow-[0_1px_2px_rgb(0_0_0/0.45)]">{item.name || "Video"}</span>
          {duration > 0 && <span className="shrink-0 rounded-md bg-[rgb(var(--w-scrim)/0.65)] px-1.5 py-0.5 text-w-2xs font-semibold tabular-nums text-w-onscrim backdrop-blur-xs">{clock(duration)}</span>}
        </span>
      </button>
    </span>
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
          className="mt-1.5 flex h-8 items-center gap-2 rounded-lg border border-w-line2 bg-w-card px-2 text-w-xs font-medium text-w-muted transition-colors hover:bg-w-sand hover:text-w-text"
        >
          {!open && (
            <span className="flex -space-x-2">
              {thumbs.map((a) => (
                <img key={a.id} src={showUrl(a)} alt="" loading="lazy" className="size-6 rounded border border-w-ink bg-w-paper object-cover" />
              ))}
              {thumbs.length === 0 && <FilmStrip size={16} weight="duotone" />}
            </span>
          )}
          <span>{open ? "Hide" : `Show ${mediaSummary(items)}`}</span>
          <CaretDown size={12} weight="bold" className={cn("transition-transform duration-200 ease-w-out motion-reduce:transition-none", open && "rotate-180")} />
        </button>
      )}
      <CollapsibleContent open={open}>
        <div className="mt-2 flex flex-wrap items-start gap-2.5">
          {items.map((a, i) => (
            <Tile key={a.id} item={a} single={items.length === 1} onOpen={() => setZoom(i)} />
          ))}
        </div>
      </CollapsibleContent>
      <AnimatePresence>{zoom !== null && <Lightbox key="zoom" items={items} start={zoom} onClose={() => setZoom(null)} />}</AnimatePresence>
    </>
  );
}
