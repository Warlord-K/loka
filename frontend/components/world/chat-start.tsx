"use client";

import { HandWaving, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { EmptyState } from "./settings-shell";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM } from "./styles";

export function ChatStart({
  icon,
  title,
  description,
  greeting = "Hi",
  label = "Say hi",
  starters = [],
  disabled = false,
  onSend,
  className,
}: {
  icon: Icon;
  title: string;
  description?: React.ReactNode;
  greeting?: string;
  label?: string;
  starters?: string[];
  disabled?: boolean;
  onSend?: (text: string) => void;
  className?: string;
}) {
  return (
    <EmptyState
      size="lg"
      icon={icon}
      title={title}
      description={description}
      className={cn("my-auto", className)}
      action={
        onSend ? (
          <div className="flex max-w-md flex-wrap items-center justify-center gap-2">
            <button type="button" disabled={disabled} onClick={() => onSend(greeting)} className={BTN_PRIMARY_SM}>
              <HandWaving size={14} weight="bold" />
              {label}
            </button>
            {starters.map((text) => (
              <button key={text} type="button" disabled={disabled} onClick={() => onSend(text)} className={BTN_SECONDARY_SM}>
                {text}
              </button>
            ))}
          </div>
        ) : undefined
      }
    />
  );
}
