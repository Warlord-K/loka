import { CheckCircle, Lightning, Scroll, WarningCircle } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

export function QuestCardFrame({
  title,
  label,
  started = false,
  failed = false,
  verdict,
  children,
}: {
  title?: ReactNode;
  label: string;
  started?: boolean;
  failed?: boolean;
  verdict?: string | null;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "max-w-[min(92%,46rem)] rounded-lg border-2 border-w-ink p-3 shadow-[0_3px_0_rgb(var(--w-ink))]",
        failed ? "bg-w-rose" : started ? "bg-w-card" : "bg-w-mint",
      )}
    >
      <p className="flex items-center gap-2 text-w-xs font-medium text-w-muted">
        {started ? <Lightning size={13} weight="fill" className="text-w-warn" /> : <Scroll size={13} weight="bold" />}
        Quest {label}
        {verdict && (
          <span className="ml-auto inline-flex items-center gap-1 normal-case tracking-normal">
            {verdict === "approve" ? <CheckCircle size={13} weight="fill" className="text-w-ok" /> : <WarningCircle size={13} weight="fill" className="text-w-alert" />}
            Reviewer: {verdict}
          </span>
        )}
      </p>
      <p className="mt-1 font-semibold">{title}</p>
      {children}
    </div>
  );
}
