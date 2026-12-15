"use client";

import { useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  CheckCircle,
  GitMerge,
  GitPullRequest,
  Globe,
  LockSimple,
  Play,
  Record,
  UsersThree,
  XCircle,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import {
  DiscordMark,
  FigmaMark,
  GitHubMark,
  GitLabMark,
  GmailMark,
  GoogleCalendarMark,
  GoogleDocsMark,
  GoogleDriveMark,
  GoogleFormsMark,
  GoogleMeetMark,
  GoogleSheetsMark,
  GoogleSlidesMark,
  LinearMark,
  LoomMark,
  NotionMark,
  SentryMark,
  SlackMark,
  TeamsMark,
  VercelMark,
  XMark,
  YouTubeMark,
  ZoomMark,
} from "../brand-marks";
import { ExternalLink } from "./external-link";
import { SiteIcon } from "./site-icon";
import { EMBED_ARROW_CLASS } from "./report-embed-content";
import { PILL, PILL_DANGER, PILL_NEUTRAL, PILL_OK } from "./styles";

export type LinkMeta = {
  repo?: string;
  number?: number;
  state?: string;
  language?: string;
  stars?: number;
  members?: number;
  online?: number;
  file_kind?: string;
  restricted?: boolean;
};

export type LinkDetail = {
  url: string;
  site: string;
  title: string | null;
  description: string | null;
  image: string | null;
  kind?: string;
  author?: string;
  author_handle?: string;
  author_avatar?: string;
  published_at?: string;
  media_kind?: string;
  meta?: LinkMeta;
};

export type ParsedSite = {
  host: string;
  name: string;
  rest: string;
  branded: boolean;
  path: string;
};

export const PREVIEW_CARD_SURFACE =
  "group/embed @container/link w-full max-w-[min(100%,28rem)] overflow-hidden rounded-xl border-[1.5px] border-w-line2 bg-w-card/95 text-left no-underline shadow-[0_2px_0_rgb(var(--w-line2)/0.85)] transition-[border-color,background-color,box-shadow,transform,translate] duration-150 ease-w-out hover:border-w-ink/60 hover:bg-w-card hover:shadow-[0_2px_0_rgb(var(--w-ink)/0.25)] active:translate-y-px active:shadow-none motion-reduce:transition-colors motion-reduce:translate-none";

const SITE_NAMES: Record<string, string> = {
  "meet.google.com": "Google Meet",
  "docs.google.com": "Google Docs",
  "drive.google.com": "Google Drive",
  "calendar.google.com": "Google Calendar",
  "mail.google.com": "Gmail",
  "zoom.us": "Zoom",
  "teams.microsoft.com": "Microsoft Teams",
  "teams.live.com": "Microsoft Teams",
  "figma.com": "Figma",
  "loom.com": "Loom",
  "github.com": "GitHub",
  "gitlab.com": "GitLab",
  "linear.app": "Linear",
  "notion.so": "Notion",
  "notion.site": "Notion",
  "vercel.com": "Vercel",
  "sentry.io": "Sentry",
  "discord.com": "Discord",
  "discord.gg": "Discord",
  "x.com": "X",
  "twitter.com": "X",
};

const X_STATUS = /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,20})\/status(?:es)?\/(\d+)/i;

export function previewImageSrc(src: string): string {
  if (src.startsWith("/")) return src;
  return `/api/world/embeds/link/image?url=${encodeURIComponent(src)}`;
}

export function compactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(value);
}

export function shortDate(raw?: string | null): string | null {
  if (!raw) return null;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return null;
  const date = new Date(ts);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

export function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
    return `${host}${path}${parsed.search}`.slice(0, 140);
  } catch {
    return url.replace(/^https?:\/\//i, "").slice(0, 140);
  }
}

export function parseLinkSite(url: string): ParsedSite | null {
  try {
    const u = new URL(url);
    const xMatch = url.match(X_STATUS);
    if (xMatch) return { host: "x.com", name: `X · @${xMatch[1]}`, rest: `Post #${xMatch[2]}`, branded: true, path: u.pathname };
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    const named = SITE_NAMES[host] ?? Object.entries(SITE_NAMES).find(([h]) => host.endsWith(`.${h}`))?.[1];
    const rest = `${u.pathname === "/" ? "" : u.pathname}${u.search}`.slice(0, 120);
    return { host: u.hostname, name: named ?? host, rest, branded: Boolean(named), path: u.pathname };
  } catch {
    return null;
  }
}

