"use client";

import { useState } from "react";
import { Check, Lightbulb, Scroll } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import {
  worldApi,
  type AgentMessage,
  type OutcomeOfferAnswer,
  type OutcomeOfferMeta,
  type RuleOfferAnswer,
  type RuleOfferMeta,
} from "@/lib/world";
import { CollapsibleSwap, TextArea } from "./controls";
import { SETUP_EVENT } from "./setup-hint";
import { Shimmer } from "./shimmer";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM, FOCUS, INPUT } from "./styles";
import { SOLO } from "@/lib/edition";

const RULE_SCOPES: { value: "all" | "talk" | "work"; label: string }[] = [
  { value: "all", label: "Always" },
  { value: "talk", label: "Chat" },
  { value: "work", label: "Tasks" },
];

export function RuleOfferCard({
  agentId,
  agentName,
  messageId,
  offer,
  answered,
  canAct,
  isAdmin,
  onUpdated,
}: {
  agentId: string;
  agentName: string;
  messageId: string;
  offer: RuleOfferMeta;
  answered?: RuleOfferAnswer | null;
  canAct: boolean;
  isAdmin: boolean;
  onUpdated: (message: AgentMessage) => void;
}) {
  const defaultTarget: "agent" | "all" | "org" =
    offer.target === "org" && isAdmin && !SOLO ? "org" : offer.target === "all" || offer.target === "org" ? "all" : "agent";
  const [body, setBody] = useState(offer.body);
  const [scope, setScope] = useState<"all" | "talk" | "work">(offer.scope ?? "all");
  const [target, setTarget] = useState<"agent" | "all" | "org">(defaultTarget);
  const [busy, setBusy] = useState<"save" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const broadTarget: "all" | "org" = isAdmin && !SOLO ? "org" : "all";
  const broadLabel = isAdmin && !SOLO ? "Whole org" : "All agents";

  const submit = async (action: "save" | "dismiss") => {
    if (busy || !canAct) return;
    if (action === "save" && !body.trim()) {
      setError("Write the rule text before saving.");
      return;
    }
    setBusy(action);
    setError(null);
    try {
      const res = await worldApi.answerRuleOffer(
        agentId,
        messageId,
        action === "save" ? { action, body: body.trim(), scope, target } : { action },
      );
      onUpdated(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that rule. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const targetLabel =
    answered?.target === "agent"
      ? `just ${agentName}`
      : answered?.target === "org"
        ? "everyone in this organization"
        : "all your agents";

  return (
    <CollapsibleSwap activeKey={answered ? `answered:${answered.status}` : "pending"}>
      {answered ? (
        answered.status === "dismissed" ? (
          <p className="mt-1 text-w-xs font-medium text-w-muted">Rule suggestion dismissed.</p>
        ) : (
          <div className="mt-1 flex min-w-0 max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-w-ok/40 bg-w-mint/35 px-3 py-1.5 text-w-xs text-w-text2">
            <Check size={13} weight="bold" className="shrink-0 text-w-ok" />
            <span className="font-semibold text-w-strong">Saved as rule</span>
            <span className="text-w-muted">for {targetLabel}</span>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent(SETUP_EVENT, { detail: "page:rules" }))}
              className={cn("ml-auto rounded-md font-semibold text-w-link underline underline-offset-4 hover:text-w-strong", FOCUS)}
            >
              View in Rules
            </button>
          </div>
        )
      ) : (
        <div className="@container/offer mb-1 mt-1.5 min-w-0 max-w-full overflow-hidden rounded-xl border-2 border-dashed border-w-warn/65 bg-w-card/90 shadow-[0_2px_0_rgb(var(--w-warn)/0.14)]">
          <div className="flex items-center justify-between gap-2 border-b border-dashed border-w-line2 bg-w-lemon/40 px-3 py-1.5 text-w-3xs font-semibold text-w-warn">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Scroll size={13} weight="duotone" className="shrink-0" />
              <span className="truncate">Standing rule proposal</span>
            </span>
            <span className="shrink-0 rounded-[0.3125rem] border border-w-warn/40 bg-w-paper px-1.5 py-0.5">Approval</span>
          </div>
          <div className="p-3">
            <div className="min-w-0">
              <p className="text-w-sm font-semibold text-w-strong">Save as rule</p>
              {offer.reason && <p className="mt-0.5 text-w-xs text-w-muted">{offer.reason}</p>}
            </div>

            {canAct ? (
              <>
                <label htmlFor={`rule-offer-${messageId}`} className="sr-only">
                  Rule text
                </label>
                <TextArea
                  minRows={2}
                  maxRows={8}
                  id={`rule-offer-${messageId}`}
                  value={body}
                  disabled={busy !== null}
                  onChange={(e) => {
                    setBody(e.target.value);
                    if (error) setError(null);
                  }}
                  className={cn(INPUT, "mt-2.5 w-full py-2 text-w-sm leading-snug")}
                />

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <div role="radiogroup" aria-label="Who follows this rule" className="inline-flex max-w-full flex-wrap rounded-lg border-2 border-w-line bg-w-paper p-0.5">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={target === "agent"}
                      disabled={busy !== null}
                      onClick={() => setTarget("agent")}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-w-xs font-semibold transition-colors",
                        FOCUS,
                        target === "agent" ? "bg-w-card text-w-strong shadow-xs" : "text-w-muted hover:text-w-strong",
                      )}
                    >
                      Just {agentName}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={target !== "agent"}
                      disabled={busy !== null}
                      onClick={() => setTarget(broadTarget)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-w-xs font-semibold transition-colors",
                        FOCUS,
                        target !== "agent" ? "bg-w-card text-w-strong shadow-xs" : "text-w-muted hover:text-w-strong",
                      )}
                    >
                      {broadLabel}
                    </button>
                  </div>

                  <div role="radiogroup" aria-label="When it applies" className="inline-flex max-w-full flex-wrap rounded-lg border-2 border-w-line bg-w-paper p-0.5">
                    {RULE_SCOPES.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        role="radio"
                        aria-checked={scope === item.value}
                        disabled={busy !== null}
                        onClick={() => setScope(item.value)}
                        className={cn(
                          "rounded-md px-2 py-1 text-w-xs font-semibold transition-colors",
                          FOCUS,
                          scope === item.value ? "bg-w-card text-w-strong shadow-xs" : "text-w-muted hover:text-w-strong",
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {error && (
                  <p role="alert" className="mt-2 text-w-xs font-medium text-w-danger">
                    {error}
                  </p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" disabled={busy !== null || !body.trim()} onClick={() => void submit("save")} className={BTN_PRIMARY_SM}>
                    {busy === "save" ? <Shimmer>Saving</Shimmer> : "Save as rule"}
                  </button>
                  <button type="button" disabled={busy !== null} onClick={() => void submit("dismiss")} className={BTN_SECONDARY_SM}>
                    {busy === "dismiss" ? <Shimmer>Dismissing</Shimmer> : "Dismiss"}
                  </button>
                </div>
              </>
            ) : (
              <p className="mt-2 text-w-sm text-w-text">{offer.body}</p>
            )}
          </div>
        </div>
      )}
    </CollapsibleSwap>
  );
}

export function OutcomeOfferCard({
  agentId,
  messageId,
  offer,
  answered,
  canAct,
  onUpdated,
}: {
  agentId: string;
  messageId: string;
  offer: OutcomeOfferMeta;
  answered?: OutcomeOfferAnswer | null;
  canAct: boolean;
  onUpdated: (message: AgentMessage, reply?: AgentMessage | null) => void;
}) {
  const [busy, setBusy] = useState<"accept" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const respond = async (action: "accept" | "dismiss") => {
    if (busy || !canAct) return;
    setBusy(action);
    setError(null);
    try {
      const res = await worldApi.answerOutcomeOffer(agentId, messageId, action);
      onUpdated(res.message, res.reply);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send that choice. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <CollapsibleSwap activeKey={answered ? `answered:${answered.status}` : "pending"}>
      {answered ? (
        answered.status === "dismissed" ? (
          <p className="mt-1 text-w-xs font-medium text-w-muted">{offer.title} - dismissed.</p>
        ) : (
          <div className="mt-1 flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-w-ok/40 bg-w-mint/35 px-3 py-1.5 text-w-xs text-w-text2">
            <Check size={13} weight="bold" className="shrink-0 text-w-ok" />
            <span className="truncate font-semibold text-w-strong">{offer.title}</span>
          </div>
        )
      ) : (
        <div className="@container/offer mt-1.5 min-w-0 max-w-full overflow-hidden rounded-xl border-2 border-dashed border-w-teal/65 bg-w-card/90 shadow-[0_2px_0_rgb(var(--w-teal)/0.16)]">
          <div className="flex items-center justify-between gap-2 border-b border-dashed border-w-line2 bg-w-aqua/40 px-3 py-1.5 text-w-3xs font-semibold text-w-link">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Lightbulb size={13} weight="duotone" className="shrink-0" />
              <span className="truncate">Suggested next step</span>
            </span>
            <span className="shrink-0 rounded-[0.3125rem] border border-w-teal/40 bg-w-paper px-1.5 py-0.5">Decision</span>
          </div>
          <div className="p-3">
            <p className="wrap-break-word text-w-sm font-semibold text-w-strong">{offer.title}</p>
            <p className="mt-0.5 wrap-break-word text-w-sm text-w-text2">{offer.summary}</p>
            {canAct && (
              <p className="mt-2 wrap-break-word rounded-lg border border-w-line bg-w-paper px-2.5 py-1.5 text-w-xs text-w-muted">
                Sends as you: <span className="text-w-text">&ldquo;{offer.accept_message}&rdquo;</span>
              </p>
            )}
            {error && (
              <p role="alert" className="mt-2 text-w-xs font-medium text-w-danger">
                {error}
              </p>
            )}

            {canAct && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy !== null} onClick={() => void respond("accept")} className={BTN_PRIMARY_SM}>
                  {busy === "accept" ? <Shimmer>Starting</Shimmer> : offer.accept_label}
                </button>
                <button type="button" disabled={busy !== null} onClick={() => void respond("dismiss")} className={BTN_SECONDARY_SM}>
                  {busy === "dismiss" ? <Shimmer>Dismissing</Shimmer> : "Not now"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </CollapsibleSwap>
  );
}
