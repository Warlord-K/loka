"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createStateStore, defineRegistry, JSONUIProvider, Renderer, useBoundProp, type StateStore } from "@json-render/react";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "@phosphor-icons/react";
import dynamic from "next/dynamic";
import { cn } from "@/lib/utils";
import { checkUiSpec, uiCatalog } from "@/lib/ui-catalog";
import type { WorldAgent } from "@/lib/world";
import { RichText } from "./chat-kit";
import { EmbedView, embedFromHref } from "./embeds";
import { FOCUS, INPUT, PILL, PILL_DANGER, PILL_NEUTRAL, PILL_OK, PILL_WARN, PIXEL } from "./styles";
import { WSelect } from "./controls";
import { ChartView } from "./ui-chart";
import { DiffView } from "./diff-view";
import { GanttView } from "./ui-gantt";
import { WorldDataTable } from "./ui-data-table";
import { ListEmpty } from "./settings-shell";
import { PatchCard } from "./ui-patch";

const FlameView = dynamic(() => import("./ui-flame").then((module) => module.FlameView), { ssr: false });

type Ctx = {
  handles: Map<string, WorldAgent>;
  onOpenAgent: (id: string) => void;
  locked: boolean;
};

const UiContext = createContext<Ctx>({ handles: new Map(), onOpenAgent: () => {}, locked: true });

const TONE: Record<string, string> = {
  normal: "",
  muted: "text-w-muted",
  ok: "text-w-ok",
  warn: "text-w-warn",
  danger: "text-w-danger",
};

const BADGE_TONE: Record<string, string> = {
  normal: `${PILL} border-w-ink/60 bg-w-card text-w-text`,
  muted: PILL_NEUTRAL,
  ok: PILL_OK,
  warn: PILL_WARN,
  danger: PILL_DANGER,
};

const GAP: Record<string, string> = { sm: "gap-1.5", md: "gap-3", lg: "gap-5" };

const UI_BTN_BASE = cn(
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-[0.375rem] border px-3 text-w-xs font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50",
  FOCUS,
);

const BUTTON: Record<string, string> = {
  primary: cn(UI_BTN_BASE, "border-w-teal bg-w-teal text-w-paper shadow-[0_1px_0_rgb(var(--w-ink)/0.18)] hover:bg-w-teal/90"),
  secondary: cn(UI_BTN_BASE, "border-w-line2 bg-w-paper text-w-strong shadow-[0_1px_0_rgb(var(--w-ink)/0.08)] hover:border-w-ink/55 hover:bg-w-sand/70"),
  danger: cn(UI_BTN_BASE, "border-w-danger/45 bg-w-rose/65 text-w-danger hover:border-w-danger hover:bg-w-rose"),
};

function Bar({ value, label }: { value: number; label?: string }) {
  const target = Math.max(0, Math.min(100, value));
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(target));
    return () => cancelAnimationFrame(id);
  }, [target]);
  return (
    <div className="h-3 overflow-hidden rounded-md border-2 border-w-ink bg-w-field" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} aria-label={label ?? "Progress"}>
      <div
        className="h-full border-r-2 border-w-ink bg-w-teal bg-[linear-gradient(135deg,rgb(255_255_255/0.22)_25%,transparent_25%,transparent_50%,rgb(255_255_255/0.22)_50%,rgb(255_255_255/0.22)_75%,transparent_75%)] bg-size-[0.75rem_0.75rem] transition-[width] duration-700 ease-w-out motion-reduce:transition-none"
        style={{ width: `${shown}%`, borderRightWidth: shown >= 100 || shown <= 0 ? 0 : undefined }}
      />
    </div>
  );
}

function Md({ text, className }: { text: string; className?: string }) {
  const { handles, onOpenAgent } = useContext(UiContext);
  return <RichText text={text} handles={handles} onOpenAgent={onOpenAgent} className={className} />;
}