export function BrandSiteIcon({ host, path, kind, size = 16 }: { host: string; path?: string; kind?: string; size?: number }) {
  if (kind === "google_drive") return <GoogleDriveMark size={size} />;
  if (kind === "google_doc") return <GoogleDocsMark size={size} />;
  if (kind === "google_sheet") return <GoogleSheetsMark size={size} />;
  if (kind === "google_slide") return <GoogleSlidesMark size={size} />;
  if (kind === "google_form") return <GoogleFormsMark size={size} />;
  if (kind === "discord_invite" || kind === "discord_message") return <DiscordMark size={size} />;
  const clean = host.replace(/^www\./, "").toLowerCase();
  const lowerPath = (path ?? "").toLowerCase();
  if (clean === "x.com" || clean === "twitter.com" || clean.endsWith(".x.com") || clean.endsWith(".twitter.com")) {
    return <XMark size={Math.max(12, size - 2)} className="text-w-strong" />;
  }
  if (clean === "github.com" || clean.endsWith(".github.com")) return <GitHubMark size={size} className="text-w-strong" />;
  if (clean === "gitlab.com" || clean.endsWith(".gitlab.com")) return <GitLabMark size={size} />;
  if (clean === "drive.google.com") return <GoogleDriveMark size={size} />;
  if (clean === "docs.google.com") {
    if (lowerPath.startsWith("/spreadsheets/")) return <GoogleSheetsMark size={size} />;
    if (lowerPath.startsWith("/presentation/")) return <GoogleSlidesMark size={size} />;
    if (lowerPath.startsWith("/forms/")) return <GoogleFormsMark size={size} />;
    return <GoogleDocsMark size={size} />;
  }
  if (clean === "meet.google.com") return <GoogleMeetMark size={size} />;
  if (clean === "calendar.google.com") return <GoogleCalendarMark size={size} />;
  if (clean === "mail.google.com") return <GmailMark size={size} />;
  if (clean === "zoom.us" || clean.endsWith(".zoom.us")) return <ZoomMark size={size} />;
  if (clean === "teams.microsoft.com" || clean === "teams.live.com") return <TeamsMark size={size} />;
  if (clean === "figma.com" || clean.endsWith(".figma.com")) return <FigmaMark size={size} />;
  if (clean === "loom.com" || clean.endsWith(".loom.com")) return <LoomMark size={size} />;
  if (clean === "slack.com" || clean.endsWith(".slack.com")) return <SlackMark size={size} />;
  if (clean === "linear.app") return <LinearMark size={size} />;
  if (clean === "notion.so" || clean.endsWith(".notion.site")) return <NotionMark size={size} />;
  if (clean === "vercel.com" || clean.endsWith(".vercel.com")) return <VercelMark size={Math.max(12, size - 2)} className="text-w-strong" />;
  if (clean === "sentry.io" || clean.endsWith(".sentry.io")) return <SentryMark size={size} />;
  if (clean === "discord.com" || clean === "discord.gg" || clean.endsWith(".discord.com")) return <DiscordMark size={size} />;
  if (clean === "youtube.com" || clean === "youtu.be" || clean.endsWith(".youtube.com")) return <YouTubeMark size={size} />;
  return <SiteIcon host={host} size={size} fallback={<Globe size={size} weight="duotone" className="shrink-0 text-w-muted" />} />;
}

