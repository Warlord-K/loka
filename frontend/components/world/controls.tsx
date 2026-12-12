"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion, useAnimate, useReducedMotion, type Transition } from "motion/react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { CaretRight, CaretUpDown, Check, Trash } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { CHUNKY, MENU, SEGMENT, SEGMENT_ITEM, SEGMENT_OFF } from "./styles";
import { COLLAPSIBLE_CLOSE, COLLAPSIBLE_OPEN, EASE_COLLAPSIBLE, SEGMENT_SPRING } from "./motion";
import Glide from "./glide";
import { SearchPicker, type SearchPickerGroup } from "./search-picker";

export { MENU } from "./styles";

const TRIGGER =
  "group inline-flex min-w-0 items-center justify-between gap-2 rounded-md border-2 border-w-ink bg-w-field px-3 text-left text-w-sm text-w-text shadow-[0_2px_0_rgb(var(--w-ink))] outline-hidden transition-[transform,translate,opacity] duration-150 hover:bg-w-paper active:translate-y-0.5 active:shadow-none focus-visible:ring-2 focus-visible:ring-w-teal data-[state=open]:translate-y-0.5 data-[state=open]:bg-w-paper data-[state=open]:shadow-none data-[state=open]:ring-2 data-[state=open]:ring-w-teal/60 data-placeholder:text-w-faint disabled:pointer-events-none disabled:opacity-50 motion-reduce:translate-none";
const CARET = "mb-[0.125rem] shrink-0 text-w-text2 drop-shadow-[0_1px_0_rgb(var(--w-ink)/0.28)] transition-transform duration-150 ease-w-out group-hover:text-w-strong group-data-[state=open]:rotate-180 motion-reduce:transition-none";

function LokaChevron({ size = 12, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden className={className}>
      <path d="M2.25 4.25L6 8L9.75 4.25" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
const CONTENT = `${MENU} max-h-[min(22rem,var(--radix-select-content-available-height))] min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin)`;
export const MENU_ITEM =
  "relative flex cursor-pointer select-none items-center gap-2.5 rounded-md py-2 pl-8 pr-3 text-w-sm font-medium text-w-text2 outline-hidden data-disabled:pointer-events-none data-highlighted:bg-w-sand data-[selected=true]:bg-w-sand data-highlighted:text-w-strong data-[selected=true]:text-w-strong data-[state=checked]:font-semibold data-[state=checked]:text-w-strong data-disabled:opacity-40";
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
          <span className="flex min-w-0 items-center truncate leading-none">
            <SelectPrimitive.Value placeholder={placeholder} />
          </span>
        </span>
        <SelectPrimitive.Icon asChild>
          <LokaChevron size={size === "sm" ? 12 : 13} className={CARET} />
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
                    <span className="inline-flex items-center gap-1.5 leading-none">
                      <span aria-hidden className="grid shrink-0 place-items-center">{o.icon}</span>
                      <span>{o.label}</span>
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

const COLLAPSIBLE_MASK =
  "linear-gradient(to bottom, black max(100% - 1rem, 200% - var(--loka-collapsible-content, 100%)), transparent)";

function CollapsiblePanel({
  className,
  contentClassName,
  transition = COLLAPSIBLE_OPEN,
  exitTransition = COLLAPSIBLE_CLOSE,
  children,
}: {
  className?: string;
  contentClassName?: string;
  transition?: Transition;
  exitTransition?: Transition;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const panelRef = useRef<HTMLDivElement>(null);

  const beginMask = () => {
    const el = panelRef.current;
    if (!el || reduced) return;
    el.style.setProperty("--loka-collapsible-content", `${el.scrollHeight}px`);
    el.style.overflow = "hidden";
    el.style.maskImage = COLLAPSIBLE_MASK;
    el.style.setProperty("-webkit-mask-image", COLLAPSIBLE_MASK);
  };

  const clearMask = () => {
    const el = panelRef.current;
    if (!el) return;
    el.style.maskImage = "";
    el.style.removeProperty("-webkit-mask-image");
  };

  return (
    <motion.div
      ref={panelRef}
      data-slot="collapsible-content"
      initial={{
        height: reduced ? "auto" : 0,
        opacity: 0,
        filter: "blur(2px)",
        overflow: "hidden",
      }}
      animate={{
        height: "auto",
        opacity: 1,
        filter: "blur(0px)",
        transition,
        transitionEnd: { overflow: "visible", filter: "none" },
      }}
      exit={{
        height: reduced ? "auto" : 0,
        opacity: 0,
        filter: "blur(2px)",
        overflow: "hidden",
        transition: exitTransition,
      }}
      onAnimationStart={beginMask}
      onAnimationComplete={clearMask}
      className={className}
    >
      <div className={cn("flow-root", contentClassName)}>{children}</div>
    </motion.div>
  );
}

export function CollapsibleContent({
  open,
  className,
  contentClassName,
  transition,
  exitTransition,
  children,
}: {
  open: boolean;
  className?: string;
  contentClassName?: string;
  transition?: Transition;
  exitTransition?: Transition;
  children: ReactNode;
}) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <CollapsiblePanel
          key="collapsible"
          className={className}
          contentClassName={contentClassName}
          transition={transition}
          exitTransition={exitTransition}
        >
          {children}
        </CollapsiblePanel>
      )}
    </AnimatePresence>
  );
}

