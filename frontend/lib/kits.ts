export interface KitAgent {
  id: string;
  slug: string;
  name: string;
  avatar_emoji: string;
  cli: string;
  model: string;
  system_prompt_addendum?: string | null;
  persona?: string | null;
  role: string;
  tags: string[];
  expertise?: string | null;
  quest_context?: string;
  asking?: string;
  skill_ids: string[];
  mcp_server_ids: string[];
}

export interface KitSkill {
  id: string;
  name: string;
  description: string;
  body: string;
  source_url?: string | null;
}

export interface KitMcpServer {
  id: string;
  name: string;
  definition: Record<string, unknown>;
  enabled: boolean;
}

export interface KitRule {
  id: string;
  scope: string;
  body: string;
  enabled: boolean;
  position: number;
  agent_ids: string[];
  team_ids: string[];
  task_kinds: string[];
}

export interface KitSchedule {
  id: string;
  agent_id: string;
  name: string;
  kind: string;
  prompt: string;
  cron_expression?: string | null;
  enabled: boolean;
  skills: string[];
  mcp_servers: string[];
  script?: Record<string, unknown> | null;
  check_config?: Record<string, unknown> | null;
  condition?: Record<string, unknown> | null;
  notify_mode: string;
  notify_recovery: boolean;
  cooldown_minutes?: number | null;
}

export interface KitWatch {
  id: string;
  agent_id: string;
  event_type: string;
  match: Record<string, unknown>;
  note?: string | null;
  change_only: boolean;
  condition?: Record<string, unknown> | null;
  notify_mode: string;
  cooldown_minutes?: number | null;
}

export interface KitTeam {
  id: string;
  name: string;
  purpose: string;
  rules: string;
  lead_agent_id?: string | null;
  member_agent_ids: string[];
  channel_name?: string | null;
}

export type KitKind = "agent" | "team" | "skill";

export type MarketplaceStatus = "unlisted" | "pending_review" | "approved" | "rejected";
export type MarketplaceItemSource = "official" | "community";
export type MarketplaceKind = "skill" | "agent" | "team" | "mcp_server";
export type MarketplaceSafetyTier = "prompt_only" | "needs_auth" | "runs_local_commands";
export type MarketplaceSort = "featured" | "popular" | "newest";
export type MarketplaceDecision = "approve" | "reject" | "feature" | "unfeature" | "unlist";

export interface KitManifest {
  format: string;
  version: number;
  kind: KitKind;
  agents: KitAgent[];
  skills: KitSkill[];
  mcp_servers: KitMcpServer[];
  rules: KitRule[];
  schedules: KitSchedule[];
  watches: KitWatch[];
  team?: KitTeam | null;
}

export interface KitScanFinding {
  location: string;
  reason: string;
}

export interface KitStdioCommand {
  server_name: string;
  command: string;
  args: string[];
  display: string;
  known_stateless: boolean;
  needs_trust: boolean;
}

export interface KitScheduleAction {
  schedule_name: string;
  kind: "script" | "http" | string;
  command?: string | null;
  cwd?: string | null;
  method?: string | null;
  url?: string | null;
  display: string;
}

export interface KitScanReport {
  blocked: boolean;
  findings_count: number;
  findings: KitScanFinding[];
  stdio_commands: KitStdioCommand[];
  schedule_actions?: KitScheduleAction[];
}
export interface KitNeed {
  kind: string;
  name: string;
  detail: string;
}

export interface PublishedKit {
  id: string;
  owner_user_id: string;
  org_id: string;
  token: string;
  url: string;
  kind: KitKind;
  source_agent_id: string | null;
  source_team_id: string | null;
  source_skill_id?: string | null;
  title: string;
  summary: string;
  version: number;
  manifest: KitManifest;
  needs: KitNeed[];
  scan_report: KitScanReport;
  revoked_at: string | null;
  expires_at: string | null;
  install_count: number;
  marketplace_status: MarketplaceStatus;
  marketplace_category?: string | null;
  marketplace_tags?: string[];
  marketplace_featured?: boolean;
  author_display_name?: string | null;
  marketplace_submitted_at?: string | null;
  marketplace_reviewed_at?: string | null;
  marketplace_review_note?: string | null;
  created_at: string;
  updated_at: string;
  share_error?: string;
}

