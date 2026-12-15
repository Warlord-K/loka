"use client";

import { forwardRef } from "react";
import { Tray } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { COUNT, EASE, LIFT } from "./styles";

type ColumnProps = {
  label: string;
  count: number;
  icon?: React.ReactNode;
  over?: boolean;
  empty?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "className">;

export const BoardColumn = forwardRef<HTMLDivElement, ColumnProps>(function BoardColumn(
  { label, count, icon, over = false, empty, className, children, ...rest },
  ref,
) {
  return (
    <section
      ref={ref}
      aria-label={`${label}, ${count}`}
      {...rest}
      className={cn(
        "flex max-h-full min-h-0 snap-start flex-col self-stretch rounded-lg",
        LIFT,
        "w-68 shrink-0",
        EASE,
        over ? "border-w-teal bg-w-aqua/40 shadow-[0_3px_0_rgb(var(--w-teal))]" : "bg-w-sand/25",
        className,
      )}
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-w-line px-3">
        {icon}
        <h3 className="min-w-0 flex-1 truncate text-w-sm font-semibold text-w-strong">{label}</h3>
        <span className={COUNT}>{count}</span>
      </header>
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {count === 0 && empty !== null && (
          <li className="flex flex-col items-center gap-1.5 rounded-md border border-dashed border-w-line px-3 py-5 text-center text-w-xs leading-relaxed text-w-muted motion-safe:animate-w-fade">
            <Tray size={18} weight="duotone" aria-hidden className="text-w-faint" />
            {empty ?? "Nothing here yet"}
          </li>
        )}
        {children}
      </ul>
    </section>
  );
});

export function BoardHint({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p className={cn("hidden flex-wrap items-center gap-x-3 gap-y-1 border-t border-w-line px-4 py-2 text-w-2xs text-w-muted sm:flex sm:px-5", className)}>
      {children}
    </p>
  );
}
