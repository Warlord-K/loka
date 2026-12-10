export const VIDEO_PREVIEW_SECONDS = 0.1;

const INLINE_SCHEME = /^(?:data|blob):/i;

export function hasMediaFragment(src: string): boolean {
  return src.includes("#");
}

export function videoPreviewSrc(src: string, seconds = VIDEO_PREVIEW_SECONDS): string {
  const trimmed = src.trim();
  if (!trimmed || hasMediaFragment(trimmed) || INLINE_SCHEME.test(trimmed)) return src;
  const at = Number.isFinite(seconds) && seconds > 0 ? seconds : VIDEO_PREVIEW_SECONDS;
  return `${trimmed}#t=${at}`;
}

export function previewSeekTime(duration: number, target = VIDEO_PREVIEW_SECONDS): number {
  const at = Number.isFinite(target) && target > 0 ? target : VIDEO_PREVIEW_SECONDS;
  if (!Number.isFinite(duration) || duration <= 0) return at;
  return duration <= at ? duration * 0.5 : at;
}

export function needsManualPreviewSeek(src: string, duration: number, target = VIDEO_PREVIEW_SECONDS): boolean {
  const trimmed = src.trim();
  if (!trimmed || hasMediaFragment(trimmed)) return false;
  if (INLINE_SCHEME.test(trimmed)) return true;
  const at = Number.isFinite(target) && target > 0 ? target : VIDEO_PREVIEW_SECONDS;
  return Number.isFinite(duration) && duration > 0 && duration <= at;
}
