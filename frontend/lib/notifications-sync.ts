import type { BellItem, ChannelSummary, ChatInputAnchor, Notifications, WorldAgent, WorldEvent } from "./world";

export interface SyncPatchResult {
  next: Notifications;
  changed: boolean;
  scope: string | null;
  scopeId: string | null;
}

function eventRef(ev: WorldEvent | undefined): string | null {
  if (!ev) return null;
  const p = ev.payload;
  if (typeof p.channel_id === "string" && p.channel_id) return p.channel_id;
  if (typeof p.message_id === "string" && p.message_id) return p.message_id;
  return null;
}

function rebuildNotifications(current: Notifications, remainingItems: BellItem[]): Notifications {
  const remainingSeqs = new Set(remainingItems.map((item) => item.seq));
  const events = current.events.filter((ev) => remainingSeqs.has(ev.seq));
  const unread_seqs = Array.from(remainingSeqs);
  const by_agent: Record<string, number> = {};
  for (const item of remainingItems) {
    if (item.agent_id && (item.kind === "message" || item.kind === "ask")) {
      by_agent[item.agent_id] = (by_agent[item.agent_id] ?? 0) + 1;
    }
  }
  return {
    items: remainingItems,
    events,
    unread_seqs,
    unread: remainingItems.length,
    by_agent,
  };
}

export function isOwnNotificationsSync(ev: WorldEvent, meId: string | null): boolean {
  if (ev.type !== "notifications.sync") return false;
  const owner = typeof ev.payload.owner_user_id === "string" ? ev.payload.owner_user_id : null;
  return !owner || !meId || owner === meId;
}

export function applyNotificationsSync(
  current: Notifications,
  ev: WorldEvent,
  meId: string | null,
  ignoredClearedIds?: ReadonlySet<number>,
): SyncPatchResult {
  if (!isOwnNotificationsSync(ev, meId)) {
    return { next: current, changed: false, scope: null, scopeId: null };
  }
  const scope = typeof ev.payload.scope === "string" ? ev.payload.scope : null;
  const scopeId = typeof ev.payload.scope_id === "string" ? ev.payload.scope_id : null;
  const upToSeq = typeof ev.payload.up_to_seq === "number" ? ev.payload.up_to_seq : null;
  const rawCleared = Array.isArray(ev.payload.cleared_ids)
    ? ev.payload.cleared_ids.filter((id): id is number => typeof id === "number")
    : [];
  const clearedIds = new Set(rawCleared.filter((id) => !ignoredClearedIds?.has(id)));
  const items = current.items ?? [];
  const eventsBySeq = new Map(current.events.map((e) => [e.seq, e]));

  const shouldRemove = (item: BellItem): boolean => {
    if (ignoredClearedIds?.has(item.id)) return false;
    if (clearedIds.has(item.id)) return true;
    const withinSeq = upToSeq === null || item.seq <= upToSeq;
    if (!withinSeq) return false;
    if (scope === "all") return item.kind !== "ask";
    if (scope === "agent" && scopeId) return item.agent_id === scopeId && item.kind !== "ask";
    if (scope === "channel" && scopeId) {
      if (item.kind !== "mention") return false;
      const ref = eventRef(eventsBySeq.get(item.seq));
      return ref === scopeId;
    }
    return false;
  };

  const remaining = items.filter((item) => !shouldRemove(item));
  if (remaining.length === items.length) {
    return { next: current, changed: false, scope, scopeId };
  }
  return {
    next: rebuildNotifications(current, remaining),
    changed: true,
    scope,
    scopeId,
  };
}

