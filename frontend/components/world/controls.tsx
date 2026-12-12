"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { CaretDown, CaretUpDown, Check, Trash } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { CHUNKY, MENU, SEGMENT, SEGMENT_ITEM, SEGMENT_OFF } from "./styles";
import { EASE_SMOOTH, SEGMENT_SPRING } from "./motion";
import Glide from "./glide";
import { SearchPicker, type SearchPickerGroup } from "./search-picker";

export { MENU } from "./styles";

const TRIGGER =
  "group inline-flex min-w-0 items-center justify-between gap-2 rounded-lg border-2 border-w-ink bg-w-field px-3 text-left text-w-sm text-w-text outline-hidden transition-[background-color,box-shadow] duration-150 hover:bg-w-paper focus-visible:ring-2 focus-visible:ring-w-teal data-[state=open]:bg-w-paper data-[state=open]:ring-2 data-[state=open]:ring-w-teal/60 data-placeholder:text-w-faint disabled:pointer-events-none disabled:opacity-50";
const CARET = "shrink-0 text-w-muted transition-transform duration-200 ease-w-out group-data-[state=open]:rotate-180 motion-reduce:transition-none";
const CONTENT = `${MENU} max-h-[min(22rem,var(--radix-select-content-available-height))] min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin)`;
export const MENU_ITEM =
  "relative flex cursor-pointer select-none items-center gap-2.5 rounded-lg py-2 pl-8 pr-3 text-w-sm font-medium text-w-text2 outline-hidden transition-colors duration-100 data-disabled:pointer-events-none data-highlighted:bg-w-sand data-[selected=true]:bg-w-sand data-highlighted:text-w-strong data-[selected=true]:text-w-strong data-[state=checked]:font-semibold data-[state=checked]:text-w-strong data-disabled:opacity-40";
const ITEM = `${MENU_ITEM} data-highlighted:bg-transparent data-[selected=true]:bg-transparent`;
const PILL = "rounded-lg bg-w-sand";

export interface Option {
  value: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
}

