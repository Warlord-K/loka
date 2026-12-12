"use client";

import { cn } from "@/lib/utils";

export function SkeletonBar({ className }: { className?: string }) {
  return (
    <span aria-hidden className={cn("relative block overflow-hidden rounded-md bg-w-sand", className)}>
      <span className="pointer-events-none absolute inset-0 bg-[linear-gradient(100deg,transparent_20%,rgb(var(--w-line)/0.75)_50%,transparent_80%)] motion-safe:animate-w-shimmer motion-reduce:hidden" />
    </span>
  );
}

export function ListSkeleton({ rows = 5, compact = false, label = "Loading", className }: { rows?: number; compact?: boolean; label?: string; className?: string }) {
  const widths = ["w-4/5", "w-3/5", "w-11/12", "w-2/3", "w-3/4", "w-1/2"];
  return (
    <div role="status" className={cn("space-y-2.5 px-2.5 py-2 motion-safe:animate-w-fade motion-safe:[animation-delay:140ms]", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={cn("flex items-center gap-2.5", compact ? "py-0.5" : "py-1")}>
          <SkeletonBar className={cn("shrink-0 rounded-md", compact ? "h-4 w-4" : "h-5 w-5")} />
          <div className="min-w-0 flex-1 space-y-1.5">
            <SkeletonBar className={cn("h-3", widths[i % widths.length])} />
            {!compact && <SkeletonBar className="h-2.5 w-1/3" />}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChatSkeleton({ rows = 4, label = "Loading conversation", className }: { rows?: number; label?: string; className?: string }) {
  const lines = [
    ["w-11/12", "w-3/5"],
    ["w-4/5", "w-2/3"],
    ["w-10/12", "w-1/2"],
    ["w-3/4", "w-2/5"],
  ];
  return (
    <div role="status" className={cn("space-y-5 px-4 py-4 motion-safe:animate-w-fade motion-safe:[animation-delay:140ms]", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex gap-3.5">
          <SkeletonBar className="h-9 w-9 shrink-0 rounded-md" />
          <div className="min-w-0 flex-1 space-y-2 pt-0.5">
            <div className="flex items-center gap-2">
              <SkeletonBar className="h-3.5 w-24" />
              <SkeletonBar className="h-2.5 w-12" />
            </div>
            <SkeletonBar className={cn("h-3", lines[i % lines.length][0])} />
            <SkeletonBar className={cn("h-3", lines[i % lines.length][1])} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function PageSkeleton({ label = "Opening page", className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn("mx-auto w-full max-w-3xl space-y-5 px-6 py-8 motion-safe:animate-w-fade motion-safe:[animation-delay:140ms]", className)}>
      <span className="sr-only">{label}</span>
      <div className="space-y-2.5">
        <SkeletonBar className="h-7 w-2/5" />
        <div className="flex items-center gap-2">
          <SkeletonBar className="h-3 w-24" />
          <SkeletonBar className="h-3 w-16" />
        </div>
      </div>
      <div className="space-y-2.5 pt-2">
        <SkeletonBar className="h-3.5 w-full" />
        <SkeletonBar className="h-3.5 w-11/12" />
        <SkeletonBar className="h-3.5 w-4/5" />
      </div>
      <div className="space-y-2.5 pt-2">
        <SkeletonBar className="h-5 w-1/3" />
        <SkeletonBar className="h-3.5 w-full" />
        <SkeletonBar className="h-3.5 w-5/6" />
        <SkeletonBar className="h-3.5 w-2/3" />
      </div>
    </div>
  );
}

export function WorkspaceSkeleton({ label = "Opening workspace", className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn("grid h-full w-full place-items-center p-8 motion-safe:animate-w-fade motion-safe:[animation-delay:140ms]", className)}>
      <span className="sr-only">{label}</span>
      <div className="grid w-full max-w-2xl grid-cols-3 gap-5">
        <div className="space-y-2.5 rounded-xl border-2 border-w-line bg-w-card p-4">
          <SkeletonBar className="h-4 w-3/4" />
          <SkeletonBar className="h-3 w-full" />
          <SkeletonBar className="h-3 w-2/3" />
        </div>
        <div className="space-y-2.5 rounded-xl border-2 border-w-line bg-w-card p-4">
          <SkeletonBar className="h-4 w-2/3" />
          <SkeletonBar className="h-14 w-full" />
        </div>
        <div className="space-y-2.5 rounded-xl border-2 border-w-line bg-w-card p-4">
          <SkeletonBar className="h-4 w-1/2" />
          <SkeletonBar className="h-3 w-full" />
          <SkeletonBar className="h-3 w-5/6" />
        </div>
      </div>
    </div>
  );
}
