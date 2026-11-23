export function canvasVersion(updatedAt: string): string {
  const match = /^(.*?)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(updatedAt);
  if (!match) return updatedAt;
  const at = Date.parse(`${match[1]}${match[3]}`);
  const whole = Number.isFinite(at) ? String(at).padStart(16, "0") : match[1];
  return `${whole}.${(match[2] ?? "").padEnd(9, "0").slice(0, 9)}`;
}

export function isNewer(candidate: string, known: string | null): boolean {
  return known === null || canvasVersion(candidate) > canvasVersion(known);
}

export interface CanvasSync<T> {
  known: string | null;
  pending: number;
  held: { at: string; canvas: T } | null;
}

type Seen<T> = { at: string; canvas: T };

function newest<T>(known: string | null, ...seen: (Seen<T> | null)[]): Seen<T> | null {
  return seen.reduce<Seen<T> | null>((best, s) => (s && isNewer(s.at, best?.at ?? known) ? s : best), null);
}

function settle<T>(sync: CanvasSync<T>, pending: number, best: Seen<T> | null, busy: boolean): { sync: CanvasSync<T>; apply: T | null } {
  if (!best) return { sync: { ...sync, pending, held: null }, apply: null };
  if (pending > 0 || busy) return { sync: { ...sync, pending, held: best }, apply: null };
  return { sync: { known: best.at, pending, held: null }, apply: best.canvas };
}

export function heardCanvas<T>(sync: CanvasSync<T>, at: string, canvas: T, busy: boolean): { sync: CanvasSync<T>; apply: T | null } {
  return settle(sync, sync.pending, newest(sync.known, sync.held, { at, canvas }), busy);
}

export function savedCanvas<T>(sync: CanvasSync<T>, saved: Seen<T> | null, busy: boolean): { sync: CanvasSync<T>; apply: T | null } {
  return settle(sync, Math.max(0, sync.pending - 1), newest(sync.known, sync.held, saved), busy);
}

export function releasedCanvas<T>(sync: CanvasSync<T>, busy: boolean): { sync: CanvasSync<T>; apply: T | null } {
  return settle(sync, sync.pending, newest(sync.known, sync.held), busy);
}