export function WSelect({
  value,
  onChange,
  options,
  placeholder,
  className,
  size = "md",
  ariaLabel,
  disabled,
  icon,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  className?: string;
  size?: "sm" | "md";
  ariaLabel?: string;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  const sentinel = "__none__";
  return (
    <SelectPrimitive.Root disabled={disabled} value={value === "" ? (options.some((o) => o.value === "") ? sentinel : "") : value} onValueChange={(v) => onChange(v === sentinel ? "" : v)}>
      <SelectPrimitive.Trigger disabled={disabled} aria-label={ariaLabel} className={cn(TRIGGER, size === "sm" ? "h-8 rounded-md px-2 text-w-xs" : "h-10", className)}>
        <span className={cn("flex min-w-0 items-center", size === "sm" ? "gap-1.5" : "gap-2")}>
          {icon && <span aria-hidden className="grid shrink-0 place-items-center text-w-muted">{icon}</span>}
          <span className="flex min-w-0 items-center truncate">
            <SelectPrimitive.Value placeholder={placeholder} />
          </span>
        </span>
        <SelectPrimitive.Icon asChild>
          <CaretDown size={size === "sm" ? 13 : 14} weight="bold" className={CARET} />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content position="popper" sideOffset={6} className={CONTENT}>
          <SelectPrimitive.Viewport className="relative">
            <Glide target="[data-highlighted]" className={PILL} />
            {options.map((o) => (
              <SelectPrimitive.Item key={o.value || sentinel} value={o.value || sentinel} className={ITEM}>
                <SelectPrimitive.ItemIndicator className="absolute left-2.5 inline-flex">
                  <Check size={14} weight="bold" className="text-w-link" />
                </SelectPrimitive.ItemIndicator>
                <SelectPrimitive.ItemText>
                  {o.icon ? (
                    <span className="inline-flex items-center gap-2">
                      <span aria-hidden className="grid shrink-0 place-items-center">{o.icon}</span>
                      {o.label}
                    </span>
                  ) : (
                    o.label
                  )}
                </SelectPrimitive.ItemText>
                {o.hint && <span className="ml-auto pl-3 text-w-xs text-w-muted">{o.hint}</span>}
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function WCombobox({
  value,
  onChange,
  options,
  placeholder,
  className,
  allowCustom = true,
  ariaLabel,
  placeholderIsValue = false,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  className?: string;
  allowCustom?: boolean;
  ariaLabel?: string;
  placeholderIsValue?: boolean;
}) {
  const current = options.find((o) => o.value === value);
  const groups: SearchPickerGroup[] = [{
    value: "options",
    items: options.map((option) => ({
      value: option.value,
      title: option.label,
      hint: option.hint,
      search: option.value,
      icon: option.icon ? <span aria-hidden className="grid shrink-0 place-items-center">{option.icon}</span> : undefined,
    })),
  }];
  return (
    <SearchPicker
      trigger={(
        <button type="button" aria-label={ariaLabel} className={cn(TRIGGER, "h-10 w-full", className)}>
          <span className={cn("truncate", !value && !placeholderIsValue && "text-w-faint")}>{current?.label ?? (value || placeholder)}</span>
          <CaretUpDown size={14} weight="bold" className="shrink-0 text-w-muted" />
        </button>
      )}
      groups={groups}
      currentValue={value}
      onSelect={onChange}
      ariaLabel={ariaLabel ?? "Choose an option"}
      searchLabel={allowCustom ? "Search or type any name" : "Search"}
      emptyMessage={allowCustom ? "Type a name to use it." : "Nothing is available."}
      noMatchesMessage={allowCustom ? "Type a name to use it." : "Nothing matches."}
      align="start"
      width="trigger"
      filterMode="fuzzy"
      allowCustom={allowCustom}
    />
  );
}

export function ConfirmDelete({ label, onConfirm, className, size = 13 }: { label: string; onConfirm: () => void; className?: string; size?: number }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(id);
  }, [armed]);
  return (
    <button
      type="button"
      aria-label={armed ? `Click again to confirm: ${label}` : label}
      title={armed ? "Click again to confirm" : label}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
      onBlur={() => setArmed(false)}
      className={cn(
        CHUNKY,
        "flex items-center gap-1 p-1 text-w-xs font-semibold",
        armed ? "bg-w-alert px-2 text-w-onalert" : "bg-w-card hover:bg-w-sand",
        className,
      )}
    >
      <Trash size={size} weight="bold" />
      {armed && "Delete?"}
    </button>
  );
}

export type SegmentOption<T extends string | number> = {
  value: T;
  label: ReactNode | ((on: boolean) => ReactNode);
  title?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
};

export function Segmented<T extends string | number>({
  value,
  onChange,
  options,
  ariaLabel,
  kind = "radio",
  disabled,
  className,
  itemClassName,
  knobClassName,
  offClassName = SEGMENT_OFF,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentOption<T>[];
  ariaLabel: string;
  kind?: "radio" | "tab" | "toggle";
  disabled?: boolean;
  className?: string;
  itemClassName?: string;
  knobClassName?: string;
  offClassName?: string;
}) {
  const id = useId();
  return (
    <div role={kind === "tab" ? "tablist" : kind === "radio" ? "radiogroup" : "group"} aria-label={ariaLabel} className={cn(SEGMENT, className)}>
      <LayoutGroup id={id}>
        {options.map((option) => {
          const on = option.value === value;
          const state = kind === "tab" ? { "aria-selected": on } : kind === "radio" ? { "aria-checked": on } : { "aria-pressed": on };
          return (
            <button
              key={String(option.value)}
              type="button"
              role={kind === "toggle" ? undefined : kind}
              {...state}
              title={option.title}
              aria-label={option.ariaLabel}
              disabled={disabled || option.disabled}
              onClick={() => !on && onChange(option.value)}
              className={cn(SEGMENT_ITEM, "relative isolate disabled:opacity-50", on ? "text-w-oninvert" : offClassName, itemClassName, option.className)}
            >
              {on && <motion.span layoutId="knob" transition={SEGMENT_SPRING} aria-hidden className={cn("absolute inset-0 -z-10 rounded-md bg-w-invert", knobClassName)} />}
              {typeof option.label === "function" ? option.label(on) : option.label}
            </button>
          );
        })}
      </LayoutGroup>
    </div>
  );
}

export function CollapsibleContent({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{
            height: "auto",
            opacity: 1,
            transition: { height: { duration: 0.22, ease: EASE_SMOOTH }, opacity: { duration: 0.16, delay: 0.04, ease: EASE_SMOOTH } },
          }}
          exit={{
            height: 0,
            opacity: 0,
            transition: { height: { duration: 0.18, ease: EASE_SMOOTH }, opacity: { duration: 0.12, ease: EASE_SMOOTH } },
          }}
          className={cn("overflow-hidden motion-reduce:transition-none", className)}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