export function CollapsibleSwap({
  activeKey,
  className,
  contentClassName,
  children,
}: {
  activeKey: string | number;
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const [scope, animate] = useAnimate<HTMLDivElement>();
  const innerRef = useRef<HTMLDivElement>(null);
  const prevKeyRef = useRef(activeKey);
  const lastHeightRef = useRef<number | null>(null);
  const mountedRef = useRef(false);
  const animatingRef = useRef(false);

  useLayoutEffect(() => {
    const outer = scope.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    if (prevKeyRef.current === activeKey) {
      lastHeightRef.current = inner.getBoundingClientRect().height;
      mountedRef.current = true;
      return;
    }
    const fromH = animatingRef.current
      ? outer.getBoundingClientRect().height
      : lastHeightRef.current ?? outer.getBoundingClientRect().height;
    prevKeyRef.current = activeKey;
    mountedRef.current = true;

    if (reduced) {
      outer.style.height = "";
      outer.style.overflow = "";
      lastHeightRef.current = inner.getBoundingClientRect().height;
      return;
    }

    const toH = inner.getBoundingClientRect().height;
    lastHeightRef.current = toH;
    if (Math.abs(toH - fromH) < 1) {
      outer.style.height = "";
      outer.style.overflow = "";
      return;
    }

    animatingRef.current = true;
    outer.style.overflow = "hidden";
    const controls = animate(
      outer,
      { height: [fromH, toH] },
      toH >= fromH ? COLLAPSIBLE_OPEN : COLLAPSIBLE_CLOSE,
    );
    let cancelled = false;
    void controls.then(() => {
      if (cancelled || !scope.current) return;
      animatingRef.current = false;
      scope.current.style.height = "";
      scope.current.style.overflow = "";
      if (innerRef.current) {
        lastHeightRef.current = innerRef.current.getBoundingClientRect().height;
      }
    });
    return () => {
      cancelled = true;
      controls.stop();
    };
  }, [activeKey, animate, reduced, scope]);

  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!animatingRef.current) {
        lastHeightRef.current = inner.getBoundingClientRect().height;
      }
    });
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={scope} className={cn("-m-1", className)}>
      <div ref={innerRef} className={cn("flow-root p-1", contentClassName)}>
        <motion.div
          key={String(activeKey)}
          initial={mountedRef.current && !reduced ? { opacity: 0, filter: "blur(2px)" } : false}
          animate={{ opacity: 1, filter: "blur(0px)" }}
          transition={{ duration: 0.2, ease: EASE_COLLAPSIBLE }}
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}

export function CollapsibleDisclosure({
  summary,
  defaultOpen = false,
  className,
  summaryClassName,
  contentClassName,
  caretSize = 11,
  showCaret = true,
  children,
}: {
  summary: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  summaryClassName?: string;
  contentClassName?: string;
  caretSize?: number;
  showCaret?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn("group flex items-center gap-1.5 text-left", summaryClassName)}
      >
        {showCaret && (
          <CaretRight
            aria-hidden
            size={caretSize}
            weight="bold"
            className={cn("shrink-0 transition-transform duration-200 ease-w-out motion-reduce:transition-none", open && "rotate-90")}
          />
        )}
        <span className="min-w-0 flex-1">{summary}</span>
      </button>
      <CollapsibleContent open={open} contentClassName={contentClassName}>
        {children}
      </CollapsibleContent>
    </div>
  );
}