function cell(value: string | number | null | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

function safeHref(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const { registry } = defineRegistry(uiCatalog, {
  components: {
    Card: ({ props, children }) => (
      <div className="max-w-full overflow-hidden rounded-xl border border-w-line2 bg-w-card shadow-[0_1px_0_rgb(var(--w-ink)/0.1)]">
        {(props.title || props.subtitle) && (
          <div className="border-b border-w-line/80 bg-w-paper/55 px-3.5 py-2.5">
            {props.title && <p className={cn(PIXEL, "text-w-base leading-tight text-w-strong")}>{props.title}</p>}
            {props.subtitle && <p className="mt-0.5 max-w-208 text-w-xs leading-relaxed text-w-text2">{props.subtitle}</p>}
          </div>
        )}
        <div className="flex flex-col gap-3 p-3.5">{children}</div>
      </div>
    ),
    Stack: ({ props, children }) => (
      <div className={cn("flex", props.direction === "row" ? "flex-row flex-wrap items-stretch" : "flex-col", GAP[props.gap ?? "md"])}>{children}</div>
    ),
    Heading: ({ props }) => <p className="text-w-md font-semibold leading-snug text-w-strong">{props.text}</p>,
    Text: ({ props }) => <Md text={props.text} className={TONE[props.tone ?? "normal"]} />,
    Metric: ({ props }) => (
      <div className="@container/metric flex min-w-30 flex-1 flex-col rounded-xl border border-w-line bg-w-paper/80 px-3.5 py-2.5">
        <p className="truncate text-w-xs font-semibold text-w-text2">{props.label}</p>
        <p className="mt-1.5 flex items-end gap-1.5">
          <span className="text-w-xl font-bold leading-none tracking-tight tabular-nums text-w-strong @[12rem]/metric:text-w-2xl">{cell(props.value)}</span>
          {props.trend === "up" && (
            <span className={cn(PILL_OK, "mb-0.5")} aria-label="Up">
              <ArrowUpRight size={12} weight="bold" />
            </span>
          )}
          {props.trend === "down" && (
            <span className={cn(PILL_DANGER, "mb-0.5")} aria-label="Down">
              <ArrowDownRight size={12} weight="bold" />
            </span>
          )}
          {props.trend === "flat" && (
            <span className={cn(PILL_NEUTRAL, "mb-0.5")} aria-label="Steady">
              <ArrowRight size={12} weight="bold" />
            </span>
          )}
        </p>
        {props.hint && <p className="mt-auto pt-1 text-w-xs text-w-muted">{props.hint}</p>}
      </div>
    ),
    Progress: ({ props }) => (
      <div>
        {props.label && (
          <p className="mb-1.5 flex items-baseline justify-between gap-3 text-w-sm">
            <span className="font-semibold text-w-text">{props.label}</span>
            <span className="text-w-xs font-semibold tabular-nums text-w-text2">{Math.round(props.value)}%</span>
          </p>
        )}
        <Bar value={props.value} label={props.label ?? undefined} />
      </div>
    ),
    Badge: ({ props }) => (
      <span className={cn("w-fit", BADGE_TONE[props.tone ?? "normal"])}>{props.label}</span>
    ),
    Table: ({ props }) => {
      if (props.rows.length === 0) return <ListEmpty className="rounded-lg border-2 border-dashed border-w-line bg-w-paper">Nothing to show yet.</ListEmpty>;
      return (
        <WorldDataTable
          ariaLabel="Data table"
          columns={props.columns.map((label) => ({ label }))}
          rows={props.rows.map((row, index) => ({ id: index, cells: props.columns.map((_, column) => ({ value: row[column] })) }))}
        />
      );
    },
    Chart: ({ props }) => <ChartView kind={props.kind} title={props.title} labels={props.labels} series={props.series} unit={props.unit} stacked={props.stacked} />,
    Diff: ({ props }) => <DiffView path={props.path} patch={props.patch} summary={props.summary} side={props.side} line={props.line} startLine={props.startLine} />,
    Gantt: ({ props }) => <GanttView title={props.title} rows={props.rows} />,
    FlameGraph: ({ props }) => <FlameView title={props.title} uploadId={props.uploadId} summary={props.summary} />,
    Patch: ({ props }) => <PatchCard title={props.title} uploadId={props.uploadId} summary={props.summary} />,
    List: ({ props }) => {
      const Tag = props.ordered ? "ol" : "ul";
      return (
        <Tag className={cn("space-y-0.5 pl-5", props.ordered ? "list-decimal" : "list-disc")}>
          {props.items.map((item, i) => (
            <li key={i}>
              <Md text={item} />
            </li>
          ))}
        </Tag>
      );
    },
    Divider: () => <hr className="border-t border-w-line" />,
    Ref: ({ props }) => {
      const embed = embedFromHref(props.ref.trim());
      return embed ? <EmbedView embed={embed} card /> : <span className="font-mono text-w-xs text-w-muted">{props.ref}</span>;
    },
    Link: ({ props }) => {
      const href = safeHref(props.href);
      return href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="w-fit font-medium text-w-link underline decoration-w-link/30 underline-offset-4 transition-[text-decoration-color] hover:decoration-w-link">
          {props.label}
        </a>
      ) : (
        <span>{props.label}</span>
      );
    },
    Button: ({ props, emit }) => {
      const { locked } = useContext(UiContext);
      return (
        <button type="button" disabled={locked} onClick={() => emit("press")} className={cn(BUTTON[props.variant ?? "primary"], "w-fit min-w-24")}>
          {props.label}
        </button>
      );
    },
    TextInput: ({ props, bindings }) => {
      const { locked } = useContext(UiContext);
      const [value, setValue] = useBoundProp<string>(typeof props.value === "string" ? props.value : undefined, bindings?.value);
      const shared = {
        "aria-label": props.label,
        placeholder: props.placeholder ?? "",
        value: value ?? "",
        disabled: locked,
        maxLength: 4000,
      };
      return (
        <label className="flex max-w-xl flex-col gap-1 text-w-xs font-semibold text-w-text2">
          {props.label}
          {props.multiline ? (
            <textarea {...shared} rows={3} onChange={(e) => setValue(e.target.value)} className={cn(INPUT, "resize-y font-normal")} />
          ) : (
            <input {...shared} onChange={(e) => setValue(e.target.value)} className={cn(INPUT, "font-normal")} />
          )}
        </label>
      );
    },
    Select: ({ props, bindings }) => {
      const { locked } = useContext(UiContext);
      const [value, setValue] = useBoundProp<string>(typeof props.value === "string" ? props.value : undefined, bindings?.value);
      return (
        <label className="flex max-w-sm flex-col gap-1 text-w-xs font-semibold text-w-text2">
          {props.label}
          <WSelect size="sm" ariaLabel={props.label} disabled={locked} value={value ?? ""} onChange={setValue} placeholder="Choose" className="w-full font-normal" options={props.options.map((o) => ({ value: o, label: o }))} />
        </label>
      );
    },
    Checkbox: ({ props, bindings }) => {
      const { locked } = useContext(UiContext);
      const [checked, setChecked] = useBoundProp<boolean>(typeof props.checked === "boolean" ? props.checked : undefined, bindings?.checked);
      return (
        <label className="flex w-fit items-center gap-2 text-w-sm">
          <input type="checkbox" className="h-4 w-4 accent-w-teal" disabled={locked} checked={!!checked} onChange={(e) => setChecked(e.target.checked)} />
          {props.label}
        </label>
      );
    },
  },
  actions: {
    reply: async () => {},
    submit: async () => {},
  },
});

function flatten(value: unknown, path: string, out: string[]) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
    return;
  }
  const text = Array.isArray(value) ? value.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))).join(", ") : value === undefined || value === null ? "" : String(value);
  out.push(`- ${path || "value"}: ${text || "(empty)"}`);
}

