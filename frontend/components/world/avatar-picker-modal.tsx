"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "motion/react";
import { ArrowsOutCardinal, Check, MagnifyingGlassPlus, Trash, UploadSimple, UserCircle } from "@phosphor-icons/react";
import {
  AVATAR_BACKDROPS,
  cropAvatarFile,
  FIRST_PARTY_AVATARS,
  MAX_AVATAR_BYTES,
  notifyMeAvatar,
  renderPresetAvatar,
  useAvatar,
  type AvatarCrop,
  type HumanAvatarPreset,
} from "@/lib/avatars";
import { takeEscape } from "@/lib/escape";
import { cn } from "@/lib/utils";
import { worldApi } from "@/lib/world";
import { lookPortrait, PlayerAvatar, portraitRendering, usePortrait } from "./channel-ui";
import type { Me } from "./hud";
import { EASE_SMOOTH, MODAL_MOTION, POPOVER_MOTION, SCRIM_MOTION, SEGMENT_SPRING, SWAP_MOTION } from "./motion";
import { CloseButton } from "./settings-shell";
import { Shimmer } from "./shimmer";
import { BTN_DANGER_GHOST, BTN_PRIMARY, BTN_SECONDARY, BTN_SECONDARY_SM, FOCUS, MODAL, PIXEL, SCRIM, SEGMENT, SEGMENT_ITEM, SEGMENT_OFF, SEGMENT_ON } from "./styles";

type TabMode = "presets" | "upload";

const SUPPORTED_FORMATS = "PNG, JPG, WebP, GIF, AVIF, SVG";
const PASTE_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "Cmd+V" : "Ctrl+V";

const PANEL_ON = { opacity: 1, scale: 1, transition: { duration: 0.2, delay: 0.06, ease: EASE_SMOOTH } };
const PANEL_OFF = { opacity: 0, scale: 0.985, transition: { duration: 0.12, ease: EASE_SMOOTH } };

function pastedImage(data: DataTransfer | null) {
  if (!data) return null;
  for (const item of Array.from(data.items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const blob = item.getAsFile();
      if (!blob) continue;
      const ext = item.type.split("/")[1]?.replace("svg+xml", "svg") || "png";
      return blob.name && blob.name !== "image.png" ? blob : new File([blob], `pasted-image.${ext}`, { type: item.type });
    }
  }
  return null;
}

function PresetThumb({ preset }: { preset: HumanAvatarPreset }) {
  const portrait = usePortrait(preset.look, 4);
  const src = portrait?.url ?? preset.fallbackSrc;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={cn(
        "h-full w-full select-none object-contain object-bottom",
        portrait ? portraitRendering(portrait) : "[image-rendering:pixelated]",
      )}
    />
  );
}

