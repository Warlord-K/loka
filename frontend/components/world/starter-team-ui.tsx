"use client";

import { useEffect, useState } from "react";
import { CheckCircle, Code, MagnifyingGlass, Robot, UsersFour, type Icon as PhosphorIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { starterTeamApi, type StarterJob, type StarterPlan } from "@/lib/starter-team";
import { TEAMS_CHANGED } from "@/lib/teams";
import { BTN_PRIMARY, BTN_SECONDARY, BTN_SECONDARY_SM, ITEM_CARD, PILL_NEUTRAL, SURFACE } from "./styles";
import { InfoNote, Switch } from "./settings-shell";
import { runtimeName } from "@/lib/model-names";
import { Shimmer } from "./work-ui";

const HIDDEN_KEY = "world.starterTeam.hidden";

const JOB_ICON: Record<StarterJob, PhosphorIcon> = { coder: Code, reviewer: MagnifyingGlass };

let cachedPlan: StarterPlan | null | undefined;
let planRequest: Promise<StarterPlan | null> | null = null;

function loadPlan(): Promise<StarterPlan | null> {
  planRequest ??= starterTeamApi
    .plan()
    .then((p) => (cachedPlan = p))
    .catch(() => (cachedPlan = null))
    .finally(() => {
      planRequest = null;
    });
  return planRequest;
}

export function prefetchStarterPlan() {
  if (cachedPlan === undefined) void loadPlan();
}

function hiddenBefore(): boolean {
  try {
    return window.localStorage.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

function hideForNow() {
  try {
    window.localStorage.setItem(HIDDEN_KEY, "1");
  } catch {}
}

function showAgain() {
  try {
    window.localStorage.removeItem(HIDDEN_KEY);
  } catch {}
}

export function StarterTeamCard({ agentCount, className }: { agentCount: number; className?: string }) {
  const [plan, setPlan] = useState<StarterPlan | null>(cachedPlan ?? null);
  const [loaded, setLoaded] = useState(cachedPlan !== undefined);
  const [hidden, setHidden] = useState(() => typeof window !== "undefined" && hiddenBefore());
  const [team, setTeam] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void loadPlan().then((p) => {
      if (!live) return;
      setPlan(p);
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [agentCount]);

  const build = async () => {
    setBusy(true);
    setError(null);
    try {
      const built = await starterTeamApi.build(team);
      setDone(built.summary);
      setPlan(built);
      cachedPlan = built;
      if (built.team) window.dispatchEvent(new CustomEvent(TEAMS_CHANGED));
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Could not set up the starter team");
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <div className={cn(SURFACE, "animate-[fade-in_180ms_ease-out] p-4 text-w-sm motion-reduce:animate-none", className)}>
        <p className="flex items-start gap-2 whitespace-pre-line leading-relaxed text-w-text">
          <CheckCircle size={16} weight="fill" className="mt-0.5 shrink-0 text-w-ok" />
          {done}
        </p>
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={() => setDone(null)} className={BTN_SECONDARY}>
            Got it
          </button>
        </div>
      </div>
    );
  }
  if (!loaded) {
    return (
      <div aria-hidden className={cn(ITEM_CARD, "h-[20rem] p-4 sm:p-5", className)}>
        <div className="flex items-start gap-3">
          <span className="h-10 w-10 shrink-0 rounded-xl bg-w-sand" />
          <span className="min-w-0 flex-1 space-y-2 pt-1">
            <span className="block h-4 w-36 rounded bg-w-sand" />
            <span className="block h-3 w-72 max-w-full rounded bg-w-sand/70" />
          </span>
        </div>
      </div>
    );
  }
  if (!plan) return null;
  const missing = plan.seats.filter((s) => !s.exists);
  if (plan.complete || missing.length === 0) return null;
  if (hidden) {
    return (
      <div className={cn("flex items-center gap-3 rounded-xl border-2 border-dashed border-w-line2 px-4 py-2.5 text-w-sm text-w-text2", className)}>
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-w-aqua text-w-link">
          <UsersFour size={16} weight="duotone" />
        </span>
        <span className="min-w-0 flex-1">Want a ready-made starter team?</span>
        <button
          type="button"
          onClick={() => {
            showAgain();
            setHidden(false);
          }}
          className={BTN_SECONDARY_SM}
        >
          Show
        </button>
      </div>
    );
  }
  const coders = plan.seats.filter((s) => s.job === "coder").length;
  const first = !plan.seats.some((s) => s.exists);

  const actions = (
    <>
      {!busy && (
        <button
          type="button"
          onClick={() => {
            hideForNow();
            setHidden(true);
          }}
          className={BTN_SECONDARY}
        >
          Not now
        </button>
      )}
      <button type="button" onClick={() => void build()} disabled={busy} className={BTN_PRIMARY}>
        {busy ? <Shimmer>Moving in</Shimmer> : first ? "Set up starter team" : `Add ${missing.length === 1 ? missing[0].name : `${missing.length} agents`}`}
      </button>
    </>
  );

  return (
    <div className={cn(ITEM_CARD, "@container/starter animate-[fade-in_180ms_ease-out] p-3.5 motion-reduce:animate-none sm:p-4", className)}>
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-w-aqua text-w-link">
          <UsersFour size={18} weight="duotone" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-w-md font-semibold leading-tight text-w-strong">{first ? "Starter team" : "Finish your starter team"}</p>
          <p className="mt-0.5 text-w-sm leading-snug text-w-muted">
            {first
              ? `A ready-made crew in one click. ${plan.coordinator ?? "Your main agent"} stays your coordinator.`
              : "Some of your starter team is missing. These would move in."}
          </p>
        </div>
        <div className="hidden shrink-0 items-center gap-2 @3xl/starter:flex">{actions}</div>
      </div>
      <ul className="mt-3 grid gap-2 @xl/starter:grid-cols-2 @4xl/starter:grid-cols-3">
        {missing.map((s) => {
          const JobIcon = JOB_ICON[s.job] ?? Robot;
          return (
            <li key={s.seat} className="flex min-w-0 items-center gap-2.5 rounded-lg bg-w-sand/50 px-2.5 py-2 text-w-sm">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-w-paper text-w-link ring-1 ring-inset ring-w-line2">
                <JobIcon size={16} weight="duotone" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-semibold text-w-strong">{s.name}</span>
                  <span className="shrink-0 text-w-xs text-w-muted">{s.job_label}</span>
                  <span className={cn(PILL_NEUTRAL, "ml-auto shrink-0")}>{runtimeName(s.cli, s.model)}</span>
                </span>
                <span className="mt-0.5 block truncate text-w-xs text-w-muted" title={s.duty}>{s.duty}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <InfoNote className="mt-2.5">
        Each one gets its own notes and one clear job, and only watches the pull requests and threads that matter to it. Remove any of them later.
      </InfoNote>
      {error && <p role="alert" className="mt-3 rounded-lg bg-w-rose px-3 py-2 text-w-sm text-w-danger">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
        {coders >= 2 && !plan.team && (
          <div className="mr-auto flex items-center gap-2.5 text-w-sm text-w-text">
            <Switch checked={team} disabled={busy} onChange={setTeam} label="Group the coders in a team" />
            <span>Group the coders in a team with its own channel</span>
          </div>
        )}
        <div className="flex items-center gap-2 @3xl/starter:hidden">{actions}</div>
      </div>
    </div>
  );
}