function ProxiedAvatar({
  src,
  fallback,
  sizeClass = "h-6 w-6",
}: {
  src?: string | null;
  fallback: ReactNode;
  sizeClass?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  if (!src || failed) {
    return (
      <span className={cn("grid shrink-0 place-items-center overflow-hidden rounded-md border border-w-line bg-w-sand/70 text-w-strong", sizeClass)}>
        {fallback}
      </span>
    );
  }
  return (
    <span className={cn("relative block shrink-0 overflow-hidden rounded-md border border-w-line2/80 bg-w-sand/60", sizeClass)}>
      <img
        src={previewImageSrc(src)}
        alt=""
        loading="lazy"
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        ref={(el) => {
          if (el?.complete && el.naturalWidth > 0 && !loaded) setLoaded(true);
        }}
        className={cn("block h-full w-full object-cover transition-opacity duration-200", loaded ? "opacity-100" : "opacity-0")}
      />
    </span>
  );
}

function SubtleVideoPlayMark() {
  return (
    <span className="pointer-events-none absolute inset-0 grid place-items-center bg-[rgb(var(--w-scrim)/0.1)] transition-colors duration-150 group-hover/embed:bg-[rgb(var(--w-scrim)/0.04)]">
      <span className="grid h-9 w-9 place-items-center rounded-lg bg-[rgb(var(--w-scrim)/0.62)] text-w-onscrim shadow-[0_2px_10px_rgb(0_0_0/0.32)] ring-1 ring-inset ring-w-onscrim/20 backdrop-blur-xs transition-[background-color,color,transform] duration-150 ease-w-press group-hover/embed:scale-105 group-hover/embed:bg-[rgb(var(--w-scrim)/0.78)] motion-reduce:transform-none">
        <Play size={15} weight="fill" className="translate-x-px" />
      </span>
    </span>
  );
}

function XPostCard({
  url,
  detail,
  open,
  instant,
  pictured,
  imageRatio,
  onPictureState,
}: {
  url: string;
  detail: LinkDetail;
  open: boolean;
  instant: boolean;
  pictured: "wait" | "shown" | "failed";
  imageRatio: number | null;
  onPictureState: (state: "shown" | "failed", ratio?: number) => void;
}) {
  const handle = detail.author_handle || detail.title?.match(/@([A-Za-z0-9_]+)/)?.[1] || "";
  const authorName = detail.author || detail.title?.replace(/\s*\(@[^)]+\)\s*$/, "") || (handle ? `@${handle}` : "X");
  const date = shortDate(detail.published_at);
  const isVideo = detail.media_kind === "video";
  const mediaRatio = imageRatio !== null ? Math.min(2.0, Math.max(1.05, imageRatio)) : 1.65;

  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, "block")}
    >
      {detail.image && pictured !== "failed" && (
        <span
          style={{ aspectRatio: String(mediaRatio) }}
          className={cn(
            "relative block max-h-80 w-full shrink-0 overflow-hidden border-b border-w-line/70",
            isVideo ? "bg-w-ink" : pictured !== "shown" ? "bg-w-sand/50" : "bg-w-field",
          )}
        >
          <img
            src={previewImageSrc(detail.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              const el = e.currentTarget;
              onPictureState("shown", el.naturalWidth && el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
            }}
            onError={() => onPictureState("failed")}
            ref={(el) => {
              if (el?.complete && el.naturalWidth && pictured !== "shown") {
                onPictureState("shown", el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
              }
            }}
            className={cn(
              "absolute inset-0 block h-full w-full object-cover duration-300 ease-w-out group-hover/embed:scale-[1.015] motion-reduce:transform-none",
              instant ? "transition-transform" : "transition-[transform,opacity]",
              pictured === "shown" ? "opacity-100" : "opacity-0",
            )}
          />
          {isVideo && pictured === "shown" && <SubtleVideoPlayMark />}
        </span>
      )}
      <span className="flex min-w-0 flex-col gap-2 px-3.5 py-3">
        <span className="flex min-w-0 items-center gap-2">
          <ProxiedAvatar src={detail.author_avatar} fallback={<XMark size={12} />} sizeClass="h-5.5 w-5.5" />
          <span className="min-w-0 flex-1 truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
            {authorName}
          </span>
          <ArrowUpRight size={12} weight="bold" aria-hidden className={cn(EMBED_ARROW_CLASS, "opacity-0 transition-opacity group-hover/embed:opacity-100")} />
        </span>
        {detail.description && (
          <span className="line-clamp-6 whitespace-pre-line text-w-sm leading-[1.48] text-w-text">
            {detail.description}
          </span>
        )}
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
          <XMark size={12} className="shrink-0 text-w-strong" />
          <span className="min-w-0 truncate">
            {handle ? `@${handle}` : "X"}
            {date ? ` · ${date}` : ""}
          </span>
        </span>
      </span>
    </ExternalLink>
  );
}

