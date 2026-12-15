"use client";

import type { KeyboardEvent, ReactNode } from "react";
import { motion } from "motion/react";
import { Check } from "@phosphor-icons/react";
import { isDeclineChoice } from "@/lib/needs-you";
import { cn } from "@/lib/utils";
import { Keycap } from "./keycap";
import { PRESS_SPRING } from "./motion";
import { FOCUS } from "./styles";

export function ChoiceRow({
  n,
  label,
  hint,
  recommended = false,
  selected = false,
  icon,
  disabled = false,
  onPick,
}: {
  n?: number;
  label: ReactNode;
  hint?: string;
  recommended?: boolean;
  selected?: boolean;
  icon?: ReactNode;
  disabled?: boolean;
  onPick: () => void;
}) {
  const decline = typeof label === "string" && isDeclineChoice(label);
  return (
    <motion.button
      type="button"
      disabled={disabled}
      whileTap={disabled ? undefined : { scale: 0.985 }}
      transition={PRESS_SPRING}
      onClick={onPick}
      aria-pressed={selected || undefined}
      className={cn(
        "group flex w-full min-w-0 items-start gap-2.5 rounded-lg border border-transparent px-2 py-1 text-left transition-colors duration-150 ease-w-out hover:border-w-line hover:bg-w-sand/60 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none",
        selected && "border-w-teal/40 bg-w-teal/10 hover:border-w-teal/50 hover:bg-w-teal/15",
        FOCUS,
      )}
    >
      {selected ? (
        <span aria-hidden className="mt-px grid size-5 shrink-0 place-items-center rounded-md bg-w-teal text-w-ink">
          <Check size={11} weight="bold" />
        </span>
      ) : icon ? (
        <span aria-hidden className="mt-px grid size-5 shrink-0 place-items-center text-w-muted">{icon}</span>
      ) : n !== undefined && n <= 9 ? (
        <Keycap size="sm" className="mt-px">{n}</Keycap>
      ) : (
        <span aria-hidden className="mt-px size-5 shrink-0" />
      )}
      <span className="min-w-0 flex-1 text-w-sm leading-snug">
        <span className={cn("font-medium wrap-break-word", decline ? "text-w-text2" : "text-w-strong")}>{label}</span>
        {recommended && <span className="ml-2 whitespace-nowrap text-w-2xs font-semibold text-w-link">Recommended</span>}
        {hint && <span className="mt-0.5 block text-w-xs leading-snug text-w-muted wrap-break-word">{hint}</span>}
      </span>
    </motion.button>
  );
}

export function ChoiceList({
  choices,
  recommended,
  disabled = false,
  className,
  onPick,
  children,
}: {
  choices: readonly string[];
  recommended?: string | null;
  disabled?: boolean;
  className?: string;
  onPick: (choice: string) => void;
  children?: ReactNode;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("input, textarea, [contenteditable=true]")) return;
    const n = Number(event.key);
    if (!Number.isInteger(n) || n < 1 || n > Math.min(9, choices.length)) return;
    event.preventDefault();
    onPick(choices[n - 1]);
  };
  return (
    <div role="group" aria-label="Choices" onKeyDown={onKeyDown} className={cn("-mx-1 flex min-w-0 flex-col", className)}>
      {choices.map((choice, i) => (
        <ChoiceRow key={choice} n={i + 1} label={choice} recommended={!!recommended && choice === recommended} disabled={disabled} onPick={() => onPick(choice)} />
      ))}
      {children}
    </div>
  );
}
