import type { Companion, CompanionTab } from "./companion";

export type SideTarget = { kind: "agent"; id: string } | { kind: "channel"; id: string };

const CHANNEL_PREFIX = "channel:";

export function sideTarget(value: string | null | undefined): SideTarget | null {
  if (!value) return null;
  if (value.startsWith(CHANNEL_PREFIX)) {
    const id = value.slice(CHANNEL_PREFIX.length);
    return id ? { kind: "channel", id } : null;
  }
  return { kind: "agent", id: value };
}

export function channelSide(id: string): string {
  return `${CHANNEL_PREFIX}${id}`;
}

export function sideQuoteTarget(value: string | null | undefined, fallbackAgent: string | null | undefined): string | null {
  const target = sideTarget(value);
  if (target?.kind === "channel") return `channel:${target.id}`;
  const agent = target?.id ?? fallbackAgent;
  return agent ? `agent:${agent}` : null;
}
export type QuoteTargetState = {
  companion: Companion;
  companionHost: boolean;
  lastChatTabKey: string | null;
  chatViewTarget: string | null;
  roomChannels?: Readonly<Record<string, string | null | undefined>>;
  openDialogAgentId: string | null;
  chatOpenTarget: string | null;
  sideHost: boolean;
  wide: boolean;
  mainAgentId: string | null;
};

export type QuoteOpenAction =
  | { kind: "none"; pane?: number }
  | { kind: "tab"; tabKey: string; pane: number; splitBeside: boolean }
  | { kind: "beside"; sideTarget: string }
  | { kind: "agent"; agentId: string };

export type QuoteResolution = {
  quoteTarget: string;
  open: QuoteOpenAction;
};

export function tabQuoteTarget(
  tab: CompanionTab | null | undefined,
  chatViewTarget: string | null,
  roomChannels?: Readonly<Record<string, string | null | undefined>>,
): string | null {
  if (!tab) return null;
  if (tab.kind === "agent" && tab.id) return `agent:${tab.id}`;
  if (tab.kind === "channel" && tab.id) return `channel:${tab.id}`;
  if (tab.kind === "thread" && tab.id && tab.target) return tab.key;
  if (tab.kind === "room" && tab.id) {
    const channelId = roomChannels?.[tab.id];
    return channelId ? `channel:${channelId}` : null;
  }
  if (tab.kind === "view" && tab.id === "chat") return chatViewTarget;
  return null;
}

type QuoteCandidate = { pane: number; tab: CompanionTab; quoteTarget: string };

function pickCandidate(candidates: readonly QuoteCandidate[], lastChatTabKey: string | null): QuoteCandidate | null {
  if (!candidates.length) return null;
  if (lastChatTabKey) {
    const recent = candidates.find((c) => c.tab.key === lastChatTabKey);
    if (recent) return recent;
  }
  return candidates.find((c) => c.tab.kind === "agent") ?? candidates[0];
}

export function resolveQuoteTarget(state: QuoteTargetState): QuoteResolution | null {
  if (state.companionHost) {
    const focused = state.companion.panes[state.companion.focus];
    if (focused && focused.region === "center") {
      const active = focused.tabs.find((t) => t.key === focused.active) ?? focused.tabs[0] ?? null;
      const quoteTarget = tabQuoteTarget(active, state.chatViewTarget, state.roomChannels);
      if (quoteTarget) return { quoteTarget, open: { kind: "none", pane: state.companion.focus } };
    }
    const visible: QuoteCandidate[] = [];
    const background: QuoteCandidate[] = [];
    state.companion.panes.forEach((pane, index) => {
      if (pane.region !== "center") return;
      const active = pane.tabs.find((t) => t.key === pane.active) ?? pane.tabs[0] ?? null;
      for (const tab of pane.tabs) {
        const quoteTarget = tabQuoteTarget(tab, state.chatViewTarget, state.roomChannels);
        if (!quoteTarget) continue;
        if (active && tab.key === active.key) visible.push({ pane: index, tab, quoteTarget });
        else background.push({ pane: index, tab, quoteTarget });
      }
    });
    const shown = pickCandidate(visible, state.lastChatTabKey);
    if (shown) return { quoteTarget: shown.quoteTarget, open: { kind: "none", pane: shown.pane } };
    const hidden = pickCandidate(background, state.lastChatTabKey);
    if (hidden) {
      return {
        quoteTarget: hidden.quoteTarget,
        open: { kind: "tab", tabKey: hidden.tab.key, pane: hidden.pane, splitBeside: state.wide },
      };
    }
  } else {
    if (state.openDialogAgentId) {
      return { quoteTarget: `agent:${state.openDialogAgentId}`, open: { kind: "none" } };
    }
    if (state.chatOpenTarget) {
      return { quoteTarget: state.chatOpenTarget, open: { kind: "none" } };
    }
  }
  if (!state.mainAgentId) return null;
  if (state.wide && (state.sideHost || state.companionHost)) {
    return { quoteTarget: `agent:${state.mainAgentId}`, open: { kind: "beside", sideTarget: state.mainAgentId } };
  }
  return { quoteTarget: `agent:${state.mainAgentId}`, open: { kind: "agent", agentId: state.mainAgentId } };
}

export type SideChannel = {
  id: string;
  name: string;
  kind: "channel" | "dm" | "team" | "room";
  member: boolean;
  peers?: string | null;
  peer_id?: string | null;
};

export interface DmMember {
  member_kind: string;
  member_id: string;
  name: string;
}

export interface DmDetail {
  id: string;
  kind: string;
  members: DmMember[];
}

export function dmPeers(detail: DmDetail, meId: string | null): DmMember[] {
  const others = detail.members.filter((m) => !(m.member_kind === "user" && meId && m.member_id === meId));
  return others.length ? others : detail.members;
}

export function formatDmTitle(
  c: { id: string; peers?: string | null },
  detail: DmDetail | null,
  meId: string | null,
): string {
  if (detail && detail.id === c.id && detail.kind === "dm") {
    const others = dmPeers(detail, meId);
    if (others.length) return others.map((m) => m.name).join(", ");
  }
  return c.peers || "Direct message";
}

export function dmPeerId(
  c: { id: string; peers?: string | null; peer_id?: string | null },
  detail: DmDetail | null,
  meId: string | null,
  people: readonly { id: string; name: string | null; email: string | null }[] = [],
): string {
  if (detail && detail.id === c.id && detail.kind === "dm") {
    const peer = dmPeers(detail, meId).find((m) => m.member_kind === "user");
    if (peer) return peer.member_id;
  }
  if (c.peer_id) return c.peer_id;
  const target = (c.peers ?? "").trim();
  if (target) {
    const found = people.find(
      (p) => p.id !== meId && (p.name || p.email?.split("@")[0] || "") === target,
    );
    if (found) return found.id;
  }
  return c.id;
}

export function reachableSideChannels<T extends SideChannel>(channels: T[]): T[] {
  const reachable = channels.filter((c) => c.member || c.kind === "dm");
  const order = { channel: 0, team: 1, room: 2, dm: 3 } as const;
  return [...reachable]
    .sort((a, b) => order[a.kind] - order[b.kind] || channelLabel(a).localeCompare(channelLabel(b)));
}

export function channelLabel(c: SideChannel): string {
  if (c.kind === "dm") return (c.peers ?? "").trim() || c.name;
  return `#${c.name}`;
}