function githubStateBadge(kind: "github_pr" | "github_issue", state?: string, restricted?: boolean): { icon: ReactNode; label: string; cls: string } {
  if (restricted) {
    return {
      icon: <LockSimple size={11} weight="bold" />,
      label: "Private",
      cls: PILL_NEUTRAL,
    };
  }
  if (kind === "github_pr") {
    if (state === "merged") {
      return {
        icon: <GitMerge size={12} weight="bold" />,
        label: "Merged",
        cls: `${PILL} border-w-chart-3/45 bg-w-chart-3/15 text-w-chart-3`,
      };
    }
    if (state === "closed") {
      return {
        icon: <GitPullRequest size={12} weight="bold" />,
        label: "Closed",
        cls: PILL_DANGER,
      };
    }
    if (state === "draft") {
      return {
        icon: <GitPullRequest size={12} weight="bold" />,
        label: "Draft",
        cls: PILL_NEUTRAL,
      };
    }
    return {
      icon: <GitPullRequest size={12} weight="bold" />,
      label: "Open",
      cls: PILL_OK,
    };
  }
  if (state === "closed") {
    return {
      icon: <CheckCircle size={12} weight="bold" />,
      label: "Closed",
      cls: `${PILL} border-w-chart-3/45 bg-w-chart-3/15 text-w-chart-3`,
    };
  }
  if (state === "not_planned") {
    return {
      icon: <XCircle size={12} weight="bold" />,
      label: "Not planned",
      cls: PILL_NEUTRAL,
    };
  }
  return {
    icon: <Record size={12} weight="bold" />,
    label: "Open",
    cls: PILL_OK,
  };
}

function GitHubCard({ url, detail, open }: { url: string; detail: LinkDetail; open: boolean }) {
  const meta = detail.meta;
  const kind = detail.kind;
  const repo = meta?.repo ?? displayUrl(url).replace(/^github\.com\//i, "");
  const date = shortDate(detail.published_at);

  if (kind === "github_repo") {
    const metaParts: string[] = [];
    if (meta?.language) metaParts.push(meta.language);
    if (typeof meta?.stars === "number") metaParts.push(`${compactCount(meta.stars)} stars`);
    return (
      <ExternalLink
        href={url}
        tabIndex={open ? undefined : -1}
        onClick={(e) => e.stopPropagation()}
        className={cn(PREVIEW_CARD_SURFACE, "flex flex-col gap-1 px-3.5 py-2.5")}
      >
        <span className="flex min-w-0 items-center gap-2">
          <GitHubMark size={15} className="shrink-0 text-w-strong" />
          <span className="min-w-0 flex-1 truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
            {detail.title || repo}
          </span>
          <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
        </span>
        {detail.description && (
          <span className="line-clamp-2 text-w-xs leading-relaxed text-w-text2">
            {detail.description}
          </span>
        )}
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
          <span className="min-w-0 truncate">
            {metaParts.length > 0 ? ["github.com", ...metaParts].join(" · ") : displayUrl(url)}
          </span>
        </span>
      </ExternalLink>
    );
  }

  const ghKind = kind === "github_issue" ? "github_issue" : "github_pr";
  const badge = githubStateBadge(ghKind, meta?.state, meta?.restricted);
  const kindLabel = ghKind === "github_pr" ? "Pull Request" : "Issue";

  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, "flex flex-col gap-1.5 px-3.5 py-3")}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={badge.cls}>
          {badge.icon}
          {badge.label}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-w-2xs font-medium text-w-muted">
          {repo}
          {typeof meta?.number === "number" ? ` #${meta.number}` : ""}
        </span>
        <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
      </span>
      <span className="line-clamp-2 text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
        {detail.title || `GitHub ${kindLabel}`}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
        <GitHubMark size={13} className="shrink-0 text-w-strong" />
        {meta?.restricted ? (
          <span className="min-w-0 truncate">{kindLabel} · Private repository</span>
        ) : (
          <span className="min-w-0 truncate">
            {[detail.author ?? kindLabel, date].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
    </ExternalLink>
  );
}

function GoogleWorkspaceCard({
  url,
  detail,
  site,
  open,
  instant,
  pictured,
  imageRatio,
  onPictureState,
}: {
  url: string;
  detail: LinkDetail;
  site: ParsedSite | null;
  open: boolean;
  instant: boolean;
  pictured: "wait" | "shown" | "failed";
  imageRatio: number | null;
  onPictureState: (state: "shown" | "failed", ratio?: number) => void;
}) {
  const restricted = Boolean(detail.meta?.restricted);
  const fileKind = detail.meta?.file_kind;
  const hasBanner = Boolean(!restricted && detail.image && pictured !== "failed" && (imageRatio === null || imageRatio >= 1.25));
  const bannerRatio = imageRatio !== null ? Math.min(2.1, Math.max(1.45, imageRatio)) : 1.91;

  if (hasBanner && detail.image) {
    return (
      <ExternalLink
        href={url}
        tabIndex={open ? undefined : -1}
        onClick={(e) => e.stopPropagation()}
        className={cn(PREVIEW_CARD_SURFACE, "block")}
      >
        <span
          style={{ aspectRatio: String(bannerRatio) }}
          className={cn("relative block w-full shrink-0 overflow-hidden border-b border-w-line/70", pictured !== "shown" && "bg-w-sand/50")}
        >
          <img
            src={previewImageSrc(detail.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              const el = e.currentTarget;
              onPictureState("shown", el.naturalWidth && el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
            }}
            onError={() => onPictureState("failed")}
            ref={(el) => {
              if (el?.complete && el.naturalWidth && pictured !== "shown") {
                onPictureState("shown", el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
              }
            }}
            className={cn(
              "absolute inset-0 block h-full w-full object-cover duration-300 ease-w-out group-hover/embed:scale-[1.015] motion-reduce:transform-none",
              instant ? "transition-transform" : "transition-[transform,opacity]",
              pictured === "shown" ? "opacity-100" : "opacity-0",
            )}
          />
        </span>
        <span className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5">
          <span className="line-clamp-2 text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
            {detail.title || detail.site}
          </span>
          {detail.description && (
            <span className="line-clamp-2 text-w-xs leading-relaxed text-w-text2">{detail.description}</span>
          )}
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
            <BrandSiteIcon host={site?.host ?? "drive.google.com"} path={site?.path} kind={detail.kind} size={14} />
            <span className="min-w-0 flex-1 truncate">
              {detail.site}
              {fileKind ? ` · ${fileKind}` : ""}
            </span>
            <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
          </span>
        </span>
      </ExternalLink>
    );
  }

  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, "flex items-center gap-3 px-3.5 py-3")}
    >
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-w-line bg-w-paper/90">
        <BrandSiteIcon host={site?.host ?? "drive.google.com"} path={site?.path} kind={detail.kind} size={22} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
          {detail.title || detail.site}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
          <span className="truncate">
            {detail.site}
            {fileKind ? ` · ${fileKind}` : ""}
          </span>
        </span>
      </span>
      {restricted && (
        <span className={cn(PILL_NEUTRAL, "shrink-0")}>
          <LockSimple size={11} weight="bold" />
          Restricted
        </span>
      )}
      <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
    </ExternalLink>
  );
}

