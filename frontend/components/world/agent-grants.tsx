"use client";

import { AnimatePresence, motion } from "framer-motion";
import { X } from "@phosphor-icons/react";
import { type WorldAgent } from "@/lib/world";
import { cn } from "@/lib/utils";
import { SOLO } from "@/lib/edition";
import { AgentFace } from "./channel-ui";
import { EntityPicker } from "./entity-picker";
import { chipMotion } from "./motion";
import { FOCUS, PILL_WARN } from "./styles";

export function AgentGrants({
  agents,
  granted,
  busy = false,
  label,
  onChange,
  className,
}: {
  agents: WorldAgent[];
  granted: string[];
  busy?: boolean;
  label: string;
  onChange: (agentId: string, on: boolean) => void;
  className?: string;
}) {
  const allowed = agents.filter((agent) => granted.includes(agent.id));
  const rest = agents.filter((agent) => !granted.includes(agent.id));
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <AnimatePresence initial={false} mode="popLayout">
        {allowed.map((agent) => (
          <motion.span
            key={agent.id}
            layout="position"
            {...chipMotion("bottom")}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border-2 border-w-line bg-w-card pl-1 pr-0.5 text-w-xs font-medium text-w-text"
          >
            <AgentFace agent={agent} size={20} />
            <span className="max-w-[10rem] truncate">{agent.name}</span>
            {!SOLO && agent.visibility !== "private" && <span className={PILL_WARN}>Public</span>}
            <button
              type="button"
              disabled={busy}
              aria-label={`Remove ${agent.name}`}
              title={`Remove ${agent.name}`}
              onClick={() => onChange(agent.id, false)}
              className={cn("grid size-6 place-items-center rounded-md text-w-muted transition-colors duration-150 hover:bg-w-sand hover:text-w-strong disabled:opacity-50", FOCUS, "focus-visible:ring-offset-0")}
            >
              <X size={11} weight="bold" />
            </button>
          </motion.span>
        ))}
      </AnimatePresence>
      {allowed.length === 0 && <span className="px-0.5 text-w-xs text-w-muted">No agents yet</span>}
      {agents.length === 0 ? (
        <span className="text-w-xs text-w-muted">Create an agent to grant access.</span>
      ) : (
        rest.length > 0 && (
          <EntityPicker
            agentsOnly
            agents={rest.map((agent) => ({ value: agent.id, agent, detail: !SOLO && agent.visibility !== "private" ? "Public" : undefined }))}
            people={[]}
            onSelect={(id) => onChange(id, true)}
            disabled={busy}
            ariaLabel={label}
            triggerLabel={allowed.length ? "Add" : "Choose agents"}
            emptyMessage="Every agent already has it."
          />
        )
      )}
    </div>
  );
}
