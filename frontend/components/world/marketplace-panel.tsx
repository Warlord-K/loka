"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowSquareOut,
  BookOpen,
  Check,
  Copy,
  Key,
  MagnifyingGlass,
  Package,
  PaperPlaneTilt,
  Plug,
  Quotes,
  Robot,
  ShieldCheck,
  Star,
  Storefront,
  Terminal,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import {
  kitsApi,
  marketplaceApi,
  openKitInstall,
  type AdminMarketplaceSubmission,
  type MarketplaceDecision,
  type MarketplaceItem,
  type MarketplaceKind,
  type MarketplaceSafetyTier,
  type MarketplaceSort,
  type PublishedKit,
} from "@/lib/kits";
import { qk } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { worldApi } from "@/lib/world";
import { EmptyState } from "./settings-shell";
import { WSelect } from "./controls";
import { Shimmer } from "./shimmer";
import {
  BTN_DANGER_GHOST,
  BTN_PRIMARY,
  BTN_PRIMARY_SM,
  BTN_SECONDARY,
  BTN_SECONDARY_SM,
  INPUT,
  ITEM_CARD,
  MODAL,
  SCRIM,
} from "./styles";
import { MAIN_TARGET, sendQuote } from "./quote";
import { requestSetup } from "./setup-hint";
import { SOLO } from "@/lib/edition";
const CATEGORIES: Array<{ id: string; label: string }> = [
  { id: "engineering", label: "Engineering" },
  { id: "productivity", label: "Productivity" },
  { id: "communication", label: "Communication" },
  { id: "data", label: "Data" },
  { id: "design", label: "Design" },
  { id: "research", label: "Research" },
  { id: "automation", label: "Automation" },
];

const KIND_FILTERS: Array<{ id: "all" | MarketplaceKind; label: string }> = [
  { id: "all", label: "All" },
  { id: "skill", label: "Skills" },
  { id: "mcp_server", label: "MCP tools" },
  { id: "agent", label: "Agents" },
  { id: "team", label: "Teams" },
];

function KindIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  if (kind === "skill") return <BookOpen size={size} weight="duotone" />;
  if (kind === "mcp_server") return <Plug size={size} weight="duotone" />;
  if (kind === "team") return <UsersThree size={size} weight="duotone" />;
  return <Robot size={size} weight="duotone" />;
}

function kindText(kind: string): string {
  if (kind === "skill") return "Skill";
  if (kind === "mcp_server") return "MCP tool";
  if (kind === "team") return "Team setup";
  return "Agent setup";
}

function SafetyBadge({ tier, label }: { tier: MarketplaceSafetyTier; label: string }) {
  const tone =
    tier === "runs_local_commands"
      ? "text-w-warn"
      : tier === "needs_auth"
        ? "text-w-text2"
        : "text-w-ok";
  const Icon =
    tier === "runs_local_commands" ? Terminal : tier === "needs_auth" ? Key : ShieldCheck;
  return (
    <span className={cn("inline-flex items-center gap-1 text-w-xs font-medium", tone)}>
      <Icon size={13} weight="bold" />
      <span className="truncate">{label}</span>
    </span>
  );
}

function MarketplaceStatusBadge({ status, featured }: { status: string; featured?: boolean }) {
  const map: Record<string, { label: string; cls: string }> = {
    unlisted: { label: "Unlisted", cls: "border-w-line bg-w-sand/70 text-w-muted" },
    pending_review: { label: "Pending review", cls: "border-w-warn/50 bg-w-cream text-w-warn" },
    approved: { label: "Approved", cls: "border-w-ok/50 bg-w-mint/50 text-w-ok" },
    rejected: { label: "Rejected", cls: "border-w-danger/50 bg-w-rose/60 text-w-danger" },
  };
  const info = map[status] ?? map.unlisted;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("rounded border px-1.5 py-0.5 text-w-2xs font-semibold", info.cls)}>
        {info.label}
      </span>
      {featured && (
        <span className="inline-flex items-center gap-0.5 rounded border border-w-gold bg-w-gold/25 px-1.5 py-0.5 text-w-2xs font-semibold text-w-strong">
          <Star size={11} weight="fill" />
          Featured
        </span>
      )}
    </span>
  );
}