function DiscordCard({ url, detail, open }: { url: string; detail: LinkDetail; open: boolean }) {
  const isInvite = detail.kind === "discord_invite";
  const meta = detail.meta;

  if (isInvite) {
    return (
      <ExternalLink
        href={url}
        tabIndex={open ? undefined : -1}
        onClick={(e) => e.stopPropagation()}
        className={cn(PREVIEW_CARD_SURFACE, "flex items-center gap-3 px-3.5 py-3")}
      >
        <ProxiedAvatar src={detail.author_avatar} fallback={<DiscordMark size={22} />} sizeClass="h-11 w-11" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 text-w-2xs font-medium text-w-muted">
            <DiscordMark size={12} />
            <span className="truncate">Discord invite</span>
          </span>
          <span className="truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
            {detail.title || "Discord Server"}
          </span>
          {(typeof meta?.members === "number" || detail.description) && (
            <span className="flex min-w-0 items-center gap-2 text-w-xs text-w-muted">
              {typeof meta?.members === "number" ? (
                <span className="inline-flex items-center gap-1 truncate tabular-nums">
                  <UsersThree size={12} weight="bold" className="shrink-0" />
                  {compactCount(meta.members)} members
                  {typeof meta.online === "number" && meta.online > 0 ? ` · ${compactCount(meta.online)} online` : ""}
                </span>
              ) : (
                <span className="truncate">{detail.description}</span>
              )}
            </span>
          )}
        </span>
        <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-w-ink bg-w-teal px-2.5 text-w-xs font-semibold text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))] transition-colors group-hover/embed:bg-w-teal2">
          Join
          <ArrowUpRight size={11} weight="bold" />
        </span>
      </ExternalLink>
    );
  }

  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, "flex items-center gap-3 px-3.5 py-3")}
    >
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-w-line bg-w-paper/90">
        <DiscordMark size={21} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
          {detail.title || "Discord message"}
        </span>
        <span className="truncate text-w-xs text-w-muted">Discord · Open message</span>
      </span>
      <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
    </ExternalLink>
  );
}