export interface PublicKitPreview {
  id: string;
  token: string;
  kind: KitKind;
  title: string;
  summary: string;
  version: number;
  author: string | null;
  manifest: KitManifest;
  needs: KitNeed[];
  stdio_commands: KitStdioCommand[];
  schedule_actions?: KitScheduleAction[];
  install_count: number;
  created_at: string;
  updated_at: string;
}

export interface MarketplaceItem {
  id: string;
  canonical_ref: string;
  source: MarketplaceItemSource;
  kind: MarketplaceKind;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  featured: boolean;
  author: string;
  safety_tier: MarketplaceSafetyTier;
  safety_label: string;
  install_count: number;
  version: number;
  slug?: string;
  token?: string;
  connector_provider?: string;
  auth_kind?: "none" | "oauth" | "api_key";
  required_keys: string[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface MarketplaceItemDetail {
  item: MarketplaceItem;
  skill_markdown?: string | null;
  install_spec?: Record<string, unknown> | null;
  kit_preview?: PublicKitPreview | null;
}

export interface AdminMarketplaceSubmission {
  id: string;
  token: string;
  canonical_ref: string;
  url: string;
  kind: KitKind;
  title: string;
  summary: string;
  version: number;
  author_display_name: string;
  owner_user_id: string;
  owner_name: string | null;
  org_id: string;
  org_name: string | null;
  marketplace_status: MarketplaceStatus;
  marketplace_category: string | null;
  marketplace_tags: string[];
  marketplace_featured: boolean;
  marketplace_submitted_at: string | null;
  marketplace_reviewed_at: string | null;
  marketplace_review_note: string | null;
  safety_tier: MarketplaceSafetyTier;
  safety_label: string;
  install_count: number;
  manifest: KitManifest;
  needs: KitNeed[];
  scan_report: KitScanReport;
  stdio_commands: KitStdioCommand[];
  schedule_actions: KitScheduleAction[];
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ResolvedKitPreview {
  preview: PublicKitPreview;
  source_url: string;
  local: boolean;
}

export interface InstallKitResult {
  kit_id: string;
  token: string;
  title: string;
  version: number;
  created_agent_ids: string[];
  created_team_id: string | null;
  summary: {
    renamed: string[];
    needs_values: string[];
    notes: string[];
  };
  needs: KitNeed[];
}

export class KitApiError extends Error {
  status: number;
  code?: string;
  scanReport?: KitScanReport;
  stdioCommands?: KitStdioCommand[];
  scheduleActions?: KitScheduleAction[];

  constructor(
    status: number,
    message: string,
    code?: string,
    scanReport?: KitScanReport,
    stdioCommands?: KitStdioCommand[],
    scheduleActions?: KitScheduleAction[],
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.scanReport = scanReport;
    this.stdioCommands = stdioCommands;
    this.scheduleActions = scheduleActions;
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string;
      code?: string;
      scan_report?: KitScanReport;
      stdio_commands?: KitStdioCommand[];
      schedule_actions?: KitScheduleAction[];
    } | null;
    throw new KitApiError(
      res.status,
      body?.error || res.statusText || "Request failed",
      body?.code,
      body?.scan_report,
      body?.stdio_commands,
      body?.schedule_actions,
    );
  }
  return (await res.json()) as T;
}

export const KIT_TOKEN = /^[A-Za-z0-9]{32,64}$/;
export const OPEN_KIT_EVENT = "world:open-kit";

export function openKitInstall(kit?: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<{ kit?: string }>(OPEN_KIT_EVENT, { detail: kit ? { kit } : {} }));
}

export function isLocalKitUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function kitDeepLink(scheme: "loka" | "lokapro", token: string, shareUrl?: string | null): string {
  const base = `${scheme}://kit/${token}`;
  if (!shareUrl) return base;
  try {
    const parsed = new URL(shareUrl);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocalKitUrl(shareUrl))) return base;
    if (parsed.username || parsed.password) return base;
    const segs = parsed.pathname.split("/").filter(Boolean);
    const matches =
      (segs.length === 2 && segs[0] === "kit" && segs[1] === token) ||
      (segs.length === 3 && segs[0] === "api" && segs[1] === "kits" && segs[2] === token);
    if (!matches) return base;
    return `${base}?url=${encodeURIComponent(`${parsed.origin}/kit/${token}`)}`;
  } catch {
    return base;
  }
}