export function applyInputResolvedToNotifications(current: Notifications, ev: WorldEvent): Notifications {
  const resolvedIds = new Set<string>();
  if (ev.type === "message.input_updated") {
    const id = typeof ev.payload.message_id === "string" ? ev.payload.message_id : null;
    const resolved = ev.payload.input_resolved_at != null || ev.payload.needs_input === false;
    if (id && resolved) resolvedIds.add(id);
  } else if (ev.type === "messages.input_cleared" && Array.isArray(ev.payload.message_ids)) {
    for (const id of ev.payload.message_ids) {
      if (typeof id === "string" && id) resolvedIds.add(id);
    }
  }
  if (resolvedIds.size === 0) return current;
  const items = current.items ?? [];
  const eventsBySeq = new Map(current.events.map((e) => [e.seq, e]));
  const remaining = items.filter((item) => {
    const evForItem = eventsBySeq.get(item.seq);
    const msgId = evForItem && typeof evForItem.payload.message_id === "string" ? evForItem.payload.message_id : null;
    return !msgId || !resolvedIds.has(msgId);
  });
  if (remaining.length === items.length) return current;
  return rebuildNotifications(current, remaining);
}

export function applyNotificationsSyncToChannels(
  channels: readonly ChannelSummary[],
  ev: WorldEvent,
  meId: string | null,
): ChannelSummary[] | null {
  if (!isOwnNotificationsSync(ev, meId)) return null;
  if (ev.payload.scope !== "channel") return null;
  const scopeId = typeof ev.payload.scope_id === "string" ? ev.payload.scope_id : null;
  if (!scopeId) return null;
  let changed = false;
  const next = channels.map((channel) => {
    if (channel.id !== scopeId || channel.unread === 0) return channel;
    changed = true;
    return { ...channel, unread: 0 };
  });
  return changed ? next : null;
}

export function unifiedChatUnread(
  notes: Notifications,
  channelUnread: number,
  agents: readonly WorldAgent[],
): { agentUnread: number; channelUnread: number; total: number } {
  const byAgent = notes.by_agent ?? {};
  const activeAgentIds = agents.length > 0 ? new Set(agents.filter((a) => !a.archived_at).map((a) => a.id)) : null;
  let agentUnread = 0;
  for (const [id, count] of Object.entries(byAgent)) {
    if (count <= 0) continue;
    if (activeAgentIds && !activeAgentIds.has(id)) continue;
    agentUnread += count;
  }
  const safeChannel = Math.max(0, channelUnread);
  return { agentUnread, channelUnread: safeChannel, total: agentUnread + safeChannel };
}

export function dedupeHomeNeeds(
  anchors: readonly ChatInputAnchor[],
  notes: Notifications,
  goneSeqs: ReadonlySet<number>,
  dismissedInputIds: ReadonlySet<string>,
): { openInputAnchors: ChatInputAnchor[]; asks: WorldEvent[] } {
  const seenAnchorIds = new Set<string>();
  const openInputAnchors: ChatInputAnchor[] = [];
  for (const anchor of anchors) {
    if (dismissedInputIds.has(anchor.id) || seenAnchorIds.has(anchor.id)) continue;
    seenAnchorIds.add(anchor.id);
    openInputAnchors.push(anchor);
  }

  const openSeqs = new Set(notes.unread_seqs);
  const kindBySeq = new Map((notes.items ?? []).map((item) => [item.seq, item.kind]));
  const candidates = notes.events
    .filter((ev) => openSeqs.has(ev.seq) && !goneSeqs.has(ev.seq))
    .sort((a, b) => {
      const aAsk = kindBySeq.get(a.seq) === "ask" ? 0 : 1;
      const bAsk = kindBySeq.get(b.seq) === "ask" ? 0 : 1;
      return aAsk - bAsk || b.seq - a.seq;
    });

  const seenMessageIds = new Set<string>([...seenAnchorIds, ...dismissedInputIds]);
  const asks: WorldEvent[] = [];
  for (const ev of candidates) {
    const msgId = typeof ev.payload.message_id === "string" && ev.payload.message_id ? ev.payload.message_id : null;
    if (msgId) {
      if (seenMessageIds.has(msgId)) continue;
      seenMessageIds.add(msgId);
    }
    asks.push(ev);
  }

  return { openInputAnchors, asks };
}
