"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowSquareOut,
  BookOpenText,
  CalendarDots,
  CaretDown,
  ChatCircleDots,
  GitBranch,
  GitPullRequest,
  Plugs,
  Scroll,
  ShieldCheck,
  SquaresFour,
  UsersThree,
  FolderOpen,
  Keyboard,
  RocketLaunch,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { SOLO } from "@/lib/edition";
import { markWelcomeRead } from "@/lib/welcome";
import { requestView, type ViewTab } from "@/lib/view-tabs";
import type { WorldAgent } from "@/lib/world";
import { requestSetup } from "./setup-hint";
import { AgentFace } from "./channel-ui";
import { LokaMark } from "./loka-mark";
import { Keycap } from "./keycap";
import { CollapsibleContent } from "./controls";
import { BTN_PRIMARY_SM, BTN_SECONDARY_SM, FOCUS, PIXEL } from "./styles";

type Place = { key: string; title: string; line: string; icon: Icon; open: () => void };
type Resource = { slug: string; title: string; line: string; icon: Icon };

const RESOURCES: Resource[] = [
  { slug: "quickstart", title: "Quickstart", line: "Your first task, start to finish.", icon: RocketLaunch },
  { slug: "agents", title: "Agents", line: "How agents remember, plan and hand off work.", icon: UsersThree },
  { slug: "quests", title: "Tasks", line: "How work runs, gets reviewed and lands as a pull request.", icon: Scroll },
  { slug: "memory", title: "Pages and workspaces", line: "Pages like this one, notes and shared boards.", icon: BookOpenText },
  { slug: "automation", title: "Schedules", line: "Agents that check in on their own.", icon: CalendarDots },
  { slug: "integrations", title: "Integrations", line: "GitHub, Slack, Linear, Notion and more.", icon: Plugs },
  { slug: "safety", title: "Safety", line: "What agents can and cannot do without asking you.", icon: ShieldCheck },
  { slug: "shortcuts", title: "Keyboard shortcuts", line: "Move around Loka without the mouse.", icon: Keyboard },
];

const CARD = "rounded-xl border-2 border-w-line2 bg-w-card/70";
const HEADING = "text-w-lg font-semibold tracking-[-0.01em] text-w-strong";

function view(target: ViewTab) {
  return () => requestView(target);
}

function openAgent(id: string) {
  window.dispatchEvent(new CustomEvent("world:open-agent", { detail: { id } }));
}

