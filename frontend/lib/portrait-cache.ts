export interface ByteBudgetLruOptions<V> {
  maxBytes: number;
  maxEntries: number;
  onEvict?: (key: string, value: V) => void;
}

interface Entry<V> {
  value: V;
  bytes: number;
}

export class ByteBudgetLru<V> {
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly onEvict?: (key: string, value: V) => void;
  private readonly map = new Map<string, Entry<V>>();
  private totalBytes = 0;

  constructor(options: ByteBudgetLruOptions<V>) {
    this.maxBytes = Math.max(0, options.maxBytes);
    this.maxEntries = Math.max(1, options.maxEntries);
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, bytes: number): void {
    const safeBytes = Math.max(0, Math.floor(bytes));
    const existing = this.map.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
      if (existing.value !== value) this.onEvict?.(key, existing.value);
    }
    this.map.set(key, { value, bytes: safeBytes });
    this.totalBytes += safeBytes;
    this.trim(key);
  }

  delete(key: string): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.map.delete(key);
    this.totalBytes -= existing.bytes;
    this.onEvict?.(key, existing.value);
    return true;
  }

  clear(): void {
    if (this.onEvict) {
      for (const [key, entry] of this.map) this.onEvict(key, entry.value);
    }
    this.map.clear();
    this.totalBytes = 0;
  }

  private trim(keepKey: string): void {
    for (const [key, entry] of this.map) {
      if (this.map.size <= this.maxEntries && this.totalBytes <= this.maxBytes) break;
      if (key === keepKey && this.map.size === 1) break;
      this.map.delete(key);
      this.totalBytes -= entry.bytes;
      this.onEvict?.(key, entry.value);
    }
  }
}

export function canvasRgbaBytes(width: number, height: number): number {
  return Math.max(0, Math.floor(width)) * Math.max(0, Math.floor(height)) * 4;
}

export function dataUrlBytes(url: string | null | undefined): number {
  return url ? url.length * 2 : 0;
}
