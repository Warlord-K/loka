export const AGENT_TAB_ACTIONS = ["open", "focus", "close", "move", "list"] as const;
export const AGENT_TAB_KINDS = ["report", "quest", "agent", "channel", "patch", "agentbrowser", "terminal", "browser", "web", "marketplace", "tab"] as const;
export const AGENT_TAB_PLACEMENTS = ["here", "center", "split_left", "split_right", "split_down", "left", "right", "bottom"] as const;

export type AgentTabAction = (typeof AGENT_TAB_ACTIONS)[number];
export type AgentTabKind = (typeof AGENT_TAB_KINDS)[number];
export type AgentTabPlacement = (typeof AGENT_TAB_PLACEMENTS)[number];
export type AgentTabTarget = { kind: AgentTabKind; id?: string; title?: string; url?: string; summary?: string };
export type AgentTabCommand = { action: AgentTabAction; target?: AgentTabTarget; placement?: AgentTabPlacement };

const ID = /^[A-Za-z0-9:-]{1,96}$/;

export function parseAgentTabCommand(payload: Record<string, unknown>, ownerId: string, orgId: string): AgentTabCommand | null {
  if (payload.owner_user_id !== ownerId || payload.org_id !== orgId || payload.quiet !== true) return null;
  const action = typeof payload.action === "string" && (AGENT_TAB_ACTIONS as readonly string[]).includes(payload.action) ? payload.action as AgentTabAction : null;
  if (!action) return null;
  const placement = payload.placement === undefined ? undefined : typeof payload.placement === "string" && (AGENT_TAB_PLACEMENTS as readonly string[]).includes(payload.placement) ? payload.placement as AgentTabPlacement : null;
  if (placement === null) return null;
  if (action === "list") return payload.target === undefined && placement === undefined ? { action } : null;
  if (!payload.target || typeof payload.target !== "object" || Array.isArray(payload.target)) return null;
  const raw = payload.target as Record<string, unknown>;
  const kind = typeof raw.kind === "string" && (AGENT_TAB_KINDS as readonly string[]).includes(raw.kind) ? raw.kind as AgentTabKind : null;
  if (!kind) return null;
  const id = typeof raw.id === "string" && ID.test(raw.id) ? raw.id : undefined;
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 80) : undefined;
  const summary = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim().slice(0, 240) : undefined;
  let url: string | undefined;
  if (typeof raw.url === "string") {
    try {
      const parsed = new URL(raw.url);
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return null;
      url = parsed.href;
    } catch {
      return null;
    }
  }
  if (["report", "quest", "agent", "channel", "agentbrowser", "tab"].includes(kind) && !id) return null;
  if (kind === "patch" && !id) return null;
  if (kind === "web" && !url) return null;
  if ((action === "focus" || action === "close") && placement !== undefined) return null;
  if (action === "move" && placement === undefined) return null;
  const target = { kind, ...(id ? { id } : {}), ...(title ? { title } : {}), ...(url ? { url } : {}), ...(summary ? { summary } : {}) };
  const resolvedPlacement = action === "open" ? placement ?? "center" : placement;
  return { action, target, ...(resolvedPlacement ? { placement: resolvedPlacement } : {}) };
}
