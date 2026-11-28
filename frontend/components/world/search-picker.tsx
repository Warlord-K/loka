"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Command, defaultFilter } from "cmdk";
import { Check, MagnifyingGlass } from "@phosphor-icons/react";
import { takeEscape } from "@/lib/escape";
import { matchesQuery } from "@/lib/world";
import { cn } from "@/lib/utils";
import Glide from "./glide";
import { ListEmpty } from "./settings-shell";
import { MENU } from "./styles";

export interface SearchPickerItem {
  value: string;
  title: string;
  detail?: string;
  hint?: string;
  search?: string;
  icon?: ReactNode;
  unread?: number;
}

export interface SearchPickerGroup {
  label?: string;
  value?: string;
  items: SearchPickerItem[];
}

const GROUP = "**:[[cmdk-group-heading]]:px-2.5 **:[[cmdk-group-heading]]:pb-1 **:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:text-w-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-w-muted";
const ROW = "relative z-1 flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-2 text-w-sm font-medium text-w-text2 outline-hidden transition-colors duration-100 data-[selected=true]:text-w-strong data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-40";

export function SearchPicker({
  trigger,
  groups,
  currentValue,
  onSelect,
  ariaLabel,
  searchLabel = "Search",
  emptyMessage = "Nothing is available.",
  noMatchesMessage = "Nothing matches your search.",
  align = "end",
  width = "menu",
  filterMode = "deterministic",
  allowCustom = false,
}: {
  trigger: ReactNode;
  groups: SearchPickerGroup[];
  currentValue?: string | null;
  onSelect: (value: string) => void;
  ariaLabel: string;
  searchLabel?: string;
  emptyMessage?: string;
  noMatchesMessage?: string;
  align?: "start" | "center" | "end";
  width?: "menu" | "trigger";
  filterMode?: "deterministic" | "fuzzy";
  allowCustom?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const clearTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(clearTimer.current), []);
  const hasItems = groups.some((group) => group.items.length > 0);
  const typed = query.trim();
  const exact = groups.some((group) => group.items.some((item) => item.value === typed));
  const customValue = allowCustom && typed && !exact ? typed : null;
  const resetAfterClose = () => {
    window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(() => setQuery(""), 140);
  };
  const close = () => {
    setOpen(false);
    resetAfterClose();
  };
  const pick = (value: string) => {
    close();
    onSelect(value);
  };

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          window.clearTimeout(clearTimer.current);
          setQuery("");
        } else {
          resetAfterClose();
        }
      }}
    >
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align={align}
          aria-label={ariaLabel}
          sideOffset={6}
          collisionPadding={8}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.stopPropagation();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            inputRef.current?.focus();
          }}
          onEscapeKeyDown={(event) => {
            takeEscape(event);
            close();
          }}
          className={cn(
            MENU,
            "origin-(--radix-popover-content-transform-origin) p-0!",
            width === "trigger"
              ? "w-[min(max(var(--radix-popover-trigger-width),14rem),calc(100vw-1rem),var(--radix-popover-content-available-width))]"
              : "w-[min(22rem,calc(100vw-1rem),var(--radix-popover-content-available-width))]",
          )}
        >
          <Command
            label={ariaLabel}
            loop
            filter={filterMode === "fuzzy" ? defaultFilter : (_value, search, keywords) => matchesQuery(search, ...(keywords ?? [])) ? 1 : 0}
          >
            <div className="flex items-center gap-2 border-b-2 border-dashed border-w-line2 px-3">
              <MagnifyingGlass size={14} weight="bold" aria-hidden className="shrink-0 text-w-muted" />
              <Command.Input
                ref={inputRef}
                value={query}
                onValueChange={setQuery}
                aria-label={searchLabel}
                placeholder={searchLabel}
                className="h-10 min-w-0 flex-1 bg-transparent text-w-sm outline-hidden placeholder:text-w-faint"
              />
            </div>
            <Command.List className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-3rem))] overscroll-contain overflow-y-auto p-1.5 **:[[cmdk-list-sizer]]:relative">
              <Glide target={'[cmdk-item][data-selected="true"]'} className="rounded-lg bg-w-sand" />
              {!customValue && (
                <Command.Empty>
                  <ListEmpty search={hasItems}>{hasItems ? noMatchesMessage : emptyMessage}</ListEmpty>
                </Command.Empty>
              )}
              {groups.map((group, groupIndex) => group.items.length > 0 && (
                <Command.Group key={group.value ?? group.label ?? groupIndex} value={group.value ?? group.label} heading={group.label} className={GROUP}>
                  {group.items.map((item) => {
                    const current = item.value === currentValue;
                    return (
                      <Command.Item
                        key={item.value}
                        value={item.value}
                        keywords={[item.title, item.detail ?? "", item.hint ?? "", item.search ?? ""]}
                        onSelect={() => pick(item.value)}
                        className={ROW}
                      >
                        {item.icon}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-w-text">{item.title}</span>
                          {item.detail && <span className="block truncate text-w-xs font-normal text-w-muted">{item.detail}</span>}
                        </span>
                        {item.hint && <span className="shrink-0 pl-3 text-w-xs font-normal text-w-muted">{item.hint}</span>}
                        {!current && !!item.unread && item.unread > 0 && <span className="shrink-0 tabular-nums text-w-xs font-normal text-w-muted" aria-label={`${item.unread} unread`}>{item.unread}</span>}
                        {current && <Check size={14} weight="bold" aria-hidden className="shrink-0 text-w-link" />}
                        {current && <span className="sr-only">Current</span>}
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              ))}
              {customValue && (
                <Command.Item forceMount value={`__custom__:${customValue}`} onSelect={() => pick(customValue)} className={ROW}>
                  <span className="min-w-0 flex-1 truncate">Use <span className="font-mono text-w-text">{customValue}</span></span>
                  {customValue === currentValue && <Check size={14} weight="bold" aria-hidden className="shrink-0 text-w-link" />}
                  {customValue === currentValue && <span className="sr-only">Current</span>}
                </Command.Item>
              )}
            </Command.List>
          </Command>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
