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

export type SideChannel = { id: string; name: string; kind: "channel" | "dm" | "team" | "room"; member: boolean; peers?: string | null };

export function sideChannelOptions(channels: SideChannel[]): { value: string; label: string; hint?: string }[] {
  const reachable = channels.filter((c) => c.member || c.kind === "dm");
  const order = { channel: 0, team: 1, room: 2, dm: 3 } as const;
  return [...reachable]
    .sort((a, b) => order[a.kind] - order[b.kind] || channelLabel(a).localeCompare(channelLabel(b)))
    .map((c) => ({ value: channelSide(c.id), label: channelLabel(c), hint: c.kind === "dm" ? "direct" : c.kind === "team" ? "team" : c.kind === "room" ? "workspace" : undefined }));
}

export function channelLabel(c: SideChannel): string {
  if (c.kind === "dm") return (c.peers ?? "").trim() || c.name;
  return `#${c.name}`;
}
