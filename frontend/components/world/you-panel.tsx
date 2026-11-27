"use client";

import { SOLO } from "@/lib/edition";
import { AgentFace, PlayerAvatar, usePortrait } from "./channel-ui";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowsClockwise, Broom, Camera, HandPalm, Buildings, ClockCounterClockwise, Code, Crown, Database, Desktop, DeviceMobile, GithubLogo, LockKey, Star, UserPlus, Key, Keyboard, ListChecks, Microphone, Palette, Play, Plus, Scroll, ShareNetwork, SignOut, SlackLogo, SpeakerHigh, TerminalWindow, UserCircle, UsersThree } from "@phosphor-icons/react";
import { AvatarPickerModal } from "./avatar-picker-modal";
import { useAvatar } from "@/lib/avatars";
import { cn } from "@/lib/utils";
import { ShortcutGroups } from "./shortcuts";
import { worldApi, type WorldAgent, type WorldRule } from "@/lib/world";
import { useQuery } from "@tanstack/react-query";
import { qk } from "@/lib/query-keys";
import { ConfirmDelete, WSelect, Segmented } from "./controls";
import { PLAYER_LOOK } from "./engine";
import type { BeforeBigWork, Me } from "./hud";
import { BTN, BTN_DANGER, BTN_MD, BTN_PRIMARY, BTN_PRIMARY_SM, BTN_SECONDARY, BTN_SECONDARY_SM, BTN_SM, INPUT, PILL_NEUTRAL } from "./styles";
import { Shimmer } from "./work-ui";
import { MicCheck, PushToTalkKeys, VoiceField } from "./voice-ui";
import { setDictationEngine, useDictationEngine, wisprConfigured, type DictationEngine } from "./dictation-engine";
import { Keycap } from "./keycap";
import { EnvironmentPanel } from "./environment";
import { CommandRulesPanel } from "./command-rules-ui";
import { SharedKeysPanel } from "./shared-keys";
import { SetupChecklist, SetupHint, useFeature } from "./setup-hint";
import { DevicesPanel } from "./desktop-devices";
import { GithubSection } from "./github-ui";
import { ApiTokensSection } from "./api-tokens";
import { StorageSection } from "./storage-ui";
import { useThemeMode, type ThemeMode } from "./theme";
import { previewSound, SOUND_KINDS, useSoundPrefs } from "./sounds";
import { newArtStatus, onNewArtStatus } from "./sprites";
import { UpdatesPage, useUpdates } from "./updates-ui";
import { COUNT_PILL, Disclose, InfoNote, GHOST_ICON_BTN, SEARCH_ROW_FOCUS, SEARCH_ROW_RING, SettingsCard, SettingsGroup, SettingsRow, SettingsShell, Switch, Loaded, type SettingsNavItem, EmptyState } from "./settings-shell";
import { runtimeName } from "@/lib/model-names";
import { escapeTaken } from "@/lib/escape";
import { CLOSE_CHOICES } from "@/lib/terminal-close";
import { useCloseChoice } from "./terminal-close";

const SCOPES = [
  { value: "all", label: "Always", hint: "talking and working" },
  { value: "talk", label: "When talking", hint: "how they reply to you" },
  { value: "work", label: "When working", hint: "how they do quests" },
  { value: "allow", label: "Approved action", hint: "quests may do it without being stopped" },
];

const BEFORE_BIG_WORK = [
  { value: "ask_when_unclear", label: "Ask when unclear", hint: "default" },
  { value: "just_build", label: "Just build", hint: "make reasonable assumptions" },
  { value: "always_show_plan", label: "Always show a plan", hint: "for big work" },
];

const BEFORE_BIG_WORK_HELP: Record<BeforeBigWork, string> = {
  ask_when_unclear: "Your agents ask a few specific questions when missing details could change the result.",
  just_build: "Your agents make reasonable assumptions and ask only when they cannot continue.",
  always_show_plan: "Your agents show you a plan before big work starts.",
};

const STATUS_PRESETS: [string, string][] = [
  ["📅", "In a meeting"],
  ["🎯", "Focusing"],
  ["🚌", "Commuting"],
  ["🍔", "Out for lunch"],
  ["🤒", "Out sick"],
  ["🌴", "On vacation"],
];