export function formAnswer(state: Record<string, unknown>, label?: string | null): string {
  const lines: string[] = [];
  flatten(state, "", lines);
  return `${label?.trim() || "My answers"}:\n${lines.join("\n")}`;
}

type KeptCard = { sig: string; store: StateStore; sent: boolean };

const KEPT_CARDS = new Map<string, KeptCard>();
const KEPT_LIMIT = 200;

function pickedState(seed: unknown, answer: string | undefined): Record<string, unknown> {
  const state = structuredClone((seed as Record<string, unknown> | undefined) ?? {});
  for (const line of answer?.split("\n") ?? []) {
    const m = line.match(/^- ([^:]+): (.*)$/);
    if (!m) continue;
    const path = m[1].split(".");
    const name = path.pop() as string;
    let parent: unknown = state;
    for (const part of path) parent = parent && typeof parent === "object" && !Array.isArray(parent) ? (parent as Record<string, unknown>)[part] : undefined;
    if (!parent || typeof parent !== "object" || Array.isArray(parent) || !(name in parent)) continue;
    const fields = parent as Record<string, unknown>;
    const was = fields[name];
    const text = m[2] === "(empty)" ? "" : m[2];
    if (typeof was === "boolean") fields[name] = text === "true";
    else if (typeof was === "number") fields[name] = text !== "" && Number.isFinite(Number(text)) ? Number(text) : was;
    else if (typeof was === "string" || was === null) fields[name] = text;
    else if (Array.isArray(was) && was.every((v) => typeof v === "string")) fields[name] = text ? text.split(", ") : [];
  }
  return state;
}