export function AvatarPickerModal({
  open,
  me,
  onClose,
}: {
  open: boolean;
  me: Me | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const groupId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const currentAvatar = useAvatar(me?.id ?? "");
  const [tab, setTab] = useState<TabMode>("presets");
  const [selectedPreset, setSelectedPreset] = useState<HumanAvatarPreset>(FIRST_PARTY_AVATARS[0]);
  const [backdrop, setBackdrop] = useState<string>(FIRST_PARTY_AVATARS[0].tint);
  const [customBackdrop, setCustomBackdrop] = useState(false);

  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<AvatarCrop>({ zoom: 1, panX: 0, panY: 0 });
  const [draggingOver, setDraggingOver] = useState(false);
  const [panning, setPanning] = useState<{ x: number; y: number; startPanX: number; startPanY: number } | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSaving(false);
    setDraggingOver(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      takeEscape(e);
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const acceptRef = useRef<(next: File | null) => void>(() => {});

  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const image = pastedImage(e.clipboardData);
      if (!image) return;
      e.preventDefault();
      acceptRef.current(image);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open]);

  useEffect(() => {
    if (!file) {
      setFileUrl(null);
      setNatural(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setFileUrl(url);
    const img = new Image();
    img.onload = () => setNatural({ w: img.naturalWidth || 1, h: img.naturalHeight || 1 });
    img.onerror = () => {
      setError("That file is not a picture Loka can read.");
      setFile(null);
    };
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (!open || tab !== "upload" || !file) {
      setPreviewUrl(null);
      return;
    }
    let alive = true;
    let objectUrl: string | null = null;
    const updatePreview = async () => {
      try {
        if (file.type === "image/gif" && file.size <= MAX_AVATAR_BYTES && crop.zoom === 1 && crop.panX === 0 && crop.panY === 0 && fileUrl) {
          if (alive) setPreviewUrl(fileUrl);
          return;
        }
        const blob = await cropAvatarFile(file, crop, 160);
        objectUrl = URL.createObjectURL(blob);
        if (alive) setPreviewUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      } catch {
        if (alive) setPreviewUrl(fileUrl);
      }
    };
    void updatePreview();
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, tab, file, fileUrl, crop]);

  const cropStageStyle = useMemo(() => {
    if (!natural) return undefined;
    const minSide = Math.min(natural.w, natural.h);
    const ratioX = (natural.w / minSide) * crop.zoom;
    const ratioY = (natural.h / minSide) * crop.zoom;
    const overflowX = Math.max(0, ratioX - 1);
    const overflowY = Math.max(0, ratioY - 1);
    return {
      width: `${ratioX * 100}%`,
      height: `${ratioY * 100}%`,
      transform: `translate(${(crop.panX * overflowX * 50) / ratioX}%, ${(crop.panY * overflowY * 50) / ratioY}%)`,
    };
  }, [natural, crop]);

  const acceptFile = (next: File | undefined | null) => {
    if (!next) return;
    if (!next.type.startsWith("image/")) {
      setError(`Choose an image file (${SUPPORTED_FORMATS}).`);
      return;
    }
    setError(null);
    setFile(next);
    setCrop({ zoom: 1, panX: 0, panY: 0 });
    setTab("upload");
  };
  acceptRef.current = acceptFile;

  const canSave = tab === "presets" || Boolean(file);
  const displayName = me ? me.name || me.email?.split("@")[0] || "You" : "You";
  const handle = me ? me.handle || displayName.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "you" : "you";

  const save = async () => {
    if (!me || saving || !canSave) return;
    setSaving(true);
    setError(null);
    try {
      const presetSrc = tab === "presets" ? (lookPortrait(selectedPreset.look, 8)?.url ?? selectedPreset.fallbackSrc) : "";
      const blob = tab === "upload" && file ? await cropAvatarFile(file, crop, 256) : await renderPresetAvatar(presetSrc, backdrop, 256);
      const { avatar } = await worldApi.setAvatar(blob);
      notifyMeAvatar(me.id, avatar);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save your picture.");
      setSaving(false);
    }
  };

  const resetToDefault = async () => {
    if (!me || saving) return;
    setSaving(true);
    setError(null);
    try {
      await worldApi.clearAvatar();
      notifyMeAvatar(me.id, null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove your picture.");
      setSaving(false);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <AnimatePresence>
        {open && me && (
          <motion.div
            key="avatar-modal"
            {...SCRIM_MOTION}
            onClick={(e) => {
              if (e.target === e.currentTarget && !saving) onClose();
            }}
            className={cn(SCRIM, "z-80")}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              {...MODAL_MOTION}
              onClick={(e) => e.stopPropagation()}
              className={cn(MODAL, "@container/avatar flex max-h-[min(46rem,calc(100dvh-1.5rem))] max-w-152 flex-col overflow-hidden")}
            >
              <header className="flex shrink-0 items-center justify-between gap-3 border-b-2 border-dashed border-w-line2 px-4 py-3 sm:px-5 sm:py-3.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border-2 border-w-ink bg-w-aqua text-w-link">
                    <UserCircle size={18} weight="duotone" />
                  </span>
                  <div className="min-w-0">
                    <h2 id={titleId} className={cn(PIXEL, "truncate text-w-lg leading-tight text-w-strong")}>
                      Profile picture
                    </h2>
                    <p className="truncate text-w-xs text-w-muted">Pick a character or upload a picture.</p>
                  </div>
                </div>
                <CloseButton onClose={() => !saving && onClose()} />
              </header>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5 scrollbar-thin sm:px-5 sm:py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <LayoutGroup id={groupId}>
                    <div role="tablist" aria-label="Avatar source" className={SEGMENT}>
                      {(
                        [
                          { id: "presets" as const, label: "Loka avatars" },
                          { id: "upload" as const, label: "Upload image" },
                        ]
                      ).map((item) => {
                        const on = tab === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={on}
                            onClick={() => {
                              setError(null);
                              setTab(item.id);
                            }}
                            className={cn(SEGMENT_ITEM, "relative isolate shrink-0 whitespace-nowrap px-3", on ? "text-w-oninvert" : SEGMENT_OFF)}
                          >
                            {on && (
                              <motion.span
                                layoutId="avatar-tab-pill"
                                transition={SEGMENT_SPRING}
                                aria-hidden
                                className={cn(SEGMENT_ON, "absolute inset-0 -z-10 rounded-md")}
                              />
                            )}
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </LayoutGroup>
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span key={tab} {...SWAP_MOTION} className="truncate text-w-2xs text-w-muted">
                      {tab === "presets" ? "Human portraits" : SUPPORTED_FORMATS}
                    </motion.span>
                  </AnimatePresence>
                </div>

                <div className="grid">
                    <motion.div
                      key="presets"
                      initial={false}
                      animate={tab === "presets" ? PANEL_ON : PANEL_OFF}
                      inert={tab !== "presets"}
                      aria-hidden={tab !== "presets"}
                      className={cn("space-y-3.5 [grid-area:1/1]", tab !== "presets" && "pointer-events-none")}
                    >
                        <div role="radiogroup" aria-label="First-party Loka avatars" className="grid grid-cols-3 gap-2 min-[380px]:grid-cols-4">
                          {FIRST_PARTY_AVATARS.map((item) => {
                            const picked = selectedPreset.id === item.id;
                            const bg = picked ? backdrop : item.tint;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                role="radio"
                                aria-checked={picked}
                                onClick={() => {
                                  setSelectedPreset(item);
                                  if (!customBackdrop) setBackdrop(item.tint);
                                }}
                                className={cn(
                                  "group flex flex-col items-center gap-1.5 rounded-xl border-2 p-2 transition-[transform,translate,scale,rotate,border-color,background-color,box-shadow] duration-150 ease-w-press active:scale-95 motion-reduce:transform-none",
                                  picked
                                    ? "border-w-ink bg-w-card shadow-[0_2px_0_rgb(var(--w-ink))]"
                                    : "border-w-line bg-w-field/60 hover:border-w-line2 hover:bg-w-card",
                                  FOCUS,
                                )}
                              >
                                <span
                                  style={{ backgroundColor: bg }}
                                  className="relative flex h-12 w-12 items-end justify-center overflow-hidden rounded-lg border-2 border-w-ink/80 p-1 transition-transform duration-150 group-hover:scale-[1.04] motion-reduce:transform-none"
                                >
                                  <PresetThumb preset={item} />
                                  {picked && (
                                    <span className="absolute right-0.5 top-0.5 grid h-4 w-4 place-items-center rounded bg-w-teal text-w-strong ring-1 ring-w-ink">
                                      <Check size={10} weight="bold" />
                                    </span>
                                  )}
                                </span>
                                <span className={cn("w-full truncate text-center text-w-2xs font-semibold", picked ? "text-w-strong" : "text-w-muted")}>
                                  {item.label}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-dashed border-w-line2 bg-w-sand/35 px-3 py-2.5">
                          <span className="mr-1 whitespace-nowrap text-w-xs font-semibold text-w-text2">Backdrop</span>
                          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Avatar backdrop color">
                            {AVATAR_BACKDROPS.map((swatch) => {
                              const active = backdrop === swatch.hex;
                              return (
                                <button
                                  key={swatch.id}
                                  type="button"
                                  role="radio"
                                  aria-checked={active}
                                  aria-label={swatch.label}
                                  title={swatch.label}
                                  onClick={() => {
                                    setBackdrop(swatch.hex);
                                    setCustomBackdrop(true);
                                  }}
                                  style={{ backgroundColor: swatch.hex }}
                                  className={cn(
                                    "grid h-7 w-7 place-items-center rounded-md border-2 transition-[transform,translate,scale,rotate,box-shadow] duration-150 hover:scale-105 active:scale-95 motion-reduce:transform-none",
                                    active ? "border-w-ink shadow-[0_2px_0_rgb(var(--w-ink))]" : "border-w-line2",
                                    FOCUS,
                                  )}
                                >
                                  {active && (
                                    <Check
                                      size={13}
                                      weight="bold"
                                      className={swatch.id === "ink" ? "text-white" : "text-[#261822]"}
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                    </motion.div>
                    <motion.div
                      key="upload"
                      initial={false}
                      animate={tab === "upload" ? PANEL_ON : PANEL_OFF}
                      inert={tab !== "upload"}
                      aria-hidden={tab !== "upload"}
                      className={cn("flex min-h-66 flex-col [grid-area:1/1] @md/avatar:min-h-68", tab !== "upload" && "pointer-events-none")}
                    >
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
                          className="hidden"
                          onChange={(e) => {
                            acceptFile(e.target.files?.[0]);
                            e.target.value = "";
                          }}
                        />
                        <AnimatePresence mode="wait" initial={false}>
                          {!file || !fileUrl ? (
                            <motion.div
                              key="dropzone"
                              {...SWAP_MOTION}
                              onDragOver={(e) => {
                                e.preventDefault();
                                setDraggingOver(true);
                              }}
                              onDragLeave={() => setDraggingOver(false)}
                              onDrop={(e) => {
                                e.preventDefault();
                                setDraggingOver(false);
                                acceptFile(e.dataTransfer.files?.[0]);
                              }}
                              className={cn(
                                "flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors duration-150",
                                draggingOver ? "border-w-teal bg-w-aqua/50" : "border-w-line2 bg-w-card/70 hover:border-w-ink/50",
                              )}
                            >
                              <span className="grid h-11 w-11 place-items-center rounded-xl border-2 border-w-ink bg-w-sand text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))]">
                                <UploadSimple size={20} weight="bold" />
                              </span>
                              <div className="space-y-0.5">
                                <p className="text-w-sm font-semibold text-w-strong">Drop, paste or choose a picture</p>
                                <p className="text-w-xs text-w-muted">Copy any image and press {PASTE_KEY} here. Crop before saving.</p>
                              </div>
                              <button type="button" onClick={() => fileInputRef.current?.click()} className={cn(BTN_SECONDARY, "whitespace-nowrap")}>
                                Choose picture
                              </button>
                            </motion.div>
                          ) : (
                            <motion.div
                              key="cropper"
                              {...POPOVER_MOTION}
                              className="flex flex-1 flex-col gap-4 rounded-xl border-2 border-w-line2 bg-w-card/70 p-4 @md/avatar:flex-row @md/avatar:items-stretch"
                            >
                              <div className="flex flex-col items-center gap-2.5">
                                <div
                                  onPointerDown={(e) => {
                                    e.preventDefault();
                                    e.currentTarget.setPointerCapture(e.pointerId);
                                    setPanning({ x: e.clientX, y: e.clientY, startPanX: crop.panX, startPanY: crop.panY });
                                  }}
                                  onPointerMove={(e) => {
                                    if (!panning) return;
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const dx = ((e.clientX - panning.x) / Math.max(80, rect.width)) * 2.2;
                                    const dy = ((e.clientY - panning.y) / Math.max(80, rect.height)) * 2.2;
                                    setCrop((cur) => ({
                                      ...cur,
                                      panX: Math.min(1, Math.max(-1, panning.startPanX + dx)),
                                      panY: Math.min(1, Math.max(-1, panning.startPanY + dy)),
                                    }));
                                  }}
                                  onPointerUp={() => setPanning(null)}
                                  onPointerCancel={() => setPanning(null)}
                                  className="relative flex h-40 w-40 shrink-0 cursor-grab items-center justify-center overflow-hidden rounded-xl border-2 border-w-ink bg-w-field shadow-[0_3px_0_rgb(var(--w-ink))] active:cursor-grabbing touch-none select-none @sm/avatar:h-44 @sm/avatar:w-44"
                                >
                                  <img
                                    src={fileUrl}
                                    alt="Avatar crop area"
                                    draggable={false}
                                    style={cropStageStyle}
                                    className="pointer-events-none max-w-none select-none"
                                  />
                                  <span
                                    aria-hidden
                                    className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 rounded-[inherit] ring-1 ring-inset ring-white/25 [&>i:nth-child(3n+2)]:border-x [&>i:nth-child(n+4):nth-child(-n+6)]:border-y [&>i]:border-white/20"
                                  >
                                    <i />
                                    <i />
                                    <i />
                                    <i />
                                    <i />
                                    <i />
                                    <i />
                                    <i />
                                    <i />
                                  </span>
                                  <span className="pointer-events-none absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-md border border-w-ink/50 bg-w-paper/90 px-1.5 py-0.5 text-[0.65rem] font-semibold text-w-strong shadow-xs">
                                    <ArrowsOutCardinal size={11} weight="bold" />
                                    Drag
                                  </span>
                                </div>
                                <label className="w-40 space-y-1 @sm/avatar:w-44">
                                  <span className="flex items-center justify-between text-w-xs font-medium text-w-text2">
                                    <span className="flex items-center gap-1.5">
                                      <MagnifyingGlassPlus size={14} weight="bold" />
                                      Zoom
                                    </span>
                                    <span className="tabular-nums text-w-muted">{crop.zoom.toFixed(1)}x</span>
                                  </span>
                                  <input
                                    type="range"
                                    min={1}
                                    max={3}
                                    step={0.05}
                                    value={crop.zoom}
                                    onChange={(e) => setCrop((cur) => ({ ...cur, zoom: Number(e.target.value) }))}
                                    className="w-full accent-w-teal"
                                  />
                                </label>
                              </div>

                              <div className="flex min-w-0 flex-1 flex-col items-center justify-between gap-3 @md/avatar:items-start">
                                <div className="flex w-full flex-col items-center justify-center rounded-xl border-2 border-w-line bg-w-paper p-4">
                                  <span className="mb-2.5 text-w-xs font-semibold text-w-strong">Preview</span>
                                  <PlayerAvatar userId={me.id} name={me.name ?? me.email} preview={previewUrl} size="5.5rem" rounded="rounded-xl" />
                                  <span className="mt-2 max-w-full truncate text-w-2xs font-medium text-w-muted">{file.name}</span>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <button type="button" onClick={() => fileInputRef.current?.click()} className={cn(BTN_SECONDARY_SM, "whitespace-nowrap")}>
                                    Replace image
                                  </button>
                                  {(crop.zoom !== 1 || crop.panX !== 0 || crop.panY !== 0) && (
                                    <button
                                      type="button"
                                      onClick={() => setCrop({ zoom: 1, panX: 0, panY: 0 })}
                                      className={cn(BTN_SECONDARY_SM, "whitespace-nowrap")}
                                    >
                                      Center
                                    </button>
                                  )}
                                </div>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                    </motion.div>
                </div>

                {error && (
                  <p role="alert" className="rounded-lg border-2 border-w-danger/40 bg-w-rose px-3 py-2 text-w-xs text-w-danger">
                    {error}
                  </p>
                )}
              </div>

              <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t-2 border-w-line bg-w-sand/40 px-4 py-3 sm:px-5">
                {currentAvatar && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void resetToDefault()}
                    className={cn(BTN_DANGER_GHOST, "mr-auto whitespace-nowrap")}
                  >
                    <Trash size={14} weight="bold" />
                    Use default look
                  </button>
                )}
                <button type="button" disabled={saving} onClick={onClose} className={cn(BTN_SECONDARY, "whitespace-nowrap")}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving || !canSave}
                  onClick={() => void save()}
                  style={{ transitionTimingFunction: `cubic-bezier(${EASE_SMOOTH.join(",")})` }}
                  className={cn(BTN_PRIMARY, "whitespace-nowrap")}
                >
                  {saving ? <Shimmer>Saving</Shimmer> : "Save picture"}
                </button>
              </footer>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