function StatusSection({ me, onStatus }: { me: Me | null; onStatus: (emoji: string, text: string) => Promise<boolean> }) {
  const [emoji, setEmoji] = useState(me?.status_emoji ?? "");
  const [text, setText] = useState(me?.status_text ?? "");
  const [note, setNote] = useState<string | null>(null);
  const current = Boolean(me?.status_emoji || me?.status_text);
  const changed = emoji.trim() !== (me?.status_emoji ?? "") || text.trim() !== (me?.status_text ?? "");
  const save = async (nextEmoji: string, nextText: string) => {
    const ok = await onStatus(nextEmoji.trim(), nextText.trim());
    setNote(ok ? (nextEmoji.trim() || nextText.trim() ? "Status set." : "Status cleared.") : "Keep it under 100 characters.");
    if (ok) {
      setEmoji(nextEmoji.trim());
      setText(nextText.trim());
    }
  };
  return (
    <SettingsGroup title="Status" description="Shown on your player card and to people who mention you.">
      <SettingsCard>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save(emoji, text);
          }}
        >
          <div className="flex gap-2">
            <input className={cn(INPUT, "w-14 flex-none text-center")} value={emoji} maxLength={16} placeholder="💬" aria-label="Status emoji" onChange={(e) => setEmoji(e.target.value)} />
            <input className={INPUT} value={text} maxLength={100} placeholder="What's your status?" aria-label="Status text" onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {STATUS_PRESETS.map(([e, t]) => (
              <button key={t} type="button" onClick={() => void save(e, t)} className="rounded-md border-2 border-w-line2 bg-w-field/60 px-2.5 py-1 text-w-xs transition-colors hover:border-w-ink hover:bg-w-paper">
                {e} {t}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 border-t-2 border-w-line pt-3">
            {note && <p role="status" className="min-w-0 flex-1 text-w-xs text-w-text2">{note}</p>}
            <span className="ml-auto flex gap-2">
              {current && (
                <button type="button" onClick={() => void save("", "")} className={BTN_SECONDARY}>
                  Clear
                </button>
              )}
              <button type="submit" disabled={!changed} className={BTN_PRIMARY}>
                Save status
              </button>
            </span>
          </div>
        </form>
      </SettingsCard>
    </SettingsGroup>
  );
}

const THEMES: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function AppearancePage({ newArt, onNewArt }: { newArt: boolean; onNewArt: (on: boolean) => Promise<boolean> }) {
  const [mode, setMode] = useThemeMode();
  const [art, setArt] = useState(newArt);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const artStatus = useSyncExternalStore(onNewArtStatus, newArtStatus, () => "ok" as const);
  useEffect(() => setArt(newArt), [newArt]);
  const toggleArt = async (on: boolean) => {
    setArt(on);
    setSaving(true);
    setSaveFailed(false);
    try {
      if (!(await onNewArt(on))) throw new Error("New art setting was not saved");
    } catch {
      setArt(!on);
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SettingsGroup title="Theme">
        <SettingsCard rows>
          <SettingsRow
            title="Color theme"
            description="System follows your computer's light or dark setting. Saved on this device."
            control={
              <Segmented ariaLabel="Theme" value={mode} onChange={setMode} options={THEMES} />
            }
          />
        </SettingsCard>
      </SettingsGroup>
      <SettingsGroup title="Art">
        <SettingsCard rows>
          <SettingsRow
            title="New art (preview)"
            description="Draws Loka in the new art: bigger agents in their own colours and redrawn houses, trees and decorations. Off keeps the classic art. Saved to your account."
            control={<Switch label="New art (preview)" disabled={saving} checked={art} onChange={(on) => void toggleArt(on)} />}
          >
            {saveFailed ? (
              <p role="status" className="text-w-xs leading-relaxed text-w-danger">Could not save the art setting. Check your connection and try again.</p>
            ) : art && artStatus === "failed" ? (
              <p role="status" className="text-w-xs leading-relaxed text-w-warn">New art could not load, showing classic art. It will retry.</p>
            ) : art && artStatus === "partial" ? (
              <p role="status" className="text-w-xs leading-relaxed text-w-muted">Some figures are still loading and use the classic look for now.</p>
            ) : null}
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
    </>
  );
}

function TerminalPage({ meId }: { meId: string | null }) {
  const [choice, setChoice] = useCloseChoice(meId);
  return (
    <SettingsGroup title="Terminal">
      <SettingsCard rows>
        <SettingsRow
          title="When you close the terminal"
          description="Minimize keeps your terminals running, and they come back just as they were. Close all ends them. Ask lets you pick each time. Saved on this device."
          control={
            <Segmented ariaLabel="When you close the terminal" value={choice} onChange={setChoice} options={CLOSE_CHOICES} />
          }
        />
      </SettingsCard>
    </SettingsGroup>
  );
}

function SoundsPage() {
  const [prefs, setPrefs] = useSoundPrefs();
  return (
    <>
      <SettingsGroup title="Sound effects">
        <SettingsCard rows>
          <SettingsRow title="Play sounds for Loka events" description="Sounds stay quiet during a live voice call. Saved on this device." control={<Switch label="Play sounds for Loka events" checked={prefs.on} onChange={(on) => setPrefs({ ...prefs, on })} />} />
          <SettingsRow
            title="Volume"
            control={
              <div className={cn("flex w-full max-w-[14rem] items-center gap-3 @lg:w-56", !prefs.on && "opacity-50")}>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={!prefs.on}
                  value={Math.round(prefs.volume * 100)}
                  onChange={(e) => setPrefs({ ...prefs, volume: Number(e.target.value) / 100 })}
                  onPointerUp={() => previewSound("notify")}
                  aria-label="Sound volume"
                  className="h-4 min-w-0 flex-1 accent-w-teal"
                />
                <span className="w-9 text-right font-mono text-w-xs tabular-nums text-w-muted">{Math.round(prefs.volume * 100)}%</span>
              </div>
            }
          />
        </SettingsCard>
      </SettingsGroup>
      <SettingsGroup title="Which sounds" description="Press play to hear one.">
        <SettingsCard rows className={cn(!prefs.on && "opacity-50")}>
          {SOUND_KINDS.map(({ kind, label, hint }) => (
            <SettingsRow
              key={kind}
              title={label}
              description={hint.charAt(0).toUpperCase() + hint.slice(1)}
              control={
                <>
                  <button type="button" disabled={!prefs.on} onClick={() => previewSound(kind)} aria-label={`Play the ${label.toLowerCase()} sound`} title="Play" className={GHOST_ICON_BTN}>
                    <Play size={14} weight="fill" />
                  </button>
                  <Switch label={label} disabled={!prefs.on} checked={prefs.kinds[kind]} onChange={(on) => setPrefs({ ...prefs, kinds: { ...prefs.kinds, [kind]: on } })} />
                </>
              }
            />
          ))}
        </SettingsCard>
      </SettingsGroup>
    </>
  );
}

function RuleRow({ rule, editable, onChanged, focused }: { rule: WorldRule; editable: boolean; onChanged: () => void; focused: boolean }) {
  const [body, setBody] = useState(rule.body);
  const savedRepos = (rule.github_repos ?? []).join(", ");
  const [repos, setRepos] = useState(savedRepos);
  const repoList = repos.split(/[\s,]+/).map((r) => r.trim()).filter(Boolean);
  const reposDirty = rule.scope === "allow" && repoList.join(", ") !== savedRepos;
  const dirty = body.trim() !== rule.body || reposDirty;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const save = async (patch: { body?: string; scope?: string; enabled?: boolean; github_repos?: string[] }) => {
    try {
      await worldApi.updateRule(rule.id, patch);
      setSaveError(null);
    } catch (error) {
      setSaveError(error instanceof Error && error.message && !/^\d{3}\b/.test(error.message) ? error.message : "Could not save this rule. Try again.");
    }
    onChanged();
  };
  const scopeLabel = SCOPES.find((x) => x.value === rule.scope)?.label;
  const close = () => {
    setBody(rule.body);
    setRepos(savedRepos);
    setEditing(false);
  };
  return (
    <li {...(focused ? SEARCH_ROW_FOCUS : {})} className={cn("group/rule px-4 py-3", SEARCH_ROW_RING)}>
      <div className="flex items-start gap-3">
        <div className={cn("min-w-0 flex-1 transition-opacity duration-200", !rule.enabled && "opacity-55")}>
          {editing ? (
            <VoiceField multiline value={body} onChange={setBody} ariaLabel="Rule" />
          ) : editable ? (
            <button type="button" onClick={() => setEditing(true)} title="Edit this rule" className="-mx-1.5 -my-0.5 block w-[calc(100%+0.75rem)] rounded-md px-1.5 py-0.5 text-left text-w-sm leading-relaxed text-w-text outline-none transition-[background-color,color] duration-150 ease-w-out hover:bg-w-sand/60 hover:text-w-strong active:bg-w-sand focus-visible:ring-2 focus-visible:ring-w-teal">
              {rule.body}
            </button>
          ) : (
            <p className="text-w-sm leading-relaxed text-w-text">{rule.body}</p>
          )}
          {!editing && (
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-w-xs text-w-muted">
              <span className={PILL_NEUTRAL}>{scopeLabel}</span>
              {!rule.enabled && <span className={PILL_NEUTRAL}>Off</span>}
              {rule.scope === "allow" && savedRepos && <span className="truncate">Pull request actions in {savedRepos}</span>}
            </p>
          )}
        </div>
        {editable && !editing && (
          <span className="flex shrink-0 items-center gap-1.5">
            <Switch label={rule.enabled ? "Turn this rule off" : "Turn this rule on"} checked={rule.enabled} onChange={(enabled) => void save({ enabled })} />
            <ConfirmDelete label="Delete rule" onConfirm={() => void worldApi.deleteRule(rule.id).then(onChanged)} />
          </span>
        )}
      </div>
      <Disclose open={editing} className="space-y-3 pt-3">
        {rule.scope === "allow" && (
          <div className="space-y-1">
            <input className={cn(INPUT, "w-full")} placeholder="owner/repo, owner/other" value={repos} onChange={(e) => setRepos(e.target.value)} aria-label="Repositories for pull request actions" />
            <p className="text-w-xs text-w-muted">In these repositories agents may merge, close or rerun checks on their quest&apos;s reviewed pull request. Loka still checks the review first.</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <WSelect size="sm" className="w-44" ariaLabel="When it applies" value={rule.scope} onChange={(v) => void save({ scope: v })} options={SCOPES} />
          <span className="ml-auto flex items-center gap-2">
            <button type="button" onClick={close} className={BTN_SECONDARY_SM}>Cancel</button>
            <button
              type="button"
              disabled={!dirty || !body.trim()}
              onClick={() => void save({ body: body.trim(), ...(reposDirty ? { github_repos: repoList } : {}) }).then(() => setEditing(false))}
              className={BTN_PRIMARY_SM}
            >
              Save
            </button>
          </span>
        </div>
      </Disclose>
      {saveError && (
        <p role="alert" className="mt-2 text-w-xs text-w-danger">
          {saveError}
        </p>
      )}
    </li>
  );
}

const PAGE_KEY = "world.you.page";
const FOCUS_PAGES: Record<string, string> = {
  "world-devices": "devices",
  "world-rules": "rules",
  "world-environment": "keys",
  "world-shared-keys": "shared-keys",
  "world-tokens": "tokens",
  "world-github": "github",
};

function focusPage(id: string): string | null {
  return id.startsWith("page:") ? id.slice(5) : FOCUS_PAGES[id] ?? null;
}

function savedPage(): string | null {
  try {
    return window.localStorage.getItem(PAGE_KEY);
  } catch {
    return null;
  }
}

export function YouPanel({
  me,
  assistant,
  voiceReplies,
  onToggleVoice,
  onRename,
  onStatus,
  onNewArt,
  onBeforeBigWork,
  onOpenAssistant,
  onOpenPro,
  controlPlane,
  focusSection,
  wide = false,
  onNavigate,
  onClose,
}: {
  me: Me | null;
  assistant: WorldAgent | null;
  voiceReplies: boolean;
  onToggleVoice: () => void;
  onRename: (name: string) => Promise<boolean>;
  onStatus: (emoji: string, text: string) => Promise<boolean>;
  onNewArt: (on: boolean) => Promise<boolean>;
  onBeforeBigWork: (value: BeforeBigWork) => Promise<boolean>;
  onOpenAssistant: () => void;
  onOpenPro: () => void;
  controlPlane: "connecting" | "online" | "offline";
  focusSection: { id: string; at: number; recordId?: string } | null;
  wide?: boolean;
  onNavigate: (select: () => void) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !escapeTaken(e) && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const portrait = usePortrait(PLAYER_LOOK, 6);
  const avatarUrl = useAvatar(me?.id ?? "");
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [name, setName] = useState(me?.name ?? "");
  const [nameNote, setNameNote] = useState<string | null>(null);
  const [rules, setRules] = useState<WorldRule[]>([]);
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState("all");
  const [global, setGlobal] = useState(false);
  const [beforeBigWork, setBeforeBigWork] = useState<BeforeBigWork>(me?.before_big_work ?? "ask_when_unclear");
  const [beforeBigWorkSaving, setBeforeBigWorkSaving] = useState(false);
  const [beforeBigWorkNote, setBeforeBigWorkNote] = useState<string | null>(null);
  useEffect(() => {
    setBeforeBigWork(me?.before_big_work ?? "ask_when_unclear");
  }, [me?.before_big_work]);
  const admin = me?.role === "admin";
  const canWrite = me?.role === "write" || admin;
  const live = useFeature("live_voice");

  const updates = useUpdates();
  const items = useMemo<SettingsNavItem[]>(
    () =>
      [
        { id: "profile", label: "Profile", group: "Account", icon: UserCircle, keywords: "name handle email status" },
        canWrite && { id: "main-agent", label: "Main agent", group: "Account", icon: Star, keywords: "assistant juniper crown plan before big work ask clarify unclear just build" },
        { id: "rules", label: "Rules", group: "Agents", icon: Scroll, keywords: "instructions talking working" },
        canWrite && { id: "setup", label: "Setup status", group: "Connections", icon: ListChecks, keywords: "ready readiness checklist" },
        canWrite && { id: "devices", label: "Devices", group: "Connections", icon: Desktop, keywords: "runner mac computer execution" },
        canWrite && me && { id: "keys", label: "Keys", group: "Connections", icon: Key, keywords: "environment provider api secrets values" },
        admin && !SOLO && { id: "shared-keys", label: "Shared keys", group: "Connections", icon: ShareNetwork, keywords: "team world admin" },
        canWrite && { id: "github", label: "GitHub", group: "Connections", icon: GithubLogo, keywords: "notifications pull requests reviews ci feed gh" },
        { id: "tokens", label: SOLO ? "Connect other tools" : "API tokens", group: "Connections", icon: Code, keywords: "mcp claude cursor api tokens" },
        { id: "pro", label: "Loka Pro", group: "Account", icon: Crown, keywords: "pro team organizations iphone ipad watch share waitlist" },
        canWrite && { id: "storage", label: "Storage", group: "Account", icon: Broom, keywords: "space size cleanup clean delete old disk usage tidy" },
        { id: "appearance", label: "Appearance", group: "Preferences", icon: Palette, keywords: "theme dark light art new art preview style" },
        { id: "sounds", label: "Sounds", group: "Preferences", icon: SpeakerHigh, keywords: "volume audio" },
        canWrite && { id: "terminal", label: "Terminal", group: "Preferences", icon: TerminalWindow, keywords: "terminal shell close minimize minimise ask running close all" },
        canWrite && { id: "voice", label: "Voice", group: "Preferences", icon: Microphone, keywords: "speech dictate speak" },
        { id: "shortcuts", label: "Shortcuts", group: "Preferences", icon: Keyboard, keywords: "keys keyboard hotkeys" },
        updates.view && { id: "updates", label: "Updates", group: "Preferences", icon: ArrowsClockwise, keywords: "version update upgrade automatic install restart" },
      ].filter(Boolean) as SettingsNavItem[],
    [canWrite, admin, me, updates.view],
  );
  const [page, setPage] = useState<string>(() => {
    const target = focusSection ? focusPage(focusSection.id) : null;
    return target ?? savedPage() ?? "profile";
  });
  useEffect(() => {
    const target = focusSection ? focusPage(focusSection.id) : null;
    if (target) setPage(target);
  }, [focusSection]);
  const active = page !== "pro" && items.some((i) => i.id === page) ? page : items[0].id;
  const select = (id: string) => {
    if (id === "pro") return onOpenPro();
    onNavigate(() => {
      setPage(id);
      try {
        window.localStorage.setItem(PAGE_KEY, id);
      } catch {}
    });
  };

  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [rulesFailed, setRulesFailed] = useState(false);
  const refresh = useCallback(() => {
    setRulesFailed(false);
    return worldApi
      .rules()
      .then((next) => {
        setRules(next);
        setRulesLoaded(true);
      })
      .catch(() => setRulesFailed(true));
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const mine = rules.filter((r) => r.user_id === me?.id);
  const everyone = rules.filter((r) => r.user_id === null);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    await worldApi.addRule(draft.trim(), scope, global && admin).catch(() => {});
    setDraft("");
    refresh();
  };

  return (
    <>
    <SettingsShell
      title="Settings"
      wide={wide}
      flow
      startOnPage={Boolean(focusSection)}
      items={items}
      active={active}
      onSelect={select}
      onClose={onClose}
    >
      {active === "profile" && (
        <>
          <SettingsGroup title="Profile" description="How people and agents see you in Loka.">
            <SettingsCard rows>
              <div className="flex items-center gap-4 px-4 py-4">
                <button
                  type="button"
                  onClick={() => setAvatarOpen(true)}
                  aria-label="Change profile picture"
                  title="Change profile picture"
                  className="group relative shrink-0 rounded-xl outline-none transition-transform duration-150 ease-w-press active:scale-95 focus-visible:ring-2 focus-visible:ring-w-teal focus-visible:ring-offset-2 focus-visible:ring-offset-w-paper motion-reduce:transform-none"
                >
                  <PlayerAvatar userId={me?.id} name={me?.name ?? me?.email} portrait={portrait} size="4.75rem" tall rounded="rounded-xl" />
                  <span aria-hidden className="absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-md border-2 border-w-ink bg-w-paper text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))] transition-colors duration-150 group-hover:bg-w-sand">
                    <Camera size={12} weight="bold" />
                  </span>
                </button>
                <div className="min-w-0">
                  <p className="truncate text-w-lg font-semibold leading-tight text-w-strong">{me?.name || "You"}</p>
                  <p className="mt-1.5 truncate text-w-sm text-w-muted">@{me?.handle}</p>
                </div>
              </div>
              <SettingsRow
                title="Profile picture"
                description="Choose a Loka character or upload a PNG, JPG, WebP, GIF, AVIF or SVG picture."
                control={
                  <button type="button" onClick={() => setAvatarOpen(true)} className={BTN_SECONDARY_SM}>
                    {avatarUrl ? "Change" : "Choose"}
                  </button>
                }
              />
              <SettingsRow title="Display name" description={nameNote ?? "People and agents mention you with a handle made from it."}>
                <form
                  className="flex gap-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const ok = await onRename(name.trim());
                    setNameNote(ok ? "Saved. People and agents mention you with your new handle." : "Use letters or numbers, up to 40 characters.");
                  }}
                >
                  <input className={INPUT} value={name} maxLength={40} aria-label="Display name" onChange={(e) => setName(e.target.value)} />
                  <button type="submit" disabled={!name.trim() || name.trim() === me?.name} className={BTN_PRIMARY}>
                    Save
                  </button>
                </form>
              </SettingsRow>
              {me?.email && <SettingsRow title="Email" control={<span className="truncate text-w-sm text-w-text2">{me?.email ?? "None"}</span>} />}
            </SettingsCard>
          </SettingsGroup>
          <StatusSection me={me} onStatus={onStatus} />
        </>
      )}

      {active === "main-agent" && (
        <>
          <SettingsGroup title="Main agent" description="Your main agent hears about everything first and can reach your other agents.">
            <SettingsCard rows>
            {assistant ? (
              <SettingsRow
                title={
                  <span className="flex items-center gap-2.5">
                    <AgentFace agent={assistant} size={28} />
                    {assistant.name}
                  </span>
                }
                description={`Runs on ${runtimeName(assistant.cli, assistant.model)}`}
                control={
                  <button type="button" onClick={onOpenAssistant} className={BTN_SECONDARY}>
                    Open
                  </button>
                }
              />
            ) : (
              <SettingsRow
                title="No main agent yet"
                control={
                  <button type="button" onClick={onOpenAssistant} className={cn(BTN, BTN_MD, "bg-w-gold text-w-ink")}>
                    Summon your main agent
                  </button>
                }
              />
            )}
            <SettingsRow title="Change it" description="Any of your agents can be your main agent: use Make main agent in their Settings tab. Change their model, voice, persona or powers there too." />
            </SettingsCard>
          </SettingsGroup>
          <SettingsGroup title="Before big work" description="Choose how your agents begin larger requests. Small, clear work starts right away.">
            <SettingsCard rows>
              <SettingsRow
                title="How to begin"
                description={beforeBigWorkSaving ? <Shimmer>Saving</Shimmer> : beforeBigWorkNote ?? BEFORE_BIG_WORK_HELP[beforeBigWork]}
                control={
                  <WSelect
                    className="w-52"
                    ariaLabel="Before big work"
                    value={beforeBigWork}
                    disabled={beforeBigWorkSaving}
                    options={BEFORE_BIG_WORK}
                    onChange={async (next) => {
                      const value = next as BeforeBigWork;
                      const previous = beforeBigWork;
                      setBeforeBigWork(value);
                      setBeforeBigWorkSaving(true);
                      const saved = await onBeforeBigWork(value);
                      setBeforeBigWorkSaving(false);
                      if (saved) {
                        setBeforeBigWorkNote(`Saved. ${BEFORE_BIG_WORK_HELP[value]}`);
                      } else {
                        setBeforeBigWork(previous);
                        setBeforeBigWorkNote("Could not save. Try again.");
                      }
                    }}
                  />
                }
              />
            </SettingsCard>
          </SettingsGroup>
        </>
      )}

      {active === "rules" && (
        <Loaded ready={rulesLoaded} error={rulesFailed ? "Your rules could not load" : null} onRetry={refresh} label="Loading your rules" className="space-y-8">
          <SettingsGroup title="Rules" description="Instructions every one of your agents follows. Changes reach them on their next turn.">
            {canWrite && (
              <form onSubmit={add} className="overflow-hidden rounded-xl border-2 border-w-line2 bg-w-field transition-colors focus-within:border-w-ink">
                <div className="px-2 pt-2 [&_textarea]:min-h-[4.5rem] [&_textarea]:border-0 [&_textarea]:bg-transparent [&_textarea]:shadow-none [&_textarea]:ring-0 [&_textarea]:focus-visible:ring-0">
                  <VoiceField multiline placeholder="For example: always write tests for new code" ariaLabel="New rule" value={draft} onChange={setDraft} />
                </div>
                <div className="flex flex-wrap items-center gap-3 border-t-2 border-w-line bg-w-card/60 px-3 py-2.5">
                  <WSelect className="w-52" size="sm" ariaLabel="When it applies" value={scope} onChange={setScope} options={SCOPES} />
                  {admin && (
                    <label className="flex items-center gap-2 text-w-sm font-medium text-w-text2">
                      <Switch label="For everyone" checked={global} onChange={setGlobal} />
                      For everyone
                    </label>
                  )}
                  <button type="submit" disabled={!draft.trim()} className={cn(BTN_PRIMARY_SM, "ml-auto")}>
                    <Plus size={14} weight="bold" />
                    Add rule
                  </button>
                </div>
              </form>
            )}
            <InfoNote>Talking rules shape replies, working rules cover quests, code and reviews. Approved actions are things you allow for good, so the safety check stops asking.</InfoNote>
          </SettingsGroup>
          <SettingsGroup title="Your rules" action={mine.length > 0 ? <span className={COUNT_PILL}>{mine.length}</span> : undefined}>
            {mine.length === 0 ? (
              <EmptyState icon={Scroll} title="No rules yet" description="Write one above and every agent follows it from their next turn." />
            ) : (
              <SettingsCard rows>
                <ul className="divide-y-2 divide-w-line">
                  {mine.map((r) => (
                    <RuleRow key={`${r.id}:${r.body}:${r.scope}:${r.enabled}:${(r.github_repos ?? []).join()}`} rule={r} editable={canWrite} onChanged={refresh} focused={focusSection?.id === "world-rules" && focusSection.recordId === r.id} />
                  ))}
                </ul>
              </SettingsCard>
            )}
          </SettingsGroup>
          {everyone.length > 0 && (
            <SettingsGroup title="Everyone's rules" description={admin ? "Set by admins for every person. You can edit these." : "Set by admins for every person."} action={<span className={COUNT_PILL}>{everyone.length}</span>}>
              <SettingsCard rows>
                <ul className="divide-y-2 divide-w-line">
                  {everyone.map((r) => (
                    <RuleRow key={`${r.id}:${r.body}:${r.scope}:${r.enabled}:${(r.github_repos ?? []).join()}`} rule={r} editable={admin} onChanged={refresh} focused={focusSection?.id === "world-rules" && focusSection.recordId === r.id} />
                  ))}
                </ul>
              </SettingsCard>
            </SettingsGroup>
          )}
        </Loaded>
      )}

      {active === "setup" && (
        <SettingsGroup title="Setup status" description="What works right now, and the next step for anything that needs setup.">
          <SetupChecklist onAction={() => select("devices")} />
        </SettingsGroup>
      )}

      {active === "devices" && (
        <SettingsGroup title="Devices" description="Agents use these computers for repositories and coding tools.">
          <SettingsCard>
            <DevicesPanel controlPlane={controlPlane} focusId={focusSection?.id === "world-devices" ? focusSection.recordId : undefined} embedded />
          </SettingsCard>
        </SettingsGroup>
      )}

      {active === "keys" && me && (
        <KeysPage ownerId={me.id} />
      )}

      {active === "shared-keys" && (
        <SettingsGroup title="Shared keys" description="Keys admins set for team agents, like a bot's Linear token. Nobody can read a value back, and an agent's own key with the same name wins.">
          <SharedKeysPanel embedded />
        </SettingsGroup>
      )}

      {active === "github" && (
        <SettingsGroup
          title="GitHub"
          description="Let agents hear about your GitHub notifications as they happen."
          action={
            <span className="grid h-10 w-10 place-items-center rounded-xl border-2 border-w-line bg-w-card">
              <GithubLogo size={22} weight="duotone" className="text-w-text" />
            </span>
          }
        >
          <GithubSection />
        </SettingsGroup>
      )}

      {active === "tokens" && (
        <SettingsGroup title={SOLO ? "Connect other tools" : "API tokens"} description="Let Claude Code, Cursor or any MCP client talk to your agents and start quests.">
          <ApiTokensSection canWrite={canWrite} />
        </SettingsGroup>
      )}

      {active === "storage" && canWrite && <StorageSection />}
      {active === "appearance" && <AppearancePage newArt={!!me?.new_art} onNewArt={onNewArt} />}
      {active === "sounds" && <SoundsPage />}
      {active === "terminal" && canWrite && <TerminalPage meId={me?.id ?? null} />}
      {active === "updates" && <UpdatesPage state={updates} autoNote="Updates to only the server or the web app apply in place, with no restart." />}

      {active === "voice" && (
        <SettingsGroup title="Voice">
          <SettingsCard rows>
            <SettingsRow
              title="Speak replies to dictated messages"
              description="Speech runs in your browser (Moonshine to listen, Kokoro to speak), so it is free and private. Each agent's voice is set in their Settings tab."
              control={<Switch label="Speak replies to dictated messages" checked={voiceReplies} onChange={() => onToggleVoice()} />}
            />
            <SettingsRow
              title="Talk into any message box"
              description={
                <>
                  Tap or hold the microphone in a message box. Hold <PushToTalkKeys /> anywhere to type what you say into pages, workspaces, chats or the terminal. Away from a box, hold <Keycap size="sm">V</Keycap> to talk to an agent. Agents see the message is spoken and answer in a few short sentences.
                </>
              }
              control={<MicCheck />}
            />
            <DictationEngineRow onKeys={() => select("keys")} />
          </SettingsCard>
          {live && live.state !== "ready" && live.state !== "unavailable" && <SetupHint feature={live} compact className="mt-3" />}
        </SettingsGroup>
      )}

      {active === "shortcuts" && (
        <SettingsGroup title="Keyboard shortcuts" description="Letter keys work when you are not typing in a field.">
          <ShortcutGroups />
        </SettingsGroup>
      )}
    </SettingsShell>
    <AvatarPickerModal open={avatarOpen} me={me} onClose={() => setAvatarOpen(false)} />
    </>
  );
}

const DICTATION_ENGINES: { value: DictationEngine; label: string }[] = [
  { value: "device", label: "On this device" },
  { value: "wispr", label: "Wispr Flow" },
];

function DictationEngineRow({ onKeys }: { onKeys: () => void }) {
  const engine = useDictationEngine();
  const [wispr, setWispr] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void wisprConfigured().then((ok) => live && setWispr(ok));
    return () => {
      live = false;
    };
  }, []);
  const options = DICTATION_ENGINES.map((o) => (o.value === "wispr" && wispr === false && engine !== "wispr" ? { ...o, disabled: true, title: "Add your Wispr Flow key first" } : o));
  return (
    <SettingsRow
      title="Dictation"
      description={
        engine === "wispr" && wispr === false ? (
          <>
            Wispr Flow needs your key.{" "}
            <button type="button" onClick={onKeys} className="underline decoration-w-text2/30 underline-offset-4 hover:decoration-w-text2">
              Add it in Keys
            </button>
            , or switch back to on-device dictation.
          </>
        ) : engine === "wispr" ? (
          "What you say is sent to Wispr Flow with your key, which cleans up filler words and punctuation. Words appear at each pause."
        ) : (
          <>
            Free and private: the voice model downloads once and runs in this browser. For Wispr Flow,{" "}
            <button type="button" onClick={onKeys} className="underline decoration-w-text2/30 underline-offset-4 hover:decoration-w-text2">
              add your Wispr Flow key
            </button>
            .
          </>
        )
      }
      control={<Segmented ariaLabel="Dictation" value={engine} onChange={setDictationEngine} options={options} />}
    />
  );
}

function KeysPage({ ownerId }: { ownerId: string }) {
  const environment = useQuery({ queryKey: qk.environment(ownerId), queryFn: () => worldApi.environment() });
  const rules = useQuery({ queryKey: qk.commandRules(ownerId), queryFn: () => worldApi.commandRules() });
  const ready = (environment.data !== undefined || environment.isError) && (rules.data !== undefined || rules.isError);
  return (
    <Loaded ready={ready} label="Loading your keys" className="space-y-8">
      <SettingsGroup title="Keys" description="Secrets your agents may use while working, kept out of chat.">
        <EnvironmentPanel ownerId={ownerId} embedded />
      </SettingsGroup>
      <SettingsGroup title="Command rules" description="Limit which shell commands your agents run. A block rule stops a command anywhere, even in pipes or sudo. Any allow rule means only listed commands run.">
        <CommandRulesPanel ownerId={ownerId} />
      </SettingsGroup>
    </Loaded>
  );
}

