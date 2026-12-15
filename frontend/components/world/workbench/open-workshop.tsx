"use client";

import { useEffect, useRef, useState } from "react";
import { FolderOpen } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { BTN_SECONDARY_SM, ICON_BTN } from "../styles";
import { requestWorkshop, workbenchSupport, type OpenWorkshopDetail } from "./bridge";

export function OpenWorkshop({
  detail,
  label,
  className,
  labelClassName,
}: {
  detail: OpenWorkshopDetail;
  label?: string;
  className?: string;
  labelClassName?: string;
}) {
  const [note, setNote] = useState<"update" | null>(null);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!note) return;
    const away = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setNote(null);
    };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [note]);

  const open = async (event: React.MouseEvent) => {
    event.stopPropagation();
    const support = await workbenchSupport();
    if (support === "ready") requestWorkshop(detail);
    else setNote((current) => (current ? null : support));
  };

  return (
    <span ref={box} className="relative inline-flex">
      <button
        type="button"
        onClick={(event) => void open(event)}
        title="Open folder"
        aria-label="Open folder"
        className={cn(
          label ? BTN_SECONDARY_SM : ICON_BTN,
          className,
        )}
      >
        <FolderOpen size={15} weight="duotone" className="shrink-0 text-w-warn" />
        {label && <span className={labelClassName}>{label}</span>}
      </button>
      {note && (
        <span className="absolute right-0 top-full z-50 mt-1.5 w-56 rounded-lg border-2 border-w-ink bg-w-paper p-2.5 text-left text-w-xs text-w-text shadow-[0_3px_0_rgb(var(--w-ink))]">
          Update the Loka app to open this folder.
        </span>
      )}
    </span>
  );
}
