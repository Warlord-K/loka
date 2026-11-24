"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowCounterClockwise, ChartBar } from "@phosphor-icons/react";
import { MAX_PROFILE_BYTES, parseSpeedscopeProfile, type ProfileNode, type SampledProfile } from "@/lib/profile-data";
import { cn } from "@/lib/utils";
import { ListEmpty } from "./settings-shell";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM } from "./styles";
import { Shimmer } from "./work-ui";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BANDS = 500;
const MAX_DEPTH = 24;
const BAND_COLORS = [
  "bg-w-aqua",
  "bg-w-rose",
  "bg-w-lemon",
  "bg-w-mint",
  "bg-w-sky-2",
];
const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const PUBLIC_ERRORS = new Set([
  "This profile is too large to open here.",
  "This profile is missing or you no longer have access to it.",
  "This file is not a supported sampled Speedscope profile.",
  "Could not load this profile.",
]);

interface FlameBand {
  node: ProfileNode;
  depth: number;
  left: number;
  width: number;
}

function valueLabel(value: number, unit: string): string {
  const suffix: Record<string, string> = {
    bytes: "B",
    microseconds: "µs",
    milliseconds: "ms",
    nanoseconds: "ns",
    seconds: "s",
    none: "",
  };
  return `${NUMBER.format(value)}${suffix[unit] ? ` ${suffix[unit]}` : ""}`;
}

function selfLabel(unit: string): string {
  if (unit === "bytes") return "self bytes";
  if (unit === "none") return "self weight";
  return "self time";
}

function bandsFor(root: ProfileNode): FlameBand[] {
  const bands: FlameBand[] = [{ node: root, depth: 0, left: 0, width: 100 }];
  const pending = [{ node: root, depth: 0, left: 0, width: 100 }];
  for (let index = 0; index < pending.length && bands.length < MAX_BANDS; index += 1) {
    const current = pending[index];
    if (current.depth >= MAX_DEPTH || current.node.value <= 0) continue;
    let left = current.left;
    for (const child of current.node.children) {
      const width = current.width * (child.value / current.node.value);
      if (width <= 0) continue;
      const band = { node: child, depth: current.depth + 1, left, width };
      bands.push(band);
      pending.push(band);
      left += width;
      if (bands.length >= MAX_BANDS) break;
    }
  }
  return bands;
}

