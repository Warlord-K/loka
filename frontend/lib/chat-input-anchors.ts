import type { AgentMessage, ChatInputAnchor, InputTag, InputTagTone, WorldEvent } from "./generated/world-contracts";

export interface AnchorRailTick {
  anchor: ChatInputAnchor;
  position: number;
  loaded: boolean;
}

export interface ResolvedInputTag {
  slug: string;
  label: string;
  tone: InputTagTone;
}

export interface AnchorTagGroup {
  tag: ResolvedInputTag;
  count: number;
}

export const MAX_RAIL_TICKS = 24;
export const RECENT_MESSAGE_LIMIT = 200;
export const INPUTS_CLEARED_EVENT = "world:inputs-cleared";

export interface InputsClearedDetail {
  all?: boolean;
  agentId?: string;
  tag?: string | null;
  messageIds?: string[];
}

export function dismissAllLabel(
  selectedTag: string | null,
  configured: readonly Pick<InputTag, "slug" | "label" | "tone">[] = [],
): string {
  if (!selectedTag) return "Dismiss all";
  const resolved = resolveInputTag(selectedTag, configured);
  return resolved ? `Dismiss all ${resolved.label}` : "Dismiss all";
}

export function trimRecentMessages(messages: AgentMessage[], max = RECENT_MESSAGE_LIMIT): AgentMessage[] {
  return messages.length > max ? messages.slice(-max) : messages;
}

export const INPUT_TAG_TONE_ORDER: readonly InputTagTone[] = ["amber", "blue", "green", "rose", "ink"];

export const INPUT_TAG_TONE_LABELS: Record<InputTagTone, string> = {
  ink: "Ink",
  amber: "Amber",
  blue: "Blue",
  green: "Green",
  rose: "Rose",
};

export const INPUT_TAG_TONE_STYLES: Record<
  InputTagTone,
  { tick: string; tickActive: string; text: string; swatch: string }
> = {
  ink: {
    tick: "bg-w-strong/55 group-hover:bg-w-strong",
    tickActive: "bg-w-strong",
    text: "text-w-strong",
    swatch: "bg-w-strong",
  },
  amber: {
    tick: "bg-w-warn/65 group-hover:bg-w-warn",
    tickActive: "bg-w-warn",
    text: "text-w-warn",
    swatch: "bg-w-warn",
  },
  blue: {
    tick: "bg-w-link/65 group-hover:bg-w-link",
    tickActive: "bg-w-link",
    text: "text-w-link",
    swatch: "bg-w-link",
  },
  green: {
    tick: "bg-w-ok/65 group-hover:bg-w-ok",
    tickActive: "bg-w-ok",
    text: "text-w-ok",
    swatch: "bg-w-ok",
  },
  rose: {
    tick: "bg-w-danger/65 group-hover:bg-w-danger",
    tickActive: "bg-w-danger",
    text: "text-w-danger",
    swatch: "bg-w-danger",
  },
};

export const STARTER_INPUT_TAGS: readonly ResolvedInputTag[] = [
  { slug: "decision", label: "Decision", tone: "amber" },
  { slug: "draft", label: "Draft review", tone: "blue" },
  { slug: "reply", label: "Reply", tone: "green" },
  { slug: "action", label: "Action needed", tone: "rose" },
  { slug: "review", label: "Review", tone: "ink" },
];

