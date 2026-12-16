"use client";

import { useAppVisible } from "@/lib/app-visibility";
import { cn } from "@/lib/utils";

export function Shimmer({ children, className, active = true, style }: { children: React.ReactNode; className?: string; active?: boolean; style?: React.CSSProperties }) {
  const visible = useAppVisible();
  if (!active) return <span className={className}>{children}</span>;
  const positioned = Boolean(className && /\b(?:absolute|fixed|sticky|static)\b/.test(className));
  const truncated = Boolean(className && /\btruncate\b/.test(className));
  const clamped = className?.match(/\bline-clamp-\S+\b/)?.[0];
  return (
    <span className={cn(!positioned && "relative", "inline-block max-w-full overflow-hidden align-bottom text-w-text2", className)}>
      <span className={cn("block", truncated && "truncate", clamped)}>{children}</span>
      {visible ? (
        <span
          aria-hidden="true"
          style={style}
          className="pointer-events-none absolute inset-0 select-none overflow-hidden [mask-image:linear-gradient(100deg,transparent_22%,black_50%,transparent_78%)] motion-safe:animate-w-shimmer motion-reduce:hidden"
        >
          <span style={style} className={cn("block text-w-shimmer motion-safe:animate-w-shimmer-counter", truncated && "truncate", clamped)}>
            {children}
          </span>
        </span>
      ) : null}
    </span>
  );
}
