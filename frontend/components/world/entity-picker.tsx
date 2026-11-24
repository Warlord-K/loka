"use client";

import { useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Command } from "cmdk";
import { MagnifyingGlass, Plus } from "@phosphor-icons/react";
import type { Person, WorldAgent } from "@/lib/world";
import { cn } from "@/lib/utils";
import { AgentFace, PersonAvatar } from "./channel-ui";
import { MENU, MENU_ITEM } from "./controls";
import Glide from "./glide";
import { ListEmpty } from "./settings-shell";
import { BTN_SECONDARY_SM } from "./styles";

export interface EntityPickerAgent {
  value: string;
  agent: WorldAgent;
}

export interface EntityPickerPerson {
  value: string;
  person: Person;
  label: string;
}

export function EntityPicker({
  agents,
  people,
  onSelect,
  disabled = false,
  ariaLabel,
  emptyMessage = "No one is available.",
}: {
  agents: EntityPickerAgent[];
  people: EntityPickerPerson[];
  onSelect: (value: string) => void;
  disabled?: boolean;
  ariaLabel: string;
  emptyMessage?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const hasCandidates = agents.length + people.length > 0;
  const close = () => {
    setOpen(false);
    setQuery("");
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
        if (!next) setQuery("");
      }}
    >
      <PopoverPrimitive.Trigger asChild>
        <button type="button" aria-label={ariaLabel} disabled={disabled} className={BTN_SECONDARY_SM}>
          <Plus size={12} weight="bold" aria-hidden />
          Add
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className={cn(MENU, "w-[20rem] max-w-[calc(100vw-1rem)] origin-[var(--radix-popover-content-transform-origin)] p-0")}
        >
          <Command label={ariaLabel} loop>
            <div className="flex items-center gap-2 border-b-2 border-dashed border-w-line2 px-3">
              <MagnifyingGlass size={14} weight="bold" aria-hidden className="shrink-0 text-w-muted" />
              <Command.Input
                autoFocus
                value={query}
                onValueChange={setQuery}
                aria-label="Search agents and people"
                placeholder="Search agents and people"
                className="h-10 min-w-0 flex-1 bg-transparent text-w-sm outline-none placeholder:text-w-faint"
              />
            </div>
            <Command.List className="max-h-72 overflow-y-auto p-1.5 [&_[cmdk-list-sizer]]:relative">
              <Glide target={'[cmdk-item][data-selected="true"]'} className="rounded-lg bg-w-sand" />
              <Command.Empty>
                <ListEmpty search={hasCandidates}>{hasCandidates ? "No agents or people match." : emptyMessage}</ListEmpty>
              </Command.Empty>
              {agents.length > 0 && (
                <Command.Group heading="Agents" className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-w-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-w-muted">
                  {agents.map(({ value, agent }) => (
                    <Command.Item
                      key={value}
                      value={`${value} ${agent.name} ${agent.slug}`}
                      onSelect={() => pick(value)}
                      className={cn(MENU_ITEM, "z-[1] px-2.5 py-2 data-[selected=true]:bg-transparent")}
                    >
                      <AgentFace agent={agent} size={28} />
                      <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                      {agent.slug && <span className="max-w-28 shrink-0 truncate text-w-xs font-normal text-w-muted">@{agent.slug}</span>}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {people.length > 0 && (
                <Command.Group heading="People" className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-w-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-w-muted">
                  {people.map(({ value, person, label }) => (
                    <Command.Item
                      key={value}
                      value={`${value} ${label}`}
                      onSelect={() => pick(value)}
                      className={cn(MENU_ITEM, "z-[1] px-2.5 py-2 data-[selected=true]:bg-transparent")}
                    >
                      <PersonAvatar id={person.id} name={label} size={28} soft />
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