function Section({ title, line, children }: { title: string; line?: string; children: ReactNode }) {
  return (
    <section className="mt-12 first:mt-0">
      <h2 className={HEADING}>{title}</h2>
      {line && <p className="mt-1 text-pretty text-w-sm text-w-muted">{line}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Step({ n, icon: StepIcon, title, children }: { n: number; icon: Icon; title: string; children: ReactNode }) {
  return (
    <li className={cn(CARD, "relative flex flex-col gap-3 p-4")}>
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg border-2 border-w-ink bg-w-aqua text-w-link shadow-[0_2px_0_rgb(var(--w-ink))]">
          <StepIcon size={18} weight="duotone" />
        </span>
        <span className="text-w-2xs font-semibold tabular-nums text-w-muted">Step {n}</span>
      </div>
      <div>
        <h3 className="text-w-base font-semibold text-w-strong">{title}</h3>
        <p className="mt-1 text-pretty text-w-sm leading-relaxed text-w-text2">{children}</p>
      </div>
    </li>
  );
}

function PlaceCard({ place }: { place: Place }) {
  return (
    <li>
      <button
        type="button"
        onClick={place.open}
        className={cn(CARD, "group/place flex h-full w-full items-start gap-3 p-3.5 text-left transition-colors duration-150 hover:border-w-ink hover:bg-w-paper", FOCUS, "focus-visible:ring-offset-0")}
      >
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-w-sand text-w-link">
          <place.icon size={17} weight="duotone" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-w-sm font-semibold text-w-strong">
            {place.title}
            <ArrowRight size={12} weight="bold" className="text-w-faint transition-colors duration-150 group-hover/place:text-w-link" />
          </span>
          <span className="mt-0.5 block text-pretty text-w-xs leading-relaxed text-w-muted">{place.line}</span>
        </span>
      </button>
    </li>
  );
}

function ResourceLink({ resource }: { resource: Resource }) {
  return (
    <li>
      <a
        href={`/docs/${resource.slug}`}
        target="_blank"
        rel="noopener noreferrer"
        className={cn("group/doc flex items-start gap-3 rounded-lg px-2.5 py-2 transition-colors duration-150 hover:bg-w-sand/60", FOCUS, "focus-visible:ring-offset-0")}
      >
        <resource.icon size={16} weight="duotone" className="mt-0.5 shrink-0 text-w-muted group-hover/doc:text-w-link" />
        <span className="min-w-0 flex-1">
          <span className="inline-flex items-center gap-1 text-w-sm font-semibold text-w-link underline decoration-w-link/30 underline-offset-3 group-hover/doc:decoration-w-link">
            {resource.title}
            <ArrowSquareOut size={11} weight="bold" />
          </span>
          <span className="mt-0.5 block text-pretty text-w-xs leading-relaxed text-w-muted">{resource.line}</span>
        </span>
      </a>
    </li>
  );
}

export function WelcomeGuide({ agent, children }: { agent: WorldAgent | null; children?: ReactNode }) {
  const [showText, setShowText] = useState(false);
  useEffect(() => {
    markWelcomeRead();
  }, []);
  const name = agent?.name ?? "your main agent";
  const places: Place[] = [
    ...(agent ? [{ key: "chat", title: `Chat with ${agent.name}`, line: "Ask for anything. Big jobs become tasks for the team.", icon: ChatCircleDots, open: () => openAgent(agent.id) }] : []),
    { key: "quests", title: "Tasks", line: "See what agents are working on and hand off new work.", icon: Scroll, open: view("quests") },
    { key: "agents", title: "Agents", line: "Meet your team, add agents and group them into teams.", icon: UsersThree, open: view("agents") },
    { key: "pages", title: "Pages", line: "Write-ups from your agents and you, linked like a notebook.", icon: BookOpenText, open: view("pages") },
    { key: "workspaces", title: "Workspaces", line: "Shared boards for notes, media and live work.", icon: SquaresFour, open: view("workspaces") },
    { key: "schedules", title: "Schedules", line: "Have agents check in on their own, like every weekday at 9.", icon: CalendarDots, open: view("schedules") },
    { key: "folders", title: "Folders", line: "Quick questions and edits in a folder on your Mac.", icon: FolderOpen, open: view("workshop") },
    { key: "connect", title: "Connections", line: "Plug in GitHub, Slack, Linear, Notion and more.", icon: Plugs, open: () => requestSetup("connections") },
  ];
  return (
    <div className="pb-6">
      <header className="relative overflow-hidden rounded-2xl border-2 border-w-ink bg-w-card px-5 pb-7 pt-6 shadow-[0_3px_0_rgb(var(--w-ink))] @xl/reader:px-8 @xl/reader:pb-9 @xl/reader:pt-8">
        <span aria-hidden className="grid size-14 place-items-center rounded-2xl border-2 border-w-ink bg-w-paper shadow-[0_2px_0_rgb(var(--w-ink))]">
          <LokaMark className="size-9" />
        </span>
        <h1 className={cn(PIXEL, "mt-5 text-balance text-w-2xl leading-tight text-w-strong @xl/reader:text-w-3xl")}>Welcome to Loka</h1>
        <p className="mt-3 max-w-[60ch] text-pretty text-w-base leading-relaxed text-w-text2">
          Your agents live here. Hand them real work, and they come back with a pull request and a short report. This page shows how it works and where everything is.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3">
          {agent && (
            <span className="inline-flex items-center gap-2 text-w-sm text-w-muted">
              <AgentFace agent={agent} size={24} rounded="rounded-md" />
              <span>
                From <span className="font-semibold text-w-text">{agent.name}</span>, your main agent
              </span>
            </span>
          )}
          <span className="flex flex-wrap items-center gap-2">
            {agent && (
              <button type="button" onClick={() => openAgent(agent.id)} className={BTN_PRIMARY_SM}>
                <ChatCircleDots size={14} weight="bold" />
                Ask {agent.name}
              </button>
            )}
            {!SOLO && (
              <a href="/docs/quickstart" target="_blank" rel="noopener noreferrer" className={BTN_SECONDARY_SM}>
                <BookOpenText size={14} weight="bold" />
                Read the quickstart
              </a>
            )}
          </span>
        </div>
      </header>

      <div className="mt-12">
        <Section title="How it works" line="Three steps, whatever the job.">
          <ol className="grid grid-cols-1 gap-3 @2xl/reader:grid-cols-3">
            <Step n={1} icon={ChatCircleDots} title="Ask">
              Tell {name} what you need on Home or in chat: fix a bug, research a topic, sort out a document.
            </Step>
            <Step n={2} icon={GitBranch} title="An agent takes it">
              A coding agent works on it in its own copy of your code, so nothing lands until you say so.
            </Step>
            <Step n={3} icon={GitPullRequest} title="You review">
              It opens a pull request with a short report. Read it, ask for changes, or merge it.
            </Step>
          </ol>
        </Section>

        <Section title="Find your way around" line="Each card opens that part of Loka.">
          <ul className="grid grid-cols-1 gap-2.5 @xl/reader:grid-cols-2 @4xl/reader:grid-cols-3">
            {places.map((place) => (
              <PlaceCard key={place.key} place={place} />
            ))}
          </ul>
        </Section>

        {!SOLO && (
          <Section title="Learn more" line="Short guides in the docs. Each one opens in a new tab.">
            <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 @xl/reader:grid-cols-2">
              {RESOURCES.map((resource) => (
                <ResourceLink key={resource.slug} resource={resource} />
              ))}
            </ul>
          </Section>
        )}

        <Section title="Handy keys">
          <ul className="flex flex-wrap gap-2.5">
            {[
              { keys: ["⌘", "K"], label: "Search everything" },
              { keys: ["?"], label: "See every shortcut" },
              { keys: ["E"], label: "Edit a page" },
            ].map((item) => (
              <li key={item.label} className={cn(CARD, "flex items-center gap-2.5 px-3 py-2 text-w-sm text-w-text2")}>
                <span className="flex items-center gap-1">
                  {item.keys.map((key) => (
                    <Keycap key={key} size="sm">
                      {key}
                    </Keycap>
                  ))}
                </span>
                {item.label}
              </li>
            ))}
          </ul>
        </Section>

        <div className={cn(CARD, "mt-12 flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5")}>
          <p className="min-w-0 flex-1 basis-64 text-pretty text-w-sm leading-relaxed text-w-text2">
            Stuck? Open <span className="font-semibold text-w-text">Help</span> at the bottom of the sidebar for {SOLO ? "shortcuts" : "the docs, shortcuts"} and what is new, or ask {name}. You can ask about this page too.
          </p>
          {children && (
            <button type="button" onClick={() => setShowText((open) => !open)} aria-expanded={showText} className={BTN_SECONDARY_SM}>
              <CaretDown size={12} weight="bold" className={cn("transition-transform duration-200 ease-w-out motion-reduce:transition-none", showText && "rotate-180")} />
              {showText ? "Hide the page text" : "Show the page text"}
            </button>
          )}
        </div>
        {children && (
          <CollapsibleContent open={showText}>
            <div className="mt-6 border-t border-w-line pt-6">{children}</div>
          </CollapsibleContent>
        )}
      </div>
    </div>
  );
}

export function WelcomeFrame({ on, agent, children }: { on: boolean; agent: WorldAgent | null; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return <WelcomeGuide agent={agent}>{children}</WelcomeGuide>;
}
