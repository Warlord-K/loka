"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const MIN_HEIGHT = 240;
const MAX_HEIGHT = 12000;

export const PAGE_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

export function frameHeight(raw: unknown): number | null {
  const value = (raw as { lokaPageHeight?: unknown } | null)?.lokaPageHeight;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(Math.max(Math.ceil(value), MIN_HEIGHT), MAX_HEIGHT);
}

export function PageFrame({ src, title, fill = false, className }: { src: string; title: string; fill?: boolean; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    setHeight(null);
    if (fill) return;
    const onMessage = (event: MessageEvent) => {
      if (!ref.current || event.source !== ref.current.contentWindow) return;
      const next = frameHeight(event.data);
      if (next !== null) setHeight((prev) => (prev !== null && Math.abs(prev - next) < 2 ? prev : next));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [src, fill]);
  return (
    <iframe
      ref={ref}
      key={src}
      src={src}
      title={title}
      sandbox={PAGE_SANDBOX}
      referrerPolicy="no-referrer"
      style={!fill && height !== null ? { height } : undefined}
      className={cn("block w-full border-0 bg-transparent", fill ? "h-full" : height === null && "h-[70vh]", className)}
    />
  );
}
