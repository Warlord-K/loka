"use client";

import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { CornersIn, CornersOut, FastForward, Pause, PictureInPicture, Play, Rewind, SpeakerHigh, SpeakerLow, SpeakerX } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { hasMediaFragment, needsManualPreviewSeek, previewSeekTime, VIDEO_PREVIEW_SECONDS, videoPreviewSrc } from "@/lib/video-preview";
import { FOCUS, MEDIA_FRAME } from "./styles";

const SPEEDS = [1, 1.25, 1.5, 2, 0.5];
const IDLE_MS = 2200;
const NEAR_VIEWPORT_MARGIN = "900px 0px";
const viewportCallbacks = new WeakMap<Element, (near: boolean) => void>();
let sharedViewportObserver: IntersectionObserver | null = null;

function nearViewportObserver(): IntersectionObserver | null {
  if (typeof window === "undefined" || typeof IntersectionObserver === "undefined") return null;
  if (!sharedViewportObserver) {
    sharedViewportObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          viewportCallbacks.get(entry.target)?.(entry.isIntersecting);
        }
      },
      { root: null, rootMargin: NEAR_VIEWPORT_MARGIN },
    );
  }
  return sharedViewportObserver;
}

export function useNearViewport(ref: React.RefObject<Element | null>, disabled = false): boolean {
  const [near, setNear] = useState(true);
  useEffect(() => {
    if (disabled) {
      setNear(true);
      return;
    }
    const el = ref.current;
    const observer = nearViewportObserver();
    if (!el || !observer) {
      setNear(true);
      return;
    }
    viewportCallbacks.set(el, setNear);
    observer.observe(el);
    return () => {
      viewportCallbacks.delete(el);
      observer.unobserve(el);
    };
  }, [ref, disabled]);
  return disabled ? true : near;
}

function releaseVideoElement(el: HTMLVideoElement | null): void {
  if (!el) return;
  try {
    el.pause();
    el.removeAttribute("src");
    el.load();
  } catch {}
}

export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const BAR_BTN = cn("grid size-7 shrink-0 @md/video:size-8 place-items-center rounded-md text-w-text2 transition-[background-color,color,transform,translate,scale,rotate] duration-150 ease-w-press hover:bg-w-sand hover:text-w-strong active:scale-[0.94] motion-reduce:transform-none", FOCUS, "focus-visible:ring-offset-0");

export function PreviewVideo({
  src,
  className,
  onDuration,
  onRatio,
  onReady,
}: {
  src: string;
  className?: string;
  onDuration?: (duration: number) => void;
  onRatio?: (ratio: number) => void;
  onReady?: () => void;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const near = useNearViewport(host);
  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);
  const [ready, setReady] = useState(false);
  const mediaSrc = videoPreviewSrc(src);

  const markReady = useCallback(() => {
    setReady(true);
    onReadyRef.current?.();
  }, []);

  useEffect(() => {
    if (!near) {
      setReady(false);
      return;
    }
    const el = video.current;
    if (el && el.readyState >= 2) {
      setReady(true);
      onReadyRef.current?.();
    } else {
      setReady(false);
    }
    return () => {
      releaseVideoElement(el);
    };
  }, [mediaSrc, near]);

  return (
    <span ref={host} className="block h-full w-full">
      {near && (
        <video
          ref={video}
          src={mediaSrc}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          aria-hidden
          onLoadedMetadata={(e) => {
            const el = e.currentTarget;
            if (Number.isFinite(el.duration) && el.duration > 0) onDuration?.(el.duration);
            if (el.videoWidth && el.videoHeight) onRatio?.(el.videoWidth / el.videoHeight);
            if (needsManualPreviewSeek(src, el.duration)) {
              try {
                el.currentTime = previewSeekTime(el.duration);
              } catch {}
            }
          }}
          onLoadedData={markReady}
          onSeeked={markReady}
          onCanPlay={markReady}
          onError={markReady}
          className={cn("transition-opacity duration-300 ease-w-out", ready ? "opacity-100" : "opacity-0", className)}
        />
      )}
    </span>
  );
}