export function kitSnapshotFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "loka-setup"}.loka-kit.json`;
}

export function parseKitSnapshot(raw: string): PublicKitPreview | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PublicKitPreview> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.token !== "string" || !KIT_TOKEN.test(parsed.token)) return null;
    if (typeof parsed.title !== "string" || !parsed.title.trim()) return null;
    if (parsed.kind !== "agent" && parsed.kind !== "team" && parsed.kind !== "skill") return null;
    const manifest = parsed.manifest as Partial<KitManifest> | undefined;
    if (!manifest || manifest.format !== "loka.kit") return null;
    if (parsed.kind === "skill") {
      if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) return null;
    } else if (!Array.isArray(manifest.agents) || manifest.agents.length === 0) {
      return null;
    }
    return {
      id: typeof parsed.id === "string" ? parsed.id : "00000000-0000-0000-0000-000000000000",
      token: parsed.token,
      kind: parsed.kind,
      title: parsed.title,
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
      version: typeof parsed.version === "number" ? parsed.version : 1,
      author: typeof parsed.author === "string" ? parsed.author : null,
      manifest: {
        format: "loka.kit",
        version: typeof manifest.version === "number" ? manifest.version : 1,
        kind: manifest.kind === "team" || manifest.kind === "skill" || manifest.kind === "agent" ? manifest.kind : parsed.kind,
        agents: Array.isArray(manifest.agents) ? manifest.agents : [],
        skills: Array.isArray(manifest.skills) ? manifest.skills : [],
        mcp_servers: Array.isArray(manifest.mcp_servers) ? manifest.mcp_servers : [],
        rules: Array.isArray(manifest.rules) ? manifest.rules : [],
        schedules: Array.isArray(manifest.schedules) ? manifest.schedules : [],
        watches: Array.isArray(manifest.watches) ? manifest.watches : [],
        team: manifest.team ?? null,
      },
      needs: Array.isArray(parsed.needs) ? parsed.needs : [],
      stdio_commands: Array.isArray(parsed.stdio_commands) ? parsed.stdio_commands : [],
      schedule_actions: Array.isArray(parsed.schedule_actions) ? parsed.schedule_actions : [],
      install_count: typeof parsed.install_count === "number" ? parsed.install_count : 0,
      created_at: typeof parsed.created_at === "string" ? parsed.created_at : new Date().toISOString(),
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function publishedToSnapshot(kit: PublishedKit): PublicKitPreview {
  return {
    id: kit.id,
    token: kit.token,
    kind: kit.kind,
    title: kit.title,
    summary: kit.summary,
    version: kit.version,
    author: null,
    manifest: kit.manifest as unknown as KitManifest,
    needs: kit.needs,
    stdio_commands: kit.scan_report?.stdio_commands ?? [],
    schedule_actions: kit.scan_report?.schedule_actions ?? [],
    install_count: kit.install_count,
    created_at: kit.created_at,
    updated_at: kit.updated_at,
  };
}

export function downloadKitSnapshot(kit: PublicKitPreview | PublishedKit) {
  const snapshot = "url" in kit ? publishedToSnapshot(kit) : kit;
  const blob = new Blob([`${JSON.stringify(snapshot, null, 2)}\n`], { type: "application/json" });
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = kitSnapshotFilename(snapshot.title);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

export async function loadPublicKit(token: string): Promise<PublicKitPreview | null> {
  if (!KIT_TOKEN.test(token)) return null;
  const api = process.env.API_URL || "http://localhost:8081";
  try {
    const res = await fetch(`${api}/api/kits/${token}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as PublicKitPreview;
  } catch {
    return null;
  }
}
export const kitsApi = {
  list: async (): Promise<PublishedKit[]> => {
    const res = await fetch("/api/world/kits", { cache: "no-store" });
    const data = await parseJson<{ kits: PublishedKit[] }>(res);
    return data.kits;
  },
  publish: async (body: {
    kind: KitKind;
    agent_id?: string;
    team_id?: string;
    skill_id?: string;
    title?: string;
    summary?: string;
    expires_in_days?: number | null;
  }): Promise<PublishedKit> => {
    const res = await fetch("/api/world/kits", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson<PublishedKit>(res);
  },
  republish: async (
    id: string,
    body: { title?: string; summary?: string; expires_in_days?: number | null } = {},
  ): Promise<PublishedKit> => {
    const res = await fetch(`/api/world/kits/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson<PublishedKit>(res);
  },
  revoke: async (id: string): Promise<{ kit: PublishedKit; note: string }> => {
    const res = await fetch(`/api/world/kits/${id}`, { method: "DELETE" });
    return parseJson<{ kit: PublishedKit; note: string }>(res);
  },
  preview: async (kit: string): Promise<ResolvedKitPreview> => {
    const res = await fetch("/api/world/kits/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kit }),
    });
    return parseJson<ResolvedKitPreview>(res);
  },
  installRef: async (body: {
    kit?: string;
    snapshot?: PublicKitPreview;
    trust_stdio_commands?: boolean;
    accepted_stdio_commands?: string[];
    trust_schedule_actions?: boolean;
    accepted_schedule_actions?: string[];
  }): Promise<InstallKitResult> => {
    const res = await fetch("/api/world/kits/install", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson<InstallKitResult>(res);
  },
  install: async (
    token: string,
    options: {
      trust_stdio_commands?: boolean;
      accepted_stdio_commands?: string[];
      trust_schedule_actions?: boolean;
      accepted_schedule_actions?: string[];
    } = {},
  ): Promise<InstallKitResult> => {
    const res = await fetch(`/api/world/kits/${encodeURIComponent(token)}/install`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options),
    });
    return parseJson<InstallKitResult>(res);
  },
};

export interface MarketplaceListParams {
  q?: string;
  kind?: "all" | MarketplaceKind;
  category?: string;
  source?: "all" | MarketplaceItemSource;
  sort?: MarketplaceSort;
}

function marketplaceSearchParams(params: MarketplaceListParams = {}): string {
  const qs = new URLSearchParams();
  if (params.q?.trim()) qs.set("q", params.q.trim());
  if (params.kind && params.kind !== "all") qs.set("kind", params.kind);
  if (params.category && params.category !== "all") qs.set("category", params.category);
  if (params.source && params.source !== "all") qs.set("source", params.source);
  if (params.sort && params.sort !== "featured") qs.set("sort", params.sort);
  const text = qs.toString();
  return text ? `?${text}` : "";
}

export async function loadPublicMarketplace(params: MarketplaceListParams = {}): Promise<MarketplaceItem[]> {
  const api = process.env.API_URL || "http://localhost:8081";
  try {
    const res = await fetch(`${api}/api/world/marketplace${marketplaceSearchParams(params)}`, { cache: "no-store" });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: MarketplaceItem[] };
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

export const marketplaceApi = {
  list: async (params: MarketplaceListParams = {}): Promise<MarketplaceItem[]> => {
    const res = await fetch(`/api/world/marketplace${marketplaceSearchParams(params)}`, { cache: "no-store" });
    const data = await parseJson<{ items: MarketplaceItem[] }>(res);
    return data.items;
  },
  get: async (id: string): Promise<MarketplaceItemDetail> => {
    const res = await fetch(`/api/world/marketplace/${encodeURIComponent(id)}`, { cache: "no-store" });
    return parseJson<MarketplaceItemDetail>(res);
  },
  submit: async (
    kitId: string,
    body: { category: string; tags: string[]; author_display_name?: string | null },
  ): Promise<PublishedKit> => {
    const res = await fetch(`/api/world/kits/${kitId}/marketplace/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return parseJson<PublishedKit>(res);
  },
  withdraw: async (kitId: string): Promise<PublishedKit> => {
    const res = await fetch(`/api/world/kits/${kitId}/marketplace/withdraw`, { method: "POST" });
    return parseJson<PublishedKit>(res);
  },
  adminSubmissions: async (): Promise<AdminMarketplaceSubmission[]> => {
    const res = await fetch("/api/world/admin/marketplace/submissions", { cache: "no-store" });
    const data = await parseJson<{ submissions: AdminMarketplaceSubmission[] }>(res);
    return data.submissions;
  },
  adminDecide: async (
    kitId: string,
    decision: MarketplaceDecision,
    note?: string,
  ): Promise<AdminMarketplaceSubmission> => {
    const res = await fetch(`/api/world/admin/marketplace/submissions/${kitId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision, note: note?.trim() || undefined }),
    });
    return parseJson<AdminMarketplaceSubmission>(res);
  },
};
