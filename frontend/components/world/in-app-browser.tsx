"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowClockwise, ArrowLeft, ArrowRight, ArrowSquareOut, CaretDown, ChatsCircle, Globe, HandPointing, Plus, Quotes, SquareSplitHorizontal, UsersThree, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { BROWSER_EVENT, browserApi, isDesktopApp, type BrowserBox, type BrowserPage } from "@/lib/desktop";
import { worldApi, type WorldAgent, type WorldEvent } from "@/lib/world";
import { addPane, addressFor, BROWSER_HOME, browserLastKey, browserShowFrom, crewChannelName, DEFAULT_PROFILE, handOffMessage, loadPanes, loadProfiles, MAX_PANES, PANE_TITLE_MAX, pageQuote, paneLastKey, paneTitle, saveProfiles, shownPanes, type BrowserPane, type BrowserShow } from "@/lib/in-app-browser";
import { CloseButton, EmptyState, GHOST_ICON_BTN, WindowHeader } from "./settings-shell";
import { AgentFace } from "./channel-ui";
import { BrowserTile } from "./browser-view";
import { saveDraft } from "./drafts";
import { useWorldEvent } from "./loka-client";
import { MAIN_TARGET, sendQuote } from "./quote";
import { INPUT } from "./styles";

const LAST_KEY = "world.browser.last";
const LAST_MIGRATION_KEY = "world.browser.last.profiles";
const PROFILE_KEY = "world.browser.profile";
const PROFILES_KEY = "world.browser.profiles";
const PANES_KEY = "world.browser.panes";
const CHIP = "h-8 max-w-36 truncate rounded-lg border-2 px-2.5 text-w-xs font-semibold";
const CHIP_ON = "border-w-ink bg-w-lemon text-w-ink";
const CHIP_OFF = "border-w-line2 text-w-text2 hover:bg-w-sand";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {}
}

function storedPage(profile: string, slot: number, legacy: boolean): BrowserPage | null {
  const url = read(paneLastKey(profile, slot)) || (legacy && slot === 0 && !read(LAST_MIGRATION_KEY) ? read(LAST_KEY) : null);
  return url ? { url, loading: false, profile, pane: slot } : null;
}

export const OPEN_BROWSER = "world:open-browser";

export function openBrowser(url?: string) {
  window.dispatchEvent(new CustomEvent(OPEN_BROWSER, { detail: { url } }));
}

export function useBrowserShow(meId: string | null) {
  useWorldEvent(
    useCallback(
      (ev: WorldEvent) => {
        if (ev.type !== "browser.show" || ev.replayed || !meId || ev.payload.owner_user_id !== meId || !isDesktopApp()) return;
        const show = browserShowFrom(ev.seq, ev.payload);
        if (show) window.dispatchEvent(new CustomEvent(OPEN_BROWSER, { detail: { show } }));
      },
      [meId],
    ),
  );
}

type Talk = (channelId: string) => void | Promise<void>;