function FigmaCard({
  url,
  detail,
  open,
  instant,
  pictured,
  imageRatio,
  onPictureState,
}: {
  url: string;
  detail: LinkDetail;
  open: boolean;
  instant: boolean;
  pictured: "wait" | "shown" | "failed";
  imageRatio: number | null;
  onPictureState: (state: "shown" | "failed", ratio?: number) => void;
}) {
  const fileKind = detail.meta?.file_kind || "Design";
  const hasBanner = Boolean(detail.image && pictured !== "failed" && (imageRatio === null || imageRatio >= 1.25));
  const bannerRatio = imageRatio !== null ? Math.min(2.1, Math.max(1.45, imageRatio)) : 1.91;

  if (hasBanner && detail.image) {
    return (
      <ExternalLink
        href={url}
        tabIndex={open ? undefined : -1}
        onClick={(e) => e.stopPropagation()}
        className={cn(PREVIEW_CARD_SURFACE, "block")}
      >
        <span
          style={{ aspectRatio: String(bannerRatio) }}
          className={cn("relative block w-full shrink-0 overflow-hidden border-b border-w-line/70", pictured !== "shown" && "bg-w-sand/50")}
        >
          <img
            src={previewImageSrc(detail.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              const el = e.currentTarget;
              onPictureState("shown", el.naturalWidth && el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
            }}
            onError={() => onPictureState("failed")}
            ref={(el) => {
              if (el?.complete && el.naturalWidth && pictured !== "shown") {
                onPictureState("shown", el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
              }
            }}
            className={cn(
              "absolute inset-0 block h-full w-full object-cover duration-300 ease-w-out group-hover/embed:scale-[1.015] motion-reduce:transform-none",
              instant ? "transition-transform" : "transition-[transform,opacity]",
              pictured === "shown" ? "opacity-100" : "opacity-0",
            )}
          />
        </span>
        <span className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5">
          <span className="line-clamp-2 text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
            {detail.title || `Figma ${fileKind}`}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
            <FigmaMark size={14} />
            <span className="truncate">Figma · {fileKind}</span>
            <ArrowUpRight size={12} weight="bold" aria-hidden className={cn(EMBED_ARROW_CLASS, "ml-auto")} />
          </span>
        </span>
      </ExternalLink>
    );
  }

  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, "flex items-center gap-3 px-3.5 py-3")}
    >
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-w-line bg-w-paper/90">
        <FigmaMark size={20} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
          {detail.title || `Figma ${fileKind}`}
        </span>
        <span className="flex items-center gap-1.5 text-w-xs text-w-muted">
          <span>Figma</span>
          <span aria-hidden className="text-w-faint">·</span>
          <span>{fileKind}</span>
        </span>
      </span>
      <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
    </ExternalLink>
  );
}

export function PlainSiteCard({ url, site, open }: { url: string; site: ParsedSite; open: boolean }) {
  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, "flex items-center gap-3 px-3.5 py-2.5")}
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-w-line bg-w-paper/90">
        <BrandSiteIcon host={site.host} path={site.path} size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
          {site.name}
        </span>
        {site.rest && <span className="truncate text-w-xs leading-snug text-w-muted">{site.rest}</span>}
      </span>
      <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
    </ExternalLink>
  );
}