function keptCard(key: string, sig: string, seed: unknown, answer: string | undefined): KeptCard {
  const kept = KEPT_CARDS.get(key);
  KEPT_CARDS.delete(key);
  const card = kept && kept.sig === sig ? kept : { sig, store: createStateStore(pickedState(seed, answer)), sent: false };
  KEPT_CARDS.set(key, card);
  if (KEPT_CARDS.size > KEPT_LIMIT) {
    const oldest = KEPT_CARDS.keys().next().value;
    if (oldest !== undefined) KEPT_CARDS.delete(oldest);
  }
  return card;
}

function signature(raw: unknown): string {
  try {
    return JSON.stringify(raw ?? null);
  } catch {
    return "null";
  }
}

export function UiCard({
  spec: raw,
  stateKey,
  handles,
  onOpenAgent,
  canAnswer,
  answered,
  answeredLabel = "Answered",
  answerText,
  onAnswer,
}: {
  spec: unknown;
  stateKey: string;
  handles: Map<string, WorldAgent>;
  onOpenAgent: (id: string) => void;
  canAnswer: boolean;
  answered: boolean;
  answeredLabel?: string;
  answerText?: string;
  onAnswer: (text: string) => Promise<boolean>;
}) {
  const sig = useMemo(() => signature(raw), [raw]);
  const spec = useMemo(() => checkUiSpec(JSON.parse(sig)), [sig]);
  const restore = answered ? answerText : undefined;
  const card = useMemo(() => keptCard(stateKey, sig, spec?.state, restore), [stateKey, sig, spec, restore]);
  const cardRef = useRef(card);
  cardRef.current = card;
  const [sending, setSending] = useState(false);
  const answer = useRef(onAnswer);
  answer.current = onAnswer;
  const locked = !canAnswer || answered || sending || card.sent;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const handlers = useMemo(() => {
    const send = async (text: string) => {
      const body = text.trim();
      if (!body || lockedRef.current) return;
      const sentFrom = cardRef.current;
      lockedRef.current = true;
      setSending(true);
      const ok = await answer.current(body.slice(0, 8000));
      if (ok) sentFrom.sent = true;
      setSending(false);
    };
    return {
      reply: (params: Record<string, unknown>) => send(typeof params.text === "string" ? params.text : ""),
      submit: (params: Record<string, unknown>) => send(formAnswer(cardRef.current.store.getSnapshot(), typeof params.label === "string" ? params.label : null)),
    };
  }, []);

  const ctx = useMemo(() => ({ handles, onOpenAgent, locked }), [handles, onOpenAgent, locked]);

  if (!spec) return <p className="mt-2 text-w-xs text-w-muted">This card could not be shown here.</p>;
  return (
    <UiContext.Provider value={ctx}>
      <div className="mt-2 flex flex-col gap-2 motion-safe:animate-w-fade">
        <JSONUIProvider registry={registry} store={card.store} handlers={handlers}>
          <Renderer spec={spec} registry={registry} />
        </JSONUIProvider>
        {(answered || card.sent) && <p className="text-w-xs font-semibold text-w-muted">{answeredLabel}</p>}
      </div>
    </UiContext.Provider>
  );
}
