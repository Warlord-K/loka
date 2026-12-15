"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export function siteIconUrl(host: string): string {
  return `/api/world/embeds/site-icon?host=${encodeURIComponent(host)}`;
}

function Icon({ host, size, fallback, className }: { host: string; size: number; fallback: ReactNode; className?: string }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  if (state === "failed") return <>{fallback}</>;
  return (
    <img
      src={siteIconUrl(host)}
      alt=""
      aria-hidden
      draggable={false}
      loading="lazy"
      decoding="async"
      onLoad={() => setState("ok")}
      onError={() => setState("failed")}
      ref={(el) => {
        if (el?.complete && el.naturalWidth > 0 && state === "loading") setState("ok");
      }}
      style={{ width: size, height: size }}
      className={cn("shrink-0 rounded-[0.2rem] object-contain transition-opacity duration-150", state === "ok" ? "opacity-100" : "opacity-0", className)}
    />
  );
}

export function SiteIcon({ host, size = 16, fallback, className }: { host: string | null | undefined; size?: number; fallback: ReactNode; className?: string }) {
  if (!host) return <>{fallback}</>;
  return <Icon key={host} host={host} size={size} fallback={fallback} className={className} />;
}