export function VideoPlayer({ src, name, keys, autoPlay = true, fit = false, className, videoClassName }: { src: string; name: string; keys?: MutableRefObject<((e: KeyboardEvent) => boolean) | null>; autoPlay?: boolean; fit?: boolean; className?: string; videoClassName?: string }) {
  const previewable = !autoPlay && !hasMediaFragment(src);
  const mediaSrc = previewable ? videoPreviewSrc(src) : src;
  const [ratio, setRatio] = useState(16 / 9);
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const idle = useRef(0);
  const atPreview = useRef(previewable);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [shown, setShown] = useState(true);
  const [full, setFull] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [inPip, setInPip] = useState(false);
  const [detachedHeight, setDetachedHeight] = useState<number | null>(null);
  const savedTimeRef = useRef(0);
  const restoreTimeRef = useRef<number | null>(null);
  const near = useNearViewport(box, full || fit);
  const attached = near || full || fit || inPip;

  useEffect(() => {
    atPreview.current = previewable;
    savedTimeRef.current = 0;
    restoreTimeRef.current = null;
    setDetachedHeight(null);
    setPlaying(false);
    setTime(0);
    setDuration(0);
    setBuffered(0);
    setReady(Boolean(video.current && video.current.readyState >= 2));
  }, [mediaSrc, previewable]);

  useEffect(() => {
    if (!attached) {
      if (!atPreview.current && savedTimeRef.current > 0) {
        restoreTimeRef.current = savedTimeRef.current;
      }
      setPlaying(false);
      setReady(false);
      return;
    }
    if (!atPreview.current && savedTimeRef.current > 0) {
      restoreTimeRef.current = savedTimeRef.current;
    }
    const el = video.current;
    const onEnterPip = () => setInPip(true);
    const onLeavePip = () => setInPip(false);
    if (el) {
      el.addEventListener("enterpictureinpicture", onEnterPip);
      el.addEventListener("leavepictureinpicture", onLeavePip);
    }
    return () => {
      if (el) {
        el.removeEventListener("enterpictureinpicture", onEnterPip);
        el.removeEventListener("leavepictureinpicture", onLeavePip);
        const current = el.currentTime;
        if (!atPreview.current && Number.isFinite(current) && current > 0) {
          savedTimeRef.current = current;
          restoreTimeRef.current = current;
        }
        const rect = el.getBoundingClientRect();
        if (rect.height > 8) setDetachedHeight(rect.height);
        releaseVideoElement(el);
      }
    };
  }, [attached, mediaSrc]);
  const wake = useCallback(() => {
    setShown(true);
    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(() => {
      if (video.current && !video.current.paused) setShown(false);
    }, IDLE_MS);
  }, []);

  const toggle = useCallback(() => {
    const el = video.current;
    if (!el) return;
    if (el.paused) {
      if (atPreview.current) {
        atPreview.current = false;
        if (el.currentTime > 0 && el.currentTime <= VIDEO_PREVIEW_SECONDS + 0.05) {
          el.currentTime = 0;
          setTime(0);
        }
      }
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
    wake();
  }, [wake]);

  const seekBy = useCallback(
    (delta: number) => {
      const el = video.current;
      if (!el) return;
      atPreview.current = false;
      el.currentTime = Math.min(Math.max(0, el.currentTime + delta), el.duration || el.currentTime + delta);
      wake();
    },
    [wake],
  );

  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void box.current?.requestFullscreen?.().catch(() => {});
  }, []);

  const toggleMute = useCallback(() => {
    const el = video.current;
    if (!el) return;
    el.muted = !el.muted;
    if (!el.muted && el.volume === 0) el.volume = 0.6;
    wake();
  }, [wake]);

  useEffect(() => {
    const onFull = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", onFull);
    return () => {
      document.removeEventListener("fullscreenchange", onFull);
      window.clearTimeout(idle.current);
    };
  }, []);

  useEffect(() => {
    if (!keys) return;
    keys.current = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      if (e.key === " " || e.key === "k") toggle();
      else if (e.key === "ArrowRight" && !e.shiftKey) seekBy(5);
      else if (e.key === "ArrowLeft" && !e.shiftKey) seekBy(-5);
      else if (e.key === "l") seekBy(10);
      else if (e.key === "j") seekBy(-10);
      else if (e.key === "m") toggleMute();
      else if (e.key === "f") toggleFull();
      else return false;
      return true;
    };
    return () => {
      keys.current = null;
    };
  }, [keys, toggle, seekBy, toggleMute, toggleFull]);

  const fraction = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };
  const scrubTo = (clientX: number) => {
    const el = video.current;
    if (!el || !duration) return;
    atPreview.current = false;
    el.currentTime = fraction(clientX) * duration;
    setTime(el.currentTime);
  };
  const onTrackDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    scrubTo(e.clientX);
  };
  const played = duration ? time / duration : 0;
  const level = muted ? 0 : volume;
  const VolumeIcon = level === 0 ? SpeakerX : level < 0.5 ? SpeakerLow : SpeakerHigh;
  const barShown = shown || !playing || dragging;

  return (
    <div
      ref={box}
      onPointerMove={wake}
      onPointerLeave={() => (playing || time > 0) && setShown(false)}
      style={
        fit && !full
          ? { width: `min(100cqw, calc(100cqh * ${ratio}))`, aspectRatio: String(ratio) }
          : !attached && !full
            ? { aspectRatio: String(ratio), ...(detachedHeight ? { minHeight: `${detachedHeight}px` } : {}) }
            : undefined
      }
      className={cn("@container/video group/video relative grid max-h-full max-w-full place-items-center overflow-hidden bg-w-ink", full ? "h-full w-full" : MEDIA_FRAME, !barShown && "cursor-none", !full && className)}
    >
      {attached ? (
      <video
        ref={video}
        src={restoreTimeRef.current !== null ? src : mediaSrc}
        autoPlay={autoPlay && restoreTimeRef.current === null}
        preload="metadata"
        playsInline
        aria-label={name}
        onClick={toggle}
        onDoubleClick={toggleFull}
        onPlay={() => {
          if (atPreview.current && video.current) {
            atPreview.current = false;
            if (video.current.currentTime > 0 && video.current.currentTime <= VIDEO_PREVIEW_SECONDS + 0.05) {
              video.current.currentTime = 0;
              setTime(0);
            }
          }
          setPlaying(true);
          setReady(true);
          wake();
        }}
        onPause={() => {
          setPlaying(false);
          wake();
        }}
        onTimeUpdate={(e) => {
          if (dragging) return;
          if (atPreview.current && e.currentTarget.paused) return;
          savedTimeRef.current = e.currentTarget.currentTime;
          setTime(e.currentTarget.currentTime);
        }}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          setDuration(el.duration);
          if (el.videoWidth && el.videoHeight) setRatio(el.videoWidth / el.videoHeight);
          const restore = restoreTimeRef.current;
          if (restore !== null && Number.isFinite(restore) && restore > 0) {
            restoreTimeRef.current = null;
            try {
              el.currentTime = el.duration ? Math.min(restore, el.duration) : restore;
              setTime(el.currentTime);
            } catch {}
          } else if (previewable && needsManualPreviewSeek(src, el.duration)) {
            try {
              el.currentTime = previewSeekTime(el.duration);
            } catch {}
          }
        }}
        onLoadedData={() => setReady(true)}
        onSeeked={() => setReady(true)}
        onCanPlay={() => setReady(true)}
        onError={() => setReady(true)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onProgress={(e) => {
          const el = e.currentTarget;
          if (el.buffered.length && el.duration) setBuffered(el.buffered.end(el.buffered.length - 1) / el.duration);
        }}
        onVolumeChange={(e) => {
          setVolume(e.currentTarget.volume);
          setMuted(e.currentTarget.muted);
        }}
        onRateChange={(e) => setSpeed(e.currentTarget.playbackRate)}
        className={cn("block max-h-full max-w-full transition-opacity duration-200 ease-w-out", ready ? "opacity-100" : "opacity-0", full || fit ? "h-full w-full object-contain" : (videoClassName ?? "max-h-[calc(100dvh-6rem)]"))}
      />
      ) : (
        <div aria-hidden className={cn("h-full w-full", videoClassName)} />
      )}
      <div
        className={cn(
          "absolute inset-x-1.5 bottom-1.5 rounded-lg border-2 border-w-ink bg-w-paper/95 px-1.5 pb-0.5 pt-1.5 text-w-text shadow-[0_3px_0_rgb(var(--w-ink))] transition-[opacity,transform,translate,scale,rotate] duration-200 ease-w-out motion-reduce:transition-none @md/video:inset-x-3 @md/video:bottom-3 @md/video:px-2.5 @md/video:pb-1 @md/video:pt-2 @3xl/video:inset-x-auto @3xl/video:left-1/2 @3xl/video:bottom-5 @3xl/video:w-[min(44rem,calc(100%-3rem))] @3xl/video:-translate-x-1/2",
          barShown ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <div
          ref={track}
          role="slider"
          tabIndex={0}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(time)}
          aria-valuetext={`${clock(time)} of ${clock(duration)}`}
          onPointerDown={onTrackDown}
          onPointerMove={(e) => {
            setHover(fraction(e.clientX));
            if (dragging) scrubTo(e.clientX);
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onPointerLeave={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              e.stopPropagation();
              seekBy(e.key === "ArrowRight" ? 5 : -5);
            }
          }}
          className={cn("group/track relative flex h-3 cursor-pointer @md/video:h-4 touch-none items-center rounded-sm", FOCUS, "focus-visible:ring-offset-0")}
        >
          <div className="relative h-1.5 w-full overflow-hidden rounded-sm bg-w-line transition-[height] duration-150 group-hover/track:h-2">
            <div className="absolute inset-y-0 left-0 bg-w-line2" style={{ width: `${buffered * 100}%` }} />
            <div className="absolute inset-y-0 left-0 bg-w-teal" style={{ width: `${played * 100}%` }} />
          </div>
          <span
            aria-hidden
            className={cn("absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-[0.2rem] border-2 border-w-ink bg-w-paper transition-transform duration-150 ease-w-press", dragging ? "scale-110" : "scale-0 group-hover/track:scale-100 group-focus-visible/track:scale-100")}
            style={{ left: `${played * 100}%` }}
          />
          {hover !== null && duration > 0 && (
            <span aria-hidden className="pointer-events-none absolute bottom-5 -translate-x-1/2 rounded-md bg-w-invert px-1.5 py-0.5 text-w-3xs font-semibold tabular-nums text-w-oninvert" style={{ left: `${hover * 100}%` }}>
              {clock(hover * duration)}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center gap-0.5">
          <button type="button" onClick={() => seekBy(-10)} aria-label="Back 10 seconds" className={cn(BAR_BTN, "hidden @sm/video:grid")}>
            <Rewind size={16} weight="fill" />
          </button>
          <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"} className={cn(BAR_BTN, "@md/video:size-9")}>
            {playing ? <Pause size={16} weight="fill" /> : <Play size={16} weight="fill" />}
          </button>
          <button type="button" onClick={() => seekBy(10)} aria-label="Forward 10 seconds" className={cn(BAR_BTN, "hidden @sm/video:grid")}>
            <FastForward size={16} weight="fill" />
          </button>
          <span className="ml-1.5 whitespace-nowrap text-w-2xs font-semibold tabular-nums text-w-text2">
            {clock(time)} <span className="font-medium text-w-faint">/ {clock(duration)}</span>
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => {
              const el = video.current;
              if (!el) return;
              el.playbackRate = SPEEDS[(SPEEDS.indexOf(el.playbackRate) + 1) % SPEEDS.length] ?? 1;
              wake();
            }}
            aria-label={`Playback speed ${speed}x`}
            className={cn(BAR_BTN, "mr-0.5 hidden h-6 w-auto min-w-9 border-2 border-w-line2 px-1.5 text-w-2xs font-semibold tabular-nums @md/video:h-7 @xs/video:grid")}
          >
            {speed}x
          </button>
          <div className="group/volume flex items-center">
            <button type="button" onClick={toggleMute} aria-label={level === 0 ? "Unmute" : "Mute"} className={BAR_BTN}>
              <VolumeIcon size={16} weight="bold" />
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={level}
              aria-label="Volume"
              onChange={(e) => {
                const el = video.current;
                if (!el) return;
                el.volume = Number(e.target.value);
                el.muted = el.volume === 0;
              }}
              className="h-1.5 w-0 cursor-pointer appearance-none overflow-hidden rounded-sm bg-w-line opacity-0 transition-[width,opacity,margin] duration-200 ease-w-out accent-[rgb(var(--w-teal))] focus-visible:mr-1.5 focus-visible:w-20 focus-visible:opacity-100 group-hover/volume:mr-1.5 group-hover/volume:w-20 group-hover/volume:opacity-100"
            />
          </div>
          {typeof document !== "undefined" && "pictureInPictureEnabled" in document && (
            <button
              type="button"
              onClick={() => {
                const el = video.current;
                if (!el) return;
                if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
                else void el.requestPictureInPicture?.().catch(() => {});
              }}
              aria-label="Picture in picture"
              className={cn(BAR_BTN, "hidden @sm/video:grid")}
            >
              <PictureInPicture size={17} weight="bold" />
            </button>
          )}
          <button type="button" onClick={toggleFull} aria-label={full ? "Exit full screen" : "Full screen"} title={full ? "Exit full screen (F)" : "Full screen (F)"} className={BAR_BTN}>
            {full ? <CornersIn size={17} weight="bold" /> : <CornersOut size={17} weight="bold" />}
          </button>
        </div>
      </div>
    </div>
  );
}
