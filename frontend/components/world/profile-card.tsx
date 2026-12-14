"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { ChatsCircle, Check, Copy, CrownSimple, Monitor, User } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { useCopy } from "@/lib/copy";
import { runtimeName } from "@/lib/model-names";
import { deviceLabel, type Person, type WorldAgent } from "@/lib/world";
import { AgentAvatar, AgentFace, PersonAvatar, portraitOf, useArtVersion, type Portrait } from "./channel-ui";
import { POPOVER_MOTION } from "./motion";
import { BTN_PRIMARY_SM, PIXEL } from "./styles";
import { AgentStatus } from "./work-ui";
import { CliMark } from "./runtime-controls";

export type ChatPresence = {
  agentIds?: readonly string[];
  personIds?: readonly string[];
  sideAgentId?: string | null;
};

export const ChatPresenceContext = createContext<ChatPresence>({});

function compactHandle(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, "").slice(0, 24);
}

function displayPersonName(person?: Person | null, fallback = "Someone"): string {
  return person?.name || person?.email?.split("@")[0] || fallback;
}

export type ProfileSubject =
  | {
      kind: "agent";
      agent: WorldAgent;
      portrait?: Portrait | null;
      ownerName?: string | null;
      onOpen?: () => void;
    }
  | {
      kind: "person";
      person?: Person | null;
      userId?: string | null;
      name: string;
      you?: boolean;
      onMessage?: () => void;
    };