export function InAppBrowser({
  visible,
  onClose,
  sideToggle,
  startUrl,
  agents = [],
  onTalk,
  show = null,
}: {
  visible: boolean;
  onClose: () => void;
  sideToggle?: ReactNode;
  startUrl?: string | null;
  agents?: WorldAgent[];
  onTalk?: Talk;
  show?: BrowserShow | null;
}) {
  const desktop = isDesktopApp();
  const [profiles, setProfiles] = useState<string[]>(() => (typeof window === "undefined" ? [DEFAULT_PROFILE] : loadProfiles(read(PROFILES_KEY))));
  const [panes, setPanes] = useState<BrowserPane[]>(() =>
    typeof window === "undefined" ? [{ slot: 0, kind: "web", profile: DEFAULT_PROFILE }] : loadPanes(read(PANES_KEY), loadProfiles(read(PROFILES_KEY)), read(PROFILE_KEY) ?? DEFAULT_PROFILE),
  );
  const [grants, setGrants] = useState<Record<string, string>>({});
  const [granting, setGranting] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [talking, setTalking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [consent, setConsent] = useState<BrowserShow | null>(null);
  const shownId = useRef<number | null>(null);

  useEffect(() => {
    if (!show || shownId.current === show.id) return;
    shownId.current = show.id;
    setPanes((all) => {
      for (const p of all) if (p.kind === "web") void browserApi.close(p.slot).catch(() => {});
      return shownPanes(show);
    });
    setConsent(show.logins ? show : null);
  }, [show]);

  useLayoutEffect(() => {
    if (read(LAST_MIGRATION_KEY)) return;
    const legacy = read(LAST_KEY);
    const first = read(PROFILE_KEY) ?? DEFAULT_PROFILE;
    if (!read(browserLastKey(first)) && legacy) write(browserLastKey(first), legacy);
    write(LAST_MIGRATION_KEY, "1");
  }, []);

  useEffect(() => {
    write(PANES_KEY, JSON.stringify(panes));
  }, [panes]);

  useEffect(() => {
    if (!desktop) return;
    browserApi.grants().then(setGrants, () => {});
  }, [desktop]);

  useLayoutEffect(() => () => void browserApi.close().catch(() => {}), []);

  const grant = async (agentId: string, profile: string | null): Promise<boolean> => {
    setGranting(agentId);
    try {
      setGrants(await browserApi.grant(agentId, profile));
      setProblem(null);
      return true;
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : "That did not save. Try again.");
      return false;
    } finally {
      setGranting(null);
    }
  };

  const allow = async (ask: BrowserShow) => {
    setConsent(null);
    if (!ask.logins) return;
    if (!profiles.includes(ask.logins)) newProfile(ask.logins);
    for (const p of ask.panes) await grant(p.agent, ask.logins);
  };

  const change = (slot: number, next: BrowserPane) => {
    if (next.kind === "web") write(PROFILE_KEY, next.profile);
    const current = panes.find((pane) => pane.slot === slot);
    if (current?.kind === "web" && next.kind === "agent") void browserApi.close(slot).catch(() => {});
    setPanes((all) => all.map((p) => (p.slot === slot ? next : p)));
  };

  const remove = (slot: number) => {
    void browserApi.close(slot).catch(() => {});
    setPanes((all) => (all.length > 1 ? all.filter((p) => p.slot !== slot) : all));
  };

  const newProfile = (name: string): string | null => {
    const clean = name.trim();
    if (!clean || clean.length > 40) return null;
    const next = profiles.includes(clean) ? profiles : [...profiles, clean];
    setProfiles(next);
    write(PROFILES_KEY, saveProfiles(next));
    return clean;
  };

  const byId = new Map(agents.map((a) => [a.id, a]));
  const crew = [...new Set(panes.flatMap((p) => (p.kind === "agent" && byId.has(p.agent) ? [p.agent] : [])))].map((id) => byId.get(id)!);
  const firstWeb = panes.find((p) => p.kind === "web")?.slot ?? null;

  const talk = async () => {
    if (crew.length === 0 || !onTalk) return;
    setTalking(true);
    try {
      const name = crewChannelName(crew.map((a) => a.name));
      const ids = crew.map((a) => a.id);
      let channelId: string | null = null;
      try {
        channelId = (await worldApi.createChannel(name, "Agents browsing side by side", ids)).id;
      } catch {
        const existing = (await worldApi.channels()).find((c) => c.name === name);
        if (existing) {
          channelId = existing.id;
          await Promise.all(ids.map((id) => worldApi.addMember(existing.id, "agent", id).catch(() => null)));
        }
      }
      if (!channelId) throw new Error("no channel");
      saveDraft(`channel:${channelId}`, "@channel ");
      await onTalk(channelId);
      setProblem(null);
    } catch {
      setProblem("The channel could not open. Try again.");
    } finally {
      setTalking(false);
    }
  };

  const single = panes.length === 1;
  const controls = (
    <>
      <button
        type="button"
        aria-label="Add a page beside this one"
        title="Add a page beside this one"
        disabled={panes.length >= MAX_PANES}
        onClick={() => setPanes((all) => addPane(all, profiles[0] ?? DEFAULT_PROFILE))}
        className={GHOST_ICON_BTN}
      >
        <SquareSplitHorizontal size={16} weight="bold" />
      </button>
      {crew.length > 0 && onTalk && (
        <button type="button" disabled={talking} onClick={() => void talk()} title="Open a channel with these agents beside the pages" className={cn(GHOST_ICON_BTN, "w-auto gap-1.5 px-2.5 text-w-xs font-semibold")}>
          <ChatsCircle size={16} weight="bold" />
          Talk to {crew.length === 1 ? crew[0].name : `these ${crew.length}`}
        </button>
      )}
      <button
        type="button"
        aria-pressed={sharing}
        aria-label="Which logins your agents use"
        title="Which logins your agents use"
        onClick={() => setSharing((on) => !on)}
        className={cn(GHOST_ICON_BTN, sharing && "bg-w-sand")}
      >
        <UsersThree size={16} weight="bold" />
      </button>
      {sideToggle}
      <CloseButton onClose={onClose} label="Close the browser" />
    </>
  );

  if (!desktop) {
    return (
      <section className="flex h-full min-h-0 w-full flex-col">
        <WindowHeader title="Browser" onClose={onClose} />
        <div className="grid flex-1 place-items-center p-6">
          <EmptyState icon={Globe} title="The browser lives in the Loka Mac app" description="Open Loka on your Mac to browse here with your agents and channels beside you." />
        </div>
      </section>
    );
  }

  return (
    <section className="flex h-full min-h-0 w-full flex-col">
      {!single && <div className="flex h-14 shrink-0 items-center justify-end gap-1.5 border-b-2 border-dashed border-w-line2 px-3">{controls}</div>}
      {sharing && (
        <div className="flex flex-col gap-2 border-b-2 border-dashed border-w-line2 px-3 py-2 text-w-xs">
          {agents.length === 0 && <span className="text-w-text2">You have no agents yet.</span>}
          {agents.map((agent) => (
            <div key={agent.id} className="flex flex-wrap items-center gap-1.5">
              <span className="w-28 truncate font-semibold text-w-text">{agent.name}</span>
              <LoginPicker profiles={profiles} value={grants[agent.id] ?? null} busy={granting === agent.id} onPick={(p) => void grant(agent.id, p)} />
            </div>
          ))}
          <span className="text-w-text2">An agent gets the cookies of the profile you pick when it browses, kept up to date as you browse. Sign-ins kept only in page storage do not carry over.</span>
        </div>
      )}
      {consent && (
        <div className="flex flex-wrap items-center gap-2 border-b-2 border-dashed border-w-line2 bg-w-lemon/40 px-3 py-2 text-w-sm">
          <span className="min-w-0 flex-1 text-w-text">
            {consent.by ?? "Your agent"} asks to let {consent.panes.map((p) => byId.get(p.agent)?.name ?? "an agent").join(", ")} use your {consent.logins} logins.
          </span>
          <button type="button" onClick={() => setConsent(null)} className={cn(CHIP, CHIP_OFF)}>
            Not now
          </button>
          <button type="button" onClick={() => void allow(consent)} className={cn(CHIP, CHIP_ON)}>
            Allow
          </button>
        </div>
      )}
      {problem && <p className="px-3 py-1.5 text-w-sm text-w-danger">{problem}</p>}
      <div className={cn("grid min-h-0 flex-1 gap-0.5 bg-w-line2", panes.length > 1 && "grid-cols-2", panes.length > 2 && "grid-rows-2")}>
        {panes.map((pane, i) => {
          const wide = panes.length === 3 && i === 2;
          const shared = {
            pane,
            profiles,
            agents,
            removable: !single,
            trailing: single ? controls : null,
            grants,
            onGrant: grant,
            onChange: (next: BrowserPane) => change(pane.slot, next),
            onRemove: () => remove(pane.slot),
            onNewProfile: newProfile,
          };
          return (
            <div key={pane.slot} className={cn("flex min-h-0 min-w-0 flex-col bg-w-paper", wide && "col-span-2")}>
              {pane.kind === "web" ? (
                <WebPane {...shared} profile={pane.profile} visible={visible} startUrl={pane.slot === firstWeb ? startUrl ?? null : null} />
              ) : (
                <AgentPane {...shared} agent={byId.get(pane.agent) ?? null} visible={visible} login={grants[pane.agent] ?? null} granting={granting === pane.agent} onLogin={(p) => void grant(pane.agent, p)} />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function LoginPicker({ profiles, value, busy, onPick }: { profiles: string[]; value: string | null; busy: boolean; onPick: (profile: string | null) => void }) {
  return (
    <>
      <button type="button" aria-pressed={value === null} disabled={busy} onClick={() => onPick(null)} className={cn(CHIP, value === null ? CHIP_ON : CHIP_OFF)}>
        No logins
      </button>
      {profiles.map((name) => (
        <button key={name} type="button" aria-pressed={value === name} disabled={busy} onClick={() => onPick(name)} className={cn(CHIP, value === name ? CHIP_ON : CHIP_OFF)}>
          {name}
        </button>
      ))}
    </>
  );
}

type PaneProps = {
  pane: BrowserPane;
  profiles: string[];
  agents: WorldAgent[];
  grants: Record<string, string>;
  onGrant: (agentId: string, profile: string | null) => Promise<boolean>;
  removable: boolean;
  trailing: ReactNode;
  onChange: (next: BrowserPane) => void;
  onRemove: () => void;
  onNewProfile: (name: string) => string | null;
};

function PaneBar({ pane, removable, trailing, onRemove, label, icon, choosing, onChoose, children }: PaneProps & { label: string; icon: ReactNode; choosing: boolean; onChoose: () => void; children: ReactNode }) {
  return (
    <div className={cn("flex shrink-0 items-center gap-1.5 border-b-2 border-dashed border-w-line2 bg-w-paper px-3", trailing ? "h-14" : "h-12")}>
      <button
        type="button"
        aria-expanded={choosing}
        onClick={onChoose}
        title={pane.kind === "web" ? "Pick a profile or an agent for this page" : "Pick who this page shows"}
        className={cn("flex h-9 max-w-44 shrink-0 items-center gap-1.5 rounded-lg border-2 px-2 text-w-xs font-semibold", choosing ? CHIP_ON : CHIP_OFF)}
      >
        {icon}
        <span className="truncate">{label}</span>
        <CaretDown size={12} weight="bold" className="shrink-0" />
      </button>
      {children}
      {removable && (
        <button type="button" aria-label="Close this page" title="Close this page" onClick={onRemove} className={GHOST_ICON_BTN}>
          <X size={15} weight="bold" />
        </button>
      )}
      {trailing}
    </div>
  );
}

function PaneChooser({ pane, profiles, agents, onChange, onNewProfile, onDone, extra }: PaneProps & { onDone: () => void; extra?: ReactNode }) {
  const [adding, setAdding] = useState<string | null>(null);
  const [name, setName] = useState(pane.title ?? "");
  const pick = (next: BrowserPane) => {
    onChange({ ...next, title: pane.title });
    onDone();
  };
  const rename = (e?: React.FormEvent) => {
    e?.preventDefault();
    const title = paneTitle(name);
    if (title === pane.title) return;
    onChange({ ...pane, title });
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = onNewProfile(adding ?? "");
    if (!name) return;
    setAdding(null);
    pick({ slot: pane.slot, kind: "web", profile: name });
  };
  return (
    <div className="flex shrink-0 flex-col gap-2 border-b-2 border-dashed border-w-line2 bg-w-paper px-3 py-2 text-w-xs">
      <form onSubmit={rename} className="flex items-center gap-1.5">
        <span className="w-20 shrink-0 text-w-text2">Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => rename()} aria-label="Name this page" placeholder="Name this page" maxLength={PANE_TITLE_MAX} className={cn(INPUT, "h-8 w-48")} />
      </form>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-20 shrink-0 text-w-text2">You browse</span>
        {profiles.map((name) => {
          const on = pane.kind === "web" && pane.profile === name;
          return (
            <button key={name} type="button" aria-pressed={on} onClick={() => pick({ slot: pane.slot, kind: "web", profile: name })} className={cn(CHIP, on ? CHIP_ON : CHIP_OFF)}>
              {name}
            </button>
          );
        })}
        {adding === null ? (
          <button type="button" onClick={() => setAdding("")} className={cn(CHIP, CHIP_OFF, "inline-flex items-center gap-1")}>
            <Plus size={12} weight="bold" />
            New profile
          </button>
        ) : (
          <form onSubmit={submit}>
            <input autoFocus value={adding} onChange={(e) => setAdding(e.target.value)} onBlur={() => !adding.trim() && setAdding(null)} aria-label="Profile name" placeholder="Profile name" maxLength={40} className={cn(INPUT, "h-8 w-32")} />
          </form>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-20 shrink-0 text-w-text2">Watch agent</span>
        {agents.length === 0 && <span className="text-w-text2">You have no agents yet.</span>}
        {agents.map((agent) => {
          const on = pane.kind === "agent" && pane.agent === agent.id;
          return (
            <button key={agent.id} type="button" aria-pressed={on} onClick={() => pick({ slot: pane.slot, kind: "agent", agent: agent.id })} className={cn(CHIP, "inline-flex items-center gap-1.5", on ? CHIP_ON : CHIP_OFF)}>
              <AgentFace agent={agent} size={16} />
              {agent.name}
            </button>
          );
        })}
      </div>
      {extra}
    </div>
  );
}

function WebPane(props: PaneProps & { profile: string; visible: boolean; startUrl: string | null }) {
  const { pane, profile, visible, startUrl } = props;
  const slot = pane.slot;
  const desktop = isDesktopApp();
  const host = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<BrowserPage | null>(() => (typeof window === "undefined" ? null : storedPage(profile, slot, true)));
  const [address, setAddress] = useState(() => page?.url ?? "");
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const profileRef = useRef(profile);
  const shown = visible;
  const visibleRef = useRef(shown);
  const pages = useRef(new Map<string, BrowserPage>(page ? [[profile, page]] : []));
  const readyProfile = useRef<string | null>(null);
  const lifecycle = useRef(0);
  const lastPlaced = useRef<string | null>(null);
  const startIntent = useRef({ value: startUrl, consumed: false });

  if (profileRef.current !== profile) {
    profileRef.current = profile;
    readyProfile.current = null;
    const next = pages.current.get(profile) ?? storedPage(profile, slot, false);
    if (next) pages.current.set(profile, next);
    if ((page?.profile ?? null) !== profile) setPage(next);
  }
  visibleRef.current = shown;
  if (startIntent.current.value !== startUrl) startIntent.current = { value: startUrl, consumed: false };

  useLayoutEffect(() => {
    const onPage = (e: Event) => {
      const next = (e as CustomEvent<BrowserPage>).detail;
      if (!next?.url || (next.pane ?? 0) !== slot || next.profile !== profileRef.current) return;
      readyProfile.current = next.profile;
      pages.current.set(next.profile, next);
      setPage(next);
      if (!next.loading) write(paneLastKey(next.profile, slot), next.url);
    };
    window.addEventListener(BROWSER_EVENT, onPage);
    return () => window.removeEventListener(BROWSER_EVENT, onPage);
  }, [slot]);

  const box = useCallback((): BrowserBox | null => {
    const rect = host.current?.getBoundingClientRect();
    if (!rect || rect.width < 2 || rect.height < 2) return null;
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height, viewport: window.innerHeight };
  }, []);

  useLayoutEffect(() => {
    if (!desktop || !shown) return;
    let frame = 0;
    const open = () => {
      const at = box();
      if (!at) {
        frame = requestAnimationFrame(open);
        return;
      }
      const explicit = startIntent.current.value && !startIntent.current.consumed ? startIntent.current.value : null;
      if (explicit) startIntent.current.consumed = true;
      const wanted = explicit || read(paneLastKey(profile, slot)) || BROWSER_HOME;
      const request = ++lifecycle.current;
      readyProfile.current = null;
      lastPlaced.current = `${profile}:${at.x}:${at.y}:${at.width}:${at.height}:${at.viewport}`;
      browserApi.open(profile, wanted, at, !explicit, slot).then(
        () => {
          if (request === lifecycle.current && profileRef.current === profile && visibleRef.current) {
            readyProfile.current = profile;
            setProblem(null);
          } else if (profileRef.current === profile && !visibleRef.current) {
            void browserApi.hide(slot).catch(() => {});
          }
        },
        (e: unknown) => {
          if (explicit && startIntent.current.value === explicit) startIntent.current.consumed = false;
          if (request === lifecycle.current && profileRef.current === profile && visibleRef.current) {
            setProblem(e instanceof Error && e.message === "desktop_unavailable" ? null : "The browser could not open. Update the Loka app and try again.");
          }
        },
      );
    };
    open();
    return () => cancelAnimationFrame(frame);
  }, [desktop, shown, profile, slot, startUrl, box]);

  useLayoutEffect(() => {
    if (!desktop) return;
    if (!shown) {
      lifecycle.current += 1;
      lastPlaced.current = null;
      void browserApi.hide(slot).catch(() => {});
      return;
    }
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const at = box();
        if (!at) return;
        const placed = `${profile}:${at.x}:${at.y}:${at.width}:${at.height}:${at.viewport}`;
        if (lastPlaced.current === placed) return;
        lastPlaced.current = placed;
        void browserApi.place(at, slot).catch(() => {});
      });
    };
    const observer = new ResizeObserver(follow);
    if (host.current) observer.observe(host.current);
    window.addEventListener("resize", follow);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", follow);
    };
  }, [desktop, shown, profile, slot, box]);

  useLayoutEffect(() => () => void browserApi.hide(slot).catch(() => {}), [slot]);

  useEffect(() => {
    if (!editing) setAddress(page?.url ?? "");
  }, [page?.url, editing]);

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const target = addressFor(address);
    if (!target || readyProfile.current !== profile) return;
    setEditing(false);
    void browserApi.go(profile, target, slot).catch(() => setProblem("That page could not open."));
  };

  const step = (which: "back" | "forward" | "reload") => {
    if (readyProfile.current === profile) void browserApi.step(profile, which, slot).catch(() => {});
  };

  const [handing, setHanding] = useState(false);
  const [asking, setAsking] = useState(false);

  const readPage = async () => {
    if (readyProfile.current !== profile) throw new Error("not ready");
    return browserApi.page(profile, slot);
  };

  const ask = async () => {
    setAsking(true);
    try {
      sendQuote(MAIN_TARGET, pageQuote(await readPage()));
      setProblem(null);
    } catch (e) {
      setProblem(e instanceof Error && e.message && e.message !== "not ready" ? e.message : "This page could not be read yet. Try again once it loads.");
    } finally {
      setAsking(false);
    }
  };

  return (
    <>
      <PaneBar {...props} label={pane.title ?? profile} icon={<Globe size={14} weight="bold" className="shrink-0" />} choosing={choosing} onChoose={() => setChoosing((on) => !on)}>
        <button type="button" aria-label="Back" title="Back" onClick={() => step("back")} className={GHOST_ICON_BTN}>
          <ArrowLeft size={16} weight="bold" />
        </button>
        <button type="button" aria-label="Forward" title="Forward" onClick={() => step("forward")} className={GHOST_ICON_BTN}>
          <ArrowRight size={16} weight="bold" />
        </button>
        <button type="button" aria-label="Reload" title="Reload" onClick={() => step("reload")} className={GHOST_ICON_BTN}>
          <ArrowClockwise size={16} weight="bold" />
        </button>
        <form onSubmit={go} className="min-w-0 flex-1">
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              setEditing(true);
              const field = e.target;
              requestAnimationFrame(() => field.select());
            }}
            onBlur={() => setEditing(false)}
            aria-label="Address"
            placeholder="Search or type a web address"
            className={cn(INPUT, "h-9 w-full")}
          />
        </form>
        <button type="button" aria-label="Ask about this page" title="Ask about this page" disabled={asking} onClick={() => void ask()} className={GHOST_ICON_BTN}>
          <Quotes size={16} weight="bold" />
        </button>
        <button
          type="button"
          aria-expanded={handing}
          aria-label="Hand this page to an agent"
          title="Hand this page to an agent"
          onClick={() => {
            setChoosing(false);
            setHanding((on) => !on);
          }}
          className={cn(GHOST_ICON_BTN, handing && "bg-w-sand")}
        >
          <HandPointing size={16} weight="bold" />
        </button>
        {page?.url && (
          <a href={page.url} target="_blank" rel="noopener noreferrer" aria-label="Open in your default browser" title="Open in your default browser" className={GHOST_ICON_BTN}>
            <ArrowSquareOut size={16} weight="bold" />
          </a>
        )}
      </PaneBar>
      {choosing && <PaneChooser {...props} onDone={() => setChoosing(false)} />}
      {handing && (
        <HandOff
          {...props}
          profile={profile}
          readPage={readPage}
          onDone={(agent, title) => {
            setHanding(false);
            if (agent) props.onChange({ slot, kind: "agent", agent, ...(title ? { title } : {}) });
          }}
        />
      )}
      {problem && <p className="px-3 py-1.5 text-w-sm text-w-danger">{problem}</p>}
      <div ref={host} className="min-h-0 flex-1 bg-w-card" />
    </>
  );
}

function HandOff({
  agents,
  grants,
  onGrant,
  profile,
  readPage,
  onDone,
}: PaneProps & { profile: string; readPage: () => Promise<{ url: string; title: string; selection: string; text: string }>; onDone: (agent: string | null, title?: string) => void }) {
  const [picked, setPicked] = useState<string | null>(agents.length === 1 ? agents[0].id : null);
  const [task, setTask] = useState("");
  const [share, setShare] = useState(true);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const agent = agents.find((a) => a.id === picked) ?? null;
  const has = agent ? grants[agent.id] === profile : false;

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agent) return;
    setSending(true);
    try {
      const page = await readPage();
      const shared = has || (share && (await onGrant(agent.id, profile)));
      await worldApi.send(agent.id, handOffMessage(task, page.url, profile, shared), [], undefined, undefined, undefined, undefined, undefined, pageQuote(page));
      onDone(agent.id, paneTitle(task) ?? paneTitle(page.title));
    } catch {
      setProblem(`That did not reach ${agent.name}. Try again once the page loads.`);
    } finally {
      setSending(false);
    }
  };

  return (
    <form onSubmit={send} className="flex shrink-0 flex-col gap-2 border-b-2 border-dashed border-w-line2 bg-w-paper px-3 py-2 text-w-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-20 shrink-0 text-w-text2">Hand to</span>
        {agents.length === 0 && <span className="text-w-text2">You have no agents yet.</span>}
        {agents.map((a) => (
          <button key={a.id} type="button" aria-pressed={picked === a.id} onClick={() => setPicked(a.id)} className={cn(CHIP, "inline-flex items-center gap-1.5", picked === a.id ? CHIP_ON : CHIP_OFF)}>
            <AgentFace agent={a} size={16} />
            {a.name}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        <span className="w-20 shrink-0 text-w-text2">To do</span>
        <input autoFocus value={task} onChange={(e) => setTask(e.target.value)} aria-label="What the agent should do" placeholder="What should it do from here?" className={cn(INPUT, "h-8 min-w-0 flex-1")} />
        <button type="submit" disabled={!agent || sending} className={cn(CHIP, CHIP_ON, "shrink-0")}>
          {sending ? "Handing off" : "Hand off"}
        </button>
      </div>
      {agent && (
        <label className="flex items-center gap-2 text-w-text2">
          <input type="checkbox" checked={has || share} disabled={has} onChange={(e) => setShare(e.target.checked)} />
          {has ? `${agent.name} already uses your ${profile} logins.` : `Let ${agent.name} use your ${profile} logins for this.`}
        </label>
      )}
      {problem && <p className="text-w-sm text-w-danger">{problem}</p>}
      <span className="text-w-text2">The page turns into {agent ? `${agent.name}'s` : "the agent's"} live browser, so you can watch it and take control at any time.</span>
    </form>
  );
}

function AgentPane(props: PaneProps & { agent: WorldAgent | null; visible: boolean; login: string | null; granting: boolean; onLogin: (profile: string | null) => void }) {
  const { pane, agent, visible, login, granting, onLogin, profiles } = props;
  const [choosing, setChoosing] = useState(!agent);
  return (
    <>
      <PaneBar
        {...props}
        label={pane.title ?? agent?.name ?? "Pick an agent"}
        icon={agent ? <AgentFace agent={agent} size={16} /> : <UsersThree size={14} weight="bold" className="shrink-0" />}
        choosing={choosing}
        onChoose={() => setChoosing((on) => !on)}
      >
        <span className="min-w-0 flex-1 truncate text-w-xs text-w-text2">{agent ? (login ? `Uses your ${login} logins` : "Browses with its own logins") : ""}</span>
      </PaneBar>
      {choosing && (
        <PaneChooser
          {...props}
          onDone={() => setChoosing(false)}
          extra={
            agent && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="w-20 shrink-0 text-w-text2">Its logins</span>
                <LoginPicker profiles={profiles} value={login} busy={granting} onPick={onLogin} />
              </div>
            )
          }
        />
      )}
      <div className="min-h-0 flex-1">
        {agent ? (
          <BrowserTile key={agent.id} agentId={agent.id} questId={null} name={agent.name} hidden={!visible} />
        ) : (
          <div className="grid h-full place-items-center p-6">
            <EmptyState icon={UsersThree} title="Pick an agent to watch" description="Its browser shows here while it works, and you can take control when it needs you." />
          </div>
        )}
      </div>
    </>
  );
}