async function responseBytes(response: Response): Promise<Uint8Array> {
  const stated = response.headers.get("content-length");
  if (stated) {
    const size = Number(stated);
    if (Number.isFinite(size) && size > MAX_PROFILE_BYTES) throw new Error("This profile is too large to open here.");
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_PROFILE_BYTES) throw new Error("This profile is too large to open here.");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PROFILE_BYTES) {
      await reader.cancel();
      throw new Error("This profile is too large to open here.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function FlameGraph({ profile }: { profile: SampledProfile }) {
  const [zoom, setZoom] = useState<ProfileNode>(profile.root);
  const [active, setActive] = useState(profile.root.id);
  const buttons = useRef(new Map<number, HTMLButtonElement>());
  const focusFrame = useRef(0);
  const bands = useMemo(() => bandsFor(zoom), [zoom]);
  const rows = Math.max(...bands.map((band) => band.depth)) + 1;
  const focus = (id: number) => {
    setActive(id);
    window.cancelAnimationFrame(focusFrame.current);
    focusFrame.current = window.requestAnimationFrame(() => buttons.current.get(id)?.focus());
  };
  const select = (node: ProfileNode) => {
    setZoom(node);
    focus(node.id);
  };
  useEffect(() => {
    setZoom(profile.root);
    focus(profile.root.id);
    return () => window.cancelAnimationFrame(focusFrame.current);
  }, [profile]);
  const onKey = (event: React.KeyboardEvent, id: number) => {
    const index = bands.findIndex((band) => band.node.id === id);
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = Math.min(bands.length - 1, index + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = bands.length - 1;
    else return;
    event.preventDefault();
    focus(bands[next].node.id);
  };
  return (
    <div>
      <div className="mb-2 flex min-w-0 items-center justify-between gap-3">
        <p className="min-w-0 truncate text-w-xs text-w-muted">
          Viewing <span className="font-semibold text-w-text2">{zoom.name}</span>
        </p>
        <button type="button" onClick={() => select(profile.root)} disabled={zoom === profile.root} className={cn(BTN_SECONDARY_SM, "shrink-0")}>
          <ArrowCounterClockwise size={12} weight="bold" aria-hidden />
          Reset
        </button>
      </div>
      <div
        role="region"
        aria-label={`${profile.name} flame graph. Use the arrow keys to move between frames and select one to zoom.`}
        className="relative overflow-hidden border-2 border-w-line bg-w-paper"
        style={{ height: `${Math.max(4, rows * 1.75)}rem` }}
      >
        {bands.map((band) => (
          <button
            key={band.node.id}
            ref={(button) => {
              if (button) buttons.current.set(band.node.id, button);
              else buttons.current.delete(band.node.id);
            }}
            type="button"
            tabIndex={active === band.node.id ? 0 : -1}
            onFocus={() => setActive(band.node.id)}
            onKeyDown={(event) => onKey(event, band.node.id)}
            onClick={() => select(band.node)}
            aria-label={`${band.node.name}, ${valueLabel(band.node.value, profile.unit)} inclusive, ${NUMBER.format((band.node.value / zoom.value) * 100)} percent of this view`}
            title={`${band.node.name}: ${valueLabel(band.node.value, profile.unit)}`}
            className={cn(
              "absolute flex min-w-px items-center overflow-hidden border-r border-t border-w-paper/80 px-1 text-left text-w-3xs font-semibold text-w-strong outline-none transition-[filter] hover:brightness-95 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-w-ink",
              BAND_COLORS[(band.node.frame ?? 0) % BAND_COLORS.length],
            )}
            style={{ left: `${band.left}%`, width: `${band.width}%`, height: "1.75rem", bottom: `${band.depth * 1.75}rem` }}
          >
            <span className="truncate">{band.node.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function FunctionsTable({ profile }: { profile: SampledProfile }) {
  const rows = profile.functions.slice(0, 10);
  const measure = selfLabel(profile.unit);
  if (!rows.length) return <ListEmpty>No function frames were sampled.</ListEmpty>;
  return (
    <div role="region" aria-label={`Top functions by ${measure}`} tabIndex={0} className="max-h-72 overflow-auto rounded-lg border-2 border-w-line bg-w-paper outline-none [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-w-teal">
      <table className="min-w-full border-collapse text-left text-w-xs">
        <thead className="sticky top-0 z-[1] bg-w-sand/70">
          <tr className="border-b-2 border-w-line">
            <th scope="col" className="px-3 py-2 font-semibold text-w-text2">Function</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold text-w-text2">{measure[0].toUpperCase() + measure.slice(1)}</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2 text-right font-semibold text-w-text2">Share</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.frame} className="border-t border-w-line first:border-t-0">
              <th scope="row" className="max-w-[24rem] px-3 py-2 font-medium text-w-strong [overflow-wrap:anywhere]">{row.name}</th>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-w-text">{valueLabel(row.self, profile.unit)}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-w-muted">{NUMBER.format((row.self / profile.total) * 100)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FlameView({ title, uploadId, summary }: { title: string; uploadId: string; summary?: string | null }) {
  const [profile, setProfile] = useState<SampledProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    request.current?.abort();
    setProfile(null);
    setError(null);
    setLoading(false);
  }, [uploadId]);

  useEffect(() => () => request.current?.abort(), []);

  const load = async () => {
    if (loading) return;
    if (!UUID.test(uploadId)) {
      setError("This profile attachment is not valid.");
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/world/uploads/${encodeURIComponent(uploadId)}`, { cache: "no-store", redirect: "error", signal: controller.signal });
      if (response.status === 401 || response.status === 403 || response.status === 404) throw new Error("This profile is missing or you no longer have access to it.");
      if (!response.ok) throw new Error("Could not load this profile.");
      const bytes = await responseBytes(response);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw new Error("This file is not a supported sampled Speedscope profile.");
      }
      setProfile(parseSpeedscopeProfile(value));
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof Error && PUBLIC_ERRORS.has(cause.message) ? cause.message : "Could not load this profile.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <section className="overflow-hidden rounded-xl border-2 border-w-line2 bg-w-card shadow-[0_2px_0_rgb(var(--w-line2))]" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-w-line bg-w-paper/45 px-3 py-2.5">
        <div className="min-w-0">
          <h3 className="truncate text-w-sm font-semibold text-w-strong" title={title}>{title}</h3>
          {summary && <p className="mt-0.5 text-w-xs text-w-muted">{summary}</p>}
        </div>
        {!profile && (
          <button type="button" onClick={() => void load()} disabled={loading} className={BTN_PRIMARY_SM}>
            <ChartBar size={14} weight="bold" aria-hidden />
            {loading ? <Shimmer>Loading profile</Shimmer> : error ? "Try again" : "Load profile"}
          </button>
        )}
      </div>
      {error && !profile && <p role="alert" className="px-3 py-3 text-w-sm text-w-danger">{error}</p>}
      {profile && (
        <div className="grid gap-4 p-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-w-xs text-w-muted">
            <span className="font-semibold text-w-text2">{profile.name}</span>
            <span>{NUMBER.format(profile.sampleCount)} samples</span>
            <span>{valueLabel(profile.total, profile.unit)} measured</span>
          </div>
          <FlameGraph profile={profile} />
          <div>
            <h4 className="mb-2 text-w-xs font-semibold text-w-text2">Top functions by {selfLabel(profile.unit)}</h4>
            <FunctionsTable profile={profile} />
          </div>
        </div>
      )}
    </section>
  );
}