export function cleanAnchorLabel(raw: string | null | undefined, fallback = "Needs your input"): string {
  const cleaned = (raw ?? "")
    .replace(/[\u2014\u2013]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

export function shortMessageRef(id: string): string {
  return `msg:${id.replace(/-/g, "").slice(0, 8)}`;
}

export function resolveInputTag(
  slug: string | null | undefined,
  configured: readonly Pick<InputTag, "slug" | "label" | "tone">[] = [],
): ResolvedInputTag | null {
  const normalized = (slug ?? "").trim().toLowerCase();
  if (!normalized) return null;
  const fromConfigured = configured.find((tag) => tag.slug === normalized);
  if (fromConfigured) {
    return { slug: fromConfigured.slug, label: fromConfigured.label, tone: fromConfigured.tone };
  }
  const fromStarter = STARTER_INPUT_TAGS.find((tag) => tag.slug === normalized);
  if (fromStarter) return fromStarter;
  const fallbackLabel = normalized
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
  return { slug: normalized, label: fallbackLabel || normalized, tone: "ink" };
}

export function anchorTagGroups(
  anchors: readonly ChatInputAnchor[],
  configured: readonly Pick<InputTag, "slug" | "label" | "tone">[] = [],
): AnchorTagGroup[] {
  const counts = new Map<string, number>();
  for (const anchor of anchors) {
    const slug = (anchor.input_tag ?? "").trim().toLowerCase();
    if (!slug) continue;
    counts.set(slug, (counts.get(slug) ?? 0) + 1);
  }
  const seen = new Set<string>();
  const ordered: AnchorTagGroup[] = [];
  for (const tag of configured) {
    const count = counts.get(tag.slug);
    if (!count) continue;
    seen.add(tag.slug);
    ordered.push({ tag: { slug: tag.slug, label: tag.label, tone: tag.tone }, count });
  }
  for (const [slug, count] of counts.entries()) {
    if (seen.has(slug)) continue;
    const resolved = resolveInputTag(slug, configured);
    if (resolved) ordered.push({ tag: resolved, count });
  }
  return ordered;
}

export const STALE_ANCHOR_AGE_MS = 7 * 86_400_000;

export function staleAnchorsOlderThan(
  anchors: readonly ChatInputAnchor[],
  maxAgeMs = STALE_ANCHOR_AGE_MS,
  nowMs = Date.now(),
): ChatInputAnchor[] {
  return anchors.filter((anchor) => {
    const created = Date.parse(anchor.created_at);
    return Number.isFinite(created) && nowMs - created >= maxAgeMs;
  });
}

export function filterAnchorsByTag(anchors: readonly ChatInputAnchor[], tagSlug: string | null): ChatInputAnchor[] {
  if (!tagSlug) return [...anchors];
  const wanted = tagSlug.trim().toLowerCase();
  return anchors.filter((anchor) => (anchor.input_tag ?? "").trim().toLowerCase() === wanted);
}

export function isMessageInputOpen(message: AgentMessage): boolean {
  if (!message.needs_input) return false;
  if (message.input_resolved_at) return false;
  return true;
}

export function messageApprovalChoice(message: AgentMessage): { label: string; answer: string } | null {
  const meta = message.meta as {
    drafts?: unknown[];
    choices?: string[];
    kind?: string;
  } | null;
  if (!meta) return null;
  if (Array.isArray(meta.drafts) && meta.drafts.length > 0) {
    return {
      label: meta.drafts.length === 1 ? "Approve draft" : `Approve ${meta.drafts.length} drafts`,
      answer: meta.drafts.length === 1 ? "Approved." : "Approved all.",
    };
  }
  if (Array.isArray(meta.choices) && meta.choices.length > 0) {
    const match = meta.choices.find((choice) => /^(approve|allow once|allow|yes|send|proceed|go ahead)\b/i.test(choice.trim()));
    if (match) {
      return { label: match, answer: match };
    }
  }
  return null;
}

export function mergeAnchorsWithMessages(
  remoteAnchors: readonly ChatInputAnchor[],
  messages: readonly AgentMessage[],
  dismissedIds?: ReadonlySet<string>,
): ChatInputAnchor[] {
  const byId = new Map<string, ChatInputAnchor>();
  for (const anchor of remoteAnchors) {
    if (dismissedIds?.has(anchor.id)) continue;
    byId.set(anchor.id, {
      ...anchor,
      input_label: cleanAnchorLabel(anchor.input_label),
      input_tag: anchor.input_tag ?? null,
    });
  }
  for (const message of messages) {
    if (message.reply_to) continue;
    if (message.session_role === "quick" || message.session_role === "aside") continue;
    if (dismissedIds?.has(message.id) || !isMessageInputOpen(message)) {
      byId.delete(message.id);
      continue;
    }
    const existing = byId.get(message.id);
    const meta = (message.meta ?? {}) as { choices?: unknown[]; drafts?: unknown[]; task_id?: string | null };
    byId.set(message.id, {
      id: message.id,
      agent_id: message.agent_id,
      agent_name: existing?.agent_name ?? null,
      author_kind: message.author_kind,
      input_label: cleanAnchorLabel(message.input_label ?? existing?.input_label),
      input_tag: message.input_tag ?? existing?.input_tag ?? null,
      excerpt: existing?.excerpt || message.body.slice(0, 320),
      created_at: message.created_at,
      kind: message.kind ?? existing?.kind ?? "chat",
      has_choices: existing?.has_choices ?? (Array.isArray(meta.choices) && meta.choices.length > 0),
      has_drafts: existing?.has_drafts ?? (Array.isArray(meta.drafts) && meta.drafts.length > 0),
      task_id: existing?.task_id ?? (typeof meta.task_id === "string" ? meta.task_id : null),
    });
  }
  return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export function applyInputEventToMessages(messages: readonly AgentMessage[], ev: WorldEvent): AgentMessage[] | null {
  if (ev.type === "messages.input_cleared") {
    const rawIds = Array.isArray(ev.payload.message_ids) ? ev.payload.message_ids : [];
    const idSet = new Set(rawIds.filter((id): id is string => typeof id === "string"));
    if (idSet.size === 0) return null;
    const resolvedAt = typeof ev.payload.resolved_at === "string" ? ev.payload.resolved_at : ev.created_at;
    const resolution =
      typeof ev.payload.resolution === "string"
        ? (ev.payload.resolution as AgentMessage["input_resolution"])
        : "dismissed";
    let changed = false;
    const next = messages.map((message) => {
      if (!idSet.has(message.id) || message.input_resolved_at) return message;
      changed = true;
      return {
        ...message,
        input_resolved_at: resolvedAt,
        input_resolution: resolution,
      };
    });
    return changed ? next : null;
  }
  if (ev.type !== "message.input_updated") return null;
  const messageId = typeof ev.payload.message_id === "string" ? ev.payload.message_id : null;
  if (!messageId) return null;
  let changed = false;
  const next = messages.map((message) => {
    if (message.id !== messageId) return message;
    changed = true;
    const needsInput = typeof ev.payload.needs_input === "boolean" ? ev.payload.needs_input : message.needs_input;
    const inputLabel =
      typeof ev.payload.input_label === "string"
        ? ev.payload.input_label
        : ev.payload.input_label === null
          ? null
          : message.input_label;
    const inputTag =
      typeof ev.payload.input_tag === "string"
        ? ev.payload.input_tag
        : ev.payload.input_tag === null
          ? null
          : message.input_tag;
    const inputResolvedAt =
      typeof ev.payload.input_resolved_at === "string"
        ? ev.payload.input_resolved_at
        : ev.payload.input_resolved_at === null
          ? null
          : message.input_resolved_at;
    const inputResolution =
      typeof ev.payload.input_resolution === "string"
        ? (ev.payload.input_resolution as AgentMessage["input_resolution"])
        : ev.payload.input_resolution === null
          ? null
          : message.input_resolution;
    return {
      ...message,
      needs_input: needsInput,
      input_label: inputLabel,
      input_tag: inputTag,
      input_resolved_at: inputResolvedAt,
      input_resolution: inputResolution,
    };
  });
  return changed ? next : null;
}

export function applyInputsClearedToMessages(
  messages: readonly AgentMessage[],
  detail: InputsClearedDetail,
  resolvedAt = new Date().toISOString(),
): AgentMessage[] | null {
  const idSet = detail.messageIds?.length ? new Set(detail.messageIds) : null;
  const wantedTag = detail.tag ? detail.tag.trim().toLowerCase() : null;
  let changed = false;
  const next = messages.map((message) => {
    if (!message.needs_input || message.input_resolved_at) return message;
    const match = detail.all
      ? true
      : idSet
        ? idSet.has(message.id)
        : detail.agentId === message.agent_id && (!wantedTag || (message.input_tag ?? "").trim().toLowerCase() === wantedTag);
    if (!match) return message;
    changed = true;
    return {
      ...message,
      input_resolved_at: resolvedAt,
      input_resolution: "dismissed" as const,
    };
  });
  return changed ? next : null;
}

export function sampleAnchorRailTicks(
  anchors: readonly ChatInputAnchor[],
  maxTicks = MAX_RAIL_TICKS,
  activeId: string | null = null,
): ChatInputAnchor[] {
  if (maxTicks <= 0 || anchors.length === 0) return [];
  if (anchors.length <= maxTicks) return [...anchors];
  if (maxTicks === 1) {
    const active = activeId ? anchors.find((anchor) => anchor.id === activeId) : undefined;
    return [active ?? anchors[anchors.length - 1]];
  }
  const indices: number[] = [];
  const span = anchors.length - 1;
  for (let i = 0; i < maxTicks; i += 1) {
    const idx = Math.round((i * span) / (maxTicks - 1));
    if (indices[indices.length - 1] !== idx) indices.push(idx);
  }
  if (activeId) {
    const activeIdx = anchors.findIndex((anchor) => anchor.id === activeId);
    if (activeIdx !== -1 && !indices.includes(activeIdx)) {
      let bestSlot = 1;
      let bestDist = Infinity;
      for (let slot = 1; slot < indices.length - 1; slot += 1) {
        const dist = Math.abs(indices[slot] - activeIdx);
        if (dist < bestDist) {
          bestDist = dist;
          bestSlot = slot;
        }
      }
      indices[bestSlot] = activeIdx;
      indices.sort((a, b) => a - b);
    }
  }
  return indices.map((idx) => anchors[idx]);
}

export function computeAnchorRailTicks(
  anchors: readonly ChatInputAnchor[],
  loadedMessageIds: readonly string[],
  offsetsById?: ReadonlyMap<string, number>,
  scrollHeight?: number,
  maxTicks = MAX_RAIL_TICKS,
  activeId: string | null = null,
): AnchorRailTick[] {
  const sampled = sampleAnchorRailTicks(anchors, maxTicks, activeId);
  if (sampled.length === 0) return [];
  const indexById = new Map<string, number>();
  loadedMessageIds.forEach((id, idx) => indexById.set(id, idx));
  const totalLoaded = Math.max(1, loadedMessageIds.length - 1);
  const unloadedCount = sampled.filter((anchor) => !indexById.has(anchor.id)).length;
  let unloadedSeen = 0;

  const raw: AnchorRailTick[] = sampled.map((anchor) => {
    const loadedIdx = indexById.get(anchor.id);
    if (loadedIdx === undefined) {
      const slot = unloadedCount <= 1 ? 0.04 : 0.03 + (unloadedSeen / Math.max(1, unloadedCount)) * 0.14;
      unloadedSeen += 1;
      return { anchor, position: slot, loaded: false };
    }
    const measured = offsetsById?.get(anchor.id);
    if (measured !== undefined && scrollHeight && scrollHeight > 0) {
      const clamped = Math.max(0.04, Math.min(0.96, measured / scrollHeight));
      return { anchor, position: clamped, loaded: true };
    }
    const base = unloadedCount > 0 ? 0.2 : 0.06;
    const span = unloadedCount > 0 ? 0.74 : 0.88;
    const ratio = loadedMessageIds.length <= 1 ? 0.5 : loadedIdx / totalLoaded;
    return { anchor, position: base + ratio * span, loaded: true };
  });

  const minGap = sampled.length > 16 ? 0.036 : sampled.length > 10 ? 0.045 : 0.065;
  const spaced = raw.map((item) => ({ ...item }));
  for (let i = 1; i < spaced.length; i += 1) {
    if (spaced[i].position - spaced[i - 1].position < minGap) {
      spaced[i].position = Math.min(0.97, spaced[i - 1].position + minGap);
    }
  }
  for (let i = spaced.length - 2; i >= 0; i -= 1) {
    if (spaced[i + 1].position - spaced[i].position < minGap) {
      spaced[i].position = Math.max(0.03, spaced[i + 1].position - minGap);
    }
  }
  return spaced;
}

export function sameAnchorRailTicks(
  a: readonly AnchorRailTick[],
  b: readonly AnchorRailTick[],
  epsilon = 0.0005,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].anchor.id !== b[i].anchor.id) return false;
    if (a[i].anchor.input_tag !== b[i].anchor.input_tag) return false;
    if (a[i].anchor.input_label !== b[i].anchor.input_label) return false;
    if (a[i].loaded !== b[i].loaded) return false;
    if (Math.abs(a[i].position - b[i].position) > epsilon) return false;
  }
  return true;
}

export function cycleAnchor(
  anchors: readonly ChatInputAnchor[],
  activeId: string | null,
  direction: "prev" | "next",
): ChatInputAnchor | null {
  if (anchors.length === 0) return null;
  if (anchors.length === 1) return anchors[0];
  const current = activeId ? anchors.findIndex((anchor) => anchor.id === activeId) : -1;
  if (current === -1) {
    return direction === "prev" ? anchors[anchors.length - 1] : anchors[0];
  }
  const step = direction === "next" ? 1 : -1;
  return anchors[(current + step + anchors.length) % anchors.length];
}
let anchorDateFmt: Intl.DateTimeFormat | null = null;

export function anchorRelativeTime(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  anchorDateFmt ??= new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  return anchorDateFmt.format(new Date(parsed));
}
