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
