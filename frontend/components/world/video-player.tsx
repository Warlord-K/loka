"use client";

import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";
import { CornersIn, CornersOut, FastForward, Pause, PictureInPicture, Play, Rewind, SpeakerHigh, SpeakerLow, SpeakerX } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { FOCUS } from "./styles";

const SPEEDS = [1, 1.25, 1.5, 2, 0.5];
const IDLE_MS = 2200;

export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const BAR_BTN = cn("grid size-7 shrink-0 @md/video:size-8 place-items-center rounded-lg text-w-onscrim/90 transition-[background-color,color,transform] duration-150 ease-w-press hover:bg-w-onscrim/15 hover:text-w-onscrim active:scale-[0.92]", FOCUS, "focus-visible:ring-offset-0");

export function VideoPlayer({ src, name, keys, autoPlay = true, className, videoClassName }: { src: string; name: string; keys?: MutableRefObject<((e: KeyboardEvent) => boolean) | null>; autoPlay?: boolean; className?: string; videoClassName?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const idle = useRef(0);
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
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
    wake();
  }, [wake]);

  const seekBy = useCallback(
    (delta: number) => {
      const el = video.current;
      if (!el) return;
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
      className={cn("@container/video group/video relative grid max-h-full max-w-full place-items-center overflow-hidden bg-black", full ? "h-full w-full" : "rounded-xl border-2 border-w-ink", !barShown && "cursor-none", !full && className)}
    >
      <video
        ref={video}
        src={src}
        autoPlay={autoPlay}
        preload="metadata"
        playsInline
        aria-label={name}
        onClick={toggle}
        onDoubleClick={toggleFull}
        onPlay={() => {
          setPlaying(true);
          wake();
        }}
        onPause={() => {
          setPlaying(false);
          wake();
        }}
        onTimeUpdate={(e) => !dragging && setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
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
        className={cn("block max-h-full max-w-full", full ? "h-full w-full object-contain" : (videoClassName ?? "max-h-[calc(100dvh-6rem)]"))}
      />
      <div
        className={cn(
          "absolute inset-x-1.5 bottom-1.5 rounded-lg border border-w-onscrim/10 bg-[rgb(var(--w-scrim)/0.5)] px-1.5 pb-1 pt-1 @md/video:inset-x-3 @md/video:bottom-3 @md/video:rounded-xl @md/video:px-2.5 @md/video:pb-1.5 @md/video:pt-2 text-w-onscrim shadow-[0_10px_40px_rgb(0_0_0/0.35)] backdrop-blur-xl backdrop-saturate-150 transition-[opacity,transform] duration-200 ease-w-out motion-reduce:transition-none @3xl/video:inset-x-6 @3xl/video:bottom-5",
          barShown ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0",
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
          className={cn("group/track relative flex h-3 cursor-pointer @md/video:h-4 touch-none items-center rounded-full", FOCUS, "focus-visible:ring-offset-0")}
        >
          <div className="relative h-1 w-full overflow-hidden rounded-full bg-w-onscrim/20 transition-[height] duration-150 group-hover/track:h-1.5">
            <div className="absolute inset-y-0 left-0 bg-w-onscrim/25" style={{ width: `${buffered * 100}%` }} />
            <div className="absolute inset-y-0 left-0 bg-w-onscrim" style={{ width: `${played * 100}%` }} />
          </div>
          <span
            aria-hidden
            className={cn("absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-w-onscrim shadow-[0_1px_4px_rgb(0_0_0/0.4)] transition-transform duration-150", dragging ? "scale-110" : "scale-0 group-hover/track:scale-100")}
            style={{ left: `${played * 100}%` }}
          />
          {hover !== null && duration > 0 && (
            <span aria-hidden className="pointer-events-none absolute bottom-5 -translate-x-1/2 rounded-md bg-[rgb(var(--w-scrim)/0.85)] px-1.5 py-0.5 font-mono text-w-3xs tabular-nums text-w-onscrim" style={{ left: `${hover * 100}%` }}>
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
          <span className="ml-1.5 whitespace-nowrap font-mono text-w-2xs tabular-nums text-w-onscrim/85">
            {clock(time)} <span className="text-w-onscrim/50">/ {clock(duration)}</span>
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
            className={cn(BAR_BTN, "hidden w-auto min-w-10 px-1.5 font-mono text-w-2xs font-semibold tabular-nums @xs/video:grid")}
          >
            {speed}x
          </button>
          <div className="group/volume flex items-center">
            <button type="button" onClick={toggleMute} aria-label={level === 0 ? "Unmute" : "Mute"} className={BAR_BTN}>
              <VolumeIcon size={17} weight="fill" />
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
              className="h-1 w-0 cursor-pointer appearance-none overflow-hidden rounded-full bg-w-onscrim/25 opacity-0 transition-[width,opacity,margin] duration-200 ease-w-out accent-[rgb(var(--w-onscrim))] focus-visible:mr-1.5 focus-visible:w-20 focus-visible:opacity-100 group-hover/volume:mr-1.5 group-hover/volume:w-20 group-hover/volume:opacity-100"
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
