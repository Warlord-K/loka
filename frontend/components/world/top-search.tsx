"use client";

import { MagnifyingGlass } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { BAR_CHIP } from "./styles";
import { Keys, isMac } from "./keycap";

export function TopSearch({ onSearch }: { onSearch: () => void }) {
  const mac = isMac();
  return (
    <button
      type="button"
      onClick={onSearch}
      aria-label="Search everything"
      aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
      title={mac ? "Search everything (Cmd K)" : "Search everything (Ctrl K)"}
      className={cn(BAR_CHIP, "@container/search flex h-9 w-full min-w-9 items-center gap-2 px-2.5 text-left hover:border-w-teal focus-visible:border-w-teal focus-visible:ring-2 focus-visible:ring-w-teal/35 [:root:has([data-over-search])_&]:pointer-events-none [:root:has([data-over-search])_&]:opacity-0 [:root:has([data-over-search])_&]:delay-90 motion-reduce:delay-0!")}
    >
      <MagnifyingGlass size={16} weight="bold" className="mx-auto shrink-0 text-w-link @[7rem]/search:mx-0" />
      <span className="hidden min-w-0 flex-1 truncate text-w-sm text-w-muted @[7rem]/search:block">
        <span className="@[13rem]/search:hidden">Search</span>
        <span className="hidden @[13rem]/search:inline">Search everything</span>
      </span>
      <span className="hidden shrink-0 @[11rem]/search:flex pointer-coarse:hidden!">
        <Keys keys={mac ? ["⌘", "K"] : ["Ctrl", "K"]} size="sm" />
      </span>
    </button>
  );
}