export function SubmitMarketplaceDialog({
  kit,
  onClose,
  onSubmitted,
}: {
  kit: PublishedKit;
  onClose: () => void;
  onSubmitted: (updated: PublishedKit) => void;
}) {
  const [category, setCategory] = useState(kit.marketplace_category || "engineering");
  const [tagsText, setTagsText] = useState((kit.marketplace_tags ?? []).join(", "));
  const [authorName, setAuthorName] = useState(kit.author_display_name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const updated = await marketplaceApi.submit(kit.id, {
        category,
        tags,
        author_display_name: authorName.trim() || undefined,
      });
      onSubmitted(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit to Marketplace.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={SCRIM} onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className={cn(MODAL, "w-full max-w-md space-y-4 p-5")}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-w-base font-bold text-w-strong">Submit to Loka Marketplace</h3>
            <p className="mt-0.5 text-w-xs text-w-muted">
              {kit.title} ({kindText(kit.kind)} v{kit.version}) will be scanned for secrets and queued for review.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-md p-1 text-w-muted hover:bg-w-sand hover:text-w-strong"
          >
            <X size={16} />
          </button>
        </div>

        <label className="block space-y-1">
          <span className="text-w-xs font-semibold text-w-strong">Category</span>
          <WSelect ariaLabel="Category" value={category} onChange={setCategory} className="w-full" options={CATEGORIES.map((c) => ({ value: c.id, label: c.label }))} />
        </label>

        <label className="block space-y-1">
          <span className="text-w-xs font-semibold text-w-strong">Tags (comma separated, up to 8)</span>
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="code-review, release, checklist"
            className={cn(INPUT, "w-full")}
          />
        </label>

        <label className="block space-y-1">
          <span className="text-w-xs font-semibold text-w-strong">Public author name (optional)</span>
          <input
            type="text"
            value={authorName}
            onChange={(e) => setAuthorName(e.target.value)}
            placeholder="Your display name (never an email)"
            className={cn(INPUT, "w-full")}
          />
        </label>

        {error && (
          <p role="alert" className="rounded-lg border-2 border-w-danger/60 bg-w-rose/60 px-3 py-2 text-w-xs font-medium text-w-danger">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={BTN_PRIMARY}>
            <PaperPlaneTilt size={14} weight="bold" />
            {busy ? "Submitting..." : "Submit for review"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function MarketplaceReviewQueue() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"pending_review" | "approved" | "rejected" | "all">("pending_review");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: submissions = [], isLoading, isError, refetch } = useQuery({
    queryKey: qk.adminMarketplace(),
    queryFn: () => marketplaceApi.adminSubmissions(),
  });

  const filtered = useMemo(() => {
    if (filter === "all") return submissions;
    return submissions.filter((s) => s.marketplace_status === filter);
  }, [submissions, filter]);

  const pendingCount = useMemo(
    () => submissions.filter((s) => s.marketplace_status === "pending_review").length,
    [submissions],
  );

  const decide = async (sub: AdminMarketplaceSubmission, decision: MarketplaceDecision) => {
    setError(null);
    setNotice(null);
    setBusyId(sub.id);
    try {
      const updated = await marketplaceApi.adminDecide(sub.id, decision, notes[sub.id]);
      queryClient.setQueryData<AdminMarketplaceSubmission[]>(qk.adminMarketplace(), (prev) =>
        prev ? prev.map((x) => (x.id === sub.id ? updated : x)) : [updated],
      );
      void queryClient.invalidateQueries({ queryKey: ["world", "marketplace"] });
      setNotice(`Updated "${updated.title}": ${decision}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record review decision.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["pending_review", `Pending (${pendingCount})`],
              ["approved", "Approved"],
              ["rejected", "Rejected"],
              ["all", "All"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={cn(
                "rounded-md border px-2.5 py-1 text-w-xs font-semibold transition-colors",
                filter === id
                  ? "border-w-ink bg-w-strong text-w-paper"
                  : "border-w-line bg-w-card text-w-text2 hover:border-w-ink/50",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => void refetch()} className={BTN_SECONDARY_SM}>
          Refresh queue
        </button>
      </div>

      {notice && (
        <p className="rounded-lg border-2 border-w-ok/50 bg-w-mint/45 px-3 py-2 text-w-xs font-medium text-w-strong">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border-2 border-w-danger/60 bg-w-rose/60 px-3 py-2 text-w-xs font-medium text-w-danger">
          {error}
        </p>
      )}

      {isLoading ? (
        <p className="text-w-xs text-w-muted">
          <Shimmer>Loading Marketplace review queue</Shimmer>
        </p>
      ) : isError ? (
        <div className={cn(ITEM_CARD, "p-4 text-w-sm text-w-text2")}>
          <p>Review queue could not load.</p>
          <button type="button" onClick={() => void refetch()} className={cn(BTN_SECONDARY_SM, "mt-2")}>
            Try again
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title="Queue is clear"
          description="No Marketplace submissions match this filter right now."
        />
      ) : (
        <div className="space-y-3">
          {filtered.map((sub) => {
            const expanded = expandedId === sub.id;
            const busy = busyId === sub.id;
            return (
              <div key={sub.id} className={cn(ITEM_CARD, "space-y-3 p-4")}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-w-xs text-w-muted">
                      <span className="inline-flex items-center gap-1 font-semibold text-w-strong">
                        <KindIcon kind={sub.kind} />
                        {kindText(sub.kind)} v{sub.version}
                      </span>
                      <MarketplaceStatusBadge
                        status={sub.marketplace_status}
                        featured={sub.marketplace_featured}
                      />
                      {sub.marketplace_category && (
                        <span className="capitalize">{sub.marketplace_category}</span>
                      )}
                    </div>
                    <h4 className="text-w-base font-bold text-w-strong">{sub.title}</h4>
                    <p className="text-w-xs text-w-text2">{sub.summary}</p>
                    <div className="flex flex-wrap items-center gap-3 pt-0.5 text-w-xs text-w-muted">
                      <span>Author: {sub.author_display_name}</span>
                      {sub.org_name && <span>Org: {sub.org_name}</span>}
                      <span>
                        Secret scan:{" "}
                        <strong className={sub.scan_report.blocked ? "text-w-danger" : "text-w-ok"}>
                          {sub.scan_report.blocked
                            ? `Blocked (${sub.scan_report.findings_count})`
                            : "Clean"}
                        </strong>
                      </span>
                      <SafetyBadge tier={sub.safety_tier} label={sub.safety_label} />
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : sub.id)}
                      className={BTN_SECONDARY_SM}
                    >
                      {expanded ? "Hide snapshot" : "Inspect snapshot"}
                    </button>
                    <a
                      href={`/kit/${sub.token}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={BTN_SECONDARY_SM}
                    >
                      Preview
                      <ArrowSquareOut size={12} weight="bold" />
                    </a>
                  </div>
                </div>

                {expanded && (
                  <div className="space-y-3 rounded-lg border border-w-line bg-w-paper p-3 text-w-xs">
                    {sub.stdio_commands.length > 0 && (
                      <div>
                        <p className="font-semibold text-w-warn">Local stdio commands</p>
                        <ul className="mt-1 space-y-1 font-mono text-w-2xs text-w-strong">
                          {sub.stdio_commands.map((c) => (
                            <li key={`${c.server_name}:${c.display}`}>
                              {c.server_name}: {c.display}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {sub.schedule_actions.length > 0 && (
                      <div>
                        <p className="font-semibold text-w-warn">Scheduled actions</p>
                        <ul className="mt-1 space-y-1 font-mono text-w-2xs text-w-strong">
                          {sub.schedule_actions.map((a) => (
                            <li key={`${a.schedule_name}:${a.display}`}>
                              {a.schedule_name}: {a.display}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {sub.manifest.skills.length > 0 && (
                      <div>
                        <p className="font-semibold text-w-strong">
                          Skills ({sub.manifest.skills.length})
                        </p>
                        <div className="mt-1 space-y-2">
                          {sub.manifest.skills.map((sk) => (
                            <div key={sk.id} className="rounded border border-w-line bg-w-card p-2">
                              <p className="font-semibold text-w-strong">{sk.name}</p>
                              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-w-2xs text-w-text2">
                                {sk.body}
                              </pre>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {sub.manifest.agents.length > 0 && (
                      <div>
                        <p className="font-semibold text-w-strong">
                          Agents ({sub.manifest.agents.length})
                        </p>
                        <ul className="mt-1 space-y-1 text-w-text2">
                          {sub.manifest.agents.map((a) => (
                            <li key={a.id}>
                              <strong>{a.name}</strong> (@{a.slug}) - {a.persona || a.expertise || a.role}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 border-t border-w-line pt-3">
                  <input
                    type="text"
                    value={notes[sub.id] ?? sub.marketplace_review_note ?? ""}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [sub.id]: e.target.value }))}
                    placeholder="Optional review note (shown to submitter if rejected)"
                    className={cn(INPUT, "min-w-48 flex-1")}
                  />
                  {sub.marketplace_status !== "approved" && (
                    <button
                      type="button"
                      disabled={busy || Boolean(sub.revoked_at)}
                      onClick={() => void decide(sub, "approve")}
                      className={BTN_PRIMARY_SM}
                    >
                      Approve
                    </button>
                  )}
                  {sub.marketplace_status !== "rejected" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(sub, "reject")}
                      className={BTN_DANGER_GHOST}
                    >
                      Reject
                    </button>
                  )}
                  {sub.marketplace_status === "approved" && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void decide(sub, sub.marketplace_featured ? "unfeature" : "feature")}
                        className={BTN_SECONDARY_SM}
                      >
                        <Star size={12} weight={sub.marketplace_featured ? "fill" : "regular"} />
                        {sub.marketplace_featured ? "Unfeature" : "Feature"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void decide(sub, "unlist")}
                        className={BTN_SECONDARY_SM}
                      >
                        Unlist
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function MarketplacePanel({
  pane = false,
  isInstanceAdmin = false,
  canWrite = true,
  onClose,
}: {
  pane?: boolean;
  isInstanceAdmin?: boolean;
  canWrite?: boolean;
  onClose?: () => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"browse" | "mine" | "review">("browse");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | MarketplaceKind>("all");
  const [source, setSource] = useState<"all" | "official" | "community">("all");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<MarketplaceSort>("featured");
  const [selected, setSelected] = useState<MarketplaceItem | null>(null);
  const [installingSlug, setInstallingSlug] = useState<string | null>(null);
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [copiedRef, setCopiedRef] = useState<string | null>(null);
  const [submittingKit, setSubmittingKit] = useState<PublishedKit | null>(null);
  const [selectedSkillId, setSelectedSkillId] = useState("");
  const [skillTitle, setSkillTitle] = useState("");
  const [skillSummary, setSkillSummary] = useState("");
  const [publishingSkill, setPublishingSkill] = useState(false);
  const [mineNotice, setMineNotice] = useState<string | null>(null);
  const [mineError, setMineError] = useState<string | null>(null);

  const listKey = useMemo(
    () => JSON.stringify({ q: query.trim(), kind, source, category, sort }),
    [query, kind, source, category, sort],
  );

  const marketplaceQuery = useQuery({
    queryKey: qk.marketplace(listKey),
    queryFn: () =>
      marketplaceApi.list({
        q: query.trim() || undefined,
        kind,
        source,
        category: category === "all" ? undefined : category,
        sort,
      }),
    staleTime: 30_000,
  });

  const catalogQuery = useQuery({
    queryKey: qk.kitCatalog(),
    queryFn: () => worldApi.kitCatalog(),
    staleTime: 60_000,
  });

  const myKitsQuery = useQuery({
    queryKey: qk.sharedKits(),
    queryFn: () => kitsApi.list(),
    enabled: tab === "mine",
  });

  const skillsQuery = useQuery({
    queryKey: qk.skillLibrary(),
    queryFn: () => worldApi.skillLibrary(),
    enabled: tab === "mine",
  });

  const detailQuery = useQuery({
    queryKey: ["world", "marketplace", "detail", selected?.id ?? ""],
    queryFn: () => marketplaceApi.get(selected!.id),
    enabled: Boolean(selected),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  const installedBySlug = useMemo(() => {
    const map = new Map<string, { installed: boolean; missingKeys: string[]; isOauth: boolean }>();
    for (const entry of catalogQuery.data ?? []) {
      map.set(entry.slug, {
        installed: entry.installed,
        missingKeys: entry.missing_keys,
        isOauth: entry.auth_kind === "oauth",
      });
    }
    return map;
  }, [catalogQuery.data]);

  const copyRef = async (ref: string) => {
    try {
      await navigator.clipboard.writeText(ref);
      setCopiedRef(ref);
      window.setTimeout(() => setCopiedRef((cur) => (cur === ref ? null : cur)), 1800);
    } catch {}
  };

  const installOfficial = async (item: MarketplaceItem) => {
    if (!item.slug) return;
    setInstallError(null);
    setInstallNotice(null);
    setInstallingSlug(item.slug);
    try {
      const res = await worldApi.installCatalogItem(item.slug, {});
      setInstallNotice(res.message);
      void queryClient.invalidateQueries({ queryKey: qk.kitCatalog() });
      void queryClient.invalidateQueries({ queryKey: qk.skillLibrary() });
      void queryClient.invalidateQueries({ queryKey: qk.mcpLibrary() });
      void queryClient.invalidateQueries({ queryKey: ["world", "marketplace"] });
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : "Could not install item.");
    } finally {
      setInstallingSlug(null);
    }
  };

  const publishSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSkillId) return;
    setMineError(null);
    setMineNotice(null);
    setPublishingSkill(true);
    try {
      const published = await kitsApi.publish({
        kind: "skill",
        skill_id: selectedSkillId,
        title: skillTitle.trim() || undefined,
        summary: skillSummary.trim() || undefined,
      });
      queryClient.setQueryData<PublishedKit[]>(qk.sharedKits(), (prev) =>
        prev ? [published, ...prev] : [published],
      );
      setSelectedSkillId("");
      setSkillTitle("");
      setSkillSummary("");
      setMineNotice(SOLO ? `Published skill kit "${published.title}".` : `Published skill kit "${published.title}". Click Submit to Marketplace to queue it for review.`);
    } catch (err) {
      setMineError(err instanceof Error ? err.message : "Could not publish skill.");
    } finally {
      setPublishingSkill(false);
    }
  };

  const withdrawKit = async (kit: PublishedKit) => {
    setMineError(null);
    setMineNotice(null);
    try {
      const updated = await marketplaceApi.withdraw(kit.id);
      queryClient.setQueryData<PublishedKit[]>(qk.sharedKits(), (prev) =>
        prev ? prev.map((x) => (x.id === kit.id ? updated : x)) : [updated],
      );
      void queryClient.invalidateQueries({ queryKey: ["world", "marketplace"] });
      setMineNotice(`Withdrew "${updated.title}" from the public Marketplace.`);
    } catch (err) {
      setMineError(err instanceof Error ? err.message : "Could not withdraw kit.");
    }
  };

  const items = marketplaceQuery.data ?? [];

  return (
    <div className={cn("flex h-full min-h-0 flex-col bg-w-paper text-w-text", !pane && "rounded-xl border-2 border-w-line")}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-w-line bg-w-card/70 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <Storefront size={20} weight="duotone" className="text-w-link" />
          <div>
            <h2 className="text-w-base font-bold text-w-strong">Marketplace</h2>
            <p className="text-w-xs text-w-muted">
              Official Loka tools and reviewed community skills, agents, and teams.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!SOLO && (
            <a
              href="/marketplace"
              target="_blank"
              rel="noopener noreferrer"
              className={BTN_SECONDARY_SM}
            >
              Public page
              <ArrowSquareOut size={12} weight="bold" />
            </a>
          )}
          {onClose && (
            <button
              type="button"
              aria-label="Close Marketplace"
              onClick={onClose}
              className="rounded-md p-1 text-w-muted hover:bg-w-sand hover:text-w-strong"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-w-line bg-w-card/40 px-5 py-2">
        <button
          type="button"
          onClick={() => setTab("browse")}
          className={cn(
            "rounded-md px-3 py-1.5 text-w-xs font-semibold transition-colors",
            tab === "browse" ? "bg-w-strong text-w-paper" : "text-w-text2 hover:bg-w-sand",
          )}
        >
          Browse
        </button>
        {canWrite && (
          <button
            type="button"
            onClick={() => setTab("mine")}
            className={cn(
              "rounded-md px-3 py-1.5 text-w-xs font-semibold transition-colors",
              tab === "mine" ? "bg-w-strong text-w-paper" : "text-w-text2 hover:bg-w-sand",
            )}
          >
            {SOLO ? "My setups" : "Submit & My setups"}
          </button>
        )}
        {isInstanceAdmin && (
          <button
            type="button"
            onClick={() => setTab("review")}
            className={cn(
              "rounded-md px-3 py-1.5 text-w-xs font-semibold transition-colors",
              tab === "review" ? "bg-w-strong text-w-paper" : "text-w-text2 hover:bg-w-sand",
            )}
          >
            Review Queue
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {tab === "browse" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-56 flex-1">
                <MagnifyingGlass
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-w-muted"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search skills, MCP tools, agents, teams..."
                  className={cn(INPUT, "w-full pl-9")}
                />
              </label>
              <WSelect ariaLabel="Category" value={category} onChange={setCategory} options={[{ value: "all", label: "All categories" }, ...CATEGORIES.map((c) => ({ value: c.id, label: c.label }))]} />
              <WSelect
                ariaLabel="Source"
                value={source}
                onChange={(v) => setSource(v as "all" | "official" | "community")}
                options={[
                  { value: "all", label: "All sources" },
                  { value: "official", label: "Official" },
                  { value: "community", label: "Community" },
                ]}
              />
              <WSelect
                ariaLabel="Sort"
                value={sort}
                onChange={(v) => setSort(v as MarketplaceSort)}
                options={[
                  { value: "featured", label: "Featured" },
                  { value: "popular", label: "Popular" },
                  { value: "newest", label: "Newest" },
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {KIND_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setKind(f.id)}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-w-xs font-semibold transition-colors",
                    kind === f.id
                      ? "border-w-ink bg-w-strong text-w-paper"
                      : "border-w-line bg-w-card text-w-text2 hover:border-w-ink/50",
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {marketplaceQuery.isLoading ? (
              <p className="text-w-xs text-w-muted">
                <Shimmer>Loading Marketplace</Shimmer>
              </p>
            ) : items.length === 0 ? (
              <EmptyState
                icon={Package}
                title="No matching items"
                description="Try clearing your filters or switching to All sources."
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {items.map((item) => {
                  const officialState = item.slug ? installedBySlug.get(item.slug) : undefined;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setInstallNotice(null);
                        setInstallError(null);
                        setSelected(item);
                      }}
                      className={cn(
                        ITEM_CARD,
                        "flex flex-col justify-between p-4 text-left transition-colors hover:border-w-ink/60",
                      )}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 text-w-2xs text-w-muted">
                          <span className="inline-flex items-center gap-1 font-semibold text-w-strong">
                            <KindIcon kind={item.kind} />
                            {kindText(item.kind)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            {officialState?.installed && (
                              <span className="rounded border border-w-ok/50 bg-w-mint/50 px-1.5 py-0.5 font-semibold text-w-ok">
                                Installed
                              </span>
                            )}
                            <span
                              className={cn(
                                "rounded px-1.5 py-0.5 font-semibold",
                                item.source === "official"
                                  ? "bg-w-strong text-w-paper"
                                  : "border border-w-line bg-w-sand/70 text-w-text2",
                              )}
                            >
                              {item.source === "official" ? "Official" : "Community"}
                            </span>
                          </span>
                        </div>
                        <p className="mt-2 text-w-sm font-bold text-w-strong">{item.title}</p>
                        <p className="mt-1 line-clamp-2 text-w-xs leading-relaxed text-w-text2">
                          {item.summary}
                        </p>
                      </div>
                      <div className="mt-3 space-y-1.5 border-t border-w-line pt-2.5">
                        <SafetyBadge tier={item.safety_tier} label={item.safety_label} />
                        <div className="flex items-center justify-between text-w-2xs text-w-muted">
                          <span className="truncate">By {item.author}</span>
                          <span className="shrink-0 tabular-nums">
                            {item.install_count} {item.install_count === 1 ? "install" : "installs"}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === "mine" && (
          <div className="space-y-5">
            <form onSubmit={publishSkill} className={cn(ITEM_CARD, "space-y-3 p-4")}>
              <div>
                <h3 className="text-w-sm font-bold text-w-strong">Publish a standalone skill</h3>
                <p className="mt-0.5 text-w-xs text-w-muted">
                  {SOLO ? "Snapshot one of your installed skills into an unlisted shareable kit." : "Snapshot one of your installed skills into an unlisted shareable kit, then optionally submit it to the public Marketplace."}
                </p>
              </div>
              <div className="grid gap-2.5 md:grid-cols-3">
                <WSelect
                  ariaLabel="Skill"
                  value={selectedSkillId}
                  placeholder="Choose an installed skill"
                  onChange={(id) => {
                    setSelectedSkillId(id);
                    const found = skillsQuery.data?.find((s) => s.id === id);
                    if (found) {
                      setSkillTitle(found.name);
                      setSkillSummary(found.description);
                    }
                  }}
                  options={(skillsQuery.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
                />
                <input
                  type="text"
                  value={skillTitle}
                  onChange={(e) => setSkillTitle(e.target.value)}
                  placeholder="Kit title (optional)"
                  className={INPUT}
                />
                <input
                  type="text"
                  value={skillSummary}
                  onChange={(e) => setSkillSummary(e.target.value)}
                  placeholder="Short summary (optional)"
                  className={INPUT}
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!selectedSkillId || publishingSkill}
                  className={BTN_PRIMARY_SM}
                >
                  <BookOpen size={13} weight="bold" />
                  {publishingSkill ? "Publishing..." : "Publish skill setup"}
                </button>
              </div>
            </form>

            {mineNotice && (
              <p className="rounded-lg border-2 border-w-ok/50 bg-w-mint/45 px-3 py-2 text-w-xs font-medium text-w-strong">
                {mineNotice}
              </p>
            )}
            {mineError && (
              <p role="alert" className="rounded-lg border-2 border-w-danger/60 bg-w-rose/60 px-3 py-2 text-w-xs font-medium text-w-danger">
                {mineError}
              </p>
            )}

            <div className="space-y-3">
              <h3 className="text-w-sm font-bold text-w-strong">Your published setups</h3>
              {myKitsQuery.isLoading ? (
                <p className="text-w-xs text-w-muted">
                  <Shimmer>Loading your published setups</Shimmer>
                </p>
              ) : (myKitsQuery.data ?? []).length === 0 ? (
                <EmptyState
                  icon={Package}
                  title="No published setups yet"
                  description="Publish a skill above, or click Share setup on any agent or team."
                />
              ) : (
                (myKitsQuery.data ?? []).map((kit) => {
                  const revoked = Boolean(kit.revoked_at);
                  return (
                    <div key={kit.id} className={cn(ITEM_CARD, "flex flex-wrap items-center justify-between gap-3 p-4")}>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-w-xs text-w-muted">
                          <span className="inline-flex items-center gap-1 font-semibold text-w-strong">
                            <KindIcon kind={kit.kind} />
                            {kindText(kit.kind)} v{kit.version}
                          </span>
                          <MarketplaceStatusBadge
                            status={kit.marketplace_status}
                            featured={kit.marketplace_featured}
                          />
                          {revoked && (
                            <span className="rounded border border-w-danger/50 bg-w-rose/60 px-1.5 py-0.5 text-w-2xs font-semibold text-w-danger">
                              Revoked
                            </span>
                          )}
                        </div>
                        <p className="text-w-sm font-bold text-w-strong">{kit.title}</p>
                        {kit.summary && <p className="text-w-xs text-w-text2">{kit.summary}</p>}
                        {kit.marketplace_status === "rejected" && kit.marketplace_review_note && (
                          <p className="text-w-xs font-medium text-w-danger">
                            Reviewer note: {kit.marketplace_review_note}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!SOLO && !revoked && (kit.marketplace_status === "unlisted" || kit.marketplace_status === "rejected") && (
                          <button
                            type="button"
                            onClick={() => setSubmittingKit(kit)}
                            className={BTN_PRIMARY_SM}
                          >
                            <PaperPlaneTilt size={12} weight="bold" />
                            Submit to Marketplace
                          </button>
                        )}
                        {!SOLO && !revoked && (kit.marketplace_status === "pending_review" || kit.marketplace_status === "approved") && (
                          <button
                            type="button"
                            onClick={() => void withdrawKit(kit)}
                            className={BTN_SECONDARY_SM}
                          >
                            Withdraw
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void copyRef(`kit:${kit.token}`)}
                          className={BTN_SECONDARY_SM}
                        >
                          {copiedRef === `kit:${kit.token}` ? <Check size={12} weight="bold" /> : <Copy size={12} />}
                          {copiedRef === `kit:${kit.token}` ? "Copied ref" : "Copy ref"}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {tab === "review" && isInstanceAdmin && <MarketplaceReviewQueue />}
      </div>

      {selected && (
        <div className={SCRIM} onClick={() => setSelected(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={selected.title}
            onClick={(e) => e.stopPropagation()}
            className={cn(MODAL, "flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden")}
          >
            <div className="flex items-start justify-between gap-3 border-b border-w-line p-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-w-xs text-w-muted">
                  <span className="inline-flex items-center gap-1 font-semibold text-w-strong">
                    <KindIcon kind={selected.kind} />
                    {kindText(selected.kind)}
                  </span>
                  <span>·</span>
                  <span>{selected.source === "official" ? "Official" : `Community by ${selected.author}`}</span>
                  <span>·</span>
                  <span className="capitalize">{selected.category}</span>
                </div>
                <h3 className="mt-1.5 text-w-lg font-bold text-w-strong">{selected.title}</h3>
                <p className="mt-1 text-w-xs leading-relaxed text-w-text2">{selected.summary}</p>
              </div>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setSelected(null)}
                className="rounded-md p-1 text-w-muted hover:bg-w-sand hover:text-w-strong"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="rounded-lg border border-w-line bg-w-paper p-3.5">
                <SafetyBadge tier={selected.safety_tier} label={selected.safety_label} />
                {selected.required_keys.length > 0 && (
                  <p className="mt-1.5 font-mono text-w-2xs text-w-text2">
                    Required keys: {selected.required_keys.join(", ")}
                  </p>
                )}
              </div>

              {detailQuery.isLoading ? (
                <p className="text-w-xs text-w-muted">
                  <Shimmer>Loading details</Shimmer>
                </p>
              ) : (
                <>
                  {detailQuery.data?.skill_markdown && (
                    <div>
                      <p className="text-w-xs font-semibold text-w-strong">Skill instructions</p>
                      <pre className="mt-1.5 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-w-line bg-w-paper p-3 font-mono text-w-2xs text-w-text2">
                        {detailQuery.data.skill_markdown}
                      </pre>
                    </div>
                  )}
                  {detailQuery.data?.install_spec && selected.kind === "mcp_server" && (
                    <div>
                      <p className="text-w-xs font-semibold text-w-strong">MCP specification</p>
                      <pre className="mt-1.5 max-h-52 overflow-auto rounded-lg border border-w-line bg-w-paper p-3 font-mono text-w-2xs text-w-text2">
                        {JSON.stringify(detailQuery.data.install_spec, null, 2)}
                      </pre>
                    </div>
                  )}
                  {detailQuery.data?.kit_preview && (
                    <div className="space-y-3">
                      {detailQuery.data.kit_preview.stdio_commands.length > 0 && (
                        <div className="rounded-lg border border-w-warn/50 bg-w-cream p-3">
                          <p className="text-w-xs font-semibold text-w-warn">Local stdio commands</p>
                          <ul className="mt-1 space-y-1 font-mono text-w-2xs text-w-strong">
                            {detailQuery.data.kit_preview.stdio_commands.map((cmd) => (
                              <li key={`${cmd.server_name}:${cmd.display}`}>
                                {cmd.server_name}: {cmd.display}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {detailQuery.data.kit_preview.manifest.agents.length > 0 && (
                        <div>
                          <p className="text-w-xs font-semibold text-w-strong">
                            Agents ({detailQuery.data.kit_preview.manifest.agents.length})
                          </p>
                          <ul className="mt-1.5 space-y-1.5">
                            {detailQuery.data.kit_preview.manifest.agents.map((a) => (
                              <li key={a.id} className="rounded-lg border border-w-line bg-w-paper px-3 py-2 text-w-xs">
                                <span className="font-semibold text-w-strong">
                                  {a.avatar_emoji} {a.name}
                                </span>
                                {a.persona && <p className="mt-0.5 line-clamp-2 text-w-muted">{a.persona}</p>}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {installNotice && (
                <p className="rounded-lg border-2 border-w-ok/50 bg-w-mint/45 px-3 py-2 text-w-xs font-medium text-w-strong">
                  {installNotice}
                </p>
              )}
              {installError && (
                <p role="alert" className="rounded-lg border-2 border-w-danger/60 bg-w-rose/60 px-3 py-2 text-w-xs font-medium text-w-danger">
                  {installError}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-w-line bg-w-card/70 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void copyRef(selected.canonical_ref)}
                  className={BTN_SECONDARY_SM}
                >
                  {copiedRef === selected.canonical_ref ? <Check size={12} weight="bold" /> : <Copy size={12} />}
                  {copiedRef === selected.canonical_ref ? "Copied" : `Copy ${selected.canonical_ref}`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    sendQuote(MAIN_TARGET, {
                      text: selected.canonical_ref,
                      label: selected.title,
                      source: selected.canonical_ref,
                    });
                    setSelected(null);
                  }}
                  className={BTN_SECONDARY_SM}
                >
                  <Quotes size={12} weight="bold" />
                  Quote to chat
                </button>
              </div>
              <div className="flex items-center gap-2">
                {selected.token ? (
                  <button
                    type="button"
                    onClick={() => {
                      const token = selected.token!;
                      setSelected(null);
                      openKitInstall(token);
                    }}
                    className={BTN_PRIMARY_SM}
                  >
                    Preview &amp; install
                  </button>
                ) : selected.slug ? (
                  (() => {
                    const state = installedBySlug.get(selected.slug);
                    if (state?.installed) {
                      return (
                        <span className="inline-flex items-center gap-1 rounded-md border border-w-ok/50 bg-w-mint/50 px-3 py-1.5 text-w-xs font-semibold text-w-ok">
                          <Check size={13} weight="bold" />
                          Installed
                        </span>
                      );
                    }
                    if (state?.isOauth) {
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setSelected(null);
                            requestSetup("connections");
                          }}
                          className={BTN_PRIMARY_SM}
                        >
                          Connect account
                        </button>
                      );
                    }
                    if ((state?.missingKeys.length ?? 0) > 0) {
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            setSelected(null);
                            requestSetup("keys");
                          }}
                          className={BTN_PRIMARY_SM}
                        >
                          Add required keys
                        </button>
                      );
                    }
                    return (
                      <button
                        type="button"
                        disabled={installingSlug === selected.slug}
                        onClick={() => void installOfficial(selected)}
                        className={BTN_PRIMARY_SM}
                      >
                        {installingSlug === selected.slug ? "Installing..." : "Install"}
                      </button>
                    );
                  })()
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}

      {submittingKit && (
        <SubmitMarketplaceDialog
          kit={submittingKit}
          onClose={() => setSubmittingKit(null)}
          onSubmitted={(updated) => {
            queryClient.setQueryData<PublishedKit[]>(qk.sharedKits(), (prev) =>
              prev ? prev.map((x) => (x.id === updated.id ? updated : x)) : [updated],
            );
            setMineNotice(`Submitted "${updated.title}" to the Marketplace review queue.`);
          }}
        />
      )}
    </div>
  );
}