export function AuthorProfilePopover({
  subject,
  align = "start",
  side = "bottom",
  children,
}: {
  subject: ProfileSubject;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [copied, copy] = useCopy();

  const agentSub = subject.kind === "agent" ? subject : null;
  const personSub = subject.kind === "person" ? subject : null;
  const agent = agentSub?.agent ?? null;
  const person = personSub?.person ?? null;
  useArtVersion();
  const portrait = agent ? (agentSub?.portrait !== undefined ? agentSub.portrait : portraitOf(agent)) : null;
  const displayName = agent ? agent.name : displayPersonName(person, personSub?.name ?? "Someone");
  const handle = agent ? agent.slug || compactHandle(agent.name) : compactHandle(person?.name || person?.email?.split("@")[0] || displayName);
  const isYou = !!personSub?.you;
  const presence = useContext(ChatPresenceContext);
  const personKey = person?.id ?? personSub?.userId ?? null;
  const hereWithAgent = !!agent && !!presence.agentIds?.includes(agent.id);
  const hereWithPerson = !!personKey && !!presence.personIds?.includes(personKey);
  const agentAction = agentSub?.onOpen && !hereWithAgent ? agentSub.onOpen : null;
  const personAction = !isYou && personSub?.onMessage && !hereWithPerson ? personSub.onMessage : null;
  const agentActionLabel = agent && presence.sideAgentId === agent.id ? "Open main chat" : `Message ${displayName}`;
  const bannerTone = agent
    ? agent.status === "error"
      ? "bg-w-rose/65"
      : agent.status === "waiting"
        ? "bg-w-sand"
        : agent.is_main
          ? "bg-w-honey/45 in-data-[theme=dark]:bg-w-sand"
          : "bg-w-aqua/65 in-data-[theme=dark]:bg-w-aqua/80"
    : isYou
      ? "bg-w-honey/45 in-data-[theme=dark]:bg-w-sand"
      : "bg-w-mint/60 in-data-[theme=dark]:bg-w-mint/80";
  const summary = agent ? agent.persona || agent.expertise : null;
  const tags = agent ? agent.tags.filter(Boolean).slice(0, 4) : [];

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>{children}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <AnimatePresence>
          {open && (
            <PopoverPrimitive.Content
              forceMount
              asChild
              side={side}
              align={align}
              sideOffset={8}
              collisionPadding={12}
              onClick={(e) => e.stopPropagation()}
            >
              <motion.div
                {...POPOVER_MOTION}
                className="z-95 flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[min(19.5rem,calc(100vw-1.5rem))] origin-(--radix-popover-content-transform-origin) flex-col overflow-hidden rounded-2xl border-2 border-w-ink bg-w-paper text-w-text shadow-[0_3px_0_rgb(var(--w-ink)),0_18px_38px_-14px_rgb(0_0_0/0.35)] outline-hidden"
              >
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <div className={cn("relative z-0 flex h-12 items-center justify-end border-b border-w-line px-3.5", bannerTone)}>
                    {agent ? (
                      <span className="inline-flex max-w-50 items-center gap-1.5 whitespace-nowrap rounded-md border border-w-ink/25 bg-w-paper/90 px-2 py-0.5 text-w-2xs font-semibold text-w-strong">
                        <CliMark cli={agent.cli} size={12} />
                        <span className="truncate">{runtimeName(agent.cli, agent.model)}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-w-ink/25 bg-w-paper/90 px-2 py-0.5 text-w-2xs font-semibold text-w-strong">
                        <User size={12} weight="bold" className="shrink-0 text-w-link" />
                        <span>{isYou ? "You" : "Teammate"}</span>
                      </span>
                    )}
                  </div>

                  <div className="px-4 pb-3.5">
                    <div className="-mt-6 flex items-end justify-between gap-2">
                      <div className="relative z-10 shrink-0 rounded-xl border-2 border-w-ink bg-w-paper p-0.5 shadow-[0_2px_0_rgb(var(--w-ink))]">
                        {agent ? (
                          <AgentAvatar portrait={portrait} emoji={agent.avatar_emoji} size={48} rounded="rounded-lg" soft />
                        ) : (
                          <PersonAvatar id={personSub?.userId ?? person?.id ?? displayName} name={displayName} size={48} className="rounded-lg" />
                        )}
                      </div>
                      {agent && (
                        <span className="inline-flex max-w-42 items-center gap-1.5 whitespace-nowrap rounded-lg border border-w-line2 bg-w-card px-2 py-1 text-w-2xs font-medium text-w-text2">
                          <AgentStatus agent={agent} size={12} detail={false} />
                        </span>
                      )}
                    </div>

                    <div className="mt-2.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className={cn(PIXEL, "truncate text-w-md font-bold text-w-strong")}>{displayName}</h3>
                        {agent?.is_main && (
                          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-w-line2 bg-w-honey/45 px-1.5 py-0.5 text-w-3xs font-semibold text-w-strong">
                            <CrownSimple size={10} weight="fill" className="text-w-warn" />
                            Main agent
                          </span>
                        )}
                        {isYou && (
                          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-md border border-w-line2 bg-w-sand px-1.5 py-0.5 text-w-3xs font-semibold text-w-muted">
                            you
                          </span>
                        )}
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-w-xs text-w-muted">
                        {handle && (
                          <button
                            type="button"
                            onClick={() => void copy(`@${handle}`)}
                            className="inline-flex items-center gap-1 rounded px-0.5 font-mono text-w-xs text-w-muted transition-colors hover:bg-w-sand hover:text-w-strong"
                            title="Copy handle"
                          >
                            <span>@{handle}</span>
                            {copied ? <Check size={11} weight="bold" className="text-w-ok" /> : <Copy size={11} className="opacity-65" />}
                          </button>
                        )}
                        {!agent && person?.email && <span className="truncate">{person.email}</span>}
                        {agent && agentSub?.ownerName && <span className="truncate">{agentSub.ownerName}&apos;s agent</span>}
                      </div>
                    </div>

                    {agent && (agent.status_detail || summary || tags.length > 0 || agent.runner_name) && (
                      <div className="mt-3 space-y-2 rounded-xl border border-w-line2 bg-w-card/80 p-2.5">
                        {agent.status_detail && (
                          <p className="text-w-xs font-medium text-w-text2">
                            <span className="text-w-muted">Now: </span>
                            {agent.status_detail}
                          </p>
                        )}
                        {summary && <p className="line-clamp-3 text-w-xs leading-relaxed text-w-text2">{summary}</p>}
                        {tags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {tags.map((tag) => (
                              <span key={tag} className="whitespace-nowrap rounded-md border border-w-line bg-w-sand/85 px-1.5 py-0.5 text-w-3xs font-medium text-w-text2">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                        {agent.runner_name && (
                          <p className="flex items-center gap-1.5 border-t border-dashed border-w-line pt-1.5 text-w-2xs text-w-muted">
                            <Monitor size={11} className="shrink-0" />
                            <span className="truncate">{deviceLabel(agent.runner_name)}</span>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {(agentAction || personAction) && (
                  <div className="shrink-0 border-t-2 border-dashed border-w-line bg-w-sand/45 px-4 py-2.5">
                    {agentAction && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          agentAction();
                        }}
                        className={cn(BTN_PRIMARY_SM, "w-full justify-center")}
                      >
                        <ChatsCircle size={14} weight="bold" />
                        <span className="truncate">{agentActionLabel}</span>
                      </button>
                    )}
                    {personAction && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          personAction();
                        }}
                        className={cn(BTN_PRIMARY_SM, "w-full justify-center")}
                      >
                        <ChatsCircle size={14} weight="bold" />
                        <span className="truncate">Direct message</span>
                      </button>
                    )}
                  </div>
                )}
              </motion.div>
            </PopoverPrimitive.Content>
          )}
        </AnimatePresence>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function AgentProfileAvatar({
  agent,
  size = 20,
  onOpen,
  rounded = "rounded-[0.3125rem]",
  showName = false,
  align = "start",
  side = "bottom",
  className,
}: {
  agent: WorldAgent;
  size?: number;
  onOpen?: () => void;
  rounded?: string;
  showName?: boolean;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
}) {
  return (
    <AuthorProfilePopover subject={{ kind: "agent", agent, onOpen }} align={align} side={side}>
      <button
        type="button"
        onClick={(e) => e.stopPropagation()}
        aria-label={`About ${agent.name}`}
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-[0.375rem] align-middle outline-hidden transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-w-teal",
          className,
        )}
      >
        <AgentFace agent={agent} size={size} rounded={rounded} />
        {showName && <span className="truncate font-semibold text-w-strong">{agent.name}</span>}
      </button>
    </AuthorProfilePopover>
  );
}