export function RichLinkCard({
  url,
  detail,
  site,
  open,
  instant,
  pictured,
  imageRatio,
  onPictureState,
}: {
  url: string;
  detail: LinkDetail;
  site: ParsedSite | null;
  open: boolean;
  instant: boolean;
  pictured: "wait" | "shown" | "failed";
  imageRatio: number | null;
  onPictureState: (state: "shown" | "failed", ratio?: number) => void;
}) {
  if (detail.kind === "x_post") {
    return (
      <XPostCard
        url={url}
        detail={detail}
        open={open}
        instant={instant}
        pictured={pictured}
        imageRatio={imageRatio}
        onPictureState={onPictureState}
      />
    );
  }
  if (detail.kind === "github_pr" || detail.kind === "github_issue" || detail.kind === "github_repo") {
    return <GitHubCard url={url} detail={detail} open={open} />;
  }
  if (
    detail.kind === "google_drive" ||
    detail.kind === "google_doc" ||
    detail.kind === "google_sheet" ||
    detail.kind === "google_slide" ||
    detail.kind === "google_form"
  ) {
    return (
      <GoogleWorkspaceCard
        url={url}
        detail={detail}
        site={site}
        open={open}
        instant={instant}
        pictured={pictured}
        imageRatio={imageRatio}
        onPictureState={onPictureState}
      />
    );
  }
  if (detail.kind === "discord_invite" || detail.kind === "discord_message") {
    return <DiscordCard url={url} detail={detail} open={open} />;
  }
  if (detail.kind === "figma") {
    return (
      <FigmaCard
        url={url}
        detail={detail}
        open={open}
        instant={instant}
        pictured={pictured}
        imageRatio={imageRatio}
        onPictureState={onPictureState}
      />
    );
  }

  const compactThumb = imageRatio !== null && imageRatio < 1.25;
  const heroRatio = imageRatio !== null ? Math.min(2.1, Math.max(1.45, imageRatio)) : 1.91;
  const isVideo = detail.media_kind === "video" || detail.kind === "loom";
  const showDescription = Boolean(detail.description && detail.description.trim() !== detail.title?.trim());
  const date = shortDate(detail.published_at);
  const urlLabel = displayUrl(url);

  return (
    <ExternalLink
      href={url}
      tabIndex={open ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={cn(PREVIEW_CARD_SURFACE, compactThumb ? "flex items-center gap-3 px-3.5 py-3" : "block")}
    >
      {!compactThumb && detail.image && pictured !== "failed" && (
        <span
          style={{ aspectRatio: String(heroRatio) }}
          className={cn(
            "relative block w-full shrink-0 overflow-hidden border-b border-w-line/70",
            isVideo ? "bg-w-ink" : pictured !== "shown" ? "bg-w-sand/50" : "bg-w-field",
          )}
        >
          <img
            src={previewImageSrc(detail.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              const el = e.currentTarget;
              onPictureState("shown", el.naturalWidth && el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
            }}
            onError={() => onPictureState("failed")}
            ref={(el) => {
              if (el?.complete && el.naturalWidth && pictured !== "shown") {
                onPictureState("shown", el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
              }
            }}
            className={cn(
              "absolute inset-0 block h-full w-full object-cover duration-300 ease-w-out group-hover/embed:scale-[1.015] motion-reduce:transform-none",
              instant ? "transition-transform" : "transition-[transform,opacity]",
              pictured === "shown" ? "opacity-100" : "opacity-0",
            )}
          />
          {isVideo && pictured === "shown" && <SubtleVideoPlayMark />}
        </span>
      )}
      <span className={cn("flex min-w-0 flex-1 flex-col justify-center gap-1", !compactThumb && "px-3.5 py-2.5")}>
        {detail.title && (
          <span className="line-clamp-2 text-w-sm font-semibold leading-snug text-w-strong group-hover/embed:text-w-link">
            {detail.title}
          </span>
        )}
        {showDescription && (
          <span className="line-clamp-2 text-w-xs leading-relaxed text-w-text2">
            {detail.description}
          </span>
        )}
        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-w-xs text-w-muted">
          {site && <BrandSiteIcon host={site.host} path={site.path} kind={detail.kind} size={14} />}
          <span className="min-w-0 flex-1 truncate">
            {urlLabel}
            {date ? ` · ${date}` : ""}
          </span>
          <ArrowUpRight size={12} weight="bold" aria-hidden className={EMBED_ARROW_CLASS} />
        </span>
      </span>
      {compactThumb && detail.image && pictured !== "failed" && (
        <span
          className={cn(
            "relative block h-18 w-18 shrink-0 overflow-hidden rounded-lg border border-w-line/70 @[20rem]/link:h-20 @[20rem]/link:w-20",
            pictured !== "shown" && "bg-w-sand/50",
          )}
        >
          <img
            src={previewImageSrc(detail.image)}
            alt=""
            loading="lazy"
            decoding="async"
            onLoad={(e) => {
              const el = e.currentTarget;
              onPictureState("shown", el.naturalWidth && el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
            }}
            onError={() => onPictureState("failed")}
            ref={(el) => {
              if (el?.complete && el.naturalWidth && pictured !== "shown") {
                onPictureState("shown", el.naturalHeight ? el.naturalWidth / el.naturalHeight : undefined);
              }
            }}
            className={cn(
              "absolute inset-0 block h-full w-full object-cover duration-300 ease-w-out",
              instant ? "transition-none" : "transition-opacity",
              pictured === "shown" ? "opacity-100" : "opacity-0",
            )}
          />
        </span>
      )}
    </ExternalLink>
  );
}
