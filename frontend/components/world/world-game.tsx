"use client";

import Glide, { TabUnderline } from "./glide";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import dynamic from "next/dynamic";
import { ArrowRight, ShieldCheck, Archive, CaretDown, CaretLeft, ChatsCircle, FileText, FileCode, Globe, Hash, SquareSplitHorizontal, SquareSplitVertical, Browser as BrowserIcon, ArrowLeft, CaretRight, Waveform, ChatCircleDots, TerminalWindow, ClockCounterClockwise, GitFork, GearSix, MoonStars, Scroll, Sun, SunHorizon, Clock, Sword, Ear, Lightning, Pause, Play, Plus, Warning, X, House, PawPrint, Tree, MapPin, Info, Star, User as UserIcon, UsersThree, UsersFour, MusicNotes, SpeakerHigh, MapTrifold, SidebarSimple, ArrowsIn, ArrowsOut, BellSimple, BookOpenText, PencilSimple, MagnifyingGlass, Check, type Icon as PhosphorIcon } from "@phosphor-icons/react";
import { SOLO } from "@/lib/edition";
import { cn } from "@/lib/utils";
import { RelativeTime } from "./relative-time";
import { pollWhileVisible } from "@/lib/visible-poll";
import { clearRefusals, installRefusalBackoff } from "@/lib/refusals";
import { createAgentMessageCache, createAgentProgressStore, latestMessageCreatedAt, mergeMessageDelta, type AgentProgressStore } from "@/lib/agent-chat";
import {
  formatUsage,
  residentFor,
  tradeFor,
  TRADES,
  OPENCODE_DISABLED_NOTE,
  worldApi,
  WorldApiError,
  answeredAsks,
  type AgentMessage,
  type BackendModels,
  type TaskBrief,
  type QuestOptions,
  type TurnOptions,
  type QuestContext,
  type WorldAgent,
  type WorldItem,
  type WorldEvent,
  type Todo,
  type ChannelMessage,
  type ChannelDetail,
  type ChannelSummary,
  type QuestRoomPage,
  type Notifications,
  type RunnerView,
  type SetupAction,
  LIVE_EVENTS,
  SIGNAL_EVENT,
  type Attachment,
  deviceLabel,
} from "@/lib/world";
import type { Opens, Progress, RegionDetail, Region, Surface } from "@/lib/loka";
import { applyNavigationDestination, conversationIsForeground, conversationIsForegroundNow, foregroundWindowLayer, guardedDetailLoader, raiseWindowLayer, type WindowLayer, navigationRequests, resolveMessageJump, resolveExactDestination, revealExactMap, runNavigation, type ConversationForeground, type ConversationSurface, type ExactDestination, type ExactMapDestination, type ExactWorldLink, type NavigationRequest } from "@/lib/exact-world-navigation";
import { navigationCollections, navigationDetails } from "@/lib/navigation-details";
import { OPEN_ACADEMY, type AcademyTarget } from "@/lib/loka";
import { questNeedsYou } from "@/lib/quest-status";
import { chatPane, type ChatPane } from "@/lib/workspace-rail";
import { canGroup, openInPlace, readSavedSplits, rememberSplit, restoreSplit, snapshotSplit, splitLabel, splitsKey, type SavedSplit, dissolveGroup, groupTabKeys, groupWith, newGroup, ungroupTab, updateGroup, type TabGroup, renamePane, CHAT_TAB, EMPTY_COMPANION, MAIN_TAB, MAX_PANES, activeKey, centerColumns, centerIndex, centerTabsCount, collapsePanes, isViewId, makeThreadTab, makeViewTab, newWebTab, promoteToCenter, rehomeHiddenMain, resizePanes, showMain, sideIndex, stageChatTab, stageCompanionTab, webSlot, allTabs, closeTab, companionForStorage, companionKey, cycleTab, dockTab, focusPane, makeTab, moveTab, newShellTab, shellIds, openTab, paneOf, readCompanion, regionPanes, showTab, splitTab, tabLabel, tabShown, titleTab, type Companion, type CompanionKind, type CompanionPane, type CompanionTab, type DockRegion, type SplitDir, type ViewId } from "@/lib/companion";
import { SplitHandle } from "./split-handle";
import { matchShortcut, type ShortcutId } from "@/lib/shortcuts";
import { DockMenu, GROUP_BAR, GROUP_CHIP, GroupMenu, NewTabMenu, SourceMenu, TabGroupMenu, TabListMenu, type DockMenuAt, type NewTabAt, type NewTabChoice, type SourceMenuAt, type TabGroupMenuAt, type TabListAt } from "./dock-menu";
import { ConfirmDialog, ConfirmHost, confirmAction, type ConfirmRequest } from "./confirm-dialog";
import { EMPTY_STORE, OPEN_WORKSPACE, layoutFor, layoutKey as workspaceLayoutKey, opensAsWorkspace, readStore, remember, type WorkspaceLayout, type WorkspaceStore } from "@/lib/workspace-layout";
import { validFeatureItem } from "@/lib/feature-links";
import { targetKey, LokaEngine, PLAYER_LOOK, type Target, type TimeOfDay } from "./engine";
import { arrivalFor, buildWorld, HEARTH, type World } from "./world";
import { buildWorld as buildClassicWorld } from "./world-classic";
import { buildRegionWorld, lookOfNpc, mapItemOf } from "./regions";
import { buildRegionWorld as buildClassicRegionWorld } from "./regions-classic";
import { areaName, districtOf, districtRegion } from "./districts";
import { campusRoom, classDoor, hallRoom, skillSlug, type CampusData } from "./campus";
import { LokaFailure, lokaApi, playerLookWith, readVisited, saveVisited, useCosmetics, useSharedProgress, useWorldEvent } from "./loka-client";
import { AcademySheet, NpcTalkSheet, OfferCard, TravelSheet, type LokaSheet } from "./loka-ui";
import { Minimap, readMinimapShown, saveMinimapShown } from "./minimap";
import { MusicDock } from "./music-ui";
import { buildRoom } from "./interior";
import { civicRoom, houseRoom, parseOpens, type CivicContext, type CivicId, type PlaceAction, type PlaceRoom } from "./places";
import { notesName, PlaceSheetView, type PlaceSheet } from "./places-ui";
import type { MapItem } from "./types";
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "framer-motion";
import { BAR_CHIP, BAR_ICON, BTN_PRIMARY, BTN_SECONDARY, BTN_SECONDARY_SM, CHUNKY, FOCUS, HUD_GROUP, INPUT, ITEM_CARD, NAV_GLIDE, NAV_OFF, NAV_ON, NAV_PILL, PANEL, PANE_TAB_STRIP, PILL_INFO, PILL_NEUTRAL, PILL_WARN, PIXEL, SCRIM, SECTION_TITLE, SIDEBAR, TAB, TABS, TAB_COUNT, TAB_OFF, TAB_ON, VIEW_TABS, WINDOW } from "./styles";
import { Keycap, isMac } from "./keycap";
import { WorldSplash } from "./world-splash";
import { BOTTOM_CONTENT_MOTION, BOTTOM_TOAST_MOTION, DROP_HINT_MOTION, EASE_SMOOTH, LEFT_CONTENT_MOTION, MODAL_MOTION, POPOVER_MOTION, SEGMENT_SPRING, VIEW_MOTION, SCRIM_MOTION, SIDE_CONTENT_MOTION, SIDE_DRAWER_MOTION, SIDE_OVERLAY_MOTION, SIDE_PANE_MOTION, scrimMotion } from "./motion";
import { CollapsibleContent, MENU, WSelect } from "./controls";
import { AuthorProfilePopover } from "./profile-card";
import { expectSpokenReply, speech, takeSpokenReply, voiceFor, VOICES } from "./speech";
import { SpeechPill, SpokenMark, useHoldToTalk, useSpeechStatus, VoiceField } from "./voice-ui";
import { GlobalDictation } from "./global-dictation";
import { buildMentionCandidates, useMentionPicker } from "./mention-picker";
import { PlayerAvatar, portraitOf, useArtVersion } from "./channel-ui";
import { HistoryPanel, NotificationsPanel, QuestBoard, type SessionFocus } from "./panels";
import { InAppBrowser, OPEN_BROWSER, WebTab, openBrowser, useBrowserShow } from "./in-app-browser";
import { OPEN_PATCH, PatchViewer, type PatchPresentation } from "./ui-patch";
import type { BrowserShow } from "@/lib/in-app-browser";
import { AwayCard } from "./away-card";
import { ProSheet } from "./pro-sheet";
import { LokaMark } from "./loka-mark";
import { openQuickChat, QUICK_CHAT_EVENT, QuickChatWindow } from "./quick-chat";
import { ListsPanel } from "./items-ui";
import { TeamsView } from "./teams-ui";
import { StarterTeamCard, prefetchStarterPlan } from "./starter-team-ui";
import { TEAMS_CHANGED, TeamRequestError, teamsApi, useTeams, type Team } from "@/lib/teams";
import { newerSeq, resyncHead, streamUrl } from "@/lib/stream-resume";
import { sharedWithMe } from "@/lib/report-sharing";
import { REPORTS_STALE, ReportError, reportCollection, reportsApi, type ReportCollection, type ReportDetail } from "@/lib/reports";
import { ATTEMPT_ID, ATTEMPT_ITEM, openPractice, practiceApi, PRACTICE_VOICE } from "@/lib/practice";
import { OPEN_CHANGELOG, primeChangelog, takeChangelogToast } from "@/lib/changelog";
import { everyoneNow, ownsAgent, ScopeToggle, useEveryone } from "./scope";
import { playSound, unlockSounds, type SoundKind } from "./sounds";
import { SETUP_EVENT, useFeature } from "./setup-hint";
import { ME_AVATAR_EVENT, rememberAvatars } from "@/lib/avatars";
import { isViewTab, readViewTabs, viewTabsKey, type ViewTab } from "@/lib/view-tabs";
import { OPEN_TERMINAL_EVENT, runCommandFor, setTerminalShown, useAppRunner, useRunCommand, type OpenTerminal } from "./run-command";
import { ChannelThreadTab, ChatPanel } from "./chat";
import { engineChoice, VoiceMode } from "./voice-mode";
import { primeLiveAudio } from "./live-voice";
import { callReducer, isCallOf, NO_CALL } from "@/lib/call-state";
import { CALL_ABOUT_EVENT, readAbout } from "@/lib/canvas-quote";
import { EquipCard, OmpModelsSection } from "./omp-models";
import { ContextButton, QuestContextPicker, useAgentContext } from "./context-control";
import { CliMark, CliPicker, ModelPicker, cliModelsFor, useOmpAgentModels } from "./runtime-controls";
import { ApprovalRow, AskingRow, QuestContextRow, ReviewerRow, KitSection, MainAgentRow, PowersSection, ResetContextRow, TidyHistoryRow, UsageSection, RemoveAgentButton, ArchiveAgentRow, SchedulesSection, SubscriptionsSection, FeedsSection, TagChips } from "./agent-manage";
import { isDesktopApp } from "@/lib/desktop";
import { AgentRunnerSelector, DesktopStatusButton } from "./desktop-devices";
import { TOAST_CARD, TOAST_INNER, TOAST_TILE } from "./toast-kit";
import { OfflineBanner, RECONNECT_EVENT } from "./offline-banner";
import { TodoPeek, focusTodo } from "./todos-ui";
import { InlineError, PanelBoundary, StatusNotice } from "./error-ui";
import { OFFLINE_WAIT_MS, SLOW_SEND_MS, browserOnline, waitForOnline } from "@/lib/use-online";
import { DesktopCommandPalette } from "./desktop-command-palette";
import { LocalPathContext } from "./local-path";
import type { OpenWorkshopDetail } from "./workbench/bridge";
import { useRecentAgentTabs } from "./desktop-recent-tabs";
import { TopSearch } from "./top-search";
import { pinClippedScroll, scrollInlineWithin } from "@/lib/scroll";
import { escapeTaken, takeEscape } from "@/lib/escape";
import { installTextScaleKeys } from "@/lib/text-scale";
import { ShortcutSheet } from "./shortcuts";
import { LiveQuestsProvider, useLiveQuests, useSetLiveQuests } from "./live-quests";
import {
  AskChoices,
  DraftQueue,
  AttachButton,
  AttachmentGrid,
  PendingStrip,
  SendButton,
  DropHint,
  QuestCard,
  NewMessagesPill,
  DayPill,
  RichText,
  RunCommandContext,
  MessageEditor,
  MessageStamp,
  CopyButton,
  DayDivider,
  TurnControls,
  AsideControls,
  useAsideChoice,
  useAgentHandles,
  useFollowBottom,
  useRefetchOnResume,
  useAttachments,
  useTurnOptions,
} from "./chat-kit";
import { BrowserHelpButton, BrowserTile, BrowserViews, WatchBrowserButton } from "./browser-view";
import { channelLabel, channelSide, reachableSideChannels, sideQuoteTarget, sideTarget } from "@/lib/side-target";
import { MAIN_TARGET, QUOTE_EVENT, QuoteSelection, QuotedBlock, QuotePreview, quoteProps, sendQuote, useQuote, type MessageQuote } from "./quote";
import { RepliesButton, ThreadPanel, type ThreadItem } from "./thread-panel";
import { RUN_END_EVENTS } from "@/lib/thread-wait";
import { MSG_IN, MSG_OUT, MSG_SEND, MessageAuthor, MessageRow, MessageToolbar, useFreshMessages, type MessageActions } from "./message-row";
import { AgentStatus, JobList, LiveJobLine, Shimmer, STATUS_LABEL, StatusMark } from "./work-ui";
import { TYPING_EVENT } from "./typing";
import { SEEN_EVENT } from "./seen";
import { ShellRunCard } from "./shell-run";
import { saveDraft, useDraft } from "./drafts";
import { ChangelogPanel, CreateAgentDialog, FolderWorkshop, loadQuestRoom, loadReports, loadWorkbench, preloadPanels, QuestRoom, ReportsPanel, TerminalPanel, UiCard, WorkspaceRail, WorkspaceSummary, YouPanel } from "./lazy";
import { ConversationPicker } from "./conversation-picker";
import type { TerminalCloser, TerminalCommand, TerminalPlace, TerminalReader, TerminalRequest } from "./terminal";
import type { TerminalPaletteCommand } from "./desktop-command-palette";
import { DOCK_SIZE, deviceChoices, layoutKey, loadLayout, publishTerminals, runningTerminals, savedSummaries, terminalSummaries, watchTerminals, type TerminalSummary } from "@/lib/terminal-layout";
import type { TypedReport } from "@/lib/terminal-type";
import { nextPresence, presenceMounted } from "@/lib/terminal-close";
import { parseAgentTabCommand, type AgentTabPlacement, type AgentTabTarget } from "@/lib/agent-tabs";
import { COMPANION_SOURCE_DRAG, COMPANION_SOURCE_EVENT, companionWebSource, type CompanionSource, type CompanionSourceEvent } from "./companion-source";

const QUOTE_KEEP_MS = 10 * 60_000;
import { attachesByDefault } from "@/lib/terminal-context";
import { HIGHLIGHT, LinkButton, openWorldLink, requestJump, useMessageJump, WorldLinkButton, type LinkedMessage } from "./message-links";
import { draftsFrom, MilestoneDraftEditor, MilestoneList, milestoneProgress } from "./milestones-ui";
import { AssigneeBadge, assigneeName, paceLabel, SelectionBar, StatusIcon, statusLabel, useQuestControls, type QuestViewer } from "./quest-ui";
import type { Accessory, Trade } from "./types";
import { LookFields } from "./look-fields";
import { declaredAccessories, unknownAccessories } from "@/lib/looks";
import { atLeast, BellButton, SLOT_ICONS, ProfileMenu, Toasts, type BeforeBigWork, type Me, type ProfileAction, type Slot, type Toast } from "./hud";
import { AppHeader, AppRail, MoreMenu, PHONE_HIDE, SHELL_LEFT, SHELL_TOP, STAGE_BOTTOM, STAGE_LEFT, TalkButton, type ShellBoot } from "./app-rail";
import { AppTabBar, useMediaQuery, useSwipeAway } from "./mobile-shell";
import { ChatStart } from "./chat-start";
import { CLOSE_BTN, CloseButton, Disclose, EmptyState, GHOST_ICON_BTN, InfoNote, SettingsGroup, WindowHeader } from "./settings-shell";
import { AgentAvatar, AgentFace, PersonAvatar, startsGroup, usePortrait } from "./channel-ui";
import { FindBar } from "./find-bar";
import { PaneResizer, usePaneWidth } from "./pane-resizer";
import { FlexPanes } from "./flex-panes";
import { cliName, modelName, runtimeName } from "@/lib/model-names";
import { mixProblem, roomAsk, type MixSlot } from "@/lib/quest-board";
import { askingServed, cleanVariants, CREW_SIZES, DEFAULT_CREW } from "@/lib/quest-room-api";
import { CrewMix } from "./crew-ui";
import { SEND_RETRY_DELAYS, notSent, sendFailure } from "@/lib/send-failure";
import { chooseNewArt, newArtOn, retryDelay, showNewArt } from "./sprites";
import { mergeLiveAgentSnapshot, nextWorldScopeIdentity, worldStartupScope, type WorldAgentLivePatches, type WorldScopeIdentity, type WorldStartupSnapshot } from "@/lib/world-startup";

type ReportTarget = { id: string | null; item?: string | null; title?: string; missing?: () => void; loaded?: boolean; detail?: ReportDetail; request?: number; workspace?: boolean; collection?: ReportCollection; draft?: { title: string; folder: string } };

type NavigationTarget =
  | { kind: "surface"; show: (request: NavigationRequest) => void; keepSideChat?: boolean; keepConversations?: boolean; preservePanels?: boolean }
  | { kind: "assistant"; keepConversations?: boolean }
  | { kind: "agent"; id: string; agent?: WorldAgent; tab?: "work" }
  | { kind: "quest"; id: string; agentId?: string | null; loaded?: boolean; page?: QuestRoomPage; item?: string | null }
  | ({ kind: "report" | "canvas"; keepConversations?: boolean } & ReportTarget)
  | { kind: "academy"; target: AcademyTarget }
  | { kind: "practice"; id: string }
  | { kind: "todo"; id: string; todo?: Todo }
  | { kind: "person"; id: string }
  | { kind: "channel" | "chat-agent" | "chat-person"; id: string; loaded?: boolean; detail?: ChannelDetail }
  | { kind: "message"; ref: string }
  | (ExactWorldLink & { item?: WorldItem });


type AgentMessageFocus = { agentId: string; nonce: number; surface: "chat" | "agent" | "side"; message?: AgentMessage; thread?: { root: string; reply: string } };

type PreparedCompanionSource = { source?: CompanionSource; tab: CompanionTab; patch?: PatchPresentation; startUrl?: string; message?: LinkedMessage; onPlaced?: () => void };

type CompanionSourceMenuState = { at: SourceMenuAt; prepared: PreparedCompanionSource };

function focusCompanionTabButton(key: string): void {
  window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-companion-tab="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }));
}

type ResolvedNavigation =
  | Exclude<NavigationTarget, ExactWorldLink | { kind: "assistant" } | { kind: "message"; ref: string } | { kind: "practice"; id: string } | { kind: "todo"; id: string }>
  | (ExactDestination & { item?: WorldItem; team?: Team; teamAccess?: number })
  | { kind: "message"; link: LinkedMessage; thread?: { root: number; reply: number }; message?: ChannelMessage; agentMessage?: AgentMessage; agentThread?: { root: string; reply: string } }
  | { kind: "practice"; reportId: string; attemptId: string }
  | { kind: "todo"; id: string; todo: Todo };

const Workbench = dynamic(() => loadWorkbench().then((m) => m.Workbench), {
  ssr: false,
  loading: () => (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-w-term-bg text-w-muted">
      <p className="font-[family-name:var(--font-pixel)] text-w-lg motion-safe:animate-[w-fade_200ms_ease-out_220ms_both]">Opening the workshop...</p>
    </div>
  ),
});

const IMMERSIVE_KEY = "world.immersive";
const TIMES: { id: TimeOfDay; label: string; Icon: typeof Sun }[] = [
  { id: "clock", label: "Follow this computer's clock", Icon: Clock },
  { id: "day", label: "Day", Icon: Sun },
  { id: "dusk", label: "Dusk", Icon: SunHorizon },
  { id: "night", label: "Night", Icon: MoonStars },
];

const NOOP = () => {};
const NO_TERMINAL_SUMMARIES: TerminalSummary[] = [];
const noTerminalSummaries = () => NO_TERMINAL_SUMMARIES;
const SIDE_KEY = "world.sidechat";
const useForegroundState = useState;
const useForegroundAction = useCallback;

const subscribeDocumentVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const documentIsVisible = () => document.visibilityState === "visible";
const documentVisibleOnServer = () => true;

const WELCOMED_KEY = "world.welcomed";

const QUEST_APPROACHES = [
  { value: "", label: "Just do it" },
  { value: "quick", label: "Quick", hint: "small change or a question" },
  { value: "urgent", label: "Urgent", hint: "runs first, fast mode" },
  { value: "plan", label: "Plan first", hint: "you approve the plan" },
  { value: "2", label: "Best of 2", hint: "2x the cost" },
  { value: "3", label: "Best of 3", hint: "3x the cost" },
];

const ASKING_APPROACHES = [
  { value: "ask", label: "Ask the agent first", hint: "it answers instead of you" },
  { value: "crew", label: "Start with a crew", hint: "helpers split the work" },
];

function approachOptions(approach: string, crew?: { size: number; variants: MixSlot[] }): QuestOptions {
  if (approach === "crew" && crew) return { asking: "crew", crew_size: crew.size, crew_variants: cleanVariants(crew.variants, crew.size) };
  if (approach === "ask") return { asking: "ask_agent" };
  if (approach === "quick" || approach === "urgent") return { pace: approach };
  if (approach === "plan") return { plan_first: true };
  if (approach === "2" || approach === "3") return { attempts: Number(approach) };
  return {};
}

const QUEST_TIME_LIMITS = [
  { value: "", label: "Standard limit" },
  { value: "30", label: "30 min" },
  { value: "120", label: "2 hours" },
  { value: "240", label: "4 hours" },
  { value: "480", label: "8 hours" },
  { value: "720", label: "12 hours" },
  { value: "1440", label: "24 hours" },
];

const STEP_ICONS: [RegExp, PhosphorIcon][] = [
  [/got your message/i, Check],
  [/^(read|open|look|view|check|inspect|scan)/i, BookOpenText],
  [/^(run|test|build|install|execut|start|deploy)/i, TerminalWindow],
  [/^(writ|edit|draft|updat|chang|fix|add|creat|mak)/i, PencilSimple],
  [/^(search|find|grep|brows|fetch|look up)/i, MagnifyingGlass],
];
const STEP_EASE = `cubic-bezier(${EASE_SMOOTH.join(", ")})`;

function stepIcon(text: string): PhosphorIcon {
  return STEP_ICONS.find(([test]) => test.test(text.trim()))?.[1] ?? ChatCircleDots;
}

function elapsed(secs: number): string {
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
}

function TypingBubble({ agent, text: fallback, progress }: { agent: WorldAgent; text: string; progress?: AgentProgressStore }) {
  const subscribe = useCallback((listener: () => void) => progress?.subscribe(agent.id, listener) ?? NOOP, [agent.id, progress]);
  const snapshot = useCallback(() => progress?.get(agent.id) ?? null, [agent.id, progress]);
  const text = useSyncExternalStore(subscribe, snapshot, () => null) || fallback;
  const box = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const width = useRef<number | null>(null);
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = window.setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    const content = inner.current;
    if (!el || !content) return;
    const to = content.offsetWidth;
    const from = width.current;
    width.current = to;
    if (from === null || Math.abs(from - to) < 1 || typeof el.animate !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: 320, easing: STEP_EASE });
  }, [text]);
  const Glyph = stepIcon(text);
  return (
    <div className={cn("mt-3 flex items-end gap-3", MSG_IN)} role="status" aria-live="polite">
      <span className="w-9 shrink-0">
        <AgentFace agent={agent} size={36} />
      </span>
      <div className="flex min-w-0 max-w-[min(85%,40rem)] items-center gap-2 rounded-2xl rounded-bl-md border-2 border-w-line bg-w-card py-1.5 pl-1.5 pr-3 text-w-sm shadow-[0_1px_0_rgb(var(--w-line2))]">
        <span ref={box} className="flex min-w-0 overflow-hidden">
          <span ref={inner} key={text} className="flex min-w-0 shrink-0 items-center gap-2 motion-safe:animate-w-rise">
            <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-w-sand text-w-text2">
              <Glyph size={13} weight="bold" />
            </span>
            <span className="max-w-[min(60vw,30rem)] truncate">
              <Shimmer>{text}</Shimmer>
            </span>
          </span>
        </span>
        <span className={cn("shrink-0 text-w-2xs tabular-nums text-w-faint transition-opacity duration-300", secs >= 3 ? "opacity-100" : "opacity-0")}>{elapsed(secs)}</span>
      </div>
    </div>
  );
}

function bellWorthy(ev: WorldEvent, me: string | undefined): boolean {
  const p = ev.payload;
  if (p.quiet === true || p.quiet === "true") return false;
  switch (ev.type) {
    case "attention.requested":
      return !("thread_user_id" in p);
    case "message.created":
      return p.author_kind === "agent" && p.author_agent_id == null && p.ask !== true;
    case "channel.message":
      return !!me && Array.isArray(p.mentions_users) && (p.mentions_users as unknown[]).includes(me);
    case "todo.nudge":
    case "timer.done":
      return true;
    case "report.shared":
      return !!me && p.user_id === me;
    case "task.finished":
      return typeof p.error === "string" && p.error !== "";
    case "agent.budget":
      return p.paused === true;
    case "agent.status":
      return p.status === "error";
    case "runner.disk_low":
    case "action.ran":
    case "action.skipped":
    case "action.failed":
      return true;
    default:
      return false;
  }
}

function budgetPaused(agent: WorldAgent): boolean {
  return Boolean(agent.paused_reason?.startsWith("Daily budget of"));
}

function jobKinds(agent: WorldAgent): string[] {
  return (agent.jobs ?? []).map((j) => j.kind);
}

function AgentRelay({
  direction,
  other,
  message,
  handles,
  onOpenAgent,
  highlighted = false,
}: {
  direction: "from" | "to";
  other: WorldAgent | null;
  message: AgentMessage;
  handles: Map<string, WorldAgent>;
  onOpenAgent: (id: string) => void;
  highlighted?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const who = other ? other.name : "another agent";
  const preview = message.body.replace(/\s+/g, " ").trim();
  return (
    <div data-message-id={message.id} className={cn("group max-w-[min(92%,46rem)] rounded-md text-w-sm text-w-text2", highlighted && HIGHLIGHT)}>
      <div className="flex w-full min-w-0 items-center gap-1.5 rounded-md pr-1.5 transition-colors hover:bg-w-sand/70">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pl-1.5 text-left"
        >
          <CaretRight size={11} weight="bold" className={cn("shrink-0 transition-transform duration-150", open && "rotate-90")} />
          <span className="shrink-0 font-medium text-w-link">{direction === "from" ? `From ${who}` : `To ${who}`}</span>
          {!open && <span className="min-w-0 flex-1 truncate">{preview}</span>}
        </button>
        <CopyButton text={message.body} className="shrink-0" />
        <LinkButton reference={message.id} className="shrink-0" />
        <MessageStamp createdAt={message.created_at} className="shrink-0" />
      </div>
      {open && (
        <div className="ml-4 mt-1 animate-[fade-in_150ms_ease-out] rounded-lg border-2 border-dashed border-w-line2 bg-w-card/70 px-3 py-2 text-w-base text-w-text">
          <RichText text={message.body} handles={handles} onOpenAgent={onOpenAgent} />
          {other && (
            <button type="button" onClick={() => onOpenAgent(other.id)} className="mt-1 text-w-xs text-w-link underline">
              Open {other.name}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !escapeTaken(e) && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}

function normalizeTag(value: string): string | null {
  const tag = value.trim().replace(/^#+/, "");
  return tag || null;
}

function notificationSound(e: WorldEvent, talkingTo: string | null): SoundKind | null {
  if (e.payload.quiet) return null;
  switch (e.type) {
    case "timer.done":
    case "todo.nudge":
      return null;
    case "task.finished":
      return e.payload.error ? "failed" : "done";
    case "task.merged":
    case "action.ran":
      return "done";
    case "task.pr_closed":
    case "agent.status":
    case "action.failed":
      return "failed";
    case "message.created":
      return e.agent_id && e.agent_id === talkingTo ? null : "notify";
    default:
      return "notify";
  }
}

function describe(e: WorldEvent, names: Map<string, string>): string | null {
  const who = (e.agent_id && names.get(e.agent_id)) || "Someone";
  const p = e.payload as Record<string, string | null | undefined>;
  switch (e.type) {
    case "task.started":
      return `${who} set off on a quest: ${p.title ?? "a task"}`;
    case "task.finished":
      if (p.error) return `${who}'s quest needs attention: ${p.error}`;
      return `${who} came back from a quest${p.pr_url ? " with a pull request" : ""}`;
    case "task.merged":
      return `${who}'s pull request was merged: ${p.title ?? "a quest"}`;
    case "task.pr_closed":
      return `${who}'s pull request was closed without merging`;
    case "action.ran":
    case "action.skipped":
    case "action.failed":
      return `${who}: ${p.line ?? "a pull request action finished"}`;
    case "task.review_feedback":
      return `${who} is working through review comments on ${p.title ?? "a quest"}`;
    case "task.ci_failed":
      return `${who} is fixing failing checks on ${p.title ?? "a quest"}`;
    case "task.plan_ready":
      return `${who} has a plan for ${p.title ?? "a quest"} waiting for your approval`;
    case "run.failed":
    case "run.timed_out":
      return `${who} ran into trouble`;
    case "agent.created":
      return `${p.name ?? who} moved into Loka`;
    case "aside.answered":
      return `${who} answered an aside`;
    case "message.created":
      return p.author_kind === "agent" && !p.onboarding ? `${p.author ?? who} said something to ${who}` : null;
    case "tick":
      return `${who} woke up for "${p.name ?? "a schedule"}"`;
    default:
      return null;
  }
}

type OpenAction = "settings" | "notes" | "search" | "devices" | ProfileAction;
const OPEN_ACTIONS: Record<string, OpenAction> = {
  settings: "settings",
  notes: "notes",
  search: "search",
  devices: "devices",
  status: "status",
  appearance: "appearance",
  shortcuts: "shortcuts",
  progress: "progress",
  changelog: "changelog",
};

function stageInset(place: TerminalPlace | null, bare: boolean, rail = true): CSSProperties {
  const top = bare ? "0rem" : SHELL_TOP;
  const left = bare || !rail ? "0rem" : STAGE_LEFT;
  const bottom = bare || !rail ? "0rem" : STAGE_BOTTOM;
  const base: CSSProperties = { top, left, bottom };
  if (!place) return base;
  const size = `${place.size * 100}`;
  if (place.dock === "bottom") return { ...base, bottom: `calc(${bottom} + ${size}vh)` };
  if (place.dock === "left") return { ...base, left: `calc(${left} + ${size}vw)` };
  if (place.dock === "right") return { ...base, right: `${size}vw` };
  return base;
}

function dockBox(place: TerminalPlace, bare: boolean, rail = true): CSSProperties {
  const size = `${place.size * 100}`;
  const top = bare ? 0 : SHELL_TOP;
  const left = bare || !rail ? 0 : STAGE_LEFT;
  const bottom = bare || !rail ? 0 : STAGE_BOTTOM;
  if (place.dock === "bottom") return { left, right: 0, bottom, height: `${size}vh` };
  if (place.dock === "left") return { top, bottom, left, width: `${size}vw` };
  return { top, bottom, right: 0, width: `${size}vw` };
}

function DockFrame({ place, style, children }: { place: TerminalPlace; style: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<TerminalPlace["dock"] | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const was = shown.current;
    shown.current = place.dock;
    if (!el || was === place.dock || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.style.transition = "none";
    el.style.transform = place.dock === "bottom" ? "translateY(100%)" : place.dock === "left" ? "translateX(-100%)" : "translateX(100%)";
    void el.offsetWidth;
    el.style.transition = "";
    el.style.transform = "";
  }, [place.dock]);
  return (
    <div
      ref={ref}
      style={style}
      className={cn(
        "fixed z-10 flex bg-w-term-bg transition-transform duration-[380ms] ease-w-drawer motion-reduce:transition-none",
        place.dock === "bottom" && "border-t border-w-term-line",
        place.dock === "left" && "border-r border-w-term-line",
        place.dock === "right" && "border-l border-w-term-line",
      )}
    >
      {children}
    </div>
  );
}

function DockResizer({ place, onSize }: { place: TerminalPlace; onSize: (size: number) => void }) {
  const vertical = place.dock === "bottom";
  const sizeAt = (x: number, y: number) =>
    place.dock === "bottom" ? 1 - y / window.innerHeight : place.dock === "left" ? x / window.innerWidth : 1 - x / window.innerWidth;
  const clamp = (size: number) => Math.min(0.8, Math.max(0.18, size));
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-label="Resize the terminal"
      aria-valuenow={Math.round(place.size * 100)}
      onPointerDown={(e) => {
        e.preventDefault();
        const handle = e.currentTarget;
        handle.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => onSize(clamp(sizeAt(ev.clientX, ev.clientY)));
        const end = () => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", end);
          handle.removeEventListener("pointercancel", end);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
      }}
      onKeyDown={(e) => {
        const grow = place.dock === "bottom" ? "ArrowUp" : place.dock === "left" ? "ArrowRight" : "ArrowLeft";
        const shrink = place.dock === "bottom" ? "ArrowDown" : place.dock === "left" ? "ArrowLeft" : "ArrowRight";
        if (e.key !== grow && e.key !== shrink) return;
        e.preventDefault();
        onSize(clamp(place.size + (e.key === grow ? 0.04 : -0.04)));
      }}
      className={cn(
        "absolute z-10 outline-none hover:bg-w-term-focus/60 focus-visible:bg-w-term-focus",
        place.dock === "bottom" && "inset-x-0 top-0 h-1.5 cursor-row-resize",
        place.dock === "left" && "inset-y-0 right-0 w-1.5 cursor-col-resize",
        place.dock === "right" && "inset-y-0 left-0 w-1.5 cursor-col-resize",
      )}
    />
  );
}

const TAB_DRAG = "application/x-loka-tab";

function TerminalSlot({ node, holder }: { node: HTMLDivElement | null; holder: RefObject<HTMLDivElement | null> }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const here = slot.current;
    if (!node || !here) return;
    here.appendChild(node);
    return () => {
      if (node.parentElement === here) holder.current?.appendChild(node);
    };
  }, [node, holder]);
  return <div ref={slot} className="flex min-h-0 min-w-0 flex-1" />;
}

function DockedAgentThread({
  agent,
  agents,
  meId,
  thread,
  canPost,
  ownsAgent,
  visible,
  onOpenAgent,
  onVoiceSent,
  onClose,
}: {
  agent: WorldAgent;
  agents: WorldAgent[];
  meId: string | null;
  thread: string;
  canPost: boolean;
  ownsAgent: boolean;
  visible: boolean;
  onOpenAgent: (id: string) => void;
  onVoiceSent: (agentId: string) => void;
  onClose: () => void;
}) {
  const handles = useAgentHandles(agents);
  const runCommand = useRunCommand(agent, meId);
  return (
    <AgentThreadView
      inTab
      agent={agent}
      agents={agents}
      meId={meId}
      thread={thread}
      canPost={canPost}
      ownsAgent={ownsAgent}
      turnEffective={undefined}
      handles={handles}
      runCommand={runCommand}
      visible={visible}
      onOpenAgent={onOpenAgent}
      onVoiceSent={onVoiceSent}
      onRefreshMessages={NOOP}
      onClose={onClose}
      className="min-h-0 flex-1"
    />
  );
}

function AgentThreadView({
  agent,
  agents,
  meId,
  thread,
  canPost,
  ownsAgent,
  turnEffective,
  handles,
  runCommand,
  messageFocus,
  visible,
  inTab = false,
  dock,
  onOpenAgent,
  onVoiceSent,
  onRefreshMessages,
  onClose,
  className,
}: {
  agent: WorldAgent;
  agents: WorldAgent[];
  meId: string | null;
  thread: string;
  canPost: boolean;
  ownsAgent: boolean;
  turnEffective: TurnOptions | undefined;
  handles: Map<string, WorldAgent>;
  runCommand: ReturnType<typeof useRunCommand>;
  messageFocus?: AgentMessageFocus;
  visible: boolean;
  inTab?: boolean;
  dock?: { source: CompanionSource; onDocked?: () => void };
  onOpenAgent: (id: string) => void;
  onVoiceSent: (agentId: string) => void;
  onRefreshMessages: () => void;
  onClose: () => void;
  className?: string;
}) {
  const artVersion = useArtVersion();
  const portraits = useMemo(() => Object.fromEntries(agents.map((a) => [a.id, portraitOf(a)])), [agents, artVersion]);
  const candidates = useMemo(() => buildMentionCandidates({ agents, meId, portraits }), [agents, meId, portraits]);
  return (
    <LocalPathContext.Provider value={ownsAgent ? agent : null}>
      <ThreadPanel
        key={thread}
        inTab={inTab}
        dock={dock}
        visible={visible}
        candidates={candidates}
        focus={messageFocus?.thread?.root === thread ? { id: messageFocus.thread.reply, nonce: messageFocus.nonce } : null}
        title="Thread"
        subtitle={`With ${agent.name}`}
        draftKey={`agent:${agent.id}:thread:${thread}`}
        waitingFor={ownsAgent ? agent.name : undefined}
        note={ownsAgent ? <InfoNote>{`Replies here come from a copy of ${agent.name}'s memory, so their main chat carries on. Nothing is kept unless you tap Remember.`}</InfoNote> : undefined}
        load={(intent) =>
          navigationDetails.messageReplies(intent, agent.id, messageFocus?.thread?.root === thread ? messageFocus.thread.reply : thread).then((rows) =>
            rows?.filter((m) => !(m.author_kind === "user" && m.meta?.answers && rows.some((r) => r.id === m.meta?.answers && r.meta?.memory))).map((m): ThreadItem => {
              const speaker = m.author_kind === "agent" ? agents.find((a) => a.id === (m.author_agent_id ?? agent.id)) ?? agent : null;
              const name = speaker ? speaker.name : m.author_kind === "system" ? "Loka" : meId && m.author_user_id === meId ? "You" : "Someone";
              return {
                key: m.id,
                name,
                agent: !!speaker,
                avatar: speaker ? <AgentFace agent={speaker} size={36} /> : <SelfAvatar id={m.author_user_id ?? "you"} name={name} />,
                body: m.body,
                createdAt: m.created_at,
                editedAt: m.edited_at,
                attachments: m.meta?.attachments ?? [],
                spoken: !!m.meta?.spoken,
                call: m.meta?.kind === "voice",
                quote: m.meta?.quote,
                quoteSource: `msg:${m.id}`,
                runner: !speaker ? null : speaker.id === agent.id ? runCommand : runCommandFor(speaker, meId),
                memory: m.meta?.memory && m.meta.quick
                  ? {
                      line: m.meta.memory.line,
                      answered: m.meta.memory_answered ?? null,
                      onAnswer: async (choice) => {
                        await worldApi.quickSend(m.meta?.quick ?? "", { text: choice, answers: m.id });
                      },
                    }
                  : undefined,
              };
            }),
          )
        }
        working={ownsAgent ? () => worldApi.quickList({ agent: agent.id, threads: true }).then((list) => { const mine = list.find((q) => q.thread_root === thread); return mine ? mine.busy : null; }) : undefined}
        refreshOn={(ev) => ev.agent_id === agent.id && (((ev.type === "message.created" || ev.type === "message.edited") && (ev.payload.reply_to === thread || ev.payload.message_id === thread)) || RUN_END_EVENTS.has(ev.type))}
        quoteTarget={`thread:agent:${agent.id}:${thread}`}
        send={async (text, spoken, attachments, quote) => {
          await worldApi.send(agent.id, text, attachments, turnEffective, undefined, spoken || undefined, undefined, thread, quote);
          if (spoken) onVoiceSent(agent.id);
          onRefreshMessages();
        }}
        canPost={canPost}
        handles={handles}
        onOpenAgent={onOpenAgent}
        onClose={onClose}
        className={className}
      />
    </LocalPathContext.Provider>
  );
}

function AgentDialog({
  agent,
  asides,
  onAside,
  onHistory,
  renderQuick,
  agents,
  onOpenAgent,
  onNavigate,
  onBeginNavigation,
  onForked,
  onAgentUpdated,
  canInstall,
  onVoice,
  onClose,
  access,
  injected,
  onVoiceSent,
  meId,
  viewer,
  isMain,
  onMakeMain,
  embedded = false,
  compact = false,
  docked = false,
  companionTabKey,
  progress,
  onCallSlot,
  attach,
  messageFocus,
  foreground,
  surface,
  onClearMessageFocus,
  requestedTab,
  onRequestedTabApplied,
}: {
  foreground: ConversationForeground;
  surface: ConversationSurface;
  onClearMessageFocus?: () => void;
  messageFocus?: AgentMessageFocus;
  requestedTab?: { nonce: number; tab: "work" | "history" };
  onRequestedTabApplied?: (nonce: number) => void;
  attach?: { on: string; off: string; read: () => MessageQuote | null };
  embedded?: boolean;
  compact?: boolean;
  docked?: boolean;
  companionTabKey?: string;
  onCallSlot?: (el: HTMLElement, on: boolean) => void;
  progress: AgentProgressStore;
  meId: string | null;
  viewer: QuestViewer | null;
  isMain: boolean;
  onMakeMain: () => Promise<void>;
  agent: WorldAgent;
  asides: Set<string>;
  onAside: (sessionId: string) => void;
  onHistory: (focus?: SessionFocus) => void;
  renderQuick?: (agentId: string) => React.ReactNode;
  agents: WorldAgent[];
  onOpenAgent: (id: string) => void;
  onNavigate: (select: () => void) => void;
  onBeginNavigation: () => NavigationRequest;
  onForked: (agent: WorldAgent, request: NavigationRequest) => void;
  onAgentUpdated: (agent: WorldAgent) => void;
  canInstall: boolean;
  onVoice: () => void;
  onClose: () => void;
  access: { read: boolean; use: boolean; manage: boolean };
  injected: { text: string; nonce: number; agentId: string } | null;
  onVoiceSent: (agentId: string) => void;
}) {
  const active = conversationIsForeground(foreground, surface);
  const conversationForegroundRef = useRef(foreground);
  conversationForegroundRef.current = foreground;
  const [tab, setTab] = useState<"talk" | "aside" | "quick" | "work" | "history" | "settings">(() => access.use ? "talk" : "work");
  const [inlineHistoryFocus, setInlineHistoryFocus] = useState<SessionFocus | null>(null);
  const [settingsSection, setSettingsSection] = useState<"profile" | "access" | "runtime" | "automations" | "usage" | "danger">("profile");
  const callSlotEl = useRef<HTMLElement | null>(null);
  const callSlotRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) {
        callSlotEl.current = el;
        onCallSlot?.(el, true);
      } else if (callSlotEl.current) {
        onCallSlot?.(callSlotEl.current, false);
        callSlotEl.current = null;
      }
    },
    [onCallSlot],
  );
  const appliedTabRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!active || !requestedTab || appliedTabRequest.current === requestedTab.nonce) return;
    setTab(requestedTab.tab);
  }, [active, requestedTab]);
  useEffect(() => {
    if (!active || !requestedTab || tab !== requestedTab.tab || appliedTabRequest.current === requestedTab.nonce) return;
    appliedTabRequest.current = requestedTab.nonce;
    onRequestedTabApplied?.(requestedTab.nonce);
  }, [active, onRequestedTabApplied, requestedTab, tab]);
  const [forkArmed, setForkArmed] = useState(false);
  const browserFeature = useFeature("browser");
  const [about, setAbout] = useState(false);
  const [forking, setForking] = useState(false);
  const fork = async () => {
    if (!forkArmed) {
      setForkArmed(true);
      return;
    }
    const request = onBeginNavigation();
    setForking(true);
    try {
      const copy = await worldApi.fork(agent.id);
      onAgentUpdated(copy);
      onForked(copy, request);
    } catch {
      setError("Could not fork them.");
    } finally {
      setForking(false);
      setForkArmed(false);
    }
  };
  const [pausing, setPausing] = useState(false);
  const togglePause = async () => {
    setPausing(true);
    try {
      onAgentUpdated(await worldApi.update(agent.id, { paused: !agent.paused_reason }));
    } catch {
      setError(agent.paused_reason ? "Could not resume them." : "Could not pause them.");
    } finally {
      setPausing(false);
    }
  };
  const messageCacheKey = meId && access.use ? `${meId}:${agent.id}` : null;
  const [loadedMessages, setMessages] = useState<AgentMessage[]>(() => (messageCacheKey ? MESSAGE_CACHE.get(messageCacheKey) ?? [] : []));
  const confirmedThrough = useRef<string | undefined>(undefined);
  const activeAgent = useRef(agent.id);
  activeAgent.current = agent.id;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [agent.id]);
  const exactMessage = messageFocus?.message;
  const messages = useMemo(() => {
    if (!exactMessage || loadedMessages.some((message) => message.id === exactMessage.id)) return loadedMessages;
    return [...loadedMessages, exactMessage].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }, [exactMessage, loadedMessages]);
  const [historyFor, setHistoryFor] = useState<string | null>(() => (loadedMessages.length ? agent.id : null));
  const liveTasks = useLiveQuests(access.read);
  const tasks = useMemo(() => (liveTasks ?? []).filter((task) => task.assigned_agent_id === agent.id).slice(0, 12), [liveTasks, agent.id]);
  const setTasks = useSetLiveQuests(access.read);
  useEffect(() => {
    if (historyFor === agent.id && messageCacheKey) MESSAGE_CACHE.set(messageCacheKey, loadedMessages);
  }, [loadedMessages, historyFor, agent.id, messageCacheKey]);
  const [input, setInput] = useDraft(`agent:${agent.id}:${tab === "aside" ? "aside" : "talk"}`);
  const [dictated, setDictated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answering, setAnswering] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [repo, setRepo] = useState("");
  const [steps, setSteps] = useState<string[]>([]);
  const [waitForMerge, setWaitForMerge] = useState(true);
  const [timeLimit, setTimeLimit] = useState("");
  const [approach, setApproach] = useState("");
  const [crewSize, setCrewSize] = useState(DEFAULT_CREW);
  const [crewMix, setCrewMix] = useState<MixSlot[]>([]);
  const crewServed = askingServed(agent);
  const [questContext, setQuestContext] = useState("");
  const [fixCi, setFixCi] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [thread, setThread] = useState<string | null>(null);
  const openLocalThread = (id: string) => {
    onClearMessageFocus?.();
    setThread(id);
  };
  const focusNonce = useRef(0);
  useEffect(() => {
    if (!messageFocus || messageFocus.nonce === focusNonce.current) return;
    focusNonce.current = messageFocus.nonce;
    setThread(messageFocus.thread?.root ?? null);
    if (messageFocus.thread) setTab("talk");
  }, [messageFocus]);
  const [asking, setAsking] = useState(false);
  const [outgoing, setOutgoing] = useState<{ text: string; files: number; attachments?: Attachment[]; at: string; status?: string } | null>(null);
  const [waiting, setWaiting] = useState<{ after: string | undefined } | null>(null);
  const lastSent = useRef<{ text: string; at: number } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLElement | null>(null);
  useEscape(embedded || !active ? NOOP : onClose);
  useEffect(() => {
    if (tab !== "talk" && tab !== "aside") return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const focus = () => {
      const el = composerRef.current;
      if (!el) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && active !== el && active.tagName !== "CANVAS" && !active.closest("[cmdk-root]") && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) return;
      el.focus({ preventScroll: true });
    };
    const first = window.setTimeout(focus, 30);
    const again = window.setTimeout(focus, 200);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(again);
    };
  }, [agent.id, tab]);
  const lastMessageId = messages.length ? messages[messages.length - 1].id : null;
  const inTalk = tab === "talk" && access.use;
  const canMarkSeen = active && inTalk;
  const receiptVisible = useRef(canMarkSeen);
  receiptVisible.current = canMarkSeen;
  const markSeen = useCallback(() => {
    if (!receiptVisible.current || !conversationIsForegroundNow(conversationForegroundRef.current, surface)) return;
    void worldApi
      .seenAgent(agent.id)
      .then(() => window.dispatchEvent(new Event("world:notes-stale")))
      .catch(() => {});
  }, [agent.id, surface]);
  useEffect(() => {
    if (canMarkSeen && lastMessageId) markSeen();
  }, [canMarkSeen, lastMessageId, markSeen]);
  useEffect(() => {
    if (!canMarkSeen) return;
    const onEvent = (e: Event) => {
      const ev = (e as CustomEvent<WorldEvent>).detail;
      if (ev.type === "message.created" && ev.agent_id === agent.id) markSeen();
    };
    window.addEventListener("world-event", onEvent);
    return () => window.removeEventListener("world-event", onEvent);
  }, [canMarkSeen, agent.id, markSeen]);

  const messagesRef = useRef(loadedMessages);
  messagesRef.current = loadedMessages;
  const fetching = useRef<{ agent: string; again: "delta" | "full" | null } | null>(null);
  const refreshTimer = useRef<number | null>(null);
  const pendingRefresh = useRef<"delta" | "full" | null>(null);
  const expectedMessages = useRef(new Set<string>());
  const requestMessages = useCallback((requested: "delta" | "full") => {
    if (!access.use) return;
    const id = agent.id;
    const after = requested === "delta" ? confirmedThrough.current : undefined;
    const mode = after ? requested : "full";
    if (fetching.current?.agent === id) {
      fetching.current.again = fetching.current.again === "full" || mode === "full" ? "full" : "delta";
      return;
    }
    const run: { agent: string; again: "delta" | "full" | null } = { agent: id, again: null };
    const expected = new Set(expectedMessages.current);
    fetching.current = run;
    worldApi
      .messages(id, after)
      .then((fresh) => {
        if (!mounted.current || activeAgent.current !== id) return;
        setMessages((cur) => mode === "delta" ? mergeMessageDelta(cur, fresh) : mergeLatestMessages(cur, fresh, id));
        const latest = latestMessageCreatedAt(fresh);
        if (mode === "full") confirmedThrough.current = latest;
        else if (latest && (!confirmedThrough.current || latest > confirmedThrough.current)) confirmedThrough.current = latest;
        const returned = new Set(fresh.map((message) => message.id));
        let missedExpected = false;
        for (const messageId of expected) {
          if (mode === "full" || returned.has(messageId)) expectedMessages.current.delete(messageId);
          else missedExpected = true;
        }
        if (mode === "delta" && (fresh.length >= 200 || missedExpected)) run.again = "full";
        setHistoryFor(id);
      })
      .catch(() => {})
      .finally(() => {
        if (fetching.current !== run) return;
        fetching.current = null;
        if (run.again && mounted.current && activeAgent.current === id) requestMessages(run.again);
      });
  }, [agent.id, access.use]);
  const refreshMessages = useCallback(() => requestMessages("full"), [requestMessages]);
  const refreshNewMessages = useCallback(() => requestMessages("delta"), [requestMessages]);

  useEffect(() => {
    refreshMessages();
    const onEvent = (e: Event) => {
      const ev = (e as CustomEvent<WorldEvent>).detail;
      if (ev.type === "message.created" && (ev.payload.room != null || (ev.payload.quick_session_id != null && ev.payload.reply_to == null))) return;
      const sentByAgent = ev.type === "message.created" && ev.payload.author_agent_id === agent.id;
      const mine = (ev.agent_id === agent.id && !CHAT_STILL_EVENTS.has(ev.type)) || sentByAgent || (ev.type === "task.updated" && ev.payload.from_agent_id === agent.id);
      if (!mine) return;
      const messageId = typeof ev.payload.message_id === "string" ? ev.payload.message_id : null;
      const incremental =
        ev.type === "message.created" &&
        messageId !== null &&
        ev.payload.reply_to == null &&
        ev.payload.quick_session_id == null &&
        ev.payload.room == null;
      if (incremental && !messagesRef.current.some((message) => message.id === messageId)) expectedMessages.current.add(messageId);
      const requested = incremental ? "delta" : "full";
      pendingRefresh.current = pendingRefresh.current === "full" || requested === "full" ? "full" : "delta";
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => {
        refreshTimer.current = null;
        const next = pendingRefresh.current;
        pendingRefresh.current = null;
        if (next === "delta") refreshNewMessages();
        else refreshMessages();
      }, pendingRefresh.current === "delta" ? 0 : CHAT_REFRESH_MS);
    };
    window.addEventListener("world-event", onEvent);
    return () => {
      window.removeEventListener("world-event", onEvent);
      if (refreshTimer.current !== null) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = null;
      pendingRefresh.current = null;
    };
  }, [agent.id, refreshMessages, refreshNewMessages]);
  useRefetchOnResume(refreshMessages);

  const lastId = messages[messages.length - 1]?.id;
  const follow = useFollowBottom(endRef, lastId, tab);

  const loadOlder = useCallback(async () => {
    const oldest = messagesRef.current[0]?.created_at;
    if (!oldest) return false;
    const page = await worldApi.messagesBefore(agent.id, oldest);
    if (!page.length) return false;
    setMessages((cur) => {
      const seen = new Set(cur.map((m) => m.id));
      return [...page.filter((m) => !seen.has(m.id)), ...cur];
    });
    return true;
  }, [agent.id]);
  const messageIds = useMemo(() => messages.map((m) => m.id), [messages]);
  const highlighted = useMessageJump({ agentId: (companionTabKey || active) && messageFocus ? agent.id : null }, messageIds, loadOlder, (id) => {
    const m = messagesRef.current.find((x) => x.id === id) ?? (exactMessage?.id === id ? exactMessage : undefined);
    const aside = m && (m.session_role === "aside" || (m.session_id ? asides.has(m.session_id) : false));
    setTab(aside ? "aside" : "talk");
  }, companionTabKey);

  const saveEdit = async (message: AgentMessage, text: string) => {
    const attachments = (message.meta?.attachments ?? []).map((a) => a.id);
    await worldApi.rewind(agent.id, message.id, { body: text, attachments, options: turn.effective });
    setEditing(null);
    refreshMessages();
  };

  const rewindTo = async (message: AgentMessage) => {
    if (!(await confirmAction(`Remove this message and everything after it? ${agent.name} forgets them too.`, { action: "Remove", danger: true }))) return;
    setError(null);
    try {
      await worldApi.rewind(agent.id, message.id);
      setInput(message.body);
      refreshMessages();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not rewind. Try again.");
    }
  };
  const actionsFor = (m: AgentMessage, mine: boolean): MessageActions => ({
    onReply: tab === "talk" && m.author_kind !== "system" ? () => openLocalThread(m.id) : undefined,
    copy: m.body,
    link: m.id,
    onEdit: mine ? () => setEditing(m.id) : undefined,
    onRewind: mine ? () => void rewindTo(m) : undefined,
    onSaveReport: access.use && m.author_kind === "agent" && reportWorthy(m.body) ? () => void saveAsReport(m) : undefined,
  });
  const saveAsReport = async (m: AgentMessage) => {
    setError(null);
    try {
      const saved = await reportsApi.create({ title: reportTitleFrom(m.body, agent.name), body: m.body, tags: [agent.slug] });
      window.dispatchEvent(new CustomEvent("world:open-report", { detail: { id: saved.id } }));
    } catch {
      setError("Could not save that as a page. Try again.");
    }
  };

  useEffect(() => {
    if (!injected || injected.agentId !== agent.id || !access.use) return;
    setInput((cur) => (cur ? `${cur} ${injected.text}` : injected.text));
    setDictated(true);
    setTab((t) => (t === "talk" || t === "aside" ? t : "talk"));
  }, [injected, access.use, agent.id]);

  const handles = useAgentHandles(agents);
  const artVersion = useArtVersion();
  const portraits = useMemo(() => Object.fromEntries(agents.map((a) => [a.id, portraitOf(a)])), [agents, artVersion]);
  const mentionCandidates = useMemo(() => buildMentionCandidates({ agents, meId, portraits }), [agents, meId, portraits]);
  const picker = useMentionPicker({ value: input, onChange: setInput, inputRef: composerRef, candidates: mentionCandidates });
  const files = useAttachments();
  const turn = useTurnOptions(agent);
  const asideChoice = useAsideChoice(agent);

  const [quote, setQuote] = useQuote(access.use ? `agent:${agent.id}` : null);
  const [attachChoice, setAttachChoice] = useState<boolean | null>(null);
  const attachOn = attachChoice ?? attachesByDefault(agent.owner_user_id, meId);
  useEffect(() => {
    if (quote) setTab((t) => (t === "talk" || t === "aside" ? t : "talk"));
  }, [quote]);

  const deliver = async (text: string, withFiles: boolean, quoted: MessageQuote | null): Promise<AgentMessage | null> => {
    if (tab === "aside") {
      const asked = quoted ? `> ${quoted.text.split("\n").join("\n> ")}\n\n${text}` : text;
      const res = await worldApi.aside(agent.id, asked, asideChoice.effective, dictated || undefined);
      onAside(res.session_id);
      setAsking(true);
      if (dictated) onVoiceSent(agent.id);
      return null;
    }
    const sent = await worldApi.send(agent.id, text, withFiles ? files.ready : [], turn.effective, undefined, dictated || undefined, undefined, undefined, quoted);
    if (dictated) onVoiceSent(agent.id);
    return sent;
  };

  const answer = async (askId: string, choice: string) => {
    setError(null);
    try {
      await worldApi.send(agent.id, choice, [], turn.effective, askId);
      refreshMessages();
      return true;
    } catch (err) {
      setError(`That did not go through. ${sendFailure(err).reason} Try again.`);
      return false;
    }
  };

  const send = async (e?: React.FormEvent, preset?: string) => {
    e?.preventDefault();
    const text = (preset ?? input).trim();
    if (!text && !(tab === "talk" && files.ready.length)) return;
    setBusy(true);
    setError(null);
    setRetryable(false);
    const talking = tab === "talk";
    const pinned = preset ? null : quote;
    const quoted = pinned ?? (!preset && talking && attach && attachOn ? attach.read() : null);
    if (pinned) setQuote(null);
    const known = new Set(messagesRef.current.map((m) => m.id));
    let slowTimer = 0;
    if (talking) {
      lastSent.current = { text, at: Date.now() };
      setOutgoing({ text, files: files.ready.length, attachments: files.pending.flatMap((p) => (p.attachment ? [p.attachment] : [])), at: new Date().toISOString() });
      slowTimer = window.setTimeout(() => setOutgoing((cur) => (cur && !cur.status ? { ...cur, status: "Still sending" } : cur)), SLOW_SEND_MS);
      setWaiting({ after: lastAgentId });
      setInput("");
    }
    follow.stick();
    try {
      let sent: AgentMessage | null = null;
      for (let attempt = 0; ; attempt++) {
        try {
          sent = await deliver(text, talking, quoted);
          break;
        } catch (err) {
          const failure = sendFailure(err);
          if (!talking || attempt >= SEND_RETRY_DELAYS.length || !failure.retry) throw err;
          if (!browserOnline()) {
            setOutgoing((cur) => cur && { ...cur, status: "Waiting for connection" });
            if (!(await waitForOnline(OFFLINE_WAIT_MS))) throw err;
          } else {
            setOutgoing((cur) => cur && { ...cur, status: failure.retrying });
            await new Promise((resolve) => window.setTimeout(resolve, SEND_RETRY_DELAYS[attempt]));
          }
          const fresh = access.use ? await worldApi.messages(agent.id).catch(() => null) : null;
          if (fresh?.some((m) => m.author_kind === "user" && !known.has(m.id) && m.body.trim() === text)) break;
        }
      }
      if (!talking) setInput((cur) => (cur.trim() === text ? "" : cur));
      setDictated(false);
      if (talking) files.clear();
      const stored = sent;
      if (stored?.id) {
        if (!confirmedThrough.current || stored.created_at > confirmedThrough.current) confirmedThrough.current = stored.created_at;
        setMessages((cur) => (cur.some((m) => m.id === stored.id) ? cur : [...cur, stored]));
      }
      refreshMessages();
    } catch (err) {
      if (talking) {
        setInput((cur) => (cur.trim() ? `${text}\n${cur}` : text));
        setWaiting(null);
      }
      if (pinned) setQuote(pinned);
      setRetryable(talking);
      setError(
        tab === "aside"
          ? `${agent.name} could not be pulled aside. If you have never talked to them, say hi in Talk first.`
          : notSent(sendFailure(err)),
      );
    } finally {
      window.clearTimeout(slowTimer);
      setOutgoing(null);
      setBusy(false);
    }
  };

  const sendNext = async (text: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    lastSent.current = { text, at: Date.now() };
    setOutgoing({ text, files: 0, at: new Date().toISOString() });
    setWaiting({ after: lastAgentId });
    follow.stick();
    try {
      await worldApi.send(agent.id, text, [], turn.effective);
      refreshMessages();
    } catch (err) {
      setWaiting(null);
      setError(`That did not go through. ${sendFailure(err).reason} Try again.`);
    } finally {
      setOutgoing(null);
      setBusy(false);
    }
  };

  const assign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim() || (approach === "crew" && mixProblem(crewMix, crewSize))) return;
    setBusy(true);
    setError(null);
    try {
      await worldApi.assign(agent.id, title.trim(), description.trim(), repo.trim() || null, draftsFrom(steps), waitForMerge && !!repo.trim(), timeLimit ? Number(timeLimit) : null, { ...approachOptions(approach, { size: crewSize, variants: crewMix }), ...(questContext ? { context: questContext as QuestContext } : {}), ...(fixCi && waitForMerge && repo.trim() ? { ci_feedback: true } : {}) });
      setTitle("");
      setApproach("");
      setQuestContext("");
      setFixCi(false);
      setDescription("");
      setRepo("");
      setSteps([]);
      refreshMessages();
    } catch {
      setError("Could not hand over that quest.");
    } finally {
      setBusy(false);
    }
  };

  const questDrafting = !!title.trim() || !!description.trim() || steps.length > 0 || !!repo.trim();
  const visible = messages.filter((m) => {
    if (m.meta?.voice_request || m.meta?.hidden) return false;
    if (m.author_kind === "system" && NOT_ASSIGNED_NOTE.test(m.body)) return false;
    const isAside = m.session_role === "aside" || (m.session_id ? asides.has(m.session_id) : false);
    return tab === "aside" ? isAside : !isAside;
  });
  const fresh = useFreshMessages(
    `${agent.id}:${tab}`,
    visible.map((m) => m.id),
    (id) => {
      const sentNow = lastSent.current;
      if (!sentNow || Date.now() - sentNow.at > 60_000) return false;
      const m = visible.find((x) => x.id === id);
      return !!m && m.author_kind === "user" && m.body.trim() === sentNow.text;
    },
  );
  const answeredSet = answeredAsks(visible, agent.owner_user_id);
  const cardAnswers = new Map<string, string>();
  for (const m of visible) if (m.author_kind === "user" && m.author_user_id === agent.owner_user_id && m.meta?.answers && !cardAnswers.has(m.meta.answers)) cardAnswers.set(m.meta.answers, m.body);
  const ownsAgent = !!meId && agent.owner_user_id === meId;
  const afterRun = useCallback(() => {
    follow.stick();
    refreshMessages();
  }, [follow, refreshMessages]);
  const runCommand = useRunCommand(agent, meId, { onRan: afterRun });
  const usage = formatUsage(agent.cost_usd, agent.tokens);
  const { context, loading: contextLoading, refresh: refreshContext } = useAgentContext(agent.id, access.use, agent.status);
  const lastVisible = visible[visible.length - 1];
  const lastAgentId = [...messages].reverse().find((m) => m.agent_id === agent.id && m.author_kind === "agent")?.id;
  const asidePending = tab === "aside" && (asking || lastVisible?.author_kind === "user") && lastVisible?.author_kind !== "agent";
  const liveText =
    tab === "talk"
      ? agent.status === "thinking"
        ? agent.status_detail || "Thinking"
        : waiting && !outgoing
          ? `${agent.name} got your message`
          : null
      : asidePending
        ? `${agent.name} is thinking it over on the side`
        : null;

  useEffect(() => {
    if (lastVisible?.author_kind === "agent") setAsking(false);
  }, [lastVisible?.id, lastVisible?.author_kind]);

  useEffect(() => {
    if (agent.status === "thinking") setWaiting(null);
  }, [agent.status]);

  useEffect(() => {
    if (waiting && lastAgentId !== waiting.after) setWaiting(null);
  }, [lastAgentId, waiting]);

  useEffect(() => {
    if (!waiting) return;
    const id = window.setTimeout(() => setWaiting(null), 45000);
    return () => window.clearTimeout(id);
  }, [waiting]);

  return (
    <div
      data-message-jump-tab={companionTabKey}
      role={embedded ? "region" : "dialog"}
      aria-modal={embedded ? undefined : true}
      aria-label={`Talk to ${agent.name}`}
      className={cn(!embedded && WINDOW, "pointer-events-auto relative flex h-full w-full min-w-0 flex-col overflow-hidden @container [@media(max-height:500px)]:overflow-y-auto")}
    >
      <div className={cn("shrink-0 border-b-2 border-dashed border-w-line2", compact ? docked ? "flex min-h-14 flex-col justify-center px-3 py-2" : "px-3 py-2" : embedded ? "px-3 py-2.5 @lg:px-5 [@media(max-height:500px)]:py-1.5" : "px-4 py-2.5 @lg:px-5 [@media(max-height:500px)]:py-1.5")}>
        <div className={cn("flex items-center", compact ? "gap-2" : "gap-3")}>
          {embedded && !compact && (
            <button type="button" onClick={onClose} aria-label="Back to chats" className={cn(GHOST_ICON_BTN, "sm:hidden")}>
              <ArrowLeft size={18} weight="bold" />
            </button>
          )}
          {!compact && <AgentFace agent={agent} size={embedded ? "2.25rem" : "2.75rem"} soft rounded="rounded-lg" />}
          <div className="min-w-0 flex-1">
            <div className={cn("flex min-w-0 items-center gap-2", compact && "sr-only")}>
              <h2 className={cn("truncate font-semibold leading-tight text-w-strong", embedded ? "text-w-md" : "text-w-lg")}>{agent.name}</h2>
              {isMain && (
                <span className={cn(PILL_WARN, "shrink-0")}>
                  <span title="Main agent" aria-label="Main agent" className="grid @md:hidden"><Star size={10} weight="fill" /></span>
                  <Star size={10} weight="fill" aria-hidden className="hidden @md:inline" />
                  <span className="hidden @md:inline">Main agent</span>
                </span>
              )}
              {agent.paused_reason && (
                <span title={`${agent.paused_reason}. Messages wait until resumed.`} className={cn(PILL_WARN, "shrink-0")}>
                  <Pause size={10} weight="fill" /> Paused
                </span>
              )}
            </div>
            <p className={cn("flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap text-w-xs text-w-muted", !compact && "mt-0.5")}>
              {!(agent.status === "error" && agent.status_detail) && <AgentStatus agent={agent} />}
              {!(agent.status === "error" && agent.status_detail) && <span aria-hidden className="hidden shrink-0 @lg:inline">·</span>}
              <span className={cn("min-w-0 items-center gap-1", agent.status === "error" && agent.status_detail ? "inline-flex" : "hidden @lg:inline-flex")}>
                <CliMark cli={agent.cli} size={12} />
                <span className="truncate">{runtimeName(agent.cli, agent.model)}</span>
              </span>
              <span aria-hidden className="hidden shrink-0 @3xl:inline">·</span>
              <span className="hidden shrink-0 @3xl:inline" title={agent.runner_name ? undefined : "Runs in the cloud"}>
                {deviceLabel(agent.runner_name)}
              </span>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 @md:gap-1">
            {access.use && (
              <button type="button" onClick={onVoice} aria-label="Voice chat" title="Voice chat, hands free" className={cn(CHUNKY, "grid place-items-center bg-w-teal text-w-strong hover:bg-w-teal2", compact ? "h-8 w-8" : "h-10 w-10")}>
                <Waveform size={compact ? 15 : 17} weight="bold" />
              </button>
            )}
            {!compact && (
              <button type="button" onClick={() => setAbout((v) => !v)} aria-expanded={about} aria-label="About this agent" title="About" className={cn(GHOST_ICON_BTN, "hidden @sm:grid", about && "bg-w-sand text-w-strong")}>
                <Info size={18} weight={about ? "fill" : "regular"} />
              </button>
            )}
            {ownsAgent && !agent.archived_at && (
              <ContextButton
                agentId={agent.id}
                agentName={agent.name}
                context={context}
                loading={contextLoading}
                usage={usage}
                onChanged={refreshContext}
              />
            )}
            {ownsAgent && !agent.archived_at && browserFeature?.state === "ready" && <WatchBrowserButton agentId={agent.id} iconOnly className={GHOST_ICON_BTN} />}
            {access.manage && !compact && !agent.archived_at && (
              <button
                type="button"
                disabled={pausing}
                onClick={() => void togglePause()}
                aria-label={agent.paused_reason ? `Resume ${agent.name}` : `Pause ${agent.name}`}
                title={agent.paused_reason ? `Resume ${agent.name}: work through what arrived while paused` : `Pause ${agent.name}: messages and quests wait, no tokens are spent. Work already running finishes its current step.`}
                className={cn(GHOST_ICON_BTN, "hidden @lg:grid", agent.paused_reason && "bg-w-lemon text-w-warn")}
              >
                {agent.paused_reason ? <Play size={18} weight="fill" /> : <Pause size={18} />}
              </button>
            )}
            {access.use && !compact && (
              <button
                type="button"
                disabled={forking}
                onClick={() => void fork()}
                onBlur={() => setForkArmed(false)}
                aria-label={`Fork ${agent.name}`}
                title={`Make a private copy of ${agent.name}, without keys`}
                className={cn(forkArmed ? cn(BTN_SECONDARY, "bg-w-lemon") : GHOST_ICON_BTN, "hidden @xl:inline-flex @xl:items-center @xl:justify-center")}
              >
                <GitFork size={18} />
                {forking ? "Forking" : forkArmed ? "Fork a private copy?" : null}
              </button>
            )}
            {!embedded && <CloseButton onClose={onClose} className="ml-1 group-data-[app-rail]/app:hidden" />}
          </div>
        </div>
        <AnimatePresence initial={false}>
          {about && !compact && (
            <motion.div
              key="about"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1, transition: { duration: 0.22, ease: EASE_SMOOTH } }}
              exit={{ height: 0, opacity: 0, transition: { duration: 0.15, ease: EASE_SMOOTH } }}
              className="overflow-hidden"
            >
              <div className={cn("space-y-2.5 pt-2.5", embedded ? "@lg:pl-12" : "@lg:pl-14")}>
                {agent.persona && <p className="max-w-3xl text-w-sm leading-relaxed text-w-text2">{agent.persona}</p>}
                <div className="flex flex-wrap items-center gap-1.5">
                  {agent.expertise && <span className="mr-1 text-w-xs text-w-muted">{agent.expertise}</span>}
                  <TagChips
                    tags={agent.tags ?? []}
                    editable={access.manage}
                    onChange={(tags) => void worldApi.update(agent.id, { tags }).then(onAgentUpdated, () => setError("Could not change tags."))}
                  />
                </div>
                <p className="flex flex-wrap items-center gap-1.5 text-w-xs @lg:hidden">
                  <span className={PILL_NEUTRAL}>{runtimeName(agent.cli, agent.model)}</span>
                  <span className={PILL_NEUTRAL}>{deviceLabel(agent.runner_name)}</span>
                  {usage && <span className="text-w-muted">{usage}</span>}
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {agent.status === "error" && agent.status_detail && (
          <div className={cn("mt-2", !compact && (embedded ? "@lg:pl-12" : "@lg:pl-14"))}>
            <StatusNotice message={agent.status_detail} compact className={cn(!compact && "max-w-2xl")} />
          </div>
        )}
        <JobList
          agent={agent}
          trade={tradeFor(agent)}
          className={cn("mt-2", compact && "hidden", embedded ? "@lg:ml-12" : "@lg:ml-14")}
          onOpen={access.read ? (job) => {
            if (job.session_id && access.use) {
              setInlineHistoryFocus({ sessionId: job.session_id });
              onNavigate(() => setTab("history"));
            } else {
              onHistory(job.task_id ? { taskId: job.task_id } : { sessionId: job.session_id ?? null });
            }
          } : undefined}
        />
      </div>

      <div className={TABS} role="tablist">
        <TabUnderline />
        {(
          [
            ["talk", "Talk", ChatCircleDots],
            ["aside", "Pull aside", Ear],
            ["quick", "Quick chat", Lightning],
            ["work", "Quests", Sword],
            ["history", "Session history", ClockCounterClockwise],
            ["settings", "Settings", GearSix],
          ] as const
        )
          .filter(([id]) =>
            id === "aside"
              ? access.use && tab === "aside"
              : id === "talk"
                ? access.use
                : id === "quick"
                  ? ownsAgent
                  : id === "work"
                    ? access.read
                    : id === "history"
                      ? access.use
                      : access.manage,
          )
          .map(([id, label, Icon]) =>
            id === "quick" && !renderQuick ? (
              <button
                key={id}
                type="button"
                onClick={() => openQuickChat({ agentId: agent.id })}
                title={`A side chat with ${agent.name}'s memory`}
                aria-label={label}
                className={cn(TAB, TAB_OFF)}
              >
                <Icon size={14} weight="bold" />
                {!compact && <span className="hidden @md:inline">{label}</span>}
              </button>
            ) : (
              <button key={id} type="button" role="tab" aria-selected={tab === id} aria-label={label} title={compact && tab !== id ? label : undefined} onClick={() => onNavigate(() => setTab(id))} className={cn(TAB, tab === id ? TAB_ON : TAB_OFF)}>
                <Icon size={14} weight="bold" />
                {(!compact || tab === id) && <span className={cn(tab !== id && "hidden @md:inline")}>{label}</span>}
              </button>
            ),
          )}
      </div>
      {onCallSlot && <div ref={callSlotRef} className="shrink-0" />}

      {tab === "quick" && renderQuick && <div className="flex min-h-0 flex-1 flex-col [@media(max-height:500px)]:min-h-[7rem]">{renderQuick(agent.id)}</div>}
      {tab === "history" && (access.read || access.use) && (
        <div className="flex min-h-0 flex-1 animate-[fade-in_160ms_ease-out] flex-col motion-reduce:animate-none [@media(max-height:500px)]:min-h-[7rem]">
          <HistoryPanel
            embedded
            fixedAgentId={agent.id}
            agents={agents}
            initialAgentId={agent.id}
            focus={inlineHistoryFocus}
            onNavigate={onNavigate}
            onClose={NOOP}
            onOpenAgent={onOpenAgent}
          />
        </div>
      )}
      {tab === "settings" && (access.read || access.use) && (
        <div className="@container/agent-settings flex min-h-0 flex-1 animate-[fade-in_160ms_ease-out] flex-col motion-reduce:animate-none [@media(max-height:500px)]:min-h-[7rem]">
        <div className="flex min-h-0 flex-1 flex-col @2xl/agent-settings:flex-row">
          <nav
            aria-label="Agent settings sections"
            className={cn(
              SIDEBAR,
              "relative flex shrink-0 items-center gap-1 overflow-x-auto border-b border-w-line px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden @2xl/agent-settings:w-44 @2xl/agent-settings:flex-col @2xl/agent-settings:items-stretch @2xl/agent-settings:overflow-y-auto @2xl/agent-settings:border-b-0 @2xl/agent-settings:border-r-2 @2xl/agent-settings:p-2.5",
              NAV_GLIDE,
            )}
          >
            <Glide hover=".nav-off" className={cn(NAV_PILL, "hidden @2xl/agent-settings:block")} />
            {(
              [
                ["profile", "Profile", UserIcon],
                ["access", "Access", ShieldCheck],
                ["runtime", "Runtime", TerminalWindow],
                ["automations", "Automations", Clock],
                ["usage", "Usage", Lightning],
                ["danger", "Danger zone", Warning],
              ] as const
            ).map(([id, label, SectionIcon]) => {
              const selected = settingsSection === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSettingsSection(id)}
                  className={cn(
                    "relative z-[1] inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-w-xs transition-colors @2xl/agent-settings:w-full @2xl/agent-settings:text-w-sm",
                    FOCUS,
                    selected ? NAV_ON : NAV_OFF,
                  )}
                >
                  <SectionIcon size={14} weight={selected ? "fill" : "duotone"} className={cn(selected && id === "danger" ? "text-w-danger" : selected ? "text-w-link" : "text-w-muted")} />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 @lg:px-6 @lg:py-5">
            <div key={settingsSection} className="mx-auto max-w-2xl animate-[fade-in_160ms_ease-out] pb-4 motion-reduce:animate-none @4xl/agent-settings:max-w-4xl">
              {settingsSection === "profile" && (
                <SettingsGroup title="Profile" description="Name, look, voice and the model it thinks with.">
                  <div className="space-y-4">
                    <MainAgentRow agent={agent} isMain={isMain} canMakeMain={!!meId && agent.owner_user_id === meId} onMakeMain={onMakeMain} />
                    <AgentSettings key={`${agent.cli}:${agent.model}:${agent.pending_switch ? `${agent.pending_switch.cli}:${agent.pending_switch.model}` : ""}:${(agent.tags ?? []).join(",")}`} agent={agent} onUpdated={onAgentUpdated} />
                  </div>
                </SettingsGroup>
              )}
              {settingsSection === "access" && (
                <SettingsGroup title="Access" description="What it may do without asking and who reviews its work.">
                  <div className="grid items-start gap-4 @4xl/agent-settings:grid-cols-2 [&>*]:min-w-0">
                    <ApprovalRow agent={agent} canChange={access.manage} onUpdated={onAgentUpdated} />
                    <QuestContextRow agent={agent} canChange={access.manage} onUpdated={onAgentUpdated} />
                    <AskingRow agent={agent} canChange={access.manage} onUpdated={onAgentUpdated} />
                    <ReviewerRow agent={agent} canChange={access.manage} onUpdated={onAgentUpdated} />
                    <div className="@4xl/agent-settings:col-span-2">
                      <PowersSection agent={agent} onUpdated={onAgentUpdated} />
                    </div>
                  </div>
                </SettingsGroup>
              )}
              {settingsSection === "runtime" && (
                <SettingsGroup title="Runtime" description="Where it runs and which models it can reach.">
                  <div className="grid items-start gap-4 @4xl/agent-settings:grid-cols-2 [&>*]:min-w-0">
                    <AgentRunnerSelector key={`${agent.cli}:${agent.model}`} agentId={agent.id} cli={agent.cli} model={agent.model} onUpdated={onAgentUpdated} />
                    <OmpModelsSection agent={agent} canChange={access.manage} />
                    <div className="@4xl/agent-settings:col-span-2">
                      <KitSection agentId={agent.id} agentName={agent.name} canInstall={canInstall} />
                    </div>
                  </div>
                </SettingsGroup>
              )}
              {settingsSection === "automations" && (
                <SettingsGroup title="Automations" description="Schedules, events and feeds that wake it up.">
                  <div className="space-y-4">
                    <SchedulesSection agentId={agent.id} agentName={agent.name} />
                    <SubscriptionsSection agentId={agent.id} agentName={agent.name} canChange={access.manage} />
                    {access.manage && <FeedsSection agentId={agent.id} agentName={agent.name} canChange={access.manage} />}
                  </div>
                </SettingsGroup>
              )}
              {settingsSection === "usage" && (
                <SettingsGroup title="Usage" description="What it has spent and its daily limit.">
                  <UsageSection agent={agent} canChange={access.manage} onUpdated={onAgentUpdated} />
                </SettingsGroup>
              )}
              {settingsSection === "danger" && (
                <SettingsGroup title="Danger zone" description="Clean up, archive or remove this agent.">
                  <div className="grid items-start gap-4 @4xl/agent-settings:grid-cols-2 [&>*]:min-w-0">
                    <TidyHistoryRow agent={agent} canTidy={access.manage} />
                    <ResetContextRow agent={agent} canReset={access.manage} />
                    {access.manage && <ArchiveAgentRow agent={agent} onUpdated={onAgentUpdated} />}
                    <RemoveAgentButton agent={agent} onRemoved={onClose} />
                  </div>
                </SettingsGroup>
              )}
            </div>
          </div>
        </div>
        </div>
      )}
      <div key={tab} className={cn("relative flex min-h-0 flex-1 animate-[fade-in_160ms_ease-out] flex-col motion-reduce:animate-none [@media(max-height:500px)]:min-h-[7rem]", ((tab === "quick" && renderQuick) || ((tab === "history" || tab === "settings") && (access.read || access.use))) && "hidden")}>
      <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 pt-4 @lg:px-5 @lg:pt-5 [@media(max-height:500px)]:pt-2", (tab === "talk" || tab === "aside") ? "flex flex-col pb-4 [mask-image:linear-gradient(to_bottom,#000_calc(100%-1rem),transparent)]" : "pb-2")}>
        {!access.read && !access.use ? (
          <p className="text-w-md text-w-text2">You can watch {agent.name} around Loka. Ask an admin for more access to see their quests or talk to them.</p>
        ) : tab === "work" ? (
          <div className="mx-auto max-w-4xl animate-[fade-in_180ms_ease-out] space-y-4 pb-6 motion-reduce:animate-none">
            {access.use && <form onSubmit={assign} className="rounded-xl border-2 border-w-line bg-w-card/70 p-3 @lg:p-4">
              <p className="mb-2 flex items-baseline gap-2 text-w-sm font-semibold text-w-strong">
                <Sword size={14} weight="duotone" className="shrink-0 self-center text-w-link" />
                Send {agent.name} on a quest
                <span className="hidden truncate text-w-xs font-normal text-w-muted @xl:inline">Add a repo to get a pull request back.</span>
              </p>
              <VoiceField placeholder="What should they do?" ariaLabel="Quest title" value={title} onChange={setTitle} />
              <Disclose open={questDrafting} className="space-y-3 pt-3">
              <VoiceField multiline placeholder="What does done look like?" ariaLabel="Quest description" value={description} onChange={setDescription} />
              <MilestoneDraftEditor steps={steps} onSteps={setSteps} waitForMerge={waitForMerge} onWaitForMerge={setWaitForMerge} hasRepo={!!repo.trim()} />
              {!!repo.trim() && waitForMerge && (
                <label className="flex items-center gap-2 text-w-xs text-w-text2">
                  <input type="checkbox" checked={fixCi} onChange={(e) => setFixCi(e.target.checked)} className="accent-w-teal" />
                  Send failing checks back to fix
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <input className={cn(INPUT, "min-w-[12rem]")} placeholder="owner/repo (optional)" value={repo} onChange={(e) => setRepo(e.target.value)} />
                <WSelect
                  ariaLabel="Time limit per run"
                  className="w-auto shrink-0 whitespace-nowrap"
                  value={timeLimit}
                  onChange={setTimeLimit}
                  options={QUEST_TIME_LIMITS}
                />
                <WSelect ariaLabel="How to approach it" className="w-auto shrink-0 whitespace-nowrap" value={approach} onChange={setApproach} options={crewServed ? [...QUEST_APPROACHES, ...ASKING_APPROACHES] : QUEST_APPROACHES} />
                <button type="submit" disabled={busy || !title.trim() || !description.trim() || (approach === "crew" && !!mixProblem(crewMix, crewSize))} className={cn(BTN_PRIMARY, "ml-auto")}>
                  <Sword size={14} weight="bold" />
                  Hand it over
                </button>
              </div>
              <QuestContextPicker
                includeDefault
                agentContext={agent.quest_context ?? "lean"}
                value={questContext}
                onChange={setQuestContext}
                ariaLabel="Context for this quest"
              />
              </Disclose>
              {approach === "crew" && crewServed && questDrafting && (
                <div className="space-y-2 rounded-lg border-2 border-w-line bg-w-paper/60 p-3">
                  <div className="flex flex-wrap items-center gap-2 text-w-xs text-w-text2">
                    <span className="min-w-0 flex-1">{agent.name} leads and splits the work. Helpers ask {agent.name} instead of guessing, and only taste, keys, money or anything that can&apos;t be undone comes to you.</span>
                    <WSelect size="sm" ariaLabel="How many helpers" className="w-auto whitespace-nowrap" value={String(crewSize)} onChange={(v) => setCrewSize(Number(v))} options={CREW_SIZES.map((n) => ({ value: String(n), label: `${n} helpers` }))} />
                  </div>
                  <CrewMix size={crewSize} value={crewMix} standing={agent.crew_variants ?? []} agent={agent} onChange={setCrewMix} />
                </div>
              )}
            </form>}
            <AgentQuestList
              active={active}
              tasks={tasks}
              setTasks={setTasks}
              agents={agents}
              viewer={viewer}
              canUse={access.use}
              onOpen={(id) => onHistory({ taskId: id })}
              onChanged={refreshMessages}
            />
          </div>
        ) : visible.length || (tab === "talk" && (outgoing || waiting)) ? (
          <div className="mt-auto flex flex-col" aria-live="polite">
            {visible.map((m, i) => {
              const sender = m.author_agent_id && m.author_agent_id !== agent.id ? agents.find((a) => a.id === m.author_agent_id) : null;
              const divider = <DayDivider at={m.created_at} previous={visible[i - 1]?.created_at} />;
              if (m.meta?.kind === "quest") {
                return (
                  <Fragment key={m.id}>
                  {divider}
                  <div data-message-id={m.id} className={cn("group my-2 max-w-[60rem] rounded-lg @lg:ml-12", highlighted === m.id && HIGHLIGHT)}>
                    <QuestCard
                      meta={m.meta}
                      body={m.body}
                      handles={handles}
                      onOpenAgent={onOpenAgent}
                      onOpenSession={(sessionId) => onHistory({ sessionId, taskId: m.meta?.task_id ?? null })}
                      live={(() => {
                        if (m.meta.status !== "started") return null;
                        const job = agent.jobs?.find((j) => j.task_id === m.meta?.task_id);
                        return job ? <LiveJobLine job={job} /> : null;
                      })()}
                    />
                    <div className="mt-0.5 flex items-center gap-1">
                      <MessageStamp createdAt={m.created_at} />
                      <LinkButton reference={m.id} />
                    </div>
                  </div>
                  </Fragment>
                );
              }
              if (m.meta?.kind === "shell" && m.meta.shell_run_id) {
                return (
                  <Fragment key={m.id}>
                  {divider}
                  <div data-message-id={m.id} className={cn("group my-2 max-w-[60rem] rounded-lg @lg:ml-12", highlighted === m.id && HIGHLIGHT)}>
                    <ShellRunCard meta={m.meta} body={m.body} agentName={agent.name} canRun={!!meId && agent.owner_user_id === meId} />
                    <div className="mt-0.5 flex items-center gap-1">
                      <MessageStamp createdAt={m.created_at} />
                      <LinkButton reference={m.id} />
                    </div>
                  </div>
                  </Fragment>
                );
              }
              if (m.meta?.kind === "reset") {
                return (
                  <Fragment key={m.id}>
                  {divider}
                  <div data-message-id={m.id} className={cn("my-3 flex items-center gap-2 py-1 text-w-muted", highlighted === m.id && HIGHLIGHT)}>
                    <span className="h-px flex-1 bg-w-line" />
                    <span className="text-w-xs font-semibold">Context reset</span>
                    <MessageStamp createdAt={m.created_at} />
                    <span className="h-px flex-1 bg-w-line" />
                  </div>
                  </Fragment>
                );
              }
              const sent = m.agent_id !== agent.id;
              if (sent || (m.author_kind === "agent" && m.author_agent_id && m.author_agent_id !== agent.id && m.meta?.kind !== "ask")) {
                const otherId = sent ? m.agent_id : m.author_agent_id;
                return (
                  <Fragment key={m.id}>
                  {divider}
                  <div className={cn("my-1 @lg:ml-12", fresh(m.id) && MSG_IN)}>
                  <AgentRelay
                    direction={sent ? "to" : "from"}
                    other={agents.find((a) => a.id === otherId) ?? null}
                    message={m}
                    handles={handles}
                    onOpenAgent={onOpenAgent}
                    highlighted={highlighted === m.id}
                  />
                  </div>
                  </Fragment>
                );
              }
              const answered = answeredSet.has(m.id) || answering.has(m.id) || !ownsAgent;
              const opts = m.meta?.options;
              const mine = m.author_kind === "user" && !!meId && m.author_user_id === meId && !!m.body;
              const prev = visible[i - 1];
              const plainPrev = prev && !["quest", "shell", "reset"].includes(prev.meta?.kind ?? "") && prev.agent_id === agent.id && !(prev.author_kind === "agent" && prev.author_agent_id && prev.author_agent_id !== agent.id);
              const first = !plainPrev || startsGroup(m, prev) || m.meta?.kind === "ask";
              const speaker = m.author_kind === "agent" ? sender ?? agent : null;
              const name = speaker ? speaker.name : m.author_kind === "system" ? "Loka" : meId && m.author_user_id === meId ? "You" : "Someone";
              const pendingAsk = m.meta?.kind === "ask" && !answered;
              if (m.author_kind === "user") {
                return (
                  <Fragment key={m.id}>
                  {divider}
                  <div
                    data-message-id={m.id}
                    className={cn("group relative flex select-text flex-col items-end text-w-base leading-relaxed", first ? "mt-3" : "mt-1", fresh(m.id) && MSG_OUT, highlighted === m.id && HIGHLIGHT)}
                  >
                    {first && (
                      <p className="mb-1 flex flex-wrap items-baseline justify-end gap-x-2 text-w-sm">
                        {opts && (opts.model || opts.effort || opts.fast) && (
                          <span className="font-mono text-w-2xs text-w-faint">{[opts.model, opts.effort && `${opts.effort} effort`, opts.fast && "fast"].filter(Boolean).join(" · ")}</span>
                        )}
                        <MessageStamp createdAt={m.created_at} editedAt={m.meta?.kind === "voice" ? null : m.edited_at} />
                        <span className="font-semibold text-w-strong">{name}</span>
                      </p>
                    )}
                    <div className={cn("relative min-w-0 rounded-2xl rounded-tr-md border-2 border-w-line2 bg-w-teal/15 px-3.5 py-2", editing === m.id ? "w-full max-w-3xl" : "max-w-[min(85%,56rem)]")}>
                      {editing === m.id ? (
                        <MessageEditor rewind initial={m.body} onSave={(text) => saveEdit(m, text)} onCancel={() => setEditing(null)} />
                      ) : (
                        <>
                          {m.meta?.quote && <QuotedBlock quote={m.meta.quote} />}
                          <div {...quoteProps(`msg:${m.id}`, "Your message", `agent:${agent.id}`)}>
                            <RichText text={m.body} handles={handles} onOpenAgent={onOpenAgent} className="text-w-text" />
                          </div>
                        </>
                      )}
                      <AttachmentGrid items={m.meta?.attachments ?? []} />
                    </div>
                    {(m.meta?.spoken || m.meta?.kind === "voice") && <SpokenMark call={m.meta?.kind === "voice"} className="mt-0.5" />}
                    {tab === "talk" && <RepliesButton count={m.reply_count ?? 0} lastAt={m.last_reply_at} authors={m.reply_authors} agents={agents} onOpen={() => openLocalThread(m.id)} />}
                    {editing !== m.id && <MessageToolbar actions={actionsFor(m, mine)} className="right-2" />}
                  </div>
                  </Fragment>
                );
              }
              return (
                <Fragment key={m.id}>
                {divider}
                <MessageRow
                  id={m.id}
                  first={first}
                  createdAt={m.created_at}
                  highlighted={highlighted === m.id}
                  editing={editing === m.id}
                  hover={!pendingAsk}
                  fresh={fresh(m.id) && "in"}
                  className={cn(
                    "-mx-4 @lg:-mx-5 @lg:px-5",
                    pendingAsk && "bg-w-lemon/50 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-w-gold",
                    m.author_kind === "system" && "text-w-muted",
                  )}
                  avatar={
                    speaker ? (
                      <AuthorProfilePopover subject={{ kind: "agent", agent: speaker, onOpen: () => onOpenAgent(speaker.id) }}>
                        <button type="button" aria-label={`Inspect ${speaker.name}`} className="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-w-teal">
                          <AgentFace agent={speaker} size={36} />
                        </button>
                      </AuthorProfilePopover>
                    ) : m.author_kind === "system" ? (
                      <span className="grid h-9 w-9 place-items-center rounded-md bg-w-sand text-w-muted">
                        <Info size={18} weight="bold" />
                      </span>
                    ) : (
                      <SelfAvatar id={m.author_user_id ?? "you"} name={name} />
                    )
                  }
                  header={
                    <MessageAuthor
                      name={name}
                      renderName={
                        speaker
                          ? (label) => (
                              <AuthorProfilePopover subject={{ kind: "agent", agent: speaker, onOpen: () => onOpenAgent(speaker.id) }}>
                                <button type="button" className="font-semibold text-w-strong transition-colors hover:text-w-link">
                                  {label}
                                </button>
                              </AuthorProfilePopover>
                            )
                          : undefined
                      }
                      createdAt={m.created_at}
                      editedAt={m.meta?.kind === "voice" ? null : m.edited_at}
                      badges={
                        <>
                          {speaker && sender && <span className="text-w-2xs text-w-muted">to {agent.name}</span>}
                          {m.meta?.kind === "ask" && (
                            <span className={cn(answered ? PILL_NEUTRAL : PILL_WARN, "self-center")}>{!ownsAgent ? "Question for the owner" : answered ? "Asked you" : "Needs your answer"}</span>
                          )}
                        </>
                      }
                    >
                      {opts && (opts.model || opts.effort || opts.fast) && (
                        <span className="font-mono text-w-2xs text-w-faint">{[opts.model, opts.effort && `${opts.effort} effort`, opts.fast && "fast"].filter(Boolean).join(" · ")}</span>
                      )}
                    </MessageAuthor>
                  }
                  actions={actionsFor(m, mine)}
                >
                  {editing === m.id ? (
                    <MessageEditor rewind initial={m.body} onSave={(text) => saveEdit(m, text)} onCancel={() => setEditing(null)} />
                  ) : m.meta?.drafts?.length ? (
                    <RichText text={m.body.split("\n\n**Draft 1**")[0]} handles={handles} onOpenAgent={onOpenAgent} className="text-w-text" />
                  ) : (
                    <RunCommandContext.Provider value={tab === "talk" && m.author_kind === "agent" ? runCommand : null}>
                      <LocalPathContext.Provider value={ownsAgent ? agent : null}>
                        <div {...quoteProps(`msg:${m.id}`, `${m.author_kind === "agent" ? agent.name : "Loka"}'s message`, `agent:${agent.id}`)}>
                          <RichText text={m.meta?.partial ? `${m.body} ...` : m.body} handles={handles} onOpenAgent={onOpenAgent} className={m.author_kind === "system" ? "text-w-muted" : "text-w-text"} />
                        </div>
                      </LocalPathContext.Provider>
                    </RunCommandContext.Provider>
                  )}
                  <AttachmentGrid items={m.meta?.attachments ?? []} collapsed={m.meta?.media?.collapsed} />
                  {tab === "talk" && ownsAgent && m.author_kind === "agent" && m.id === lastVisible?.id && !!m.meta?.next?.length && !waiting && (
                    <div role="group" aria-label="Suggested next steps" className="mt-2 flex flex-wrap gap-1.5">
                      {m.meta.next.slice(0, 3).map((option) => (
                        <button key={option} type="button" disabled={busy} onClick={() => void sendNext(option)} className={cn(BTN_SECONDARY_SM, "h-auto min-h-8 max-w-full whitespace-normal py-1 text-left")}>
                          {option}
                        </button>
                      ))}
                    </div>
                  )}
                  {tab === "talk" && <RepliesButton count={m.reply_count ?? 0} lastAt={m.last_reply_at} authors={m.reply_authors} agents={agents} onOpen={() => openLocalThread(m.id)} />}
                  {m.meta?.kind === "ui" && m.author_kind === "agent" && (
                    <div className="mt-2">
                      <UiCard
                        spec={m.meta.ui}
                        stateKey={`msg:${m.id}`}
                        handles={handles}
                        onOpenAgent={onOpenAgent}
                        canAnswer={ownsAgent}
                        answered={answeredSet.has(m.id)}
                        answerText={cardAnswers.get(m.id)}
                        onAnswer={(text) => answer(m.id, text)}
                      />
                    </div>
                  )}
                  {m.meta?.kind === "equip" && !!m.meta.keys?.length && access.manage && <EquipCard agentId={agent.id} agentName={agent.name} keys={m.meta.keys} />}
                  {m.meta?.kind === "ask" && !!m.meta.drafts?.length && (
                    <DraftQueue drafts={m.meta.drafts} answered={answeredSet.has(m.id) || !ownsAgent} onAnswer={(text) => answer(m.id, text)} />
                  )}
                  {m.meta?.kind === "ask" && m.meta.browser_help && !answered && (
                    <BrowserHelpButton agentId={agent.id} cardId={m.id} help={m.meta.browser_help} />
                  )}
                  {m.meta?.kind === "ask" && (
                    <AskChoices
                      choices={m.meta.choices ?? []}
                      answered={answered}
                      allowReply={!!m.meta.clarify_request || !!m.meta.clarification}
                      onAnswer={(c) => {
                        setAnswering((prev) => new Set(prev).add(m.id));
                        void answer(m.id, c).then((ok) => {
                          if (!ok) setAnswering((prev) => { const next = new Set(prev); next.delete(m.id); return next; });
                        });
                      }}
                    />
                  )}
                </MessageRow>
                </Fragment>
              );
            })}
            {tab === "talk" && outgoing && (() => {
              const last = visible[visible.length - 1];
              const grouped = !!last && last.agent_id === agent.id && !["quest", "shell", "reset"].includes(last.meta?.kind ?? "") && !startsGroup({ author_kind: "user", author_user_id: meId ?? null, author_agent_id: null, created_at: outgoing.at }, last);
              return (
                <div className={cn("group relative flex flex-col items-end text-w-base leading-relaxed", grouped ? "mt-1" : "mt-3", MSG_SEND)}>
                  {!grouped && (
                    <p className="mb-1 flex flex-wrap items-baseline justify-end gap-x-2 text-w-sm">
                      <MessageStamp createdAt={outgoing.at} />
                      <span className="font-semibold text-w-strong">You</span>
                    </p>
                  )}
                  <div className="relative min-w-0 max-w-[min(85%,56rem)] rounded-2xl rounded-tr-md border-2 border-w-line2 bg-w-teal/15 px-3.5 py-2">
                    <Shimmer className="pointer-events-none absolute bottom-1.5 right-full mr-2 whitespace-nowrap text-w-2xs">{outgoing.status ?? "Sending"}</Shimmer>
                    {outgoing.text && <RichText text={outgoing.text} handles={handles} onOpenAgent={onOpenAgent} className="text-w-text" />}
                    <AttachmentGrid items={outgoing.attachments ?? []} />
                  </div>
                </div>
              );
            })()}
            {liveText && <TypingBubble key="live" agent={agent} text={liveText} progress={tab === "talk" && agent.status === "thinking" ? progress : undefined} />}
            <div ref={endRef} />
          </div>
        ) : tab === "aside" ? (
          <p className="text-w-md leading-relaxed text-w-text2">
            {`Ask ${agent.name} something on the side. A copy of their memory answers, and whatever they are working on keeps going.`}
          </p>
        ) : access.use && historyFor !== agent.id ? (
          <p className="text-w-md leading-relaxed text-w-text2">
            <Shimmer>Loading the conversation</Shimmer>
          </p>
        ) : null}
        {!visible.length && tab === "talk" && access.use && historyFor === agent.id && !outgoing && !waiting && (
          <ChatStart
            icon={ChatCircleDots}
            title={`Start talking with ${agent.name}`}
            description={isMain ? `${agent.name} is your main agent. Ask for anything and they hand work to the right resident.` : agent.expertise || `${agent.name} remembers what you talk about here and can go on quests for you.`}
            greeting={`Hi ${agent.name}!`}
            starters={["What can you help me with?", "What are you working on?"]}
            disabled={busy}
            onSend={(text) => void send(undefined, text)}
          />
        )}
      </div>
      {(visible.length > 0 || (tab === "talk" && (outgoing || waiting))) && (
        <>
          <DayPill endRef={endRef} />
          <NewMessagesPill show={follow.unseen} away={follow.away} onClick={follow.jump} />
        </>
      )}
      </div>

      {error && (
        <InlineError
          className="mx-3 mb-2 @lg:mx-5"
          offline={!browserOnline()}
          onRetry={retryable && input.trim() && !busy ? () => send() : undefined}
          onDismiss={() => {
            setError(null);
            setRetryable(false);
          }}
        >
          {error}
        </InlineError>
      )}

      {(tab === "talk" || tab === "aside") && (
        <div className="shrink-0 px-3 pb-2.5 pt-1 @lg:px-5 @lg:pb-3 [@media(max-height:500px)]:pb-1.5 [@media(max-height:500px)]:pt-0.5" {...(tab === "talk" ? files.dropProps : {})}>
        <div className="@container/composer relative rounded-xl border-2 border-w-line2 bg-w-card shadow-[0_1px_0_rgb(var(--w-ink)/0.08)] transition-[border-color,box-shadow] duration-150 ease-w-out focus-within:border-w-ink focus-within:shadow-[0_2px_0_rgb(var(--w-ink))]">
        {picker.popover}
        {tab === "talk" && <TurnControls compact={compact} agent={agent} options={turn.options} onChange={turn.update} onAgentUpdated={access.manage ? onAgentUpdated : undefined} />}
        {tab === "aside" && <AsideControls agent={agent} choice={asideChoice.choice} onChange={asideChoice.update} />}
        {quote && (tab === "talk" || tab === "aside") && <QuotePreview quote={quote} onClear={() => setQuote(null)} />}
        {attach && !quote && tab === "talk" && (
          <div className="mx-2 mt-2 flex">
            <button
              type="button"
              aria-pressed={attachOn}
              onClick={() => setAttachChoice(!attachOn)}
              title={attachOn ? "Stop sending it" : agent.owner_user_id === meId ? "Send it with your messages" : "Off for agents you do not own. Click to send it"}
              className={cn(attachOn ? PILL_INFO : PILL_NEUTRAL, "min-w-0 transition-colors hover:border-w-teal", FOCUS)}
            >
              <TerminalWindow size={12} weight="duotone" />
              <span className="truncate">{attachOn ? attach.on : attach.off}</span>
            </button>
          </div>
        )}
        {tab === "talk" && <PendingStrip pending={files.pending} onRemove={files.remove} onRetry={files.retry} notice={files.notice} />}
        {tab === "talk" && <DropHint show={files.dragging} />}
        {tab === "talk" && ownsAgent && agent.status === "thinking" && input.trim().length > 0 && (
          <p className="mx-3 mt-2 text-w-xs text-w-text2">
            {agent.name} is mid-reply, so this waits for the next turn.{" "}
            <button
              type="button"
              onClick={() => {
                saveDraft(`quick:new:${agent.id}`, input);
                setInput("");
                openQuickChat({ agentId: agent.id });
              }}
              className="font-semibold text-w-text underline decoration-w-text/30 underline-offset-4 hover:decoration-w-text"
            >
              Ask in a quick chat
            </button>{" "}
            for an answer now.
          </p>
        )}
        <form onSubmit={send} className="flex">
          <VoiceField
            composer
            tools={{
              start: tab === "talk" ? <AttachButton onFiles={files.add} /> : undefined,
              end: <SendButton label={tab === "aside" ? "Ask" : "Send"} busy={busy} disabled={busy || files.uploading || (!input.trim() && !(tab === "talk" && files.ready.length))} />,
            }}
            mention={picker}
            value={input}
            onChange={(v) => {
              setInput(v);
              if (!v) setDictated(false);
            }}
            onDictated={() => setDictated(true)}
            placeholder={tab === "aside" ? `Ask ${agent.name} on the side` : `Message ${agent.name}`}
            ariaLabel={tab === "aside" ? "Aside question" : "Message"}
            inputRef={composerRef}
          />
        </form>
        </div>
        </div>
      )}
      <AnimatePresence initial={false}>
      {thread && tab === "talk" && access.use && (
        <AgentThreadView
          key="thread"
          agent={agent}
          agents={agents}
          meId={meId}
          thread={thread}
          canPost={access.use}
          ownsAgent={ownsAgent}
          turnEffective={turn.effective}
          handles={handles}
          runCommand={runCommand}
          messageFocus={messageFocus}
          visible={active && tab === "talk"}
          dock={{
            source: { kind: "thread", scope: "agent", scopeId: agent.id, rootId: thread, title: `Thread · ${agent.name}` },
            onDocked: () => {
              setThread(null);
              onClearMessageFocus?.();
            },
          }}
          onOpenAgent={onOpenAgent}
          onVoiceSent={onVoiceSent}
          onRefreshMessages={refreshMessages}
          onClose={() => { setThread(null); onClearMessageFocus?.(); }}
          className="absolute inset-0 z-20 @3xl:left-auto @3xl:w-[26rem] @3xl:border-l-2 @3xl:border-w-line @3xl:shadow-[-8px_0_24px_rgb(var(--w-ink)/0.12)]"
        />
      )}
      </AnimatePresence>
    </div>
  );
}

function AgentSettings({ agent, onUpdated }: { agent: WorldAgent; onUpdated: (agent: WorldAgent) => void }) {
  const [backends, setBackends] = useState<Record<string, BackendModels>>({});
  const [name, setName] = useState(agent.name);
  const [handle, setHandle] = useState(agent.slug);
  const [persona, setPersona] = useState(agent.persona ?? "");
  const baseCli = agent.pending_switch?.cli ?? agent.cli;
  const baseModel = agent.pending_switch?.model ?? agent.model;
  const [cli, setCli] = useState(baseCli);
  const [model, setModel] = useState(baseModel);
  const [species, setSpecies] = useState(
    typeof agent.look.species === "string" && agent.look.species !== "person" && agent.look.species !== "human" ? agent.look.species : "",
  );
  const [accessories, setAccessories] = useState<Accessory[]>(() => declaredAccessories(agent.look.accessories));
  const [gear, setGear] = useState(typeof agent.gear.quest === "string" ? agent.gear.quest : "");
  const [voice, setVoice] = useState(voiceFor(agent));
  const [trade, setTrade] = useState<Trade | "">(
    TRADES.some((t) => t.id === agent.look.trade) ? (agent.look.trade as Trade) : "",
  );
  const [tags, setTags] = useState(agent.tags ?? []);
  const [tagInput, setTagInput] = useState("");
  const [expertise, setExpertise] = useState(agent.expertise ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState("");

  const { models: ompModels, loading: ompLoading } = useOmpAgentModels(agent.id, cli);

  useEffect(() => {
    worldApi.backends().then(setBackends).catch(() => {});
  }, []);

  const suggestions = cliModelsFor(cli, backends, ompModels);
  const switching = cli !== baseCli;

  const addTag = () => {
    const tag = normalizeTag(tagInput);
    if (!tag || tags.some((current) => current.toLowerCase() === tag.toLowerCase()) || tags.length >= 8) return;
    setTags((current) => [...current, tag]);
    setTagInput("");
    setState("idle");
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("saving");
    try {
      const look = { ...agent.look };
      look.species = species.trim() || "human";
      const keptAccessories = [...accessories, ...unknownAccessories(agent.look.accessories)];
      if (keptAccessories.length) look.accessories = keptAccessories;
      else delete look.accessories;
      look.voice = voice;
      if (trade) look.trade = trade;
      else delete look.trade;
      const updated = await worldApi.update(agent.id, {
        name: name.trim(),
        ...(handle.trim() !== agent.slug ? { handle: handle.trim() } : {}),
        persona: persona.trim(),
        ...(cli !== baseCli || model.trim() !== baseModel ? { cli, model: model.trim() } : {}),
        look,
        gear: { ...agent.gear, quest: gear.trim() },
        tags,
        expertise: expertise.trim() || undefined,
      });
      setTags(updated.tags);
      onUpdated(updated);
      setState("saved");
    } catch (error) {
      setSaveError(error instanceof WorldApiError ? error.message : "");
      setState("error");
    }
  };

  return (
    <form onSubmit={save} className="grid gap-x-4 gap-y-3 text-w-base @2xl/agent-settings:grid-cols-2 [&>*]:col-span-full">
      <label className="block @2xl/agent-settings:!col-span-1">
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Name</span>
        <input className={cn(INPUT, "w-full")} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block @2xl/agent-settings:!col-span-1">
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Handle</span>
        <input className={cn(INPUT, "w-full")} value={handle} onChange={(e) => setHandle(e.target.value)} aria-label="Handle" />
        <span className="mt-1 block text-w-xs text-w-muted">Lowercase, digits and dashes. Old handles keep working.</span>
      </label>
      <label className="block">
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Persona</span>
        <VoiceField multiline ariaLabel="Persona" value={persona} onChange={setPersona} />
      </label>
      <label className="block">
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Expertise</span>
        <VoiceField ariaLabel="Expertise" placeholder="What they are good at, in a sentence" value={expertise} onChange={setExpertise} />
      </label>
      <div>
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Tags (agents also add their own)</span>
        {tags.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <span key={tag} className="inline-flex items-center gap-1 rounded-[0.3rem] border-[1.5px] border-w-line2 bg-w-field py-0.5 pl-2 pr-1 text-w-xs">
                #{tag}
                <button
                  type="button"
                  onClick={() => {
                    setTags((current) => current.filter((value) => value !== tag));
                    setState("idle");
                  }}
                  aria-label={`Remove ${tag} tag`}
                  className="rounded p-0.5 hover:bg-w-sand"
                >
                  <X size={11} weight="bold" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <input
            className={cn(INPUT, "min-w-0 flex-1")}
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              addTag();
            }}
            aria-label="New tag"
            placeholder="research"
            disabled={tags.length >= 8}
          />
          <button type="button" onClick={addTag} disabled={!normalizeTag(tagInput) || tags.length >= 8} className={BTN_SECONDARY}>Add</button>
        </div>
        <p className="mt-1 text-w-xs text-w-muted">{tags.length}/8 tags</p>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <label className="block min-w-0">
          <span className="mb-1.5 block text-w-sm font-medium text-w-text2">CLI</span>
          <CliPicker
            ariaLabel="CLI"
            className="w-full"
            value={cli}
            currentCli={agent.cli}
            pendingCli={agent.pending_switch?.cli}
            onChange={(next) => {
              setCli(next);
              setModel(next === agent.cli ? agent.model : backends[next]?.default_model ?? backends[next]?.models[0] ?? "");
            }}
          />
        </label>
        <label className="block min-w-0">
          <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Model</span>
          <ModelPicker
            cli={cli}
            ariaLabel="Model"
            value={model}
            onChange={setModel}
            placeholder="Pick or type a model"
            options={suggestions}
            loading={cli === "omp" && ompLoading}
            defaultModel={backends[cli]?.default_model}
            usualModel={cli === agent.cli ? agent.model : undefined}
            labels={backends[cli]?.labels}
          />
        </label>
      </div>
      {cli === "opencode" && !("opencode" in backends) && <p role="alert" className="text-w-xs text-w-danger">{OPENCODE_DISABLED_NOTE}</p>}
      <p className="text-w-xs text-w-muted">
        Any model name the CLI accepts works, so new models need no update here.
        {switching ? " Changing the CLI moves them to a new mind; their old one writes a handoff so they keep their memory." : ""}
        {agent.pending_switch ? ` Switching from ${cliName(agent.cli)} to ${runtimeName(agent.pending_switch.cli, agent.pending_switch.model)} once their current work finishes.` : ""}
      </p>
      <LookFields
        slug={agent.slug}
        look={agent.look}
        species={species}
        onSpecies={(value) => {
          setSpecies(value);
          setState("idle");
        }}
        accessories={accessories}
        onAccessories={(value) => {
          setAccessories(value);
          setState("idle");
        }}
      />
      <label className="block @2xl/agent-settings:!col-span-1">
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Quest gear</span>
        <VoiceField placeholder="viking helmet and sword" ariaLabel="Quest gear" value={gear} onChange={setGear} />
      </label>
      <label className="block @2xl/agent-settings:!col-span-1">
        <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Trade (how they look while working)</span>
        <WSelect
          ariaLabel="Trade"
          className="w-full"
          value={trade}
          onChange={(v) => setTrade(v as Trade | "")}
          options={[
            { value: "", label: "Pick from their work", hint: TRADES.find((t) => t.id === tradeFor({ ...agent, look: { ...agent.look, trade: undefined } }))?.label },
            ...TRADES.map((t) => ({ value: t.id, label: t.label, hint: t.verb })),
          ]}
        />
      </label>
      <div className="flex items-end gap-2">
        <label className="block flex-1">
          <span className="mb-1.5 block text-w-sm font-medium text-w-text2">Voice</span>
          <WSelect
            ariaLabel="Voice"
            className="w-full"
            value={voice}
            onChange={setVoice}
            options={VOICES.map((v) => ({
              value: v,
              label: v.slice(3).replace(/^./, (c) => c.toUpperCase()),
              hint: `${v.startsWith("b") ? "British" : "American"} ${v[1] === "f" ? "female" : "male"}`,
            }))}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            speech().unlock();
            void speech().speak(`Hi, I'm ${name || agent.name}. This is how I sound.`, voice);
          }}
          className={cn(CHUNKY, "h-10 bg-w-card px-3 text-w-sm hover:bg-w-sand")}
        >
          Preview
        </button>
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={state === "saving" || !name.trim() || !model.trim()} className={BTN_PRIMARY}>
          Save
        </button>
        {state === "saved" && <span className="text-w-ok">Saved.</span>}
        {state === "error" && <span className="text-w-danger">{saveError || "Could not save."}</span>}
      </div>
    </form>
  );
}

function AgentQuestList({
  active,
  tasks,
  setTasks,
  agents,
  viewer,
  canUse,
  onOpen,
  onChanged,
}: {
  active: boolean;
  tasks: TaskBrief[];
  setTasks: (update: (prev: TaskBrief[]) => TaskBrief[]) => void;
  agents: WorldAgent[];
  viewer: QuestViewer | null;
  canUse: boolean;
  onOpen: (taskId: string) => void;
  onChanged: () => void;
}) {
  const order = useMemo(() => tasks.map((t) => t.id), [tasks]);
  const q = useQuestControls({ active, tasks, setTasks, agents, viewer, order });
  return (
    <div className="relative">
      <ul className="space-y-2">
        {tasks.length === 0 && (
          <li>
            <EmptyState icon={Scroll} title="Your quests will show up here" description="Ask any agent for something and follow it here from start to merge." />
          </li>
        )}
        {tasks.map((t) => {
          const canEdit = q.editable(t);
          const picked = q.selected.has(t.id);
          return (
            <li key={t.id}>
              <div
                data-quest={t.id}
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  if ((e.shiftKey || e.metaKey || e.ctrlKey) && canEdit) q.toggle(t.id, e.shiftKey);
                  else onOpen(t.id);
                }}
                onKeyDown={(e) => e.target === e.currentTarget && (e.key === "Enter" || e.key === " ") && onOpen(t.id)}
                onMouseMove={() => q.hover(t.id)}
                onMouseLeave={() => q.hover(null)}
                onFocus={() => q.hover(t.id)}
                onBlur={() => q.hover(null)}
                title="Open the quest's session"
                className={cn(
                  "cursor-pointer rounded-lg border-2 px-3 py-2 text-w-base transition-colors hover:border-w-ink",
                  picked ? "border-w-teal bg-w-aqua" : "border-w-line bg-w-field/60 hover:bg-w-card",
                )}
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-quest-status={t.id}
                    disabled={!canEdit}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (e.shiftKey || e.metaKey || e.ctrlKey) q.toggle(t.id, e.shiftKey);
                      else q.open("status", t.id, e.currentTarget);
                    }}
                    title={canEdit ? `${statusLabel(t.status)}. Change status (S)` : statusLabel(t.status)}
                    aria-label={`Status: ${statusLabel(t.status)}`}
                    className="flex items-center gap-1 rounded-md border border-w-line2 bg-w-field/70 px-1.5 py-0.5 text-w-2xs font-semibold text-w-text2 transition-colors enabled:hover:border-w-ink disabled:cursor-default"
                  >
                    <StatusIcon status={t.status} size={11} />
                    {statusLabel(t.status)}
                  </button>
                  <span className="min-w-0 flex-1 font-medium">{t.title}</span>
                  {questNeedsYou(t) ? (
                    <span className="rounded-md bg-w-warn/20 px-1.5 py-0.5 text-w-2xs font-semibold text-w-warn" title="This quest is waiting for you">Needs you</span>
                  ) : t.plan_first && t.status !== "done" ? (
                    <span className="text-w-2xs text-w-muted">Plan first</span>
                  ) : null}
                  {!!t.attempts && t.attempts > 1 && <span className="text-w-2xs text-w-muted">Best of {t.attempts}</span>}
                  {t.pace && t.pace !== "normal" && <span className="text-w-2xs text-w-muted">{paceLabel(t.pace)}</span>}
                  {milestoneProgress(t.milestones) && (
                    <span className="font-mono text-w-2xs text-w-muted">{milestoneProgress(t.milestones)}</span>
                  )}
                  {t.pr_url && (
                    <a href={t.pr_url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-w-xs text-w-ok underline">
                      PR
                    </a>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      data-quest-assignee={t.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        q.open("assignee", t.id, e.currentTarget);
                      }}
                      title={`${assigneeName(t, q.byId, q.people)}. Change assignee (A)`}
                      aria-label={`Assignee: ${assigneeName(t, q.byId, q.people)}. Change assignee`}
                      className="flex items-center rounded p-0.5 hover:bg-w-sand"
                    >
                      <AssigneeBadge task={t} byId={q.byId} people={q.people} />
                    </button>
                  )}
                </div>
                {t.result_content && <p className="mt-1 line-clamp-2 text-w-xs text-w-text2">{t.result_content}</p>}
                {(t.milestones?.length || (canUse && !["done", "failed", "cancelled"].includes(t.status))) ? (
                  <div onClick={(e) => e.stopPropagation()}>
                    <MilestoneList
                      taskId={t.id}
                      milestones={t.milestones ?? []}
                      editable={canUse}
                      retryable={!!t.pr_url && !["cancelled", "done"].includes(t.status)}
                      onChanged={onChanged}
                      className="mt-2 border-t border-w-line pt-2"
                    />
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <SelectionBar
        count={q.selected.size}
        onStatus={(el) => q.open("status", null, el)}
        onAssignee={(el) => q.open("assignee", null, el)}
        onClear={q.clear}
      />
      {q.overlay}
    </div>
  );
}

type BoardView = "residents" | "quests" | "teams";

function Board({
  active,
  agents: allAgents,
  archived = [],
  viewer,
  places,
  onVisit,
  onVisitPlace,
  onOpen,
  onOpenQuest,
  onCreate,
  onNewQuest,
  canCreate,
  onClose,
  view,
  onViewChange,
  teamFocus = null,
  focusedTeam = null,
  onTeamFocus,
  teams,
}: {
  active: boolean;
  teams: Team[];
  view: BoardView;
  onViewChange: (view: BoardView) => void;
  teamFocus?: string | null;
  focusedTeam?: Team | null;
  onTeamFocus?: (id: string | null) => void;
  agents: WorldAgent[];
  archived?: WorldAgent[];
  viewer: QuestViewer | null;
  places: WorldItem[];
  onVisit: (id: string) => void;
  onVisitPlace: (id: string) => void;
  onOpen: (id: string) => void;
  onOpenQuest: (task: TaskBrief) => void;
  onCreate: () => void;
  onNewQuest?: () => void;
  canCreate: boolean;
  onClose: () => void;
}) {
  useEscape(active ? onClose : NOOP);
  const everyone = useEveryone();
  const othersAgents = allAgents.filter((a) => !ownsAgent(a, viewer?.id)).length;
  const agents = everyone ? allAgents : allAgents.filter((a) => ownsAgent(a, viewer?.id));
  const myArchived = archived.filter((a) => a.owner_user_id === viewer?.id);
  const ownAgents = allAgents.filter((a) => ownsAgent(a, viewer?.id)).length;
  const effectiveTeams = useMemo(() => {
    if (!teamFocus) return teams;
    const otherTeams = teams.filter((team) => team.id !== teamFocus);
    return focusedTeam ? [...otherTeams, focusedTeam] : otherTeams;
  }, [focusedTeam, teamFocus, teams]);
  const startingOut = ownAgents <= 1 && !effectiveTeams.some((t) => t.owner_user_id === viewer?.id);
  useEffect(() => {
    if (canCreate) prefetchStarterPlan();
  }, [canCreate]);
  const teamGroups = useMemo(() => {
    const ids = new Set(agents.map((a) => a.id));
    const placed = new Set<string>();
    const groups: { key: string; label: string; agents: WorldAgent[] }[] = [];
    for (const t of effectiveTeams) {
      const members = t.members.filter((m) => m.member_kind === "agent" && ids.has(m.member_id) && !placed.has(m.member_id)).map((m) => m.member_id);
      if (members.length === 0) continue;
      members.forEach((id) => placed.add(id));
      groups.push({ key: t.id, label: t.name, agents: agents.filter((a) => members.includes(a.id)) });
    }
    const rest = agents.filter((a) => !placed.has(a.id));
    if (groups.length > 0 && rest.length > 0) groups.push({ key: "none", label: "Not on a team", agents: rest });
    return groups.length > 0 ? groups : [{ key: "all", label: "", agents }];
  }, [agents, effectiveTeams]);
  const total = agents.reduce((s, a) => s + a.cost_usd, 0);
  const tokens = agents.reduce((sum, agent) => sum + agent.tokens, 0);
  const partialCost = agents.some((a) => !(a.cost_usd > 0));
  const usage = formatUsage(total, tokens, partialCost);
  return (
    <div role="dialog" aria-modal="true" aria-label="Quest board" className={cn(WINDOW, "@container pointer-events-auto flex h-full w-full flex-col overflow-hidden")}>
      <WindowHeader
        title="Quest board"
        className="group-data-[tabs]/app:hidden"
        subtitle={`${agents.length} ${agents.length === 1 ? "agent" : "agents"}, ${agents.filter((a) => a.jobs?.length).length} on a quest${usage ? ` · ${usage} so far` : ""}`}
        onClose={onClose}
        actions={
          canCreate && (
            <button type="button" onClick={view === "quests" && onNewQuest ? onNewQuest : onCreate} className={BTN_PRIMARY}>
              <Plus size={14} weight="bold" />
              <span className="hidden sm:inline">{view === "quests" && onNewQuest ? "New quest" : "New agent"}</span>
            </button>
          )
        }
      />
      <div className={VIEW_TABS} role="tablist">
        <TabUnderline />
        {(
          [
            ["quests", "Quests", Sword, 0],
            ["teams", "Teams", UsersFour, effectiveTeams.length],
            ["residents", "Residents", UsersThree, agents.length],
          ] as const
        ).map(([v, label, TabIcon, count]) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={view === v}
            onClick={() => {
              onViewChange(v);
            }}
            className={cn(TAB, view === v ? TAB_ON : TAB_OFF)}
          >
            <TabIcon size={15} weight={view === v ? "fill" : "regular"} />
            {label}
            {count > 0 && <span className={TAB_COUNT}>{count}</span>}
          </button>
        ))}
        {canCreate && (
          <button type="button" onClick={view === "quests" && onNewQuest ? onNewQuest : onCreate} className={cn(BTN_PRIMARY, "ml-auto hidden self-center group-data-[tabs]/app:inline-flex")}>
            <Plus size={14} weight="bold" />
            <span className="hidden sm:inline">{view === "quests" && onNewQuest ? "New quest" : "New agent"}</span>
          </button>
        )}
      </div>
      <div key={view} className="flex min-h-0 flex-1 animate-[fade-in_160ms_ease-out] flex-col motion-reduce:animate-none">
      {view === "quests" ? (
        <QuestBoard active={active} agents={allAgents} viewer={viewer} onOpenAgent={onOpen} onOpenQuest={onOpenQuest} />
      ) : view === "teams" ? (
        <TeamsView teams={effectiveTeams} agents={allAgents} meId={viewer?.id ?? null} canWrite={canCreate} focusId={teamFocus} onFocusChange={onTeamFocus} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="w-full space-y-6 px-4 py-4 sm:px-5 sm:py-5 xl:px-8 xl:py-6">
            {canCreate && viewer && startingOut && <StarterTeamCard agentCount={allAgents.length} />}
            {places.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 className={SECTION_TITLE}>Places</h3>
                  <ScopeToggle others={othersAgents} />
                </div>
                <div className="flex flex-wrap gap-2">
                  {places.map((p) => {
                    const PlaceIcon = p.kind === "building" ? House : p.kind === "critter" ? PawPrint : Tree;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => onVisitPlace(p.id)}
                        className={cn(ITEM_CARD, "flex items-center gap-2 px-3 py-1.5 text-w-sm text-w-text", FOCUS)}
                        title={typeof p.data.note === "string" ? p.data.note : undefined}
                        aria-label={`Visit ${p.name}`}
                      >
                        <PlaceIcon size={15} weight="duotone" className="text-w-link" />
                        {p.name}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className={SECTION_TITLE}>Residents</h3>
                {places.length === 0 && <ScopeToggle others={othersAgents} />}
              </div>
              {agents.length === 0 ? (
                <EmptyState icon={UsersThree} title="Your agents will live here" description="Each agent you make moves into a house in Home." />
              ) : (
                <div className="space-y-6">
                {teamGroups.map((group) => (
                <div key={group.key} className="space-y-2.5">
                {group.label && (
                  <p className="flex items-center gap-2 text-w-xs font-medium text-w-muted">
                    <UsersFour size={14} weight="bold" className="shrink-0" />
                    {group.label}
                    <span className="tabular-nums text-w-faint">{group.agents.length}</span>
                  </p>
                )}
                <ul className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
                  {group.agents.map((a) => (
                    <li key={`${group.key}:${a.id}`} className={cn(ITEM_CARD, "flex flex-col gap-3 p-3.5")}>
                      <div className="flex items-start gap-3">
                        <AgentFace agent={a} size="3.5rem" tall rounded="rounded-lg" />
                        <div className="min-w-0 flex-1">
                          <p className="flex items-center gap-2">
                            <span className="truncate text-w-md font-semibold text-w-strong">{a.name}</span>
                            <StatusMark status={a.status} />
                          </p>
                          <p className="mt-0.5 truncate text-w-xs text-w-muted">{runtimeName(a.cli, a.model)}</p>
                          <p className="mt-1 truncate text-w-sm text-w-text2">
                            {a.jobs?.length && a.status === "idle" ? (
                              <Shimmer className="truncate">
                                {TRADES.find((t) => t.id === tradeFor(a))?.verb}: {a.jobs[0].title ?? "a quest"}
                                {a.jobs.length > 1 ? ` +${a.jobs.length - 1}` : ""}
                              </Shimmer>
                            ) : (
                              <span title={a.status_detail ?? undefined}>
                                {STATUS_LABEL[a.status]}
                                {a.status_detail ? `: ${a.status_detail}` : ""}
                              </span>
                            )}
                          </p>
                        </div>
                      </div>
                      {a.tags?.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {a.tags.slice(0, 5).map((t) => (
                            <span key={t} className={PILL_NEUTRAL}>#{t}</span>
                          ))}
                        </div>
                      )}
                      <div className="mt-auto flex gap-2">
                        <button type="button" onClick={() => onOpen(a.id)} className={cn(BTN_SECONDARY, "flex-1")}>
                          <ChatCircleDots size={15} weight="bold" />
                          Message
                        </button>
                        <button type="button" onClick={() => onVisit(a.id)} className={cn(BTN_SECONDARY, "flex-1")}>
                          <MapPin size={15} weight="bold" />
                          Visit
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
                </div>
                ))}
                </div>
              )}
              {myArchived.length > 0 && <ArchivedResidents items={myArchived} onOpen={onOpen} />}
            </section>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

function ArchivedResidents({ items, onOpen }: { items: WorldAgent[]; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border-2 border-dashed border-w-line2">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-w-sm font-medium text-w-muted transition-colors hover:text-w-text">
        <Archive size={15} weight="duotone" className="shrink-0" />
        Archived
        <span className="tabular-nums text-w-faint">{items.length}</span>
        <CaretDown size={13} weight="bold" className={cn("ml-auto transition-transform duration-200 ease-w-out motion-reduce:transition-none", open && "rotate-180")} />
      </button>
      <CollapsibleContent open={open}>
        <ul className="divide-y divide-w-line border-t border-w-line">
          {items.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => onOpen(a.id)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-w-sand/40">
                <AgentFace agent={a} size="2rem" tall rounded="rounded-md" />
                <span className="min-w-0 flex-1 truncate text-w-sm text-w-text2">{a.name}</span>
                <span className="shrink-0 text-w-2xs text-w-muted">
                  {a.archive_delete_at ? (
                    <>
                      Deleted <RelativeTime at={a.archive_delete_at} />
                    </>
                  ) : (
                    "Kept"
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </div>
  );
}

function SelfAvatar({ id, name }: { id: string; name: string }) {
  if (name !== "You") return <PersonAvatar id={id} name={name} size={36} soft />;
  return (
    <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-w-teal text-w-strong">
      <UserIcon size={18} weight="bold" />
    </span>
  );
}

const MESSAGE_CACHE = createAgentMessageCache();

function TabStripScroll({
  focused = true,
  children,
}: {
  focused?: boolean;
  children: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const sync = useCallback(() => {
    const el = scroller.current;
    const track = inner.current;
    if (!el || !track) return;
    let flowWidth = 0;
    let visibleCount = 0;
    const childrenList = track.children;
    for (let i = 0; i < childrenList.length; i++) {
      const node = childrenList[i] as HTMLElement;
      if (window.getComputedStyle(node).position === "absolute") continue;
      flowWidth += node.getBoundingClientRect().width;
      visibleCount++;
    }
    if (visibleCount > 1) {
      const gap = parseFloat(window.getComputedStyle(track).columnGap || "0") || 0;
      flowWidth += (visibleCount - 1) * gap;
    }
    const viewWidth = el.getBoundingClientRect().width;
    const canScroll = flowWidth > viewWidth + 6 && el.scrollWidth > el.clientWidth + 6;
    const left = canScroll && el.scrollLeft > 4;
    const right = canScroll && el.scrollLeft + viewWidth < flowWidth - 6;
    setEdges((cur) => (cur.left === left && cur.right === right ? cur : { left, right }));
  }, []);
  useEffect(() => {
    const el = scroller.current;
    const track = inner.current;
    if (!el || !track) return;
    let frame = 0;
    let settleTimer = 0;
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        sync();
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(sync, 180);
      });
    };
    sync();
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    ro.observe(track);
    const mo = new MutationObserver(schedule);
    mo.observe(track, { childList: true, subtree: true, characterData: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [sync, children]);
  const nudge = (dir: -1 | 1) => {
    scroller.current?.scrollBy({ left: dir * 180, behavior: "smooth" });
  };
  return (
    <div className="relative flex min-w-0 max-w-full items-center gap-0.5">
      <AnimatePresence initial={false}>
        {edges.left && (
          <motion.button
            key="tab-scroll-left"
            type="button"
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: "1.375rem", transition: { duration: 0.15, ease: EASE_SMOOTH } }}
            exit={{ opacity: 0, width: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } }}
            onClick={() => nudge(-1)}
            aria-label="Scroll tabs left"
            className={cn(
              "grid h-7 shrink-0 place-items-center overflow-hidden rounded-md text-w-text2 transition-colors hover:bg-w-card hover:text-w-strong",
              !focused && "opacity-75",
            )}
          >
            <CaretLeft size={11} weight="bold" />
          </motion.button>
        )}
      </AnimatePresence>
      <div
        ref={scroller}
        onScroll={sync}
        className="flex min-w-0 items-center overflow-x-auto px-0.5 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div ref={inner} className="relative flex items-center gap-1">
          {children}
        </div>
      </div>
      <AnimatePresence initial={false}>
        {edges.right && (
          <motion.button
            key="tab-scroll-right"
            type="button"
            initial={{ opacity: 0, width: 0 }}
            animate={{ opacity: 1, width: "1.375rem", transition: { duration: 0.15, ease: EASE_SMOOTH } }}
            exit={{ opacity: 0, width: 0, transition: { duration: 0.12, ease: EASE_SMOOTH } }}
            onClick={() => nudge(1)}
            aria-label="Scroll tabs right"
            className={cn(
              "grid h-7 shrink-0 place-items-center overflow-hidden rounded-md text-w-text2 transition-colors hover:bg-w-card hover:text-w-strong",
              !focused && "opacity-75",
            )}
          >
            <CaretRight size={11} weight="bold" />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}

const REPORT_WORTHY_CHARS = 1200;

function reportWorthy(body: string): boolean {
  return body.length >= REPORT_WORTHY_CHARS || /^#{1,3} \S/m.test(body);
}

function reportTitleFrom(body: string, author: string): string {
  const heading = body.match(/^#{1,3} +(.+)$/m)?.[1];
  const first = body.split("\n").map((l) => l.replace(/[*_`#>]/g, "").trim()).find((l) => l.length > 0);
  const title = (heading ?? first ?? "").trim();
  if (!title) return `Notes from ${author}`;
  return title.length > 80 ? `${title.slice(0, 77).trimEnd()}...` : title;
}
const CHAT_REFRESH_MS = 250;
const ITEMS_REFRESH_MS = 300;

function keepSameById<T extends { id: string }>(cur: T[], next: T[]): T[] {
  const known = new Map(cur.map((x) => [x.id, x]));
  let changed = next.length !== cur.length;
  const merged = next.map((x, i) => {
    const old = known.get(x.id);
    const kept = old && JSON.stringify(old) === JSON.stringify(x) ? old : x;
    if (kept !== cur[i]) changed = true;
    return kept;
  });
  return changed ? merged : cur;
}
const CHAT_STILL_EVENTS = new Set(["agent.status", "agent.progress", "agent.context", "agent.seen", "agent.typing", "run.activity", "run.waiting", "run.started", "run.steered", "run.retrying"]);

function mergeLatestMessages(cur: AgentMessage[], fresh: AgentMessage[], agentId: string): AgentMessage[] {
  const oldest = fresh[0] ? Date.parse(fresh[0].created_at) : null;
  const known = new Map(cur.map((m) => [m.id, m]));
  const same = (m: AgentMessage) => {
    const old = known.get(m.id);
    return old && JSON.stringify(old) === JSON.stringify(m) ? old : m;
  };
  const latest = fresh.map(same);
  const keep = oldest === null ? [] : cur.filter((m) => (m.agent_id === agentId || m.author_agent_id === agentId) && Date.parse(m.created_at) < oldest);
  const next = keep.length ? [...keep, ...latest] : latest;
  return next.length === cur.length && next.every((m, i) => m === cur[i]) ? cur : next;
}

const HUD_FADE = "transition-[opacity,visibility] duration-200 ease-w-out motion-reduce:transition-none";

function PlotDialog({ hasAssistant, canCreate, onCreate, onAsk, onClose }: { hasAssistant: boolean; canCreate: boolean; onCreate: () => void; onAsk: () => void; onClose: () => void }) {
  useEscape(onClose);
  return (
    <div role="dialog" aria-modal="true" aria-label="Open plot" className={cn(PANEL, "pointer-events-auto w-full p-5 sm:p-6")}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-w-xl font-semibold leading-tight text-w-strong">An empty plot</h2>
          <p className="mt-1 text-w-sm text-w-muted">It is waiting for a new resident.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className={CLOSE_BTN}>
          <X size={16} weight="bold" />
        </button>
      </div>
      <p className="mt-3 text-w-md leading-relaxed">Create a bot directly, or ask your main agent to help shape one.</p>
      <div className="mt-5 flex flex-wrap gap-2">
        {canCreate && <button type="button" onClick={onCreate} className={BTN_PRIMARY}>Create bot</button>}
        {canCreate && <button type="button" onClick={onAsk} className={BTN_SECONDARY}>
          {hasAssistant ? "Ask your main agent" : "Summon your main agent"}
        </button>}
      </div>
    </div>
  );
}

type Gate = { checked: boolean; me: Me | null };
type WorldAgentRead = { identity: WorldScopeIdentity; patches: WorldAgentLivePatches; invalidated: boolean };
type WorldLoadEntry = WorldAgentRead & { request: Promise<WorldAgent[] | null> };

const NOT_ASSIGNED_NOTE = /^Could not start task \S+: task is not assigned to this agent$/;

const DOCK_HINT = {
  here: { top: "0.5rem", left: "0.5rem", right: "0.5rem", bottom: "0.5rem" },
  left: { top: "0.5rem", left: "0.5rem", right: "50%", bottom: "0.5rem" },
  right: { top: "0.5rem", left: "50%", right: "0.5rem", bottom: "0.5rem" },
  down: { top: "50%", left: "0.5rem", right: "0.5rem", bottom: "0.5rem" },
} as const;

export default function WorldGame({ initialMe, initialWorld }: { initialMe?: Promise<Me | null>; initialWorld?: Promise<WorldStartupSnapshot | null> }) {
  const [gate, setGate] = useState<Gate>({ checked: false, me: null });
  useEffect(() => installTextScaleKeys(), []);
  useEffect(() => {
    installRefusalBackoff();
    let live = true;
    (initialMe ?? fetch("/api/world/me", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<Me>) : null)))
      .catch(() => null)
      .then((me) => {
        if (live) setGate({ checked: true, me });
      });
    return () => {
      live = false;
    };
  }, [initialMe]);
  if (!gate.checked) return <WorldSplash />;
  return <LokaGame initialMe={gate.me} initialWorld={initialWorld} />;
}

function LokaGame({ initialMe, initialWorld }: { initialMe: Me | null; initialWorld?: Promise<WorldStartupSnapshot | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const documentVisible = useSyncExternalStore(subscribeDocumentVisibility, documentIsVisible, documentVisibleOnServer);
  useEffect(() => {
    const root = rootRef.current;
    return root ? pinClippedScroll(root) : undefined;
  }, []);
  const engineRef = useRef<LokaEngine | null>(null);
  const [allAgents, setAgents] = useState<WorldAgent[]>([]);
  const agents = useMemo(() => allAgents.filter((a) => !a.archived_at), [allAgents]);
  const archivedAgents = useMemo(() => allAgents.filter((a) => a.archived_at), [allAgents]);
  const [loaded, setLoaded] = useState(false);
  const [rosterIdentity, setRosterIdentity] = useState<WorldScopeIdentity | null>(null);
  const roster = useMemo(
    () => agents.map((a) => `${a.id}:${a.name}:${JSON.stringify(a.look)}:${JSON.stringify(a.gear)}:${tradeFor(a)}`).sort().join("|"),
    [agents],
  );
  const [started, setStarted] = useState(false);
  const [entered, setEntered] = useState(false);
  const inside = started || entered;
  const openSlotsRef = useRef<Slot[]>([]);
  const [immersive, setImmersiveState] = useState(false);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(IMMERSIVE_KEY) === "1") setImmersiveState(true);
    } catch {}
  }, []);
  const setImmersive = useCallback((on: boolean) => {
    setImmersiveState(on);
    setPinned(false);
    try {
      window.localStorage.setItem(IMMERSIVE_KEY, on ? "1" : "0");
    } catch {}
  }, []);
  const windowOpenRef = useRef(false);
  const overlayRef = useRef(false);
  const immersiveRef = useRef(immersive);
  immersiveRef.current = immersive;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const toggle = e.code === "Backslash" || e.key === "\\";
      if (!toggle || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (windowOpenRef.current || overlayRef.current) return;
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable || t.closest(".cm-editor, .xterm"))) return;
      e.preventDefault();
      e.stopPropagation();
      if (immersiveRef.current) setPinned((v) => !v);
      else setImmersive(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [setImmersive]);
  const [callMe, setCallMe] = useState("");
  const [naming, setNaming] = useState(false);
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  const [returning] = useState(() => {
    try {
      return window.localStorage.getItem(WELCOMED_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (loaded) return preloadPanels();
  }, [loaded]);
  const [focus, setFocus] = useState<Target | null>(null);
  const [dialog, setDialog] = useForegroundState<Target | null>(null);
  const [board, setBoard] = useForegroundState<BoardView | false>(false);
  const [creatingAgent, setCreatingAgent] = useForegroundState(false);
  const [call, callDispatch] = useReducer(callReducer, NO_CALL);
  const voiceAgentId = call.agentId;
  const [callSlot, setCallSlot] = useState<HTMLElement | null>(null);
  const [callPill, setCallPill] = useState(false);
  const onCallSlot = useCallback((el: HTMLElement, on: boolean) => setCallSlot((cur) => (on ? el : cur === el ? null : cur)), []);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const inCallRef = useRef(false);
  inCallRef.current = voiceAgentId !== null;
  const talkPressedAt = useRef(0);
  const talkNavigation = useRef<NavigationRequest | null>(null);
  const [time, setTime] = useState<TimeOfDay>("clock");
  const [touch, setTouch] = useState(false);
  const [feed, setFeed] = useState<{ id: number; text: string; count: number }[]>([]);
  const [asides, setAsides] = useState<Set<string>>(new Set());
  const [history, setHistory] = useForegroundState<string | null | false>(false);
  const [quick, setQuick] = useForegroundState<{ agentId?: string; sessionId?: string } | false>(false);
  const [historyFocus, setHistoryFocus] = useState<(SessionFocus & { page?: QuestRoomPage; request?: number }) | null>(null);
  const questRoomOpen = history !== false && !!historyFocus?.taskId && !historyFocus.sessionId;
  const [notesOpen, setNotesOpen] = useForegroundState(false);
  const [notes, setNotes] = useState<Notifications>({ events: [], unread: 0 });
  const [windowLayers, setWindowLayers] = useForegroundState<WindowLayer[]>(["terminal", "agent", "chat"]);
  const raiseLayer = useForegroundAction((layer: WindowLayer) => setWindowLayers((order) => raiseWindowLayer(order, layer)), []);
  const [chatOpen, setChatOpen] = useForegroundState(false);
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;
  const chatAgentsRef = useRef<WorldAgent[]>([]);
  const wideScreen = useMediaQuery("(min-width: 1024px)", true);
  const [narrowSide, setNarrowSide] = useState(false);
  const hideSideRef = useRef<() => void>(() => {});
  const swipeSide = useSwipeAway(!wideScreen && narrowSide, () => hideSideRef.current());
  const [proOpen, setProOpen] = useForegroundState(false);
  const [listsOpen, setListsOpen] = useForegroundState(false);
  const [todoPeek, setTodoPeek] = useState<string | null>(null);
  const listsOpenRef = useRef(false);
  listsOpenRef.current = listsOpen;
  const [worldLink, setWorldLink] = useState<ExactWorldLink | null>(null);
  const [focusedTeam, setFocusedTeam] = useState<{ team: Team; access: number } | null>(null);
  const focusedTeamRef = useRef(focusedTeam);
  focusedTeamRef.current = focusedTeam;
  const [linkedPlaceName, setLinkedPlaceName] = useState<string | null>(null);
  const [linkedMap, setLinkedMap] = useState<{ destination: ExactMapDestination; request: number } | null>(null);
  const navigationRequest = useRef(navigationRequests()).current;
  const navigationDetailLoader = useRef(guardedDetailLoader()).current;
  const teamDetailLoader = useRef(guardedDetailLoader()).current;
  const regionDetailLoader = useRef(guardedDetailLoader()).current;
  const travelDetailLoader = useRef(guardedDetailLoader()).current;
  const teamAccess = useRef(0);
  const teamListTrusted = useRef(true);
  const rejectedTeam = useRef<{ id: string; denied: boolean } | null>(null);
  const worldLinkRef = useRef(worldLink);
  worldLinkRef.current = worldLink;
  const navigateRef = useRef<(target: NavigationTarget, navigation?: NavigationRequest) => Promise<void>>(async () => {});
  const worldLinkRequest = useRef(0);
  const linkedTravelPending = useRef<number | null>(null);
  const traveling = useRef(false);
  const travelRun = useRef(0);
  const [reports, setReports] = useForegroundState<ReportTarget | null>(null);
  const [focusedList, setFocusedList] = useState<WorldItem>();
  const reportLeaveRequest = useRef<((current: () => boolean) => Promise<boolean>) | null>(null);
  const [todoFocus, setTodoFocus] = useState<{ todo: Todo; nonce: number } | null>(null);
  const reportsVisible = useRef(false);
  const updateWorldLink = useCallback((kind: "team" | "list" | "place" | "region", id: string | null) => {
    setWorldLink(id ? { kind, id } : null);
    const params = new URLSearchParams(window.location.search);
    for (const key of ["team", "list", "place", "region"]) params.delete(key);
    if (id) params.set(kind, id);
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
  }, []);
  const cancelPendingNavigation = useCallback(() => {
    const { request, current } = navigationRequest.begin();
    worldLinkRequest.current = request;
    travelRun.current += 1;
    traveling.current = false;
    linkedTravelPending.current = null;
    engineRef.current?.cancelWalk();
    setLinkedMap(null);
    return { request, current };
  }, [navigationRequest]);
  const commitForeground = useCallback((apply: (request: number) => void, navigation?: NavigationRequest) => {
    const request = navigation ?? cancelPendingNavigation();
    if (request.current()) apply(request.request);
    return request;
  }, [cancelPendingNavigation]);
  const clearWorldLink = useCallback(() => {
    commitForeground(() => {
      setLinkedPlaceName(null);
      updateWorldLink("place", null);
    });
  }, [commitForeground, updateWorldLink]);
  const [terminalPresence, moveTerminal] = useReducer(nextPresence, "closed");
  const terminalOpen = terminalPresence === "open";
  const terminalsRunning = runningTerminals(useSyncExternalStore(watchTerminals, terminalSummaries, noTerminalSummaries));
  const [terminalPlace, setTerminalPlace] = useState<TerminalPlace>({ dock: "window", size: DOCK_SIZE });
  const [terminalCommand, setTerminalCommand] = useState<TerminalCommand | null>(null);
  const meIdForTerminal = initialMe?.id ?? null;
  useEffect(() => {
    const saved = loadLayout(window.localStorage, layoutKey(meIdForTerminal));
    if (saved) setTerminalPlace({ dock: saved.dock, size: saved.size });
    if (!saved || !isDesktopApp() || !Object.values(saved.panes).some((pane) => pane.native)) return;
    let gone = false;
    void import("./workbench/bridge")
      .then(({ wb }) => wb.homeTermList())
      .then((live) => {
        if (!gone && !terminalSummaries().length) publishTerminals(savedSummaries(saved, live));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [meIdForTerminal]);
  const terminalDocked = terminalOpen && terminalPlace.dock !== "window";
  const terminalWindowed = terminalOpen && !terminalDocked;
  const terminalDockedRef = useRef(terminalDocked);
  terminalDockedRef.current = terminalDocked;
  const terminalPlaceRef = useRef(terminalPlace);
  terminalPlaceRef.current = terminalPlace;
  const showTerminal = useForegroundAction(() => {
    raiseLayer("terminal");
    moveTerminal("open");
    setTerminalCommand({ id: Date.now(), action: "focus" });
  }, [raiseLayer]);
  const [terminalRequest, setTerminalRequest] = useState<TerminalRequest | null>(null);
  const [terminalTalk, setTerminalTalk] = useState<string | null>(null);
  const terminalQuote = useRef<{ id: number; writer: string; quote: MessageQuote; wide: boolean } | null>(null);
  useEffect(() => {
    setTerminalShown(terminalOpen);
    return () => setTerminalShown(false);
  }, [terminalOpen]);
  useEffect(() => {
    if (terminalOpen) return;
    terminalQuote.current = null;
    setTerminalCommand(null);
    setTerminalRequest(null);
    setTerminalTalk(null);
  }, [terminalOpen]);
  const onTerminalTyped = useCallback((id: number, report: TypedReport | null) => {
    setTerminalRequest((asked) => (asked?.id === id ? null : asked));
    const pending = terminalQuote.current;
    if (pending?.id !== id) return;
    terminalQuote.current = null;
    if (!report) return;
    if (!pending.wide) setTerminalTalk(pending.writer);
    const deliver = (quote: MessageQuote) => sendQuote(`agent:${pending.writer}`, quote, pending.wide ? undefined : QUOTE_KEEP_MS);
    if (!report.ran) {
      deliver({ ...pending.quote, context: report.context });
      return;
    }
    void report.ran.then((output) =>
      deliver(
        output
          ? { ...pending.quote, text: output, label: `Ran in the terminal on ${report.device}`, context: `The person ran this in the terminal on ${report.device}. The quote is the command line and its output.` }
          : { ...pending.quote, context: report.context },
      ),
    );
  }, []);
  const terminalReader = useRef<TerminalReader | null>(null);
  const terminalCloser = useRef<TerminalCloser | null>(null);
  const terminalHolder = useRef<HTMLDivElement>(null);
  const [terminalNode, setTerminalNode] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const node = document.createElement("div");
    node.className = "flex h-full min-h-0 w-full";
    terminalHolder.current?.appendChild(node);
    setTerminalNode(node);
    return () => node.remove();
  }, []);
  const [browserOpen, setBrowserOpen] = useForegroundState(false);
  const browserFrontRef = useRef(false);
  const terminalBesideRef = useRef(false);
  const [browserUrl, setBrowserUrl] = useState<string | null>(null);
  const [browserShow, setBrowserShow] = useState<BrowserShow | null>(null);
  const [side, setSideState] = useState<{ id: string | null; open: boolean; auto?: boolean }>({ id: null, open: false });
  const [academyHost, setAcademyHost] = useState(false);
  const sidePane = usePaneWidth("side-chat", 28, 20, 48);
  const leftPane = usePaneWidth("dock-left", 24, 16, 40);
  const bottomPane = usePaneWidth("dock-bottom", 18, 8, 40);
  const setSide = useCallback((next: { id: string | null; open: boolean; auto?: boolean }) => {
    setSideState(next);
    if (next.auto) return;
    try {
      window.localStorage.setItem(SIDE_KEY, JSON.stringify({ id: next.id, open: next.open, v: 2 }));
    } catch {}
  }, []);
  useEffect(() => {
    if (reports || listsOpen || terminalWindowed || academyHost || questRoomOpen || browserOpen || !side.auto) return;
    try {
      const saved = JSON.parse(window.localStorage.getItem(SIDE_KEY) ?? "null") as { id?: unknown; open?: unknown; v?: unknown } | null;
      setSideState({ id: typeof saved?.id === "string" ? saved.id : side.id, open: saved?.open === true && saved.v === 2 });
    } catch {
      setSideState({ id: side.id, open: false });
    }
  }, [reports, listsOpen, terminalWindowed, academyHost, questRoomOpen, browserOpen, side.auto, side.id]);
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(SIDE_KEY) ?? "null") as { id?: unknown; open?: unknown; v?: unknown } | null;
      if (saved) setSideState({ id: typeof saved.id === "string" ? saved.id : null, open: saved.open === true && saved.v === 2 });
    } catch {}
  }, []);
  const sideFrom = useRef<string | null>(null);
  const sideRef = useRef(side);
  sideRef.current = side;
  const [changelogOpen, setChangelogOpen] = useForegroundState(false);
  const [folderShop, setFolderShop] = useForegroundState(false);
  const terminalFeature = useFeature("terminal");
  const browserFeature = useFeature("browser");
  const [youOpen, setYouOpen] = useForegroundState(false);
  const [focusSection, setFocusSection] = useState<{ id: string; at: number; recordId?: string } | null>(null);
  const [paletteOpen, setPaletteOpen] = useForegroundState(false);
  const [shortcutsOpen, setShortcutsOpen] = useForegroundState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [workbench, setWorkbench] = useForegroundState<OpenWorkshopDetail | null>(null);
  const closeWorkbench = useRef<(() => Promise<boolean>) | null>(null);
  const workbenchCloseNavigation = useRef<NavigationRequest | null>(null);
  const [controlPlane, setControlPlane] = useState<"connecting" | "online" | "offline">("connecting");
  const [chatChannel, setChatChannel] = useState<string | null>(null);
  const [chatAgent, setChatAgent] = useState<string | null>(null);
  const [agentMessageFocus, setAgentMessageFocus] = useState<AgentMessageFocus>();
  const [agentTabRequest, setAgentTabRequest] = useState<{ agentId: string; nonce: number; tab: "work" } | null>(null);
  const [messageJump, setMessageJump] = useState<{ link: LinkedMessage; current: () => boolean; tabKey?: string } | null>(null);
  useEffect(() => {
    if (messageJump?.current()) requestJump(messageJump.link, messageJump.current, messageJump.tabKey);
  }, [messageJump]);
  const [chatFocus, setChatFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [chatChannelFocus, setChatChannelFocus] = useState<{ id: string; nonce: number; thread?: { root: number; reply: number }; message?: ChannelMessage; detail?: ChannelDetail } | null>(null);
  const [chatLast, setChatLast] = useState<{ agentId: string | null; channelId: string | null }>({ agentId: null, channelId: null });
  const [progress] = useState(createAgentProgressStore);
  const [me, setMe] = useState<Me | null>(initialMe);
  const [bannerHeight, setBannerHeight] = useState(0);
  useEffect(() => {
    if (me) rememberAvatars([{ id: me.id, avatar: me.avatar ?? null }]);
  }, [me?.id, me?.avatar]);
  useEffect(() => {
    const onAvatar = (e: Event) => {
      const detail = (e as CustomEvent<{ id: string; avatar: string | null }>).detail;
      if (!detail) return;
      setMe((prev) => (prev && prev.id === detail.id ? { ...prev, avatar: detail.avatar } : prev));
    };
    window.addEventListener(ME_AVATAR_EVENT, onAvatar);
    return () => window.removeEventListener(ME_AVATAR_EVENT, onAvatar);
  }, []);
  const activeScope = worldStartupScope(me);
  const companionStore = companionKey(me?.id ?? null);
  const viewStore = viewTabsKey(me?.id ?? null);
  const [renamingGroup, setRenamingGroup] = useState<number | null>(null);
  const [edgeHover, setEdgeHover] = useState<DockRegion | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [centerHosted, setCenterHosted] = useState(false);
  const resumed = useRef(false);
  const resumeMain = useRef(false);
  const [windowSyncNonce, setWindowSyncNonce] = useState(0);
  const [pagesReport, setPagesReport] = useState<{ id: string | null; item?: string | null; title?: string; missing?: () => void; loaded?: boolean; detail?: ReportDetail; request?: number; workspace?: boolean; collection?: ReportCollection; draft?: { title: string; folder: string } }>({ id: null, loaded: true, collection: "reports" });
  const [workspacesReport, setWorkspacesReport] = useState<{ id: string | null; item?: string | null; title?: string; missing?: () => void; loaded?: boolean; detail?: ReportDetail; request?: number; workspace?: boolean; collection?: ReportCollection; draft?: { title: string; folder: string } }>({ id: null, loaded: true, collection: "workspaces" });
  const [lastBoardView, setLastBoardView] = useState<BoardView>("quests");
  const [lastAcademy, setLastAcademy] = useState<({ tab?: "courses" | "progress" } & AcademyTarget)>({});
  const openViewRef = useRef<(view: ViewTab) => void>(() => {});
  const viewRestored = useRef(false);
  const [restoreSettled, setRestoreSettled] = useState(false);
  const [companion, setCompanionState] = useState<Companion>(EMPTY_COMPANION);
  const companionRef = useRef(companion);
  companionRef.current = companion;
  const [savedSplits, setSavedSplits] = useState<SavedSplit[]>([]);
  const splitsStore = splitsKey(initialMe?.id ?? null);
  useEffect(() => {
    try {
      setSavedSplits(readSavedSplits(window.localStorage.getItem(splitsStore)));
    } catch {
      setSavedSplits([]);
    }
  }, [splitsStore]);
  const writeSplits = useCallback(
    (change: (list: SavedSplit[]) => SavedSplit[]) =>
      setSavedSplits((list) => {
        const next = change(list);
        try {
          window.localStorage.setItem(splitsStore, JSON.stringify(next));
        } catch {}
        return next;
      }),
    [splitsStore],
  );
  const stashSplit = useCallback(() => {
    const split = snapshotSplit(companionRef.current, Math.random().toString(16).slice(2, 10).padEnd(8, "0"));
    if (split) writeSplits((list) => rememberSplit(list, split));
  }, [writeSplits]);
  const prevPanesRef = useRef<CompanionPane[]>([]);
  const prevPaneIdsRef = useRef<string[]>([]);
  const nextPaneIdRef = useRef(0);
  const paneKeys = useMemo(() => {
    const used = new Set<string>();
    const prevPanes = prevPanesRef.current;
    const prevIds = prevPaneIdsRef.current;
    return companion.panes.map((p, i) => {
      const same = prevPanes[i];
      if (same && same.region === p.region && prevIds[i] && !used.has(prevIds[i]) && (i === 0 || p.tabs.some((t) => same.tabs.some((pt) => pt.key === t.key)))) {
        used.add(prevIds[i]);
        return prevIds[i];
      }
      const match = prevPanes.findIndex((candidate, j) => candidate.region === p.region && prevIds[j] && !used.has(prevIds[j]) && p.tabs.some((t) => candidate.tabs.some((pt) => pt.key === t.key)));
      if (match >= 0) {
        used.add(prevIds[match]);
        return prevIds[match];
      }
      const fresh = `p-${++nextPaneIdRef.current}`;
      used.add(fresh);
      return fresh;
    });
  }, [companion.panes]);
  useEffect(() => {
    prevPanesRef.current = companion.panes;
    prevPaneIdsRef.current = paneKeys;
  }, [companion.panes, paneKeys]);
  const tabScrollSig = companion.panes.map((p) => `${p.active ?? ""}:${p.tabs.map((t) => t.key).join(",")}`).join("|");
  const prevTabScrollSigRef = useRef("");
  useEffect(() => {
    const prevSig = prevTabScrollSigRef.current;
    prevTabScrollSigRef.current = tabScrollSig;
    if (!tabScrollSig) return;
    const smooth = Boolean(prevSig) && restoreSettled;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        for (const tab of document.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"][aria-selected="true"]')) {
          const holder = tab.parentElement ?? tab;
          if (getComputedStyle(holder).position === "absolute") continue;
          scrollInlineWithin(holder, { smooth });
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [tabScrollSig, restoreSettled]);
  useEffect(() => {
    try {
      let loaded = readCompanion(window.localStorage.getItem(companionStore));
      const legacy = readViewTabs(window.localStorage.getItem(viewStore));
      if (legacy.length > 0) {
        const cols = centerColumns(loaded);
        const target = cols[0]?.[0] ?? centerIndex(loaded);
        for (const v of legacy) {
          const tab = v === "browser" ? makeTab("browser", null, "Browser") : v === "terminal" ? makeTab("terminal", null, "Terminal") : v.startsWith("agent:") ? makeTab("agent", v.slice("agent:".length)) : isViewId(v) ? makeViewTab(v) : null;
          if (tab && paneOf(loaded, tab.key) < 0) loaded = openTab(loaded, tab, target);
        }
        loaded = rehomeHiddenMain(loaded);
        if (!companionStore.endsWith(".anon")) {
          window.localStorage.setItem(companionStore, JSON.stringify(companionForStorage(loaded)));
          window.localStorage.removeItem(viewStore);
        }
      }
      setCompanionState(loaded);
      if (!resumed.current && !companionStore.endsWith(".anon")) {
        resumed.current = true;
        if (window.localStorage.getItem(WELCOMED_KEY) === "1" && window.matchMedia("(min-width: 1024px)").matches) {
          if (centerTabsCount(loaded) > 0) setCenterHosted(true);
          else resumeMain.current = true;
        }
      }
    } catch {
      setCompanionState(EMPTY_COMPANION);
    }
  }, [companionStore, viewStore]);
  const changeCompanion = useCallback(
    (change: (current: Companion) => Companion) =>
      setCompanionState((current) => {
        const next = change(current);
        if (next !== current && !companionStore.endsWith(".anon")) {
          try {
            window.localStorage.setItem(companionStore, JSON.stringify(companionForStorage(next)));
          } catch {}
        }
        return next;
      }),
    [companionStore],
  );
  const companionOrigin = useRef(false);
  useEffect(() => {
    const mark = (e: Event) => {
      companionOrigin.current = e.target instanceof Element && e.target.closest("[data-companion]") !== null;
    };
    window.addEventListener("pointerdown", mark, true);
    window.addEventListener("keydown", mark, true);
    return () => {
      window.removeEventListener("pointerdown", mark, true);
      window.removeEventListener("keydown", mark, true);
    };
  }, []);
  const openBesideRef = useRef<(kind: CompanionKind, id: string | null, title?: string | null) => boolean>(() => false);
  const [patchPresentations, setPatchPresentations] = useState<Record<string, { scope: string | null; presentation: PatchPresentation }>>({});
  useEffect(() => {
    const open = (event: Event) => {
      const patch = (event as CustomEvent<PatchPresentation>).detail;
      if (!patch || !openBesideRef.current("patch", patch.uploadId, patch.title)) return;
      setPatchPresentations((current) => ({ ...current, [patch.uploadId]: { scope: activeScope, presentation: patch } }));
      event.preventDefault();
    };
    window.addEventListener(OPEN_PATCH, open);
    return () => window.removeEventListener(OPEN_PATCH, open);
  }, [activeScope]);
  useEffect(() => {
    const live = new Set(companion.panes.flatMap((pane) => pane.tabs.filter((tab) => tab.kind === "patch" && tab.id).map((tab) => tab.id!)));
    setPatchPresentations((current) => {
      const entries = Object.entries(current).filter(([id, patch]) => live.has(id) && patch.scope === activeScope);
      return entries.length === Object.keys(current).length ? current : Object.fromEntries(entries);
    });
  }, [activeScope, companion]);
  useEffect(() => {
    setPatchPresentations({});
    changeCompanion((current) => current.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === "patch").reduce((next, tab) => closeTab(next, tab.key), current));
  }, [activeScope, changeCompanion]);
  const [draggingTab, setDraggingTab] = useState<string | null>(null);
  const [reorderHint, setReorderHint] = useState<{ pane: number; position: number } | null>(null);
  const [groupHint, setGroupHint] = useState<string | null>(null);
  const [tabGroupMenu, setTabGroupMenu] = useState<TabGroupMenuAt | null>(null);
  useEffect(() => {
    if (!draggingTab) {
      setEdgeHover(null);
      setReorderHint(null);
    }
  }, [draggingTab]);
  const sourceDrag = useRef<PreparedCompanionSource | null>(null);
  const [sourceMenu, setSourceMenu] = useState<CompanionSourceMenuState | null>(null);
  const [tabList, setTabList] = useState<TabListAt | null>(null);
  const [webStarts, setWebStarts] = useState<Record<string, string>>({});
  const [dockMenu, setDockMenu] = useState<DockMenuAt | null>(null);
  const [newTabAt, setNewTabAt] = useState<NewTabAt | null>(null);
  const [dropHint, setDropHint] = useState<{ pane: number; zone: "here" | "left" | "right" | "down" } | null>(null);
  const closedTabs = useRef<CompanionTab[]>([]);
  const dockHostRef = useRef(false);
  const newTabReady = useRef(false);
  const tabShortcut = useRef<(action: ShortcutId, newTab: () => void) => void>(() => {});
  useEffect(() => {
    sourceDrag.current = null;
    setSourceMenu(null);
    setTabList(null);
    setWebStarts({});
  }, [activeScope]);
  useEffect(() => {
    const openCentered = () => setNewTabAt({ x: Math.max(16, window.innerWidth / 2 - 140), y: 72, pane: -1 });
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.defaultPrevented) return;
      const inside = e.target instanceof Element ? e.target : null;
      if (inside?.closest(".cm-editor, .xterm")) return;
      const action = window.innerWidth >= 1024 && newTabReady.current ? matchShortcut(e, isMac()) : null;
      if (action) {
        const typing = Boolean(inside?.closest("input, textarea, select, [contenteditable=true], .ProseMirror"));
        if (typing && !e.altKey && !e.shiftKey && action !== "newTab") return;
        e.preventDefault();
        tabShortcut.current(action, openCentered);
        return;
      }
      if (!e.altKey || e.code !== "KeyT" || !dockHostRef.current) return;
      if (inside?.closest("[data-companion]")) return;
      e.preventDefault();
      openCentered();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("world:new-tab", openCentered);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("world:new-tab", openCentered);
    };
  }, []);

  const wantsNewArt = !!me?.new_art;
  const [art, setArt] = useState<"classic" | "new">(() => (wantsNewArt && newArtOn() ? "new" : "classic"));
  const [artTries, setArtTries] = useState(0);
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void chooseNewArt(wantsNewArt).then((on) => {
      if (!live) return;
      setArt(on ? "new" : "classic");
      if (on) setArtTries(0);
      else if (wantsNewArt) retry = setTimeout(() => setArtTries((n) => n + 1), retryDelay(artTries));
    });
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [wantsNewArt, artTries]);
  const { teams: worldTeams, reload: reloadTeams } = useTeams(me ? me.id : null);
  const activeTeams = useRef(worldTeams);
  activeTeams.current = worldTeams;
  const focusedTeamRecord = worldLink?.kind === "team" && focusedTeam?.access === teamAccess.current && focusedTeam.team.id === worldLink.id
    ? focusedTeam.team
    : null;
  useEffect(() => {
    teamListTrusted.current = true;
    const rejected = rejectedTeam.current;
    const link = worldLinkRef.current;
    if (link?.kind !== "team") {
      rejectedTeam.current = null;
      return;
    }
    const viewer = meRef.current?.id;
    const team = worldTeams.find((item) => item.id === link.id && (item.owner_user_id === viewer || item.members.some((member) => member.member_kind === "user" && member.member_id === viewer)));
    if (rejected?.id === link.id) {
      rejectedTeam.current = null;
      if (!rejected.denied && team) setFocusedTeam({ team, access: teamAccess.current });
      else updateWorldLink("team", null);
      return;
    }
    const focused = focusedTeamRef.current;
    if (team && focused?.access === teamAccess.current && focused.team.id === link.id) setFocusedTeam({ team, access: focused.access });
  }, [updateWorldLink, worldTeams]);
  useEffect(() => {
    const reauthorize = (event: Event) => {
      if (event.type === "world-event" && !(event as CustomEvent<{ type?: string }>).detail?.type?.startsWith("team.")) return;
      const access = ++teamAccess.current;
      teamListTrusted.current = false;
      rejectedTeam.current = null;
      setFocusedTeam(null);
      const link = worldLinkRef.current;
      if (link?.kind !== "team") return;
      const intent = teamDetailLoader.begin(() => teamAccess.current === access && worldLinkRef.current?.kind === "team" && worldLinkRef.current.id === link.id);
      void navigationDetails.team(intent, link.id).then((team) => {
        if (team && intent.current() && worldLinkRef.current?.kind === "team" && worldLinkRef.current.id === team.id) setFocusedTeam({ team, access });
      }).catch((error) => {
        if (intent.current()) {
          rejectedTeam.current = { id: link.id, denied: error instanceof TeamRequestError && (error.status === 403 || error.status === 404) };
          reloadTeams();
        }
      });
    };
    window.addEventListener("world-event", reauthorize);
    window.addEventListener(TEAMS_CHANGED, reauthorize);
    window.addEventListener("world-reconnected", reauthorize);
    return () => {
      window.removeEventListener("world-event", reauthorize);
      window.removeEventListener(TEAMS_CHANGED, reauthorize);
      window.removeEventListener("world-reconnected", reauthorize);
    };
  }, [reloadTeams, teamDetailLoader, updateWorldLink]);
  const teamGroupsRef = useRef<string[][]>([]);
  useEffect(() => {
    teamGroupsRef.current = worldTeams.map((t) => t.members.filter((m) => m.member_kind === "agent").map((m) => m.member_id));
    engineRef.current?.setTeams(teamGroupsRef.current);
  }, [worldTeams]);
  const meRef = useRef<Me | null>(null);
  meRef.current = me;
  const scopeIdentityRef = useRef<WorldScopeIdentity>({ scope: activeScope, generation: 0 });
  scopeIdentityRef.current = nextWorldScopeIdentity(scopeIdentityRef.current, activeScope);
  const scopeIdentity = scopeIdentityRef.current;
  const [toasts, setToasts] = useState<Toast[]>([]);
  const openTargetsRef = useRef<Set<string>>(new Set());
  const pushToast = useCallback((toast: Toast) => {
    if (toast.target && openTargetsRef.current.has(toast.target)) return;
    setToasts((prev) => [...prev.filter((t) => !(t.target && t.target === toast.target && t.kind === toast.kind) && t.text !== toast.text).slice(-2), { ...toast, at: Date.now() }]);
  }, []);
  const dismissToasts = useCallback((gone: (toast: Toast) => boolean) => {
    setToasts((prev) => (prev.some(gone) ? prev.filter((t) => !gone(t)) : prev));
  }, []);
  const dismissToast = useCallback((id: number) => dismissToasts((t) => t.id === id), [dismissToasts]);
  const [voiceReplies, setVoiceReplies] = useState(true);
  const voiceRepliesRef = useRef(true);
  voiceRepliesRef.current = voiceReplies;
  const speechStatus = useSpeechStatus();
  useEffect(() => {
    try {
      setVoiceReplies(window.localStorage.getItem("world.voiceReplies") !== "off");
    } catch {}
  }, []);
  const toggleVoiceReplies = () => {
    setVoiceReplies((v) => {
      try {
        window.localStorage.setItem("world.voiceReplies", v ? "off" : "on");
      } catch {}
      return !v;
    });
  };
  useEffect(() => {
    if (initialMe) return;
    fetch("/api/world/me", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Me>) : null))
      .then(setMe)
      .catch(() => {});
  }, [initialMe]);
  const reloadMe = useCallback(async () => {
    const res = await fetch("/api/world/me", { cache: "no-store" });
    if (res.ok) setMe((await res.json()) as Me);
  }, []);
  const makeMain = useCallback(async (agentId: string) => {
    const res = await fetch("/api/world/me", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ main_agent_id: agentId }),
    });
    if (!res.ok) throw new Error(`${res.status}`);
    setMe((await res.json()) as Me);
  }, []);
  const rename = useCallback(async (name: string) => {
    if (!name) return false;
    const res = await fetch("/api/world/me", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) return false;
    setMe((await res.json()) as Me);
    return true;
  }, []);
  const setNewArt = useCallback(async (on: boolean) => {
    const res = await fetch("/api/world/me", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ new_art: on }),
    });
    if (!res.ok) return false;
    setMe((await res.json()) as Me);
    return true;
  }, []);
  const setBeforeBigWork = useCallback(async (value: BeforeBigWork) => {
    try {
      const res = await fetch("/api/world/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ before_big_work: value }),
      });
      if (!res.ok) return false;
      const updated = (await res.json()) as Me;
      setMe((current) => (current?.id === updated.id ? { ...current, before_big_work: updated.before_big_work } : current));
      return true;
    } catch {
      return false;
    }
  }, []);
  const setStatus = useCallback(async (emoji: string, text: string) => {
    const res = await fetch("/api/world/me", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: { emoji, text } }),
    });
    if (!res.ok) return false;
    setMe((await res.json()) as Me);
    return true;
  }, []);
  const [chatUnread, setChatUnread] = useState(0);
  const [channelList, setChannelList] = useState<ChannelSummary[]>([]);
  const sideChannels = useMemo(() => reachableSideChannels(channelList), [channelList]);
  const loadChatUnread = useCallback(() =>
    worldApi
      .channels()
      .then((list) => {
        setChatUnread(list.filter((c) => c.kind !== "room" && (c.member || c.kind === "dm")).reduce((n, c) => n + c.unread, 0));
        setChannelList(list);
      })
      .catch(() => {}), []);
  useEffect(() => {
    void loadChatUnread();
  }, [loadChatUnread]);
  const unreadTimer = useRef<number | null>(null);
  const scheduleChatUnread = useCallback(() => {
    if (unreadTimer.current !== null) return;
    unreadTimer.current = window.setTimeout(() => {
      unreadTimer.current = null;
      loadChatUnread();
    }, 800);
  }, [loadChatUnread]);
  const chatLastKey = me?.id ? `world.chatLast.${me.id}` : null;
  useEffect(() => {
    if (!chatLastKey) return;
    try {
      const saved = JSON.parse(window.localStorage.getItem(chatLastKey) ?? "null") as { agentId?: unknown; channelId?: unknown } | null;
      setChatLast({
        agentId: typeof saved?.agentId === "string" ? saved.agentId : null,
        channelId: typeof saved?.channelId === "string" ? saved.channelId : null,
      });
    } catch {}
  }, [chatLastKey]);
  const rememberChat = useCallback(
    (selection: { agentId: string | null; channelId: string | null }) => {
      setChatLast(selection);
      if (!chatLastKey) return;
      try {
        window.localStorage.setItem(chatLastKey, JSON.stringify(selection));
      } catch {}
    },
    [chatLastKey],
  );
  const talkingTo = dialog?.kind === "resident" ? dialog.id : chatOpen ? chatLast.agentId : null;
  const talkingToRef = useRef(talkingTo);
  talkingToRef.current = talkingTo;
  const recentAgents = useRef<string[]>([]);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("world.recentAgents") ?? "[]");
      if (Array.isArray(saved)) recentAgents.current = saved.filter((id): id is string => typeof id === "string").slice(0, 6);
    } catch {}
  }, []);
  useEffect(() => {
    if (!talkingTo) return;
    recentAgents.current = [talkingTo, ...recentAgents.current.filter((id) => id !== talkingTo)].slice(0, 6);
    try {
      localStorage.setItem("world.recentAgents", JSON.stringify(recentAgents.current));
    } catch {}
  }, [talkingTo]);
  const notesSeen = useRef<number | null>(null);
  const notesAsked = useRef(0);
  useEffect(() => unlockSounds(), []);
  const loadNotes = useCallback(() => {
    const asked = ++notesAsked.current;
    worldApi
      .notifications()
      .then((n) => {
        if (asked !== notesAsked.current) return;
        const prev = notesSeen.current;
        notesSeen.current = Math.max(prev ?? 0, ...n.events.map((e) => e.seq));
        if (prev !== null) {
          const unread = n.unread_seqs ? new Set(n.unread_seqs) : null;
          const kinds = new Set(
            n.events
              .filter((e) => e.seq > prev && (!unread || unread.has(e.seq)) && Date.now() - Date.parse(e.created_at) < 300_000)
              .map((e) => notificationSound(e, talkingToRef.current)),
          );
          const kind = (["failed", "done", "notify"] as const).find((k) => kinds.has(k));
          if (kind) playSound(kind);
        }
        setNotes(n);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadNotes();
    window.addEventListener("world:notes-stale", loadNotes);
    return () => window.removeEventListener("world:notes-stale", loadNotes);
  }, [loadNotes]);
  const titleUnread = notes.unread + chatUnread;
  const titleAgent = dialog?.kind === "resident" ? allAgents.find((a) => a.id === dialog.id)?.name ?? null : null;
  useEffect(() => {
    const base = titleAgent ? `${titleAgent} - Loka` : "Loka";
    const wanted = titleUnread > 0 ? `(${titleUnread > 99 ? "99+" : titleUnread}) ${base}` : base;
    document.title = wanted;
    const keep = new MutationObserver(() => {
      if (document.title !== wanted) document.title = wanted;
    });
    keep.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => keep.disconnect();
  }, [titleUnread, titleAgent]);
  const closeCoveringPanels = useCallback((navigation?: NavigationRequest) => {
    commitForeground(() => {
      setCreatingAgent(false);
      setYouOpen(false);
      setFolderShop(false);
      setChangelogOpen(false);
      setBrowserOpen(false);
      setQuick(false);
      setNotesOpen(false);
      setPaletteOpen(false);
      setShortcutsOpen(false);
    }, navigation);
  }, [commitForeground]);
  const showAuxiliary = useCallback((show: (request: number) => void, navigation?: NavigationRequest) => {
    return commitForeground((request) => {
      setProOpen(false);
      setNotesOpen(false);
      setPaletteOpen(false);
      setShortcutsOpen(false);
      show(request);
    }, navigation);
  }, [commitForeground]);
  useEffect(() => {
    const openLists = () => void navigateRef.current({ kind: "surface", show: () => setListsOpen(true), keepSideChat: true });
    window.addEventListener("world:open-lists", openLists);
    const onOpenBrowser = (e: Event) => {
      const detail = (e as CustomEvent<{ url?: string; show?: BrowserShow; offer?: boolean; keepConversations?: boolean }>).detail;
      const url = detail?.url ?? null;
      const shown = detail?.show ?? null;
      const open = () =>
        void navigateRef.current({
          kind: "surface",
          keepSideChat: true,
          keepConversations: detail?.keepConversations,
          show: () => {
            setBrowserUrl(url);
            if (shown) setBrowserShow(shown);
            setBrowserOpen(true);
          },
        });
      if (url && !shown && !browserFrontRef.current && openBesideRef.current("browser", null)) {
        setBrowserUrl(url);
        return;
      }
      if (detail?.offer && !browserFrontRef.current) {
        if (shown) setBrowserShow(shown);
        const count = shown?.panes.length ?? 0;
        pushToast({ id: Date.now(), kind: "browser.show", text: count > 1 ? `${count} agents browsing` : "Agent browsing live", onClick: open });
        return;
      }
      open();
    };
    window.addEventListener(OPEN_BROWSER, onOpenBrowser);
    const onOpenReport = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string | null; item?: string | null; primary?: boolean }>).detail;
      if (detail?.id && !detail.item && !detail.primary && openBesideRef.current("report", detail.id)) return;
      void navigateRef.current({ kind: "report", id: detail?.id ?? null, item: detail?.item ?? null });
    };
    window.addEventListener("world:open-report", onOpenReport);
    const onOpenWorkspace = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string | null; item?: string | null; keepConversations?: boolean } | undefined>).detail;
      const id = detail?.id ?? null;
      if (id) {
        void navigateRef.current({ kind: "report", id, item: detail?.item ?? null, workspace: true });
        return;
      }
      void navigateRef.current({ kind: "report", id: null, loaded: true, collection: "workspaces", keepConversations: detail?.keepConversations });
    };
    window.addEventListener(OPEN_WORKSPACE, onOpenWorkspace);
    const onOpenChangelog = () => void navigateRef.current({ kind: "surface", show: () => setChangelogOpen(true) });
    window.addEventListener(OPEN_CHANGELOG, onOpenChangelog);
    primeChangelog();
    const headline = takeChangelogToast()?.title;
    if (headline) pushToast({ id: Date.now(), text: "What's new", detail: headline, kind: "changelog", target: "changelog", onClick: onOpenChangelog });
    return () => {
      window.removeEventListener("world:open-lists", openLists);
      window.removeEventListener(OPEN_BROWSER, onOpenBrowser);
      window.removeEventListener("world:open-report", onOpenReport);
      window.removeEventListener(OPEN_WORKSPACE, onOpenWorkspace);
      window.removeEventListener(OPEN_CHANGELOG, onOpenChangelog);
    };
  }, []);
  const agentsRef = useRef<WorldAgent[]>([]);
  agentsRef.current = agents;
  const allAgentsRef = useRef(allAgents);
  allAgentsRef.current = allAgents;

  const [items, setItems] = useState<WorldItem[]>([]);
  const [mapKey, setMapKey] = useState("");
  const itemsRef = useRef<WorldItem[]>([]);
  itemsRef.current = items;
  const loadItems = useCallback(async (expectedScope?: string | null, current?: () => boolean, prefetched?: Promise<WorldItem[] | null>) => {
    let list = prefetched ? await prefetched : await worldApi.items().catch(() => [] as WorldItem[]);
    if ((expectedScope !== undefined && worldStartupScope(meRef.current) !== expectedScope) || (current && !current())) return;
    if (list === null) list = await worldApi.items().catch(() => [] as WorldItem[]);
    if ((expectedScope !== undefined && worldStartupScope(meRef.current) !== expectedScope) || (current && !current())) return;
    setItems((cur) => keepSameById(cur, list));
    setMapKey(
      list
        .filter((i) => i.kind === "building" || i.kind === "decoration" || i.kind === "critter" || i.kind === "portal" || i.kind === "npc")
        .map((i) => `${i.id}:${i.name}:${JSON.stringify(i.data)}`)
        .join("|"),
    );
  }, []);
  const refreshItems = useCallback(() => {
    const identity = scopeIdentityRef.current;
    return loadItems(identity.scope, () => scopeIdentityRef.current === identity);
  }, [loadItems]);
  const itemsTimer = useRef<number | null>(null);
  const scheduleItems = useCallback(() => {
    if (itemsTimer.current !== null) return;
    const identity = scopeIdentityRef.current;
    itemsTimer.current = window.setTimeout(() => {
      itemsTimer.current = null;
      void loadItems(identity.scope, () => scopeIdentityRef.current === identity);
    }, ITEMS_REFRESH_MS);
  }, [loadItems]);
  const initialWorldRef = useRef(initialWorld);
  const loadInFlight = useRef<WorldLoadEntry | null>(null);
  const load = useCallback(() => {
    const identity = scopeIdentityRef.current;
    const scope = identity.scope;
    const current = loadInFlight.current;
    if (current?.identity === identity) return current.request;
    const bootstrap = initialWorldRef.current;
    initialWorldRef.current = undefined;
    const entry: WorldLoadEntry = {
      identity,
      request: Promise.resolve(null),
      patches: { status: new Map(), jobs: new Map() },
      invalidated: false,
    };
    const isCurrent = () => loadInFlight.current === entry && scopeIdentityRef.current === identity;
    const isFresh = () => isCurrent() && !entry.invalidated;
    loadInFlight.current = entry;
    const request = (async () => {
      const snapshot = bootstrap ? await bootstrap : null;
      if (!isCurrent()) return null;
      const prefetched = snapshot?.scope === scope ? snapshot : null;
      const agentsRequest = (prefetched ? prefetched.agents : worldApi.agents())
        .then((list) => (list === null ? worldApi.agents() : list))
        .then((list) => {
          if (isFresh()) {
            setAgents((currentAgents) =>
              keepSameById(currentAgents, mergeLiveAgentSnapshot(list, entry.patches)),
            );
            setRosterIdentity(identity);
          }
          return list;
        })
        .catch((error) => {
          console.warn("world load failed", error);
          return null;
        });
      const [list] = await Promise.all([agentsRequest, loadItems(scope, isFresh, prefetched?.items)]);
      if (isFresh()) setLoaded(true);
      return list;
    })();
    entry.request = request;
    void request.finally(() => {
      if (loadInFlight.current === entry) loadInFlight.current = null;
    });
    return request;
  }, [loadItems]);
  const snapshotQueued = useRef(false);
  const snapshotRefresh = useRef<Promise<WorldAgent[] | null> | null>(null);
  const refreshSnapshot = useCallback(() => {
    snapshotQueued.current = true;
    if (snapshotRefresh.current) return snapshotRefresh.current;
    const request = (async () => {
      let result: WorldAgent[] | null = null;
      while (snapshotQueued.current) {
        const pending = loadInFlight.current?.request;
        if (pending) await pending;
        snapshotQueued.current = false;
        result = await load();
      }
      return result;
    })();
    snapshotRefresh.current = request;
    void request.finally(() => {
      if (snapshotRefresh.current === request) snapshotRefresh.current = null;
    });
    return request;
  }, [load]);
  const storeAgent = useCallback((agent: WorldAgent) => {
    setAgents((current) => {
      const found = current.some((item) => item.id === agent.id);
      return found ? current.map((item) => (item.id === agent.id ? agent : item)) : [...current, agent];
    });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (scopeIdentity.scope && rosterIdentity !== scopeIdentity) void load();
  }, [load, rosterIdentity, scopeIdentity]);

  const mainId = me?.main_agent_id ?? null;
  const [workspaceStore, setWorkspaceStore] = useState<WorkspaceStore>(EMPTY_STORE);
  const workspaceStoreRef = useRef(workspaceStore);
  workspaceStoreRef.current = workspaceStore;
  const workspaceKey = workspaceLayoutKey(me?.id ?? null);
  useEffect(() => {
    try {
      setWorkspaceStore(readStore(window.localStorage.getItem(workspaceKey)));
    } catch {
      setWorkspaceStore(EMPTY_STORE);
    }
  }, [workspaceKey]);
  const rememberWorkspace = useCallback(
    (canvas: string | null | undefined, change: Partial<WorkspaceLayout>) =>
      setWorkspaceStore((current) => {
        const next = remember(current, canvas, change, Date.now());
        if (next !== current) {
          try {
            window.localStorage.setItem(workspaceKey, JSON.stringify(next));
          } catch {}
        }
        return next;
      }),
    [workspaceKey],
  );
  const rememberWorkspaceRef = useRef(rememberWorkspace);
  rememberWorkspaceRef.current = rememberWorkspace;
  const reportsId = reports?.id ?? null;
  const workspaceLayout = layoutFor(workspaceStore, reportsId);
  const changeWorkspace = useCallback((change: Partial<WorkspaceLayout>) => rememberWorkspace(reportsId, change), [rememberWorkspace, reportsId]);
  const [workspaceDetail, setWorkspaceDetail] = useState<ReportDetail | null>(null);
  const railDetail = workspaceDetail && workspaceDetail.report.id === reportsId ? workspaceDetail : null;
  const inWorkspace = Boolean(reports?.workspace && reports.id) && !railDetail?.report.practice;
  const railOpen = inWorkspace && workspaceLayout.chat;
  useEffect(() => {
    if (inWorkspace && workspaceLayout.chat && !side.open && mainId) setSide({ id: mainId, open: true, auto: true });
  }, [inWorkspace, workspaceLayout.chat, side.open, mainId, setSide]);
  const showSideChat = (id: string | null, open: boolean) => {
    setSide({ id, open });
    if (inWorkspace) changeWorkspace({ chat: open });
  };
  const assistant = agents.find((a) => a.id === mainId) ?? null;
  const assistantLook = useMemo(() => (assistant ? residentFor(assistant).look : null), [assistant]);
  const assistantPortrait = usePortrait(assistantLook, 4);
  const playerPortrait = usePortrait(PLAYER_LOOK, 4);
  const recent = useRecentAgentTabs(me?.id, agents, Boolean(me && rosterIdentity === scopeIdentity));

  useBrowserShow(me?.id ?? null);
  const [sheet, setSheet] = useForegroundState<PlaceSheet | null>(null);
  const [loka, setLoka] = useForegroundState<LokaSheet | null>(null);
  const openTargets = useMemo(() => {
    const open = new Set<string>();
    if (dialog?.kind === "resident") open.add(`agent:${dialog.id}`);
    if (chatOpen && chatAgent) open.add(`agent:${chatAgent}`);
    if (chatOpen && chatChannel) open.add(`channel:${chatChannel}`);
    if ((reports || listsOpen) && side.open && side.id) open.add(`agent:${side.id}`);
    if (reports) open.add("reports");
    if (listsOpen) open.add("lists");
    if (loka?.kind === "academy") open.add("academy");
    if (changelogOpen) open.add("changelog");
    if (typeof history === "string") open.add(`history:${history}`);
    if (wide && !workbench) {
      for (const pane of companion.panes) {
        for (const tab of pane.tabs) {
          if (!tabShown(companion, tab.key)) continue;
          if (tab.key === "view:lists") open.add("lists");
          else if (tab.key === "view:pages" || tab.key === "view:workspaces") open.add("reports");
          else if (tab.key === "view:academy") open.add("academy");
          else if (tab.kind === "agent" && tab.id) open.add(`agent:${tab.id}`);
          else if (tab.kind === "channel" && tab.id) open.add(`channel:${tab.id}`);
        }
      }
    }
    return open;
  }, [dialog, chatOpen, chatAgent, chatChannel, reports, listsOpen, side.open, side.id, loka, changelogOpen, history, wide, workbench, companion]);
  openTargetsRef.current = openTargets;
  useEffect(() => {
    if (openTargets.size) dismissToasts((t) => !!t.target && openTargets.has(t.target));
  }, [openTargets, dismissToasts]);
  useEffect(() => {
    if (notesOpen) dismissToasts((t) => !!t.bell);
  }, [notesOpen, dismissToasts]);
  useEffect(() => {
    if (!notes.items) return;
    const open = new Set(notes.items.filter((item) => !item.cleared_at).map((item) => item.seq));
    const settled = Date.now() - 4000;
    dismissToasts((t) => t.kind === "attention.requested" && (t.at ?? 0) < settled && !open.has(t.id));
  }, [notes, dismissToasts]);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapShown, setMapShown] = useState<boolean | null>(null);
  useEffect(() => {
    if (mapShown === null) setMapShown(readMinimapShown());
    else saveMinimapShown(mapShown);
  }, [mapShown]);
  const [musicOpen, setMusicOpen] = useState(false);
  const lokaRef = useRef<LokaSheet | null>(null);
  lokaRef.current = loka;
  const [regionId, setRegionId] = useState<string>(HEARTH);
  const regionRef = useRef<string>(HEARTH);
  regionRef.current = regionId;
  const [regions, setRegions] = useState<Region[]>([]);
  const [regionDetail, setRegionDetail] = useState<RegionDetail | null>(null);
  const regionDetailRef = useRef<RegionDetail | null>(null);
  regionDetailRef.current = regionDetail;
  const [visited, setVisited] = useState<string[]>([]);
  const cameFrom = useRef<string>(HEARTH);
  const [travelSettled, setTravelSettled] = useState(0);
  const handoff = useRef<{ region: string; pos: { x: number; y: number } } | null>(null);
  const startedRef = useRef(false);
  startedRef.current = started;
  const ambientRef = useRef<World["ambientTime"]>(null);
  const [cosmetics] = useCosmetics(me?.id ?? null);
  const playerLookKey = cosmetics.gear.join(",");
  const decorKey = cosmetics.decor.join(",");
  const [offer, setOffer] = useState<{ id: string; challengeId: string; title: string; minutes: number } | null>(null);
  const offerRef = useRef(offer);
  offerRef.current = offer;
  const [waitingOn, setWaitingOn] = useState<string | null>(null);
  const loadRegions = useCallback(() => {
    void lokaApi.regions().then(setRegions).catch(() => {});
  }, []);
  useEffect(() => loadRegions(), [loadRegions]);
  useEffect(() => setVisited(readVisited(me?.id ?? null)), [me?.id]);
  const loadRegion = useCallback((id: string) => {
    if (id === HEARTH) return;
    const intent = regionDetailLoader.begin(() => regionRef.current === id);
    void navigationDetails
      .region(intent, id)
      .then((d) => {
        if (d && intent.current()) setRegionDetail(d);
      })
      .catch(() => {});
  }, [regionDetailLoader]);
  const regionKey = regionDetail
    ? `${regionDetail.region.id}:${regionDetail.region.updated_at}:${regionDetail.items.map((i) => `${i.id}:${i.updated_at}`).join(",")}`
    : "";
  const timeFor = (t: TimeOfDay): TimeOfDay => {
    const a = ambientRef.current;
    if (t !== "clock" || !a) return t;
    return a === "day" ? "day" : a === "night" ? "night" : "dusk";
  };
  const timeForRef = useRef(timeFor);
  timeForRef.current = timeFor;
  const travel = useCallback(async (to: string, label?: string, destination?: ExactMapDestination) => {
    const linked = destination !== undefined;
    if (!linked) clearWorldLink();
    if (traveling.current) {
      if (linked) linkedTravelPending.current = worldLinkRequest.current;
      return;
    }
    if (to === regionRef.current) return;
    const linkRequest = linked ? worldLinkRequest.current : null;
    if (linkedTravelPending.current === linkRequest) linkedTravelPending.current = null;
    const run = ++travelRun.current;
    const intent = travelDetailLoader.begin(() => run === travelRun.current && (linkRequest === null || linkRequest === worldLinkRequest.current));
    traveling.current = true;
    const settle = (invalidate = false) => {
      if (run !== travelRun.current) return;
      if (invalidate) travelRun.current += 1;
      traveling.current = false;
      if (linkedTravelPending.current !== worldLinkRequest.current) return;
      linkedTravelPending.current = null;
      setTravelSettled((value) => value + 1);
    };
    const release = window.setTimeout(() => {
      settle(true);
    }, 4000);
    try {
      const detail = to === HEARTH || districtOf(to) ? null : destination ? destination.region : await navigationDetails.region(intent, to);
      if (detail === undefined) {
        window.clearTimeout(release);
        settle();
        return;
      }
      if (run !== travelRun.current || (linkRequest !== null && linkRequest !== worldLinkRequest.current)) {
        window.clearTimeout(release);
        settle();
        return;
      }
      const go = () => {
        if (run !== travelRun.current || (linkRequest !== null && linkRequest !== worldLinkRequest.current)) {
          settle();
          return;
        }
        cameFrom.current = regionRef.current;
        setRegionDetail(detail);
        setRegionId(to);
        setVisited((v) => {
          if (to === HEARTH || v.includes(to)) return v;
          const next = [...v, to];
          saveVisited(meRef.current?.id ?? null, next);
          return next;
        });
      };
      const engine = engineRef.current;
      if (engine?.currentPlace()) engine.leaveRoom(true);
      if (engine) engine.travelOut(go);
      else go();
    } catch (err) {
      window.clearTimeout(release);
      if (run !== travelRun.current) return;
      settle();
      if (linkRequest !== null && linkRequest !== worldLinkRequest.current) return;
      const text = err instanceof LokaFailure && err.status === 404 ? `${label ?? "Region"} unavailable` : `Couldn't reach ${label ?? "region"}`;
      if (linked) clearWorldLink();
      pushToast({ id: Date.now(), text, kind: "travel" });
    }
  }, [clearWorldLink, travelDetailLoader]);
  const travelRef = useRef(travel);
  travelRef.current = travel;
  useEffect(() => {
    const onDownloaded = (e: Event) => {
      const name = (e as CustomEvent<{ name?: string }>).detail?.name;
      const text = name ? `Saved ${name} to Downloads` : "Saved to Downloads";
      pushToast({ id: Date.now(), text, kind: "download" });
    };
    window.addEventListener("world:downloaded", onDownloaded);
    return () => window.removeEventListener("world:downloaded", onDownloaded);
  }, []);
  const [scene, setScene] = useState<{ placeId: string; title: string; room?: string; at?: { x: number; y: number } } | null>(null);
  const [campusCards, setCampusCards] = useState<Pick<CampusData, "cards" | "adventures">>({ cards: [], adventures: [] });
  const campusRef = useRef<CampusData>({ cards: [], adventures: [], mentors: [] });
  const exitRef = useRef<(to: string) => void>(() => {});
  const [kits, setKits] = useState<Record<string, { skills: { id: string; name: string }[]; servers: { id: string; name: string; enabled: boolean }[]; notes: boolean }>>({});
  const [runners, setRunners] = useState<RunnerView[]>([]);
  const [sightingAt, setSightingAt] = useState(0);
  const [budgetAlarmAt, setBudgetAlarmAt] = useState(0);
  const [engineGen, setEngineGen] = useState(0);
  const openActionRef = useRef<(action: OpenAction) => void>(() => {});
  const engineReady = engineGen > 0;
  const [shellBoot, setShellBoot] = useState<ShellBoot>("out");
  useEffect(() => {
    if (!engineReady) return;
    setShellBoot((phase) => (phase === "out" ? "in" : phase));
    const id = window.setTimeout(() => setShellBoot("done"), 1100);
    return () => window.clearTimeout(id);
  }, [engineReady]);
  const roomActions = useRef<Record<string, PlaceAction>>({});
  const sceneRoomRef = useRef<PlaceRoom | null>(null);
  const interactRef = useRef<(t: Target) => void>(() => {});
  const open = useCallback((t: Target) => interactRef.current(t), []);
  const onLeave = useCallback(() => {
    setScene(null);
    roomActions.current = {};
    sceneRoomRef.current = null;
    canvasRef.current?.focus();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !loaded) return;
    const district = districtOf(regionId);
    const inRegion = regionId !== HEARTH && !district;
    const detail = regionDetailRef.current;
    if (inRegion && detail?.region.id !== regionId) return;
    const list = agentsRef.current;
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    const isReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTouch(isTouch);
    const guide = list.find((a) => a.id === mainId);
    const residents = list.filter((a) => a.id !== mainId).map((a) => residentFor(a));
    showNewArt(art === "new");
    const regionWorld = art === "new" ? buildRegionWorld : buildClassicRegionWorld;
    const homeWorld = art === "new" ? buildWorld : buildClassicWorld;
    const world: World = district
      ? regionWorld(districtRegion(district), [], cameFrom.current, { district, decor: decorKey ? decorKey.split(",") : [] })
      : inRegion && detail
        ? regionWorld(detail.region, detail.items.map((i) => mapItemOf(i, list)).filter((m): m is MapItem => m !== null), cameFrom.current)
        : homeWorld(guide ? residentFor(guide, true) : null, residents, itemsRef.current.map((i) => mapItemOf(i, list)).filter((m): m is MapItem => m !== null));
    const previous = engineRef.current;
    const prior = handoff.current;
    const sameRegion = prior?.region === world.region;
    const pos = sameRegion && startedRef.current ? prior.pos : null;
    previous?.destroy();
    ambientRef.current = world.ambientTime;
    const engine = new LokaEngine(canvas, world, {
      fadeIn: Boolean(prior) && !sameRegion,
      playerLook: playerLookWith(playerLookKey ? playerLookKey.split(",") : []),
      fontFamily: getComputedStyle(canvas).fontFamily || "monospace",
      reducedMotion: isReduced,
      touch: isTouch,
      onFocus: setFocus,
      onInteract: open,
      onStart: () => setStarted(true),
      onLeave,
      onExit: (to) => exitRef.current(to),
    });
    const roomPos = previous?.roomPosition() ?? null;
    if (pos) {
      engine.placePlayer(pos);
      engine.begin();
    } else if (prior && startedRef.current) {
      const arrival = arrivalFor(world, cameFrom.current);
      if (arrival) engine.placePlayer(arrival, arrival.dir);
      else engine.placePlayer(world.gate);
      engine.begin();
    }
    traveling.current = false;
    const inside = previous?.currentPlace() ?? null;
    if (inside && sceneRoomRef.current && engine.placeOf(inside)) engine.enterRoom(buildRoom(sceneRoomRef.current.spec), inside, { instant: true, at: roomPos ?? undefined });
    else if (inside) onLeave();
    for (const a of list) {
      engine.setAgentState(a.id, a.status, a.status_detail);
      engine.setAgentJobs(a.id, jobKinds(a), true);
    }
    engine.setBudgetPaused(list.some(budgetPaused));
    engine.setTeams(teamGroupsRef.current);
    engine.setTime(timeForRef.current(time));
    engineRef.current = engine;
    setEngineGen((n) => n + 1);
    return () => {
      handoff.current = { region: world.region, pos: engine.playerPosition() };
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [loaded, art, roster, mapKey, open, onLeave, mainId, regionId, regionKey, decorKey]);

  useEffect(() => {
    if (!linkedMap || linkedMap.request !== worldLinkRequest.current) return;
    const engine = engineRef.current;
    revealExactMap(linkedMap.destination, regionId, engine, (destination) => {
      void travel(destination.regionId, destination.label, destination);
    }, (place) => {
      if (!engine) return;
      setLinkedMap(null);
      if (place?.kind === "npc") {
        const navigation = { request: linkedMap.request, current: () => navigationRequest.current(linkedMap.request) };
        commitForeground(() => setLoka({ kind: "npc", id: place.id, name: place.name, data: place.data }), navigation);
      }
      else if (place && parseOpens(place.data.opens)) engine.walkTo({ kind: "place", id: `item:${place.id}` });
      else if (place && !engine.walkToPlacement(place.id)) pushToast({ id: Date.now(), text: "No space on the map" });
      canvasRef.current?.focus();
    });
  }, [commitForeground, linkedMap, navigationRequest, regionId, engineGen, travel, travelSettled]);

  useEffect(() => {
    engineRef.current?.setPlayerLook(playerLookWith(playerLookKey ? playerLookKey.split(",") : []));
  }, [playerLookKey, engineGen]);

  useEffect(() => {
    if (!reports) return;
    if (reports.collection === "workspaces" || reports.workspace) setWorkspacesReport(reports);
    else setPagesReport(reports);
  }, [reports]);
  useEffect(() => {
    if (board) setLastBoardView(board);
  }, [board]);
  useEffect(() => {
    if (loka?.kind === "academy") setLastAcademy(loka);
  }, [loka]);
  const hasNonTabModal = creatingAgent || changelogOpen || (loka !== null && loka.kind !== "academy") || Boolean(sheet) || dialog?.kind === "plot" || (history !== false && (!historyFocus?.taskId || Boolean(historyFocus?.sessionId)));
  const questRoomInMain = history !== false && Boolean(historyFocus?.taskId) && !historyFocus?.sessionId;
  const windowOpen = Boolean(dialog) || Boolean(sheet) || Boolean(loka) || Boolean(board) || creatingAgent || history !== false || quick !== false || chatOpen || listsOpen || Boolean(reports) || changelogOpen || browserOpen || terminalWindowed || youOpen || folderShop || (wide && !workbench && centerHosted);
  const overlay = windowOpen || paletteOpen || Boolean(workbench);
  const hudHide = overlay ? "invisible opacity-0" : "visible opacity-100";
  const menu = windowOpen && (Boolean(reports) || creatingAgent || (centerHosted && !hasNonTabModal) || dialog?.kind !== "plot");
  const otherMenu = Boolean(board) || creatingAgent || Boolean(voiceAgentId) || history !== false || quick !== false || chatOpen || notesOpen || listsOpen || youOpen || dialog?.kind === "plot" || paletteOpen;
  const canRead = atLeast(me, "read");
  const canWrite = atLeast(me, "write");
  const isAdmin = atLeast(me, "admin");
  useEffect(() => {
    engineRef.current?.setPaused(overlay);
  }, [overlay]);
  const townHidden = menu || Boolean(workbench) || !documentVisible;
  useEffect(() => {
    engineRef.current?.setHidden(townHidden);
  }, [townHidden, engineGen]);

  useEffect(() => {
    engineRef.current?.setTime(timeForRef.current(time));
    if (time !== "clock") return;
    const id = window.setInterval(() => engineRef.current?.setTime(timeForRef.current("clock")), 60_000);
    return () => window.clearInterval(id);
  }, [time]);

  const refreshTimer = useRef<number | null>(null);
  const agentRefreshQueued = useRef(false);
  const agentRefreshRunning = useRef<Promise<void> | null>(null);
  const agentRefreshInFlight = useRef<WorldAgentRead | null>(null);
  const refreshAgents = useCallback(() => {
    if (refreshTimer.current !== null) return;
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      agentRefreshQueued.current = true;
      if (agentRefreshRunning.current) return;
      const running = (async () => {
        while (agentRefreshQueued.current) {
          agentRefreshQueued.current = false;
          const identity = scopeIdentityRef.current;
          const read: WorldAgentRead = { identity, patches: { status: new Map(), jobs: new Map() }, invalidated: false };
          agentRefreshInFlight.current = read;
          await worldApi
            .agents()
            .then((list) => {
              if (agentRefreshInFlight.current !== read || scopeIdentityRef.current !== identity || read.invalidated) return;
              setAgents((current) => keepSameById(current, mergeLiveAgentSnapshot(list, read.patches)));
            })
            .catch(() => {});
          if (agentRefreshInFlight.current === read) agentRefreshInFlight.current = null;
        }
      })();
      agentRefreshRunning.current = running;
      void running.finally(() => {
        if (agentRefreshRunning.current === running) agentRefreshRunning.current = null;
      });
    }, 400);
  }, []);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    for (const a of agents) engine.setAgentJobs(a.id, jobKinds(a));
    engine.setBudgetPaused(agents.some(budgetPaused));
  }, [agents]);

  const lastSeqRef = useRef(0);
  useEffect(() => {
    let source: EventSource | null = null;
    let notesTimer: number | null = null;
    let retryTimer: number | null = null;
    let retryDelay = 3_000;
    const connect = () => {
      const next = new EventSource(streamUrl(lastSeqRef.current));
      next.onopen = () => {
        retryDelay = 3_000;
        setControlPlane("online");
        void refreshSnapshot();
        loadNotes();
        loadChatUnread();
        clearRefusals();
        window.dispatchEvent(new Event("world-reconnected"));
      };
      next.onerror = () => {
        setControlPlane(next.readyState === EventSource.CONNECTING ? "connecting" : "offline");
        if (next.readyState !== EventSource.CLOSED || retryTimer !== null) return;
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          retryDelay = Math.min(retryDelay * 2, 30_000);
          revive();
        }, retryDelay);
      };
      next.addEventListener("world", onWorld as EventListener);
      next.addEventListener("resync", onResync as EventListener);
      source = next;
    };
    const revive = () => {
      if (document.visibilityState !== "visible" || !browserOnline() || source?.readyState !== EventSource.CLOSED) return;
      setControlPlane("connecting");
      connect();
    };
    const onResync = (msg: MessageEvent<string>) => {
      const head = resyncHead(msg.data);
      if (head !== null) lastSeqRef.current = head;
      void refreshItems();
      window.dispatchEvent(new Event("world:todos-stale"));
      window.dispatchEvent(new CustomEvent(REPORTS_STALE, { detail: {} }));
      window.dispatchEvent(new Event("world-reconnected"));
    };
    const onWorld = (msg: MessageEvent<string>) => {
      let ev: WorldEvent;
      try {
        ev = JSON.parse(msg.data) as WorldEvent;
      } catch {
        return;
      }
      if (LIVE_EVENTS.has(ev.type)) {
        window.dispatchEvent(new CustomEvent(ev.type === "agent.typing" ? TYPING_EVENT : SIGNAL_EVENT, { detail: ev }));
        return;
      }
      lastSeqRef.current = newerSeq(lastSeqRef.current, ev.seq);
      if (ev.type === "agent.seen") {
        window.dispatchEvent(new CustomEvent(SEEN_EVENT, { detail: ev }));
        return;
      }
      window.dispatchEvent(new CustomEvent("world-event", { detail: ev }));
      if (ev.type === "agent.progress" && ev.agent_id) {
        const agentId = ev.agent_id;
        const text = String(ev.payload.text ?? "");
        progress.set(agentId, text);
        return;
      }
      if (ev.agent_id && (ev.type === "agent.status" || (ev.type === "message.created" && ev.payload.author_kind === "agent"))) {
        progress.clear(ev.agent_id);
      }
      if (ev.type === "agent.status" && ev.agent_id) {
        const status = (ev.payload.status as WorldAgent["status"]) ?? "idle";
        const detail = (ev.payload.detail as string | null) ?? null;
        for (const pending of [loadInFlight.current, agentRefreshInFlight.current]) {
          if (pending?.identity === scopeIdentityRef.current) pending.patches.status.set(ev.agent_id, { status, status_detail: detail });
        }
        engineRef.current?.setAgentState(ev.agent_id, status, detail);
        setAgents((prev) => prev.map((a) => (a.id === ev.agent_id ? { ...a, status, status_detail: detail } : a)));
        if (status === "idle") refreshAgents();
      }
      const loka = engineRef.current;
      if (loka) {
        const author = ev.payload.author_agent_id;
        if (ev.type === "message.created" && ev.agent_id && ev.payload.author_kind === "agent" && typeof author === "string") loka.agentMessage(author, ev.agent_id, String(ev.payload.body ?? ""));
        if (ev.type === "attention.requested" && ev.agent_id) loka.agentAsks(ev.agent_id);
        if (ev.type === "task.merged" || (ev.type === "task.finished" && !ev.payload.error)) loka.celebrate();
        if (ev.type === "task.finished" && ev.payload.error && ev.agent_id) loka.questFailed(ev.agent_id);
        if (ev.type === "agent.budget") loka.budgetWarning();
      }
      if (
        (ev.type === "task.merged" || (ev.type === "task.finished" && !ev.payload.error)) &&
        !ev.payload.quiet &&
        ownsAgent(agentsRef.current.find((a) => a.id === ev.agent_id), meRef.current?.id)
      )
        playSound("done");
      if (ev.type === "agent.budget") setBudgetAlarmAt(Date.now());
      if (ev.type === "agent.budget" && ev.payload.paused !== true) {
        const spender = agentsRef.current.find((a) => a.id === ev.agent_id);
        if (spender && ownsAgent(spender, meRef.current?.id)) {
          pushToast({
            id: ev.seq,
            kind: "agent.budget",
            text: `${spender.name} near daily budget`,
            onClick: () => void navigateRef.current({ kind: "surface", show: () => setSheet({ kind: "agents", surface: "usage" }) }),
          });
        }
      }
      if (ev.type === "feed.item") setSightingAt(Date.now());
      if (ev.type === "agent.created" || ev.type === "agent.updated" || ev.type === "agent.removed" || ev.type === "agent.transferred" || ev.type === "agent.archived" || ev.type === "agent.unarchived") {
        for (const pending of [loadInFlight.current, agentRefreshInFlight.current]) {
          if (pending?.identity === scopeIdentityRef.current) pending.invalidated = true;
        }
        void refreshSnapshot();
      }
      if (ev.type === "agent.main_changed") {
        for (const pending of [loadInFlight.current, agentRefreshInFlight.current]) {
          if (pending?.identity === scopeIdentityRef.current) pending.invalidated = true;
        }
        void refreshSnapshot();
        if (ev.payload.user_id === meRef.current?.id) void reloadMe();
      }
      if (ev.type.startsWith("item.")) scheduleItems();
      if (ev.type.startsWith("todo.")) window.dispatchEvent(new Event("world:todos-stale"));
      if (ev.type.startsWith("report.") || ev.type.startsWith("canvas.")) window.dispatchEvent(new CustomEvent(REPORTS_STALE, { detail: { ...ev.payload, event_type: ev.type } }));
      if (ev.type === "report.shared" && sharedWithMe(ev.payload, meRef.current?.id ?? null)) {
        const id = String(ev.payload.report_id ?? "");
        const canvas = ev.payload.report_kind !== "doc";
        const by = typeof ev.payload.by_name === "string" && ev.payload.by_name.trim() ? ev.payload.by_name.trim() : null;
        const title = String(ev.payload.title ?? "");
        pushToast({
          id: ev.seq,
          kind: "report.shared",
          bell: true,
          text: by ? `${by} shared ${title}` : `Shared: ${title}`,
          onClick: () => void navigateRef.current(canvas ? { kind: "report", id, workspace: true } : { kind: "report", id }),
        });
      }
      if (ev.type === "report.created" && ev.agent_id && !ev.payload.quiet && ev.payload.owner_user_id === meRef.current?.id) {
        const id = String(ev.payload.report_id ?? "");
        const noun = ev.payload.report_kind === "canvas" ? "workspace" : "page";
        pushToast({ id: ev.seq, kind: "report.created", target: "reports", bell: true, text: `New ${noun}: ${String(ev.payload.title ?? "")}`, onClick: () => void navigateRef.current({ kind: "report", id }) });
      }
      if (ev.type === "practice.checked" && ev.payload.owner_user_id === meRef.current?.id && typeof ev.payload.attempt_id === "string") {
        const reportId = String(ev.payload.report_id ?? "");
        const attemptId = ev.payload.attempt_id;
        const coach = agentsRef.current.find((a) => a.id === ev.payload.coach_agent_id);
        pushToast({
          id: ev.seq,
          kind: "practice.checked",
          target: "reports",
          text: `${coach ? coach.name : "Coach"} graded ${String(ev.payload.title ?? "practice")}${ev.payload.grade_status === "passed" ? " (passed)" : ev.payload.grade_status === "failed" ? " (not yet)" : ""}`,
          onClick: () => openPractice(reportId, attemptId),
        });
      }
      if (ev.type === "todo.nudge" && ev.payload.owner_user_id === meRef.current?.id) {
        playSound("timer");
        pushToast({ id: ev.seq, kind: ev.payload.timer ? "timer.done" : "todo.nudge", target: "lists", bell: true, text: `${ev.payload.timer ? "Time's up" : "Still open"}: ${String(ev.payload.text ?? "")}`, onClick: () => void navigateRef.current({ kind: "surface", show: () => setListsOpen(true), keepSideChat: true }) });
      }
      if (ev.type === "timer.done") {
        scheduleItems();
        const mine = meRef.current?.id;
        if (!ev.payload.then && (!ev.payload.owner_user_id || ev.payload.owner_user_id === mine)) {
          playSound("timer");
          pushToast({ id: ev.seq, kind: "timer.done", target: "lists", bell: true, text: `Timer done: ${String(ev.payload.label ?? "")}`, onClick: () => void navigateRef.current({ kind: "surface", show: () => setListsOpen(true), keepSideChat: true }) });
        }
      }
      if (bellWorthy(ev, meRef.current?.id)) {
        if (notesTimer === null) notesTimer = window.setTimeout(() => {
          notesTimer = null;
          loadNotes();
        }, 1200);
      }
      if (ev.type === "channel.message") scheduleChatUnread();
      const spokenFrom =
        ev.type === "message.created" && ev.agent_id && ev.payload.author_kind === "agent" && !ev.payload.author_agent_id && !ev.payload.quiet
          ? takeSpokenReply(`agent:${ev.agent_id}`) && ev.agent_id
          : ev.type === "channel.message" && ev.payload.author_kind === "agent" && typeof ev.payload.author_agent_id === "string"
            ? takeSpokenReply(`channel:${String(ev.payload.channel_id)}`) && ev.payload.author_agent_id
            : null;
      if (spokenFrom) {
        const speaker = agentsRef.current.find((a) => a.id === spokenFrom);
        if (speaker && voiceRepliesRef.current && !inCallRef.current) void speech().speak(String(ev.payload.body ?? ""), voiceFor(speaker));
      }
      if (
        ev.type === "message.created" &&
        ev.agent_id &&
        ev.agent_id === talkingToRef.current &&
        ev.payload.author_kind === "agent" &&
        !ev.payload.author_agent_id &&
        !ev.payload.quiet &&
        (document.hidden || !document.hasFocus())
      )
        playSound("reply");
      const mine = meRef.current?.id;
      const mentioned = Array.isArray(ev.payload.mentions_users) && mine && (ev.payload.mentions_users as string[]).includes(mine);
      if (ev.type === "channel.message" && mentioned) {
        const channelId = ev.payload.channel_id as string;
        pushToast({
          id: ev.seq,
          kind: "channel.message",
          target: `channel:${channelId}`,
          bell: true,
          text: `${String(ev.payload.author ?? "")} in #${String(ev.payload.channel ?? "")}: ${(typeof ev.payload.body === "string" ? ev.payload.body : "").slice(0, 80)}`,
          onClick: () => void navigateRef.current({ kind: "channel", id: channelId }),
        });
      }
      const askingAgent = ev.agent_id ? agentsRef.current.find((a) => a.id === ev.agent_id) : undefined;
      if (ev.type === "attention.requested" && askingAgent?.owner_user_id === mine) {
        const agentId = ev.agent_id;
        pushToast({
          id: ev.seq,
          kind: "attention.requested",
          target: agentId ? `agent:${agentId}` : undefined,
          card: typeof ev.payload.message_id === "string" ? ev.payload.message_id : undefined,
          linkedOnly: ev.payload.clarification === true,
          bell: true,
          text: `${(ev.payload.agent as string) ?? "Agent"} needs your input`,
          onClick: () => {
            const ask = roomAsk(ev);
            if (ask) void navigateRef.current({ kind: "quest", id: ask.taskId, agentId, item: ask.focus });
            else if (agentId) void navigateRef.current({ kind: "agent", id: agentId });
          },
        });
      }
      if (ev.type === "message.created" && ev.agent_id && ev.payload.author_kind === "user" && askingAgent?.owner_user_id === mine) {
        const target = `agent:${ev.agent_id}`;
        const card = typeof ev.payload.answer_card === "string" ? ev.payload.answer_card : null;
        dismissToasts((t) => t.kind === "attention.requested" && t.target === target && (!t.linkedOnly || (!!card && t.card === card)));
      }
      if (ev.type === "run.waiting" && ev.agent_id) {
        const runId = ev.run_id ?? (ev.payload.run_id as string | undefined);
        const waiting = ev.payload.waiting === false ? null : "disk";
        if (runId) {
          const key = `${ev.agent_id}:${runId}`;
          for (const pending of [loadInFlight.current, agentRefreshInFlight.current]) {
            if (pending?.identity === scopeIdentityRef.current) pending.patches.jobs.set(key, { ...pending.patches.jobs.get(key), waiting });
          }
        }
        setAgents((prev) =>
          prev.map((a) =>
            a.id === ev.agent_id && a.jobs?.some((j) => j.run_id === runId)
              ? { ...a, jobs: a.jobs.map((j) => (j.run_id === runId ? { ...j, waiting } : j)) }
              : a,
          ),
        );
        if (!agentsRef.current.find((a) => a.id === ev.agent_id)?.jobs?.some((j) => j.run_id === runId)) refreshAgents();
        return;
      }
      if (ev.type === "run.activity" && ev.agent_id) {
        const runId = ev.run_id ?? (ev.payload.run_id as string | undefined);
        const text = String(ev.payload.text ?? "");
        if (runId) {
          const key = `${ev.agent_id}:${runId}`;
          for (const pending of [loadInFlight.current, agentRefreshInFlight.current]) {
            if (pending?.identity === scopeIdentityRef.current) pending.patches.jobs.set(key, { ...pending.patches.jobs.get(key), activity: text, status: "running" });
          }
        }
        setAgents((prev) =>
          prev.map((a) =>
            a.id === ev.agent_id && a.jobs?.some((j) => j.run_id === runId)
              ? { ...a, jobs: a.jobs.map((j) => (j.run_id === runId ? { ...j, activity: text, status: "running" } : j)) }
              : a,
          ),
        );
        if (!agentsRef.current.find((a) => a.id === ev.agent_id)?.jobs?.some((j) => j.run_id === runId)) refreshAgents();
        return;
      }
      if (["run.completed", "run.failed", "run.timed_out", "task.started", "task.finished", "session.replied", "review.finished"].includes(ev.type)) refreshAgents();
      if (ev.type === "aside.answered") {
        const sid = ev.payload.aside_session_id as string | undefined;
        if (sid) setAsides((prev) => new Set(prev).add(sid));
      }
      const names = new Map(agentsRef.current.map((a) => [a.id, a.name]));
      const text = describe(ev, names);
      if (ev.payload.quiet) return;
      const fromOthers = !!ev.agent_id && !ownsAgent(agentsRef.current.find((a) => a.id === ev.agent_id), meRef.current?.id);
      if (text && (!fromOthers || everyoneNow()))
        setFeed((prev) => {
          const same = prev.find((f) => f.text === text);
          if (same) return [...prev.filter((f) => f !== same), { id: ev.seq, text, count: same.count + 1 }];
          return [...prev.slice(-3), { id: ev.seq, text, count: 1 }];
        });
    };
    const offline = () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      retryTimer = null;
      source?.close();
      setControlPlane("offline");
    };
    const online = () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      retryTimer = null;
      retryDelay = 3_000;
      if (source?.readyState === EventSource.OPEN) return;
      source?.close();
      setControlPlane("connecting");
      connect();
    };
    if (browserOnline()) connect();
    else setControlPlane("offline");
    window.addEventListener("focus", revive);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    window.addEventListener(RECONNECT_EVENT, online);
    document.addEventListener("visibilitychange", revive);
    return () => {
      window.removeEventListener("focus", revive);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.removeEventListener(RECONNECT_EVENT, online);
      document.removeEventListener("visibilitychange", revive);
      if (notesTimer !== null) window.clearTimeout(notesTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      source?.close();
    };
  }, [load, refreshItems, refreshSnapshot, scheduleItems, refreshAgents, loadNotes, loadChatUnread, scheduleChatUnread, reloadMe, progress]);

  const showOffer = useCallback((next: { id: string; challengeId: string; title: string; minutes: number }) => {
    if (lokaRef.current?.kind === "academy") return;
    setOffer(next);
    const main = meRef.current?.main_agent_id;
    if (main && regionRef.current === HEARTH) engineRef.current?.approach(main, "Puzzle while you wait?");
  }, []);
  const dismissOffer = useCallback(() => {
    setOffer(null);
    const main = meRef.current?.main_agent_id;
    if (main) engineRef.current?.hush(main);
  }, []);

  useEffect(() => {
    const onLoka = (e: Event) => {
      const ev = (e as CustomEvent<WorldEvent>).detail;
      const mine = meRef.current?.id;
      const p = ev.payload;
      if (ev.type.startsWith("region.")) {
        loadRegions();
        if (p.region_id === regionRef.current) {
          if (ev.type === "region.archived") void travelRef.current(HEARTH);
          else loadRegion(regionRef.current);
        }
      }
      if (ev.type.startsWith("item.") && p.region_id && p.region_id === regionRef.current) loadRegion(regionRef.current);
      if (ev.type === "npc.replied" && typeof p.reply === "string" && lokaRef.current?.kind !== "npc") engineRef.current?.folkSay(String(p.npc_id ?? ""), p.reply);
      if (typeof p.owner_user_id === "string" && p.owner_user_id !== mine) return;
      if (ev.type === "academy.offer_ready" && typeof p.challenge_id === "string") {
        showOffer({ id: String(p.offer_id ?? ""), challengeId: p.challenge_id, title: String(p.title ?? "A challenge"), minutes: Number(p.minutes) || 10 });
      }
      if (ev.type === "challenge.graded" && p.type !== "canvas" && lokaRef.current?.kind !== "academy") {
        const challengeId = String(p.challenge_id ?? "");
        const xp = Number(p.xp_awarded) || 0;
        pushToast({
          id: ev.seq,
          kind: p.status === "passed" ? "challenge.passed" : "challenge.graded",
          target: "academy",
          text: `${String(p.title ?? "Challenge")}: ${p.status === "passed" ? "passed" : "try again"}${xp ? ` (+${xp} XP)` : ""}`,
          onClick: () => void navigateRef.current({ kind: "academy", target: { challengeId } }),
        });
      }
      if (ev.type === "academy.unlocked" && p.unlock && typeof p.unlock === "object" && lokaRef.current?.kind !== "academy") {
        const name = String((p.unlock as { name?: unknown }).name ?? "something new");
        pushToast({ id: ev.seq, kind: "academy.unlocked", target: "academy", text: `Unlocked ${name}`, onClick: () => void navigateRef.current({ kind: "academy", target: {} }) });
      }
      if ((ev.type === "task.finished" || ev.type === "task.merged") && lokaRef.current?.kind === "academy" && ev.agent_id) {
        const agent = agentsRef.current.find((a) => a.id === ev.agent_id);
        if (!ownsAgent(agent, mine)) return;
        const agentId = ev.agent_id;
        const taskId = ev.task_id ?? (typeof p.task_id === "string" ? p.task_id : null);
        pushToast({
          id: ev.seq,
          kind: "task.finished",
          target: `history:${agentId}`,
          bell: true,
          text: `${agent?.name ?? "Agent"} finished${p.title ? `: ${String(p.title)}` : " the quest"}`,
          onClick: () => taskId
            ? void navigateRef.current({ kind: "quest", id: taskId, agentId, loaded: true })
            : void navigateRef.current({ kind: "surface", show: () => setHistory(agentId) }),
        });
      }
    };
    window.addEventListener("world-event", onLoka);
    return () => window.removeEventListener("world-event", onLoka);
  }, [loadRegions, loadRegion, showOffer]);

  const [record, setRecord] = useState<Progress | null>(null);
  const academyOn = useRef(false);
  academyOn.current = record?.academy_on === true;
  const refreshProgress = useCallback(() => {
    lokaApi.progress().then(setRecord).catch(() => {});
  }, []);
  useEffect(refreshProgress, [refreshProgress, me?.id]);
  useSharedProgress(setRecord);
  useWorldEvent(
    useCallback(
      (ev: WorldEvent) => {
        if (ev.type === "challenge.graded" || ev.type === "academy.unlocked") refreshProgress();
      },
      [refreshProgress],
    ),
  );

  const lastInput = useRef(Date.now());
  const offerAsked = useRef(false);
  const offerQuietUntil = useRef(0);
  useEffect(() => {
    const bump = () => {
      lastInput.current = Date.now();
      offerAsked.current = false;
    };
    const events = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, bump, { passive: true });
    const tick = window.setInterval(() => {
      if (offerAsked.current || document.hidden || Date.now() - lastInput.current < 60_000 || Date.now() < offerQuietUntil.current) return;
      if (!academyOn.current || offerRef.current || lokaRef.current?.kind === "academy") return;
      const me = meRef.current;
      if (!me || !atLeast(me, "write")) return;
      const busy = agentsRef.current.filter((a) => ownsAgent(a, me.id) && a.jobs?.some((j) => j.kind !== "publish"));
      if (!busy.length) return;
      offerAsked.current = true;
      const job = busy.flatMap((a) => a.jobs ?? []).find((j) => j.task_id && j.kind !== "publish");
      setWaitingOn(job?.title ?? null);
      lokaApi
        .offer(job?.task_id ?? null)
        .then(async ({ offer: o }) => {
          if (o.status !== "ready" || !o.challenge_id) return;
          const d = await lokaApi.challenge(o.challenge_id);
          if (d.card.state === "passed") return;
          showOffer({ id: o.id, challengeId: o.challenge_id, title: d.card.title, minutes: d.card.minutes });
        })
        .catch((err) => {
          if (err instanceof LokaFailure && err.status === 429) offerQuietUntil.current = Date.now() + 20 * 60_000;
          if (err instanceof LokaFailure && err.code === "academy_off") academyOn.current = false;
        });
    }, 10_000);
    return () => {
      for (const name of events) window.removeEventListener(name, bump);
      window.clearInterval(tick);
    };
  }, [showOffer]);

  const clearMessageFocus = useCallback(() => {
    setChatFocus(null);
    setChatChannelFocus(null);
    setAgentMessageFocus(undefined);
    setMessageJump(null);
  }, []);

  const dismissMessageFocus = useCallback(() => {
    cancelPendingNavigation();
    clearMessageFocus();
  }, [cancelPendingNavigation, clearMessageFocus]);

  const closeChat = useCallback(() => {
    const request = cancelPendingNavigation();
    clearMessageFocus();
    commitForeground(() => {
      setChatOpen(false);
      setChatChannel(null);
      setChatAgent(null);
    }, request);
  }, [cancelPendingNavigation, clearMessageFocus, commitForeground]);

  const keyboardOpen = useRef(false);
  const closePanelsForNavigation = useCallback((keepConversations = false, navigation?: NavigationRequest) => {
    commitForeground(() => {
      closeCoveringPanels(navigation);
      setDialog((current) => keepConversations && current?.kind === "resident" ? current : null);
      setBoard(false);
      setHistory(false);
      setHistoryFocus(null);
      setQuick(false);
      setNotesOpen(false);
      if (!keepConversations) {
        setChatOpen(false);
        setChatChannel(null);
        setChatAgent(null);
      }
      setAgentTabRequest(null);
      clearMessageFocus();
      setTodoFocus(null);
      setFocusedList(undefined);
      setFocusedTeam(null);
      setListsOpen(false);
      setReports(null);
      setPaletteOpen(false);
      setSheet(null);
      setLoka(null);
      if (!keepConversations) {
        lastWindowSync.current = "";
        setCenterHosted(false);
      }
      setLinkedPlaceName(null);
      updateWorldLink("place", null);
    }, navigation);
  }, [clearMessageFocus, closeCoveringPanels, commitForeground, updateWorldLink]);

  const navigate = useCallback(async (target: NavigationTarget, navigation?: NavigationRequest) => {
    const request = navigation ?? cancelPendingNavigation();
    if (!request.current()) return;
    const details = navigationDetailLoader.begin(request.current);
    const exact = async <T,>(read: Promise<T | undefined>): Promise<T> => {
      const value = await read;
      if (value === undefined) throw new Error("stale");
      return value;
    };
    await runNavigation<ResolvedNavigation>(details.current, async () => {
      let resolved: ResolvedNavigation;
      if (target.kind === "surface") return target;
      if (target.kind === "academy") return target;
      if (target.kind === "team") {
        const viewer = meRef.current?.id;
        const access = teamAccess.current;
        const wanted = target.id.toLowerCase();
        const loadedTeam = teamListTrusted.current ? activeTeams.current.find((item) => item.id === wanted && (item.owner_user_id === viewer || item.members.some((member) => member.member_kind === "user" && member.member_id === viewer))) : null;
        const team = loadedTeam ?? await exact(navigationDetails.team(details, wanted));
        if (access !== teamAccess.current) return null;
        rejectedTeam.current = null;
        resolved = { kind: "team", id: team.id, team, teamAccess: access };
      } else if (target.kind === "list") {
        const item = target.item ?? await exact(navigationDetails.item(details, target.id));
        if (item.kind !== "list" && item.kind !== "timer") throw new Error("unavailable");
        resolved = { kind: "list", id: item.id, item };
      } else if (target.kind === "place" || target.kind === "region") {
        const destination = await resolveExactDestination(target, {
          team: (id) => exact(navigationDetails.team(details, id)),
          item: (id) => exact(navigationDetails.item(details, id)),
          region: (id) => exact(navigationDetails.region(details, id)),
          home: HEARTH,
        }, request.current);
        if (!destination) return null;
        resolved = destination;
      } else if (target.kind === "assistant") {
        const main = meRef.current?.main_agent_id;
        const loaded = main ? agentsRef.current.find((item) => item.id === main) : null;
        const agent = loaded ?? await worldApi.ensureAssistant();
        if (!loaded) {
          storeAgent(agent);
          void refreshSnapshot();
          void reloadMe();
        }
        if (!request.current()) return null;
        resolved = { kind: "agent", id: agent.id, agent };
      } else if (target.kind === "agent") {
        const wanted = target.id.toLowerCase();
        const cached = allAgentsRef.current.find((item) => item.id === wanted || item.slug.toLowerCase() === wanted);
        const fetched = !target.agent && !cached && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted)
          ? await exact(navigationDetails.agent(details, wanted))
          : undefined;
        const agent = target.agent ?? cached ?? fetched;
        if (!agent) throw new Error("unavailable");
        resolved = { kind: "agent", id: agent.id, agent: fetched, tab: target.tab };
      } else if (target.kind === "quest") {
        void loadQuestRoom().catch(() => undefined);
        if (target.loaded) resolved = target;
        else {
          const page = await exact(navigationDetails.quest(details, target.id, undefined, undefined, target.item ?? undefined));
          resolved = { kind: "quest", id: page.task.id, agentId: page.task.assigned_agent_id, page, item: target.item };
        }
      } else if (target.kind === "report" || target.kind === "canvas") {
        void loadReports().catch(() => undefined);
        const id = target.title ? (await exact(navigationDetails.reportFind(details, target.title))).id : target.id;
        if (!request.current()) return null;
        if (!id) resolved = { ...target, id, collection: target.collection ?? "reports" };
        else if (target.detail) {
          const kind = target.detail.report.kind === "canvas" ? "canvas" : "report";
          resolved = { ...target, kind, id, collection: reportCollection(target.detail.report) };
        } else if (target.loaded) resolved = { ...target, id, collection: target.collection ?? (target.kind === "canvas" ? "workspaces" : "reports") };
        else {
          const detail = await exact(navigationDetails.report(details, id));
          if (!request.current()) return null;
          const kind = detail.report.kind === "canvas" ? "canvas" : "report";
          resolved = { kind, id: detail.report.id, item: target.item, detail, workspace: target.workspace, collection: reportCollection(detail.report) };
        }
      } else if (target.kind === "practice") {
        const attempt = await exact(navigationDetails.practiceAttempt(details, target.id));
        if (!request.current()) return null;
        resolved = { kind: "practice", reportId: attempt.report_id, attemptId: attempt.id };
      } else if (target.kind === "todo") {
        const todo = target.todo ?? await exact(navigationDetails.todo(details, target.id));
        if (!request.current()) return null;
        resolved = { kind: "todo", id: todo.id, todo };
      } else if (target.kind === "person") {
        throw new Error("unavailable");
      } else if (target.kind === "channel") {
        if (target.loaded) resolved = target;
        else {
          let id = target.id;
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
            const channels = await exact(navigationCollections.channels(details));
            if (!request.current()) return null;
            const summary = channels.find((item) => item.name.toLowerCase() === id.toLowerCase());
            if (!summary) throw new Error("unavailable");
            id = summary.id;
          }
          const detail = await exact(navigationDetails.channel(details, id));
          resolved = { kind: "channel", id: detail.id, detail };
        }
      } else if (target.kind === "chat-person") {
        const channel = await worldApi.openDm(target.id);
        resolved = { kind: "channel", id: channel.id };
      } else if (target.kind === "chat-agent") {
        const agent = agentsRef.current.find((item) => item.id === target.id);
        if (!agent) throw new Error("unavailable");
        resolved = target;
      } else if (target.kind === "message") {
        const link = await exact(navigationDetails.message(details, target.ref));
        if (!request.current()) return null;
        if (!link) throw new Error("unavailable");
        if (link.task_id) {
          void loadQuestRoom().catch(() => undefined);
          const page = await exact(navigationDetails.quest(details, link.task_id, undefined, undefined, link.ref));
          resolved = { kind: "quest", id: page.room.task_id ?? page.task.id, agentId: page.task.assigned_agent_id, page, item: link.ref };
        } else {
          const messageId = link.kind === "channel" ? Number(/^ch(\d+)$/.exec(link.ref)?.[1]) : NaN;
          if (link.channel_id && Number.isSafeInteger(messageId)) {
            const jump = await resolveMessageJump(link.channel_id, messageId, (id, root) => exact(navigationDetails.channelReplies(details, id, root)));
            resolved = { kind: "message", link, ...jump };
          } else if (link.agent_id) {
            const jump = await resolveMessageJump(link.agent_id, link.ref, (id, root) => exact(navigationDetails.messageReplies(details, id, root)));
            resolved = { kind: "message", link, agentMessage: jump.message, agentThread: jump.thread };
          } else return null;
        }
      } else return null;
      return resolved;
    }, async () => {
      if (reportsVisible.current && reportLeaveRequest.current && !(await reportLeaveRequest.current(request.current))) return false;
      if (!request.current()) return false;
      workbenchCloseNavigation.current = request;
      try {
        return (await closeWorkbench.current?.()) !== false;
      } finally {
        workbenchCloseNavigation.current = null;
      }
    }, (resolved) => {
      if (resolved.kind === "team" && resolved.teamAccess !== teamAccess.current) return;
      const atWideWidth = window.matchMedia("(min-width: 1024px)").matches;
      const wasChatOpen = chatOpenRef.current;
      const toWorkspace = resolved.kind === "canvas" || (resolved.kind === "report" && Boolean((resolved as { workspace?: boolean }).workspace));
      const showSideChat = () => {
        const id = sideFrom.current;
        if (id && !toWorkspace) setSide({ id, open: true, auto: !sideRef.current.open || sideRef.current.auto });
      };
      applyNavigationDestination(resolved, {
        wide: atWideWidth,
        sideChatSource: Boolean(sideFrom.current) && !toWorkspace,
      }, {
        closePanels: (keepConversations) => closePanelsForNavigation(keepConversations, request),
        showSideChat,
        closeTerminal: () => {
          if (terminalDockedRef.current) return;
          moveTerminal("cover");
        },
        showBoard: setBoard,
        prepare: () => {
          setShortcutsOpen(false);
          const params = new URLSearchParams(window.location.search);
          const before = params.toString();
          for (const key of ["msg", "quest", "report", "item", "todo", "practice", "agent"]) params.delete(key);
          if (resolved.kind === "agent") {
            const slug = resolved.agent?.slug ?? allAgentsRef.current.find((agent) => agent.id === resolved.id)?.slug;
            if (slug) params.set("agent", slug);
          }
          const rest = params.toString();
          if (rest !== before) window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
        },
        surface: (destination) => destination.show(request),
        agent: (destination) => {
          if (destination.agent) storeAgent(destination.agent);
          setAgentTabRequest(destination.tab ? { agentId: destination.id, nonce: request.request, tab: destination.tab } : null);
          raiseLayer("agent");
          setDialog({ kind: "resident", id: destination.id });
        },
        quest: (destination) => {
          setHistory(destination.agentId ?? null);
          setHistoryFocus({ taskId: destination.id, page: destination.page, request: request.request, item: destination.item ?? null });
        },
        reports: (destination) => {
          closeCoveringPanels(request);
          setDialog((current) => current?.kind === "plot" ? null : current);
          setSheet(null);
          setLoka(null);
          setWaitingOn(null);
          const params = new URLSearchParams(window.location.search);
          const before = params.toString();
          params.delete("report");
          params.delete("item");
          params.delete("workspace");
          const rest = params.toString();
          if (rest !== before) window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
          const workspace = destination.workspace ?? opensAsWorkspace(workspaceStoreRef.current, destination.id, destination.collection === "workspaces" && !destination.detail?.report.practice);
          if (destination.workspace !== undefined) rememberWorkspaceRef.current(destination.id, destination.workspace ? { workspace: true, chat: true, rail: "room" } : { workspace: false });
          else if (workspace) rememberWorkspaceRef.current(destination.id, { workspace: true });
          setReports({ id: destination.id, item: destination.item, detail: destination.detail, request: request.request, workspace, collection: destination.collection, draft: destination.draft });
        },
        academy: (destination) => {
          setAcademyHost(true);
          if (destination.kind === "academy") setLoka({ kind: "academy", ...destination.target, request: request.request });
          else setLoka({ kind: "academy", reportId: destination.reportId, attemptId: destination.attemptId, request: request.request });
        },
        todo: (destination) => {
          setTodoFocus({ todo: destination.todo, nonce: request.request });
          setListsOpen(true);
        },
        person: () => undefined,
        channel: (destination) => {
          raiseLayer("chat");
          setChatAgent(null);
          setChatChannel(destination.id);
          setChatChannelFocus({ id: destination.id, nonce: request.request, detail: destination.detail });
          setChatOpen(true);
        },
        chatAgent: (destination) => {
          raiseLayer("chat");
          setChatChannel(null);
          setChatAgent(destination.id);
          setChatFocus({ id: destination.id, nonce: request.request });
          setChatOpen(true);
        },
        messageAgent: (destination) => {
          const link = destination.link;
          if (!link.agent_id) return;
          if (wasChatOpen && chatAgentsRef.current.some((agent) => agent.id === link.agent_id)) {
            setAgentMessageFocus({ agentId: link.agent_id, nonce: request.request, surface: "chat", message: destination.agentMessage, thread: destination.agentThread });
            raiseLayer("chat");
            setChatChannel(null);
            setChatAgent(link.agent_id);
            setChatFocus({ id: link.agent_id, nonce: request.request });
            setChatOpen(true);
          } else {
            setAgentMessageFocus({ agentId: link.agent_id, nonce: request.request, surface: "agent", message: destination.agentMessage, thread: destination.agentThread });
            raiseLayer("agent");
            setDialog({ kind: "resident", id: link.agent_id });
          }
        },
        messageChannel: (destination) => {
          const link = destination.link;
          if (!link.channel_id) return;
          raiseLayer("chat");
          setChatAgent(null);
          setChatChannel(link.channel_id);
          setChatChannelFocus({ id: link.channel_id, nonce: request.request, thread: destination.thread, message: destination.message });
          setChatOpen(true);
        },
        message: (destination) => {
          if (!destination.thread && !destination.agentThread) setMessageJump({ link: destination.link, current: request.current });
        },
        team: (destination) => {
          updateWorldLink(destination.kind, destination.id);
          if (destination.team) setFocusedTeam({ team: destination.team, access: destination.teamAccess ?? teamAccess.current });
        },
        list: (destination) => {
          updateWorldLink(destination.kind, destination.id);
          setFocusedList(destination.item);
          setListsOpen(true);
        },
        map: (destination) => {
          setCenterHosted(false);
          updateWorldLink(destination.kind, destination.id);
          if (!destination.map) return;
          setLinkedPlaceName(destination.map.place?.name ?? null);
          setLinkedMap({ destination: destination.map, request: request.request });
        },
      }, {
        keepSideChat: resolved.kind === "surface" && resolved.keepSideChat,
        keepConversations: "keepConversations" in target ? target.keepConversations : undefined,
        preservePanels: resolved.kind === "surface" && resolved.preservePanels,
        loadedList: target.kind === "list" && Boolean(target.item),
        messageTarget: resolved.kind === "message" ? resolved.link.kind === "agent" && resolved.link.agent_id ? "agent" : resolved.link.channel_id ? "channel" : undefined : undefined,
        threadedMessage: resolved.kind === "message" && Boolean(resolved.thread || resolved.agentThread),
      });
      setWindowSyncNonce((n) => n + 1);
    }, (error) => {
      if (target.kind === "report" || target.kind === "canvas") {
        if (error instanceof ReportError && error.status === 404) {
          if (target.missing) target.missing();
          else pushToast({ id: Date.now(), text: "Link unavailable" });
          return;
        }
        pushToast({
          id: Date.now(),
          text: `Couldn't open ${target.kind === "canvas" ? "workspace" : "page"}`,
          onClick: () => {
            if (request.current()) void navigateRef.current(target);
          },
        });
        return;
      }
      pushToast({ id: Date.now(), text: target.kind === "practice" ? "Practice not found" : "Link unavailable" });
    });
  }, [cancelPendingNavigation, closeCoveringPanels, closePanelsForNavigation, load, navigationDetailLoader, reloadMe, setSide, storeAgent, updateWorldLink]);
  navigateRef.current = navigate;
  const navigateSurface = (show: (request: NavigationRequest) => void, keepSideChat?: boolean, navigation?: NavigationRequest, keepConversations?: boolean) =>
    void navigate({ kind: "surface", show, keepSideChat, keepConversations }, navigation);
  useEffect(() => {
    const onOpenSchedule = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string; id?: string }>).detail;
      const agentId = detail?.agentId;
      if (!agentId || !detail.id) return;
      if (!agentsRef.current.some((a) => a.id === agentId)) {
        pushToast({ id: Date.now(), text: "Link unavailable" });
        return;
      }
      void navigateRef.current({ kind: "surface", show: () => setSheet({ kind: "agents", surface: "schedules", agentId, focusId: detail.id }) });
    };
    window.addEventListener("world:open-schedule", onOpenSchedule);
    return () => window.removeEventListener("world:open-schedule", onOpenSchedule);
  }, [pushToast, setSheet]);
  const openTerminal = (command?: TerminalCommand["action"], tab?: string, device?: string) => {
    const next = { id: Date.now(), action: command ?? "focus", tab, device } satisfies TerminalCommand;
    if (terminalPlaceRef.current.dock !== "window") {
      commitForeground(() => {
        moveTerminal("open");
        setTerminalCommand(next);
      });
      return;
    }
    navigateSurface(() => {
      raiseLayer("terminal");
      moveTerminal("open");
      setTerminalCommand(next);
    }, undefined, undefined, false);
  };
  const runTerminalCommand = (command: TerminalPaletteCommand) => {
    if ("dock" in command) {
      const dock = command.dock;
      if (dock === "window") {
        setTerminalPlace((prev) => ({ ...prev, dock }));
        navigateSurface(() => {
          raiseLayer("terminal");
          moveTerminal("open");
          setTerminalCommand({ id: Date.now(), action: "focus" });
        });
        return;
      }
      commitForeground(() => {
        setTerminalPlace((prev) => ({ ...prev, dock }));
        moveTerminal("open");
        setTerminalCommand({ id: Date.now(), action: "focus" });
      });
      return;
    }
    if ("focus" in command) openTerminal("focus", command.focus);
    else openTerminal(command.action, undefined, command.device);
  };
  const openSettings = useCallback(() => {
    void navigate({ kind: "surface", show: () => {
      setFocusSection(null);
      setYouOpen(true);
    } });
  }, [navigate]);

  const openAgent = useCallback((id: string, request?: NavigationRequest, tab?: "work") => {
    void navigate({ kind: "agent", id, tab }, request);
  }, [navigate]);

  useEffect(() => {
    const onOpenAcademy = (e: Event) => {
      const target = (e as CustomEvent<AcademyTarget>).detail ?? {};
      const request = target.request;
      if (request === undefined) {
        void navigate({ kind: "academy", target });
        return;
      }
      if (!navigationRequest.current(request)) return;
      void navigate({ kind: "academy", target }, { request, current: () => navigationRequest.current(request) });
    };
    window.addEventListener(OPEN_ACADEMY, onOpenAcademy);
    return () => window.removeEventListener(OPEN_ACADEMY, onOpenAcademy);
  }, [navigate, navigationRequest]);
  useEffect(() => setAcademyHost(loka?.kind === "academy"), [loka?.kind]);

  useEffect(() => {
    const onOpenAgent = (e: Event) => {
      const wanted = (e as CustomEvent<{ id?: string }>).detail?.id?.toLowerCase();
      if (wanted) void navigate({ kind: "agent", id: wanted });
    };
    window.addEventListener("world:open-agent", onOpenAgent);
    return () => window.removeEventListener("world:open-agent", onOpenAgent);
  }, [navigate]);

  useEffect(() => {
    const onOpenLink = (e: Event) => {
      const detail = (e as CustomEvent<ExactWorldLink>).detail;
      if (!detail?.kind || !detail.id) return;
      void navigate(detail);
    };
    window.addEventListener("world:open-link", onOpenLink);
    return () => {
      window.removeEventListener("world:open-link", onOpenLink);
      navigationRequest.cancel();
    };
  }, [navigate, navigationRequest]);

  const initialWorldLink = useRef(false);
  useEffect(() => {
    if (!loaded || initialWorldLink.current) return;
    initialWorldLink.current = true;
    if (worldLinkRequest.current) return;
    const params = new URLSearchParams(window.location.search);
    for (const kind of ["team", "list", "place", "region", "quest", "report", "todo", "practice", "msg", "agent"] as const) {
      const id = params.get(kind);
      if (!id) continue;
      if (kind === "msg") void navigate({ kind: "message", ref: id });
      else if (kind === "report") {
        const item = params.get("item");
        void navigate({ kind, id, item: validFeatureItem(item) ? item : null, workspace: params.get("workspace") === "1" ? true : undefined });
      } else if (kind === "practice") {
        if (!ATTEMPT_ID.test(id)) continue;
        void navigate({ kind, id: id.toLowerCase() });
      } else void navigate({ kind, id: id.toLowerCase() });
      break;
    }
  }, [loaded, navigate]);

  const sideHostRef = useRef(false);
  const workspaceQuoteRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onQuote = (e: Event) => {
      const detail = (e as CustomEvent<{ target: string; quote: MessageQuote }>).detail;
      if (detail?.target !== MAIN_TARGET) return;
      const main = meRef.current?.main_agent_id;
      const wide = window.matchMedia("(min-width: 1024px)").matches;
      if (sideHostRef.current && wide) {
        const id = sideRef.current.open && sideRef.current.id ? sideRef.current.id : main;
        const target = sideQuoteTarget(id, main);
        if (!id || !target) return;
        setSide({ id, open: true, auto: !sideRef.current.open || sideRef.current.auto });
        workspaceQuoteRef.current();
        sendQuote(target, detail.quote);
        return;
      }
      if (!main) return;
      openAgent(main);
      sendQuote(`agent:${main}`, detail.quote);
    };
    window.addEventListener(QUOTE_EVENT, onQuote);
    return () => window.removeEventListener(QUOTE_EVENT, onQuote);
  }, [openAgent, setSide]);

  const openSection = useCallback((id: string, recordId?: string, navigation?: NavigationRequest) => {
    void navigate({ kind: "surface", show: (request) => {
      setYouOpen(true);
      setFocusSection({ id, at: request.request, recordId });
    } }, navigation);
  }, [navigate]);
  const openDevices = useCallback(() => openSection("world-devices"), [openSection]);

  useEffect(() => {
    const onSetup = (event: Event) => {
      const action = (event as CustomEvent<SetupAction | string>).detail;
      if (typeof action === "string" && action.startsWith("page:")) openSection(action);
      else if (action === "github") openSection("page:github");
      else if (action === "storage") openSection("page:storage");
      else openSection(action === "keys" ? "world-environment" : "world-devices");
    };
    const onTerminal = (event: Event) => {
      const asked = (event as CustomEvent<OpenTerminal | undefined>).detail;
      if (terminalPlaceRef.current.dock === "window" && terminalBesideRef.current) {
        terminalPlaceRef.current = { ...terminalPlaceRef.current, dock: "bottom" };
        setTerminalPlace((prev) => ({ ...prev, dock: "bottom" }));
      }
      if (terminalPlaceRef.current.dock !== "window") {
        commitForeground(() => {
          moveTerminal("open");
          if (!asked?.command) {
            setTerminalCommand({ id: Date.now(), action: "focus" });
            return;
          }
          const writer = asked.agentId ?? null;
          const id = Date.now();
          terminalQuote.current = writer && asked.quote ? { id, writer, quote: asked.quote, wide: false } : null;
          setTerminalTalk(null);
          setTerminalRequest({ id, command: asked.command, runnerId: asked.runnerId });
        });
        return;
      }
      const request = cancelPendingNavigation();
      if (!asked?.command) {
        const id = sideFrom.current;
        void navigateRef.current({ kind: "surface", show: () => {
          if (id) setSide({ id, open: true, auto: !sideRef.current.open || sideRef.current.auto });
          showTerminal();
        } }, request);
        return;
      }
      const writer = asked.agentId ?? null;
      const wide = window.matchMedia("(min-width: 1024px)").matches;
      const id = Date.now();
      void navigateRef.current({ kind: "surface", show: () => {
        if (writer && wide) setSide({ id: writer, open: true, auto: !sideRef.current.open || sideRef.current.auto });
        terminalQuote.current = writer && asked.quote ? { id, writer, quote: asked.quote, wide } : null;
        setTerminalTalk(null);
        showTerminal();
        setTerminalRequest({ id, command: asked.command, runnerId: asked.runnerId });
      } }, request);
    };
    window.addEventListener(SETUP_EVENT, onSetup);
    window.addEventListener(OPEN_TERMINAL_EVENT, onTerminal);
    return () => {
      window.removeEventListener(SETUP_EVENT, onSetup);
      window.removeEventListener(OPEN_TERMINAL_EVENT, onTerminal);
    };
  }, [cancelPendingNavigation, commitForeground, openSection, showTerminal]);

  useEffect(() => {
    const onQuick = (event: Event) => {
      const detail = (event as CustomEvent<{ agentId?: string; sessionId?: string }>).detail ?? {};
      void navigate({ kind: "surface", show: () => setQuick({ agentId: detail.agentId, sessionId: detail.sessionId }) });
    };
    window.addEventListener(QUICK_CHAT_EVENT, onQuick);
    return () => window.removeEventListener(QUICK_CHAT_EVENT, onQuick);
  }, [navigate]);

  useEffect(() => {
    if (dialog?.kind === "resident") recent.open(dialog.id);
  }, [dialog, recent.open]);

  useEffect(() => {
    const onOpenMessage = (event: Event) => {
      const link = (event as CustomEvent<LinkedMessage>).detail;
      if (link) void navigate({ kind: "message", ref: link.ref });
    };
    const onOpenQuest = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId: string; agentId: string | null; loaded?: boolean; focus?: string | null; primary?: boolean }>).detail;
      if (!detail) return;
      if (!detail.primary && !detail.focus && openBesideRef.current("quest", detail.taskId)) return;
      void navigate({ kind: "quest", id: detail.taskId, agentId: detail.agentId, loaded: detail.loaded && atLeast(meRef.current, "write"), item: detail.focus ?? null });
    };
    const onOpenChannel = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; loaded?: boolean }>).detail;
      if (detail?.id) void navigate({ kind: "channel", ...detail });
    };
    const onTodoFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; full?: boolean }>).detail;
      const id = detail?.id;
      if (!id) return;
      if (!detail?.full && !listsOpenRef.current) {
        setTodoPeek(id);
        return;
      }
      setTodoPeek(null);
      void navigate({ kind: "todo", id });
    };
    window.addEventListener("world:todo-focus", onTodoFocus);
    window.addEventListener("world:open-quest", onOpenQuest);
    window.addEventListener("world:open-channel", onOpenChannel);
    window.addEventListener("world:open-message", onOpenMessage);
    return () => {
      window.removeEventListener("world:open-message", onOpenMessage);
      window.removeEventListener("world:open-quest", onOpenQuest);
      window.removeEventListener("world:todo-focus", onTodoFocus);
      window.removeEventListener("world:open-channel", onOpenChannel);
    };
  }, [navigate]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenWorkshopDetail>).detail;
      if (!detail) return;
      void loadWorkbench().catch(() => undefined);
      void navigateRef.current({ kind: "surface", show: () => setWorkbench(detail) });
    };
    window.addEventListener("world:open-workbench", onOpen);
    const params = new URLSearchParams(window.location.search);
    const linked = params.get("workbench");
    if (linked && /^[0-9a-f-]{36}$/i.test(linked)) {
      void loadWorkbench().catch(() => undefined);
      void navigateRef.current({ kind: "surface", show: () => {
        params.delete("workbench");
        const rest = params.toString();
        window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
        setWorkbench(linked);
      } });
    }
    return () => window.removeEventListener("world:open-workbench", onOpen);
  }, []);

  useEffect(() => {
    if (!paletteOpen) return;
    const closePalette = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      commitForeground(() => setPaletteOpen(false));
    };
    window.addEventListener("keydown", closePalette, true);
    return () => window.removeEventListener("keydown", closePalette, true);
  }, [commitForeground, paletteOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (paletteOpen) commitForeground(() => setPaletteOpen(false));
        else showAuxiliary(() => {
          setPaletteQuery("");
          setPaletteOpen(true);
        });
        return;
      }
      if (!modifier || event.altKey) return;
      const index = Number(event.key) - 1;
      if (index >= 0 && index < recent.ids.length) {
        event.preventDefault();
        openAgent(recent.ids[index]);
      }
    };
    const onDesktopCommand = (event: Event) => {
      const detail = (event as CustomEvent<string | { command?: string }>).detail;
      const command = typeof detail === "string" ? detail : detail?.command;
      if (command === "palette") {
        if (paletteOpen) commitForeground(() => setPaletteOpen(false));
        else showAuxiliary(() => {
          setPaletteQuery("");
          setPaletteOpen(true);
        });
      } else if (command === "settings") {
        openSettings();
      }
      else if (command === "next-tab" || command === "previous-tab") {
        if (!recent.ids.length) return;
        const current = dialog?.kind === "resident" ? recent.ids.indexOf(dialog.id) : -1;
        const direction = command === "next-tab" ? 1 : -1;
        const next = (current + direction + recent.ids.length) % recent.ids.length;
        openAgent(recent.ids[next]);
      } else if (command === "close-tab" && dialog?.kind === "resident") {
        const index = recent.ids.indexOf(dialog.id);
        const remaining = recent.ids.filter((id) => id !== dialog.id);
        recent.close(dialog.id);
        if (remaining.length) openAgent(remaining[Math.min(Math.max(index - 1, 0), remaining.length - 1)]);
        else {
          const request = cancelPendingNavigation();
          clearMessageFocus();
          commitForeground(() => setDialog(null), request);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("world:desktop-command", onDesktopCommand);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("world:desktop-command", onDesktopCommand);
    };
  }, [cancelPendingNavigation, clearMessageFocus, commitForeground, dialog, openAgent, openSettings, paletteOpen, recent.ids, recent.close, showAuxiliary]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || !inside) return;
      const k = e.key.toLowerCase();
      if (e.key === "?" && !paletteOpen && !workbench) {
        e.preventDefault();
        showAuxiliary(() => setShortcutsOpen(true));
        return;
      }
      const shortcutUncovered = !paletteOpen && !workbench && !notesOpen && !shortcutsOpen;
      const foregroundWorkspaces = Boolean(reports && (reports.collection === "workspaces" || reports.workspace) && reportsVisible.current);
      if (k === "b" && canRead && shortcutUncovered && (!overlay || foregroundWorkspaces)) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(OPEN_WORKSPACE));
        return;
      }
      if (overlay) return;
      if (e.key === "Escape" && engineRef.current?.currentPlace()) {
        e.preventDefault();
        engineRef.current.leaveRoom();
        return;
      }
      if (k === "q" && canRead) {
        navigateSurface(() => setBoard("quests"));
      } else if (k === "c" && canRead) {
        navigateSurface(() => {
          raiseLayer("chat");
          setChatOpen(true);
        });
      } else if (k === "h" && canWrite) {
        navigateSurface(() => setHistory(null));
      } else if (k === "k" && canWrite) {
        navigateSurface(() => setQuick({}));
      } else if (k === "n") {
        if (notesOpen) commitForeground(() => setNotesOpen(false));
        else showAuxiliary(() => setNotesOpen(true));
      } else if (k === "p" && canWrite) {
        void summonRef.current();
      } else if (k === "l" && canWrite) {
        navigateSurface(() => setListsOpen(true));
      } else if (k === "r" && canRead) {
        void navigate({ kind: "report", id: null, loaded: true });
      } else if (k === "t" && canWrite && terminalFeature?.state !== "unavailable") {
        openTerminal();
      } else if (k === "o" && canWrite) {
        navigateSurface(() => setFolderShop(true));
      } else if (k === "y") {
        navigateSurface(() => {
          setFocusSection(null);
          setYouOpen(true);
        });
      } else if (k === "m") commitForeground(() => setMapShown((o) => !o));
      else return;
      keyboardOpen.current = true;
      window.setTimeout(() => {
        keyboardOpen.current = false;
      }, 500);
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commitForeground, navigate, notesOpen, overlay, showAuxiliary, showTerminal, inside, canRead, canWrite, isAdmin, terminalFeature?.state, paletteOpen, workbench, reports, shortcutsOpen]);

  const openNotes = () => {
    if (notesOpen) commitForeground(() => setNotesOpen(false));
    else showAuxiliary(() => setNotesOpen(true));
  };

  useEffect(() => {
    if (!feed.length) return;
    const id = window.setTimeout(() => setFeed((prev) => prev.slice(1)), 9000);
    return () => window.clearTimeout(id);
  }, [feed]);

  const dialogAgent = dialog?.kind === "resident" ? allAgents.find((a) => a.id === dialog.id) ?? null : null;
  const lowerWindow = foregroundWindowLayer(windowLayers, { terminal: terminalWindowed, agent: Boolean(dialogAgent), chat: chatOpen });
  const baseWindowKey = creatingAgent ? "create"
    : youOpen ? "you"
    : folderShop ? "workshop"
    : changelogOpen ? "changelog"
    : browserOpen ? "browser"
    : loka?.kind === "academy" ? "loka:academy"
    : listsOpen ? "lists"
    : quick !== false ? "quick"
    : history !== false ? "history"
    : board ? "board"
    : loka ? `loka:${loka.kind}`
    : sheet ? "sheet"
    : dialog?.kind === "plot" ? "plot"
    : lowerWindow === "agent" ? `agent:${dialogAgent?.id}`
    : lowerWindow ?? "none";
  const windowKey = reports ? "reports" : baseWindowKey;
  windowOpenRef.current = windowOpen;
  overlayRef.current = paletteOpen || Boolean(workbench);
  const openSlug = baseWindowKey.startsWith("agent:") ? dialogAgent?.slug ?? null : null;
  const previousSlug = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousSlug.current;
    previousSlug.current = openSlug;
    if (!openSlug && !previous) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("agent") === openSlug) return;
    if (openSlug) params.set("agent", openSlug);
    else params.delete("agent");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
  }, [openSlug]);
  const terminalFront = windowKey === "terminal";
  const terminalInPane = wide && tabShown(companion, "terminal") && presenceMounted(terminalPresence) && !terminalDocked;
  const terminalBeside = () => {
    const hadWindow = terminalFront;
    commitForeground(() => {
      if (terminalPlaceRef.current.dock !== "window") setTerminalPlace((prev) => ({ ...prev, dock: "window" }));
      moveTerminal("open");
      moveTerminal("minimize");
      changeCompanion((c) => openTab(c, makeTab("terminal", null)!, sideIndex(c)));
    });
    if (hadWindow && !dialogAgent && !chatOpen && mainId) openAgent(mainId);
  };
  reportsVisible.current = windowKey === "reports" || (wide && !workbench && !hasNonTabModal && (tabShown(companion, "view:pages") || tabShown(companion, "view:workspaces")));
  browserFrontRef.current = windowKey === "browser" || (wide && !workbench && !hasNonTabModal && tabShown(companion, "browser"));
  const viewTabForWindow: CompanionTab | null = !wide || workbench || hasNonTabModal || questRoomInMain ? null
    : windowKey === "chat" ? makeViewTab("chat")
    : windowKey === "lists" ? makeViewTab("lists")
    : windowKey === "reports" ? makeViewTab(reports?.collection === "workspaces" ? "workspaces" : "pages")
    : windowKey === "browser" ? makeTab("browser", null, "Browser")
    : windowKey === "terminal" ? makeTab("terminal", null, "Terminal")
    : windowKey === "loka:academy" ? makeViewTab("academy")
    : windowKey === "board" ? makeViewTab("quests")
    : windowKey === "you" && !!me ? makeViewTab("settings")
    : windowKey === "quick" ? makeViewTab("quick")
    : windowKey === "workshop" ? makeViewTab("workshop")
    : windowKey.startsWith("agent:") && dialogAgent ? makeTab("agent", dialogAgent.id, dialogAgent.name)
    : null;
  const companionHost = wide && !workbench && !hasNonTabModal && (Boolean(viewTabForWindow) || centerHosted || questRoomInMain);
  const showMainTab = questRoomInMain;
  const viewIdOfTab = (tab: CompanionTab | null | undefined): ViewTab | null => {
    if (!tab) return null;
    if (tab.kind === "view" && isViewId(tab.id)) return tab.id;
    if (tab.kind === "browser") return "browser";
    if (tab.kind === "terminal") return "terminal";
    if (tab.kind === "agent" && tab.id) return `agent:${tab.id}`;
    return null;
  };
  const activeTabInPane = (p: CompanionPane): CompanionTab | null => {
    const visible = p.tabs.filter((t) => t.key !== MAIN_TAB || showMainTab);
    return visible.find((t) => t.key === p.active) ?? visible[0] ?? null;
  };
  const focusedCenterTab: CompanionTab | null = !companionHost ? null : (() => {
    const focused = companion.panes[companion.focus];
    if (focused && focused.region === "center") {
      const tab = activeTabInPane(focused);
      if (tab) return tab;
    }
    for (const p of companion.panes) {
      if (p.region !== "center") continue;
      const tab = activeTabInPane(p);
      if (tab) return tab;
    }
    return null;
  })();
  const focusedView = viewIdOfTab(focusedCenterTab);
  useEffect(() => {
    if (viewStore.endsWith(".anon") || !viewRestored.current) return;
    const key = `${viewStore}.active`;
    try {
      if (companionHost && focusedView) window.localStorage.setItem(key, focusedView);
      else if (!windowOpen) window.localStorage.removeItem(key);
    } catch {}
  }, [companionHost, focusedView, windowOpen, viewStore]);
  dockHostRef.current = companionHost;
  const prepareCompanionSource = (source: CompanionSource, state: Companion, onPlaced?: () => void): PreparedCompanionSource | null => {
    let tab: CompanionTab | null = null;
    let patch: PatchPresentation | undefined;
    let startUrl: string | undefined;
    let message: LinkedMessage | undefined;
    if (source.kind === "web") {
      if (!isDesktopApp()) return null;
      const web = companionWebSource(source.url, source.title);
      if (!web) return null;
      startUrl = web.url;
      tab = newWebTab(state, source.title ?? null);
    } else if (source.kind === "thread") {
      tab = makeThreadTab(source.scope, source.scopeId, source.rootId, source.title ?? null);
    } else if (source.kind === "message") {
      const link = source.link;
      if (link.task_id || link.room_kind) return null;
      message = link;
      if (link.agent_id) tab = makeTab("agent", link.agent_id, allAgents.find((agent) => agent.id === link.agent_id)?.name ?? link.author);
      else if (link.channel_id) tab = makeTab("channel", link.channel_id, link.channel_name);
    } else {
      tab = makeTab(source.kind, source.id, source.title ?? null, source.kind === "report" && source.canvas ? "canvas" : null);
      if (source.kind === "patch") patch = { uploadId: source.id, title: source.title, summary: source.summary };
    }
    if (!tab || !stageCompanionTab(state, tab)) return null;
    return { source, tab, ...(patch ? { patch } : {}), ...(startUrl ? { startUrl } : {}), ...(message ? { message } : {}), ...(onPlaced ? { onPlaced } : {}) };
  };
  const placePreparedSource = (prepared: PreparedCompanionSource, move: (state: Companion, key: string) => Companion | null) => {
    let landed = false;
    flushSync(() =>
      changeCompanion((current) => {
        if (prepared.tab.kind === "web" && prepared.tab.target && allTabs(current).some((tab) => tab.key !== prepared.tab.key && tab.kind === "web" && tab.target === prepared.tab.target)) return current;
        const existed = paneOf(current, prepared.tab.key) >= 0;
        const staged = stageCompanionTab(current, prepared.tab);
        if (!staged) return current;
        const next = move(staged, prepared.tab.key);
        if (!next || (next === staged && !existed) || paneOf(next, prepared.tab.key) < 0) return current;
        landed = true;
        return rehomeHiddenMain(next);
      }),
    );
    if (!landed) return false;
    prepared.onPlaced?.();
    if (prepared.patch) setPatchPresentations((current) => ({ ...current, [prepared.patch!.uploadId]: { scope: activeScope, presentation: prepared.patch! } }));
    if (prepared.startUrl) setWebStarts((current) => ({ ...current, [prepared.tab.key]: prepared.startUrl! }));
    if (prepared.message) {
      const request = cancelPendingNavigation();
      if (prepared.message.agent_id) setAgentMessageFocus({ agentId: prepared.message.agent_id, nonce: request.request, surface: "side" });
      setMessageJump({ link: prepared.message, current: request.current, tabKey: prepared.tab.key });
    }
    focusCompanionTabButton(prepared.tab.key);
    return true;
  };
  useEffect(() => {
    const onSource = (event: Event) => {
      const detail = (event as CustomEvent<CompanionSourceEvent>).detail;
      if (!detail) return;
      if (detail.type === "end") {
        sourceDrag.current = null;
        setDraggingTab(null);
        setDropHint(null);
        return;
      }
      if (!dockHostRef.current) return;
      const prepared = prepareCompanionSource(detail.source, companionRef.current, detail.onPlaced);
      if (!prepared) return;
      event.preventDefault();
      if (detail.type === "open") {
        placePreparedSource(prepared, (state, key) => moveTab(state, key, detail.center ? centerIndex(state) : sideIndex(state)));
        return;
      }
      if (detail.type === "drag") {
        sourceDrag.current = prepared;
        setDraggingTab(prepared.tab.key);
        setDropHint(null);
        return;
      }
      const holder = detail.trigger.closest<HTMLElement>("[data-companion-pane]");
      const value = Number(holder?.dataset.companionPane);
      const pane = Number.isInteger(value) && companionRef.current.panes[value] ? value : centerIndex(companionRef.current);
      setSourceMenu({ at: { x: detail.x, y: detail.y, pane, trigger: detail.trigger, canHere: true, canCenter: true }, prepared });
    };
    const onDragEnd = () => {
      if (!sourceDrag.current) return;
      sourceDrag.current = null;
      setDraggingTab(null);
      setDropHint(null);
    };
    window.addEventListener(COMPANION_SOURCE_EVENT, onSource);
    window.addEventListener("dragend", onDragEnd, true);
    return () => {
      window.removeEventListener(COMPANION_SOURCE_EVENT, onSource);
      window.removeEventListener("dragend", onDragEnd, true);
    };
  });
  const moveForPlacement = (state: Companion, key: string, placement: AgentTabPlacement | undefined): Companion => {
    if (placement === "left" || placement === "right" || placement === "bottom") {
      const panes = regionPanes(state, placement);
      const focused = state.panes[state.focus]?.region === placement ? state.focus : -1;
      const target = focused >= 0 ? focused : panes[panes.length - 1] ?? state.panes.length;
      return moveTab(state, key, target, undefined, placement);
    }
    const center = centerIndex(state);
    if (placement === "split_right" || placement === "split_down") {
      const pane = state.panes[center];
      if (!pane) return state;
      return moveTab(state, key, state.panes.length, undefined, "center", placement === "split_right" ? pane.column + 0.5 : pane.column);
    }
    return moveTab(state, key, placement === "center" ? center : state.focus);
  };
  const preparedAgentTarget = (target: AgentTabTarget, state: Companion): PreparedCompanionSource | null => {
    if (target.kind === "report" || target.kind === "quest" || target.kind === "agent" || target.kind === "channel") return prepareCompanionSource({ kind: target.kind, id: target.id!, title: target.title }, state);
    if (target.kind === "patch") return prepareCompanionSource({ kind: "patch", id: target.id!, title: target.title ?? "Git patch", summary: target.summary ?? "" }, state);
    if (target.kind === "web") return prepareCompanionSource({ kind: "web", url: target.url!, title: target.title }, state);
    let tab: CompanionTab | null = null;
    if (target.kind === "agentbrowser") tab = allAgents.some((agent) => agent.id === target.id) ? makeTab("agentbrowser", target.id!, target.title ?? null) : null;
    else if (target.kind === "terminal" && target.id) tab = newShellTab(target.id, target.title ?? null);
    else if (target.kind === "terminal") tab = makeTab("terminal", null, target.title ?? null);
    else if (target.kind === "browser") tab = makeTab("browser", null, target.title ?? null);
    if (!tab || !stageCompanionTab(state, tab)) return null;
    return { tab };
  };
  const existingAgentTargetKey = (target: AgentTabTarget, state: Companion): string | null => {
    if (target.kind === "tab") return target.id && paneOf(state, target.id) >= 0 ? target.id : null;
    if (target.kind === "terminal" && target.id) {
      const matches = allTabs(state).filter((tab) => tab.kind === "shell" && tab.target === target.id);
      const active = activeKey(state);
      return matches.length === 1 ? matches[0].key : matches.some((tab) => tab.key === active) ? active : null;
    }
    const kind = target.kind === "terminal" ? "terminal" : target.kind;
    if (kind === "web") {
      const matches = allTabs(state).filter((tab) => tab.kind === "web" && target.title && tab.title === target.title);
      return matches.length === 1 ? matches[0].key : null;
    }
    const tab = makeTab(kind, target.id ?? null, target.title ?? null);
    return tab && paneOf(state, tab.key) >= 0 ? tab.key : null;
  };
  useWorldEvent(
    useCallback(
      (event: WorldEvent) => {
        if (event.type !== "tabs.manage" || event.replayed || document.hidden || !document.hasFocus() || !dockHostRef.current || !me?.id) return;
        const command = parseAgentTabCommand(event.payload, me.id, String(event.payload.org_id ?? ""));
        if (!command) return;
        const state = companionRef.current;
        if (command.action === "list") {
          const entries = state.panes.flatMap((pane) => pane.tabs.map((tab) => ({ key: tab.key, label: tabLabel(tab), region: pane.region })));
          setTabList({ x: window.innerWidth / 2, y: Math.min(96, window.innerHeight / 4), trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null, entries });
          return;
        }
        const target = command.target!;
        if (command.action === "open") {
          const prepared = preparedAgentTarget(target, state);
          if (prepared) placePreparedSource(prepared, (current, key) => moveForPlacement(current, key, command.placement ?? "center"));
          return;
        }
        const key = existingAgentTargetKey(target, state);
        if (!key) return;
        if (command.action === "focus") {
          const pane = paneOf(state, key);
          if (pane >= 0) changeCompanion((current) => {
            const at = paneOf(current, key);
            if (at < 0) return current;
            const next = showTab(current, at, key);
            return next.panes[at].region === "center" || next.open ? next : { ...next, open: true };
          });
          focusCompanionTabButton(key);
          return;
        }
        if (key === MAIN_TAB) return;
        if (command.action === "close") {
          closeCompanionTab(key);
          return;
        }
        changeCompanion((current) => moveForPlacement(current, key, command.placement));
      },
      [me?.id, activeScope, allAgents],
    ),
  );
  const lastWindowSync = useRef<string>("");
  const railNavigation = useRef(false);
  useEffect(() => {
    const syncId = questRoomInMain ? `quest-main:${historyFocus?.taskId ?? ""}:${windowSyncNonce}` : viewTabForWindow ? `${viewTabForWindow.key}:${windowSyncNonce}` : "";
    if (lastWindowSync.current === syncId) return;
    lastWindowSync.current = syncId;
    if (questRoomInMain) {
      changeCompanion((c) => showMain(c));
      return;
    }
    if (!viewTabForWindow) return;
    setCenterHosted(true);
    const inPlace = railNavigation.current;
    railNavigation.current = false;
    if (inPlace) stashSplit();
    changeCompanion((c) => {
      if (inPlace) return rehomeHiddenMain(openInPlace(c, viewTabForWindow));
      const cols = centerColumns(c);
      const target = cols[0]?.[0] ?? centerIndex(c);
      return rehomeHiddenMain(openTab(c, viewTabForWindow, target));
    });
  }, [questRoomInMain, historyFocus?.taskId, viewTabForWindow, windowSyncNonce, changeCompanion]);
  openBesideRef.current = (kind, id, title) => {
    if (!companionHost || (companionOrigin.current && kind !== "patch") || (kind === "browser" && browserOpen)) return false;
    if (kind === "report" && windowKey === "reports" && reports?.id === id) return false;
    if (kind === "quest" && windowKey === "history" && historyFocus?.taskId === id) return false;
    const tab = makeTab(kind, id, title);
    if (!tab) return false;
    commitForeground(() => {
      setNotesOpen(false);
      changeCompanion((current) => openTab(current, tab, sideIndex(current)));
    }, cancelPendingNavigation());
    return true;
  };
  terminalBesideRef.current = (windowKey === "chat" || windowKey.startsWith("agent:")) && !terminalOpen;
  sideHostRef.current = !!reports || listsOpen || terminalFront || loka?.kind === "academy" || windowKey === "browser" || questRoomOpen;

  const closeDialog = useCallback(() => {
    const request = cancelPendingNavigation();
    clearMessageFocus();
    setAgentTabRequest(null);
    commitForeground(() => setDialog(null), request);
    setInjected(null);
    canvasRef.current?.focus();
  }, [cancelPendingNavigation, clearMessageFocus, commitForeground]);
  const closeReports = async () => {
    const request = cancelPendingNavigation();
    if (reportLeaveRequest.current && !(await reportLeaveRequest.current(request.current))) return;
    commitForeground(() => setReports(null), request);
  };
  const closeLists = () => {
    const request = cancelPendingNavigation();
    commitForeground(() => {
      setListsOpen(false);
      setTodoFocus(null);
      setFocusedList(undefined);
      if (worldLink?.kind === "list") updateWorldLink("list", null);
    }, request);
  };
  const closeBoard = useCallback(() => {
    const request = cancelPendingNavigation();
    commitForeground(() => {
      setBoard(false);
      setFocusedTeam(null);
      if (worldLink?.kind === "team") updateWorldLink("team", null);
      canvasRef.current?.focus();
    }, request);
  }, [cancelPendingNavigation, commitForeground, updateWorldLink, worldLink]);
  const openCreateAgent = useCallback(() => {
    void navigate({ kind: "surface", show: () => setCreatingAgent(true) });
  }, [navigate]);
  const onboardingStarted = useRef(false);
  useEffect(() => {
    if (!inside || !me?.onboarding || !canWrite || onboardingStarted.current) return;
    onboardingStarted.current = true;
    const request = cancelPendingNavigation();
    void worldApi
      .startOnboarding()
      .then(async ({ pending, agent_id }) => {
        if (!pending || !agent_id) return;
        const [list] = await Promise.all([refreshSnapshot(), reloadMe()]);
        const agent = list?.find((item) => item.id === agent_id);
        if (agent && request.current()) void navigate({ kind: "agent", id: agent.id, agent }, request);
      })
      .catch(() => {
        onboardingStarted.current = false;
      });
  }, [cancelPendingNavigation, inside, me?.onboarding, canWrite, refreshSnapshot, navigate, reloadMe]);

  const summonAssistant = (request?: NavigationRequest, keepConversations?: boolean) => navigate({ kind: "assistant", keepConversations }, request);

  const talkTarget = (): WorldAgent | null => {
    const open = dialog?.kind === "resident" ? allAgents.find((a) => a.id === dialog.id) : null;
    const near = focus?.kind === "resident" ? agents.find((a) => a.id === focus.id) : null;
    return open ?? near ?? assistant;
  };
  const [injected, setInjected] = useState<{ text: string; nonce: number; agentId: string } | null>(null);
  const talk = useHoldToTalk((text) => {
    if (!window.dispatchEvent(new CustomEvent(PRACTICE_VOICE, { detail: { text }, cancelable: true }))) return;
    const target = talkTarget();
    if (!target) {
      pushToast({ id: Date.now(), text: "Select an agent first" });
      return;
    }
    speech().warm("tts");
    const request = talkNavigation.current ?? cancelPendingNavigation();
    talkNavigation.current = null;
    commitForeground(() => {
      raiseLayer("agent");
      setDialog({ kind: "resident", id: target.id });
      setInjected({ text, nonce: Date.now(), agentId: target.id });
    }, request);
  });
  const voiceAgent = voiceAgentId ? agents.find((a) => a.id === voiceAgentId) ?? null : null;
  const minimiseCall = useCallback(() => callDispatch({ type: "minimise" }), []);
  const hangUpCall = useCallback(() => callDispatch({ type: "hang_up" }), []);
  const openQuickCall = (agentId: string, quickId: string) => {
    if (isCallOf(call, agentId, quickId)) {
      callDispatch({ type: "restore" });
      return;
    }
    primeLiveAudio();
    callDispatch({ type: "start", agentId, quickId });
  };
  useEffect(() => {
    if (call.quickId && !call.minimised && quick === false) hangUpCall();
  }, [call.quickId, call.minimised, quick, hangUpCall]);
  const openVoice = (id?: string, inChat = false) => {
    if (call.agentId && (!id || isCallOf(call, id, null))) {
      if (!inChat) restoreCall();
      else callDispatch({ type: "restore" });
      return;
    }
    const target = id ? agents.find((a) => a.id === id) ?? null : talkTarget();
    if (!target) {
      pushToast({ id: Date.now(), text: "Select an agent first" });
      return;
    }
    if (engineChoice() === "live") primeLiveAudio();
    callDispatch({ type: "start", agentId: target.id });
    if (!inChat) {
      const navigation = cancelPendingNavigation();
      closePanelsForNavigation(true, navigation);
      commitForeground(() => {
        raiseLayer("agent");
        setDialog({ kind: "resident", id: target.id });
      }, navigation);
      setWindowSyncNonce((n) => n + 1);
    }
  };
  const callAboutRef = useRef<(about: string) => void>(() => {});
  callAboutRef.current = (about) => {
    if (!mainId) {
      pushToast({ id: Date.now(), text: "Set up main agent first" });
      return;
    }
    const name = agents.find((a) => a.id === mainId)?.name ?? "your main agent";
    if (isCallOf(call, mainId, null)) {
      callDispatch({ type: "restore" });
      if (call.about !== about) pushToast({ id: Date.now(), text: `Already on a call with ${name}` });
      return;
    }
    const live = engineChoice() === "live";
    if (live) primeLiveAudio();
    callDispatch({ type: "start", agentId: mainId, about });
    if (!live) pushToast({ id: Date.now(), text: "Switch to Live to share view" });
  };
  useEffect(() => {
    const onCall = (e: Event) => {
      const about = readAbout((e as CustomEvent<unknown>).detail);
      if (about) callAboutRef.current(about);
    };
    window.addEventListener(CALL_ABOUT_EVENT, onCall);
    return () => window.removeEventListener(CALL_ABOUT_EVENT, onCall);
  }, []);
  const talkRef = useRef(talk);
  talkRef.current = talk;
  useEffect(() => {
    if (talk.error) pushToast({ id: Date.now(), text: talk.error ?? "" });
  }, [talk.error]);

  useEffect(() => {
    const typing = (el: EventTarget | null) => {
      const t = el as HTMLElement | null;
      return Boolean(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable));
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape" && talkRef.current.state !== "idle" && !escapeTaken(e)) {
        takeEscape(e);
        talkRef.current.cancel();
        return;
      }
      if (e.key.toLowerCase() !== "v" || e.altKey || e.metaKey || e.ctrlKey || e.repeat || typing(e.target) || !inside || !canWrite || otherMenu) return;
      e.preventDefault();
      talkNavigation.current = cancelPendingNavigation();
      talkRef.current.start();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "v") return;
      void talkRef.current.stop();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up);
    };
  }, [inside, canWrite, otherMenu]);

  const openNotesRef = useRef(openNotes);
  openNotesRef.current = openNotes;
  const summonRef = useRef(summonAssistant);
  summonRef.current = summonAssistant;
  useEffect(() => {
    if (!resumeMain.current || !mainId || me?.onboarding) return;
    resumeMain.current = false;
    void summonRef.current(undefined, false);
  }, [mainId, me?.onboarding]);

  const welcomed = () => {
    try {
      window.localStorage.setItem(WELCOMED_KEY, "1");
    } catch {}
  };
  const begin = () => {
    welcomed();
    setImmersive(true);
    engineRef.current?.begin();
    canvasRef.current?.focus();
  };
  const enterLoka = (then?: () => void) => {
    welcomed();
    setEntered(true);
    then?.();
  };
  const welcomeMain = mainId ? agents.find((a) => a.id === mainId) ?? null : null;
  const openWelcomeMain = () => enterLoka(welcomeMain ? () => openAgent(welcomeMain.id) : undefined);

  const startNamed = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = callMe.trim();
    if (!name) return;
    setNaming(true);
    const ok = await rename(name);
    setNaming(false);
    if (!ok) {
      setNameProblem("Use letters or numbers, up to 40 characters.");
      return;
    }
    openWelcomeMain();
  };

  const focusAgent = focus?.kind === "resident" ? agents.find((a) => a.id === focus.id) : null;

  const renderAgentDialog = (
    agent: WorldAgent,
    opts: { foreground: ConversationForeground; surface: ConversationSurface; onClose: () => void; key: string; onOpenAgent: (id: string) => void; embedded?: boolean; compact?: boolean; docked?: boolean; companionTabKey?: string; attach?: { on: string; off: string; read: () => MessageQuote | null } },
  ) => (
    <AgentDialog
      key={opts.key}
      renderQuick={(agentId) => (
        <QuickChatWindow
          embedded
          key={`quick:${agentId}`}
          agents={myAgents.filter((a) => a.id === agentId)}
          mentionAgents={agents}
          mainAgentId={agentId}
          meId={me?.id ?? null}
          initialAgentId={agentId}
          onOpenAgent={openAgent}
          onClose={NOOP}
          onBeginNavigation={cancelPendingNavigation}
          onNavigate={(show) => show()}
          call={{ quickId: call.quickId, minimised: call.minimised }}
          onCall={openQuickCall}
          onHangUp={hangUpCall}
          onCallSlot={onCallSlot}
        />
      )}
      attach={opts.attach}
      embedded={opts.embedded}
      compact={opts.compact}
      docked={opts.docked}
      companionTabKey={opts.companionTabKey}
      foreground={opts.foreground}
      surface={opts.surface}
      onClearMessageFocus={agentMessageFocus?.surface === opts.surface && agentMessageFocus.agentId === agent.id ? dismissMessageFocus : undefined}
      progress={progress}
      meId={me?.id ?? null}
      viewer={me ? { id: me.id, role: me.role } : null}
      isMain={agent.id === mainId}
      onMakeMain={async () => {
        await makeMain(agent.id);
        void refreshSnapshot();
      }}
      agent={agent}
      asides={asides}
      onAside={(sid) => setAsides((prev) => new Set(prev).add(sid))}
      agents={agents}
      onOpenAgent={opts.onOpenAgent}
      onNavigate={(select) => commitForeground(() => select())}
      onBeginNavigation={cancelPendingNavigation}
      onForked={(copy, request) => void navigate({ kind: "agent", id: copy.id, agent: copy }, request)}
      canInstall={isAdmin}
      onVoice={() => openVoice(agent.id, true)}
      onCallSlot={conversationIsForeground(opts.foreground, opts.surface) && agent.id === call.agentId && !call.quickId && !call.minimised && (!opts.compact || wide) ? onCallSlot : undefined}
      onAgentUpdated={(updated) => {
        storeAgent(updated);
        void refreshSnapshot();
      }}
      onHistory={(focus) => {
        if (focus?.taskId && !focus.sessionId) {
          void navigate({ kind: "quest", id: focus.taskId, agentId: agent.id, loaded: canWrite });
        } else {
          navigateSurface(() => {
            setHistory(agent.id);
            setHistoryFocus(focus ?? null);
          });
        }
      }}
      injected={injected}
      messageFocus={opts.surface === agentMessageFocus?.surface && agentMessageFocus.agentId === agent.id ? agentMessageFocus : undefined}
      requestedTab={opts.surface === "agent" && agentTabRequest?.agentId === agent.id ? agentTabRequest : undefined}
      onRequestedTabApplied={(nonce) => setAgentTabRequest((current) => current?.nonce === nonce ? null : current)}
      onVoiceSent={(id) => expectSpokenReply(`agent:${id}`)}
      access={agentAccess(agent)}
      onClose={opts.onClose}
    />
  );
  const agentAccess = (agent: WorldAgent) => ({
    read: canRead,
    use: canWrite && (isAdmin || agent.visibility === "public" || agent.owner_user_id === me?.id),
    manage: isAdmin || (canWrite && agent.owner_user_id === me?.id),
  });
  const chatAgents = agents
    .filter((a) => agentAccess(a).use)
    .sort((a, b) => {
      const rank = (x: WorldAgent) => (x.id === mainId ? 0 : x.status === "waiting" || x.status === "error" ? 1 : x.owner_user_id === me?.id ? 2 : 3);
      return rank(a) - rank(b) || a.name.localeCompare(b.name);
    });
  chatAgentsRef.current = chatAgents;
  const restoreCall = () => {
    const id = call.agentId;
    if (!id) return;
    callDispatch({ type: "restore" });
    if (callSlot?.isConnected) return;
    if (call.quickId) {
      if (quick === false) commitForeground(() => setQuick({ agentId: id, sessionId: call.quickId ?? undefined }));
      return;
    }
    if (sideAgent?.id === id && wide && companion.open && companion.panes[0]?.active !== CHAT_TAB) {
      changeCompanion((c) => showTab(c, 0, CHAT_TAB));
      return;
    }
    const shown = (sideAgent?.id === id && wide) || (dialog?.kind === "resident" && dialog.id === id && !reports && !listsOpen && !terminalFront);
    if (shown) return;
    if (wide && (reports || listsOpen || terminalFront || loka?.kind === "academy" || questRoomOpen) && side.open && chatAgents.some((a) => a.id === id)) setSide({ id, open: true, auto: side.auto });
    else openAgent(id);
  };
  sideFrom.current = reports || listsOpen || terminalFront || loka?.kind === "academy" || questRoomOpen || windowKey === "browser" ? null : lowerWindow === "agent" ? dialogAgent?.id ?? null : lowerWindow === "chat" ? chatLast.agentId : null;
  const sideAim = sideTarget(side.id);
  const sideChannelId = side.open && sideAim?.kind === "channel" && channelList.some((c) => c.id === sideAim.id) ? sideAim.id : null;
  const sideChannel = sideChannelId ? channelList.find((c) => c.id === sideChannelId) ?? null : null;
  const sideAgent = side.open && !sideChannelId ? chatAgents.find((a) => a.id === side.id) ?? chatAgents.find((a) => a.id === mainId) ?? chatAgents[0] ?? null : null;
  const sideValue = sideChannel ? channelSide(sideChannel.id) : sideAgent?.id ?? null;
  const sidePickerChannels = sideChannel && !sideChannels.some((channel) => channel.id === sideChannel.id) ? [...sideChannels, sideChannel] : sideChannels;
  const sideToggle = chatAgents.length ? (
    <button
      type="button"
      onClick={() => {
        cancelPendingNavigation();
        if (!wideScreen) {
          if (narrowSide) {
            setNarrowSide(false);
            return;
          }
          if (!side.open) showSideChat(sideAgent?.id ?? side.id, true);
          changeCompanion((c) => showTab(c, 0, CHAT_TAB));
          setNarrowSide(true);
          return;
        }
        showSideChat(sideAgent?.id ?? side.id, !side.open);
        if (!side.open) changeCompanion((c) => showTab(c, 0, CHAT_TAB));
      }}
      aria-pressed={wideScreen ? side.open : narrowSide}
      aria-label={(wideScreen ? side.open : narrowSide) ? "Hide agent chat" : "Talk to an agent here"}
      title={side.open ? "Hide agent chat" : "Talk to an agent while you read"}
      className={cn(CHUNKY, "inline-flex h-10 items-center gap-1.5 px-3 text-w-sm font-semibold sm:px-3.5", (wideScreen ? side.open : narrowSide) ? "bg-w-lemon" : "bg-w-card hover:bg-w-sand")}
    >
      <ChatCircleDots size={14} weight="bold" /> <span className="max-sm:sr-only">Chat</span>
    </button>
  ) : null;
  const talkAgent = terminalTalk ? chatAgents.find((a) => a.id === terminalTalk) ?? null : null;
  const terminalTalkNote = talkAgent ? (
    <>
      <span className="min-w-0 flex-1">The command is quoted in {talkAgent.name}&apos;s chat, ready to ask about it.</span>
      <button type="button" onClick={() => openAgent(talkAgent.id)} className={BTN_SECONDARY_SM}>
        <ChatCircleDots size={14} weight="bold" />
        Talk to {talkAgent.name}
      </button>
    </>
  ) : undefined;
  const terminalAttach = {
    on: "Sends your terminal selection, or its last lines",
    off: "Terminal not sent",
    read: () => terminalReader.current?.() ?? null,
  };
  const conversationUncovered = !proOpen && !paletteOpen && !shortcutsOpen && !notesOpen;
  const conversationTop = !conversationUncovered ? "covered" : workbench ? "workbench" : windowKey;
  const conversationForeground: ConversationForeground = { documentVisible, top: conversationTop, wide };
  const blurOnEscape = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (e.key === "Escape" && el.matches("input, textarea, select, [contenteditable='true']")) {
      takeEscape(e);
      el.blur();
    }
  };
  const sideClass = cn(WINDOW, "pointer-events-auto relative flex shrink-0 origin-right flex-col overflow-hidden will-change-transform group-data-[app]/app:border-l-2 group-data-[app]/app:border-w-line", sidePane.custom ? "w-[var(--pane-w)]" : "w-[24rem] xl:w-[28rem] 2xl:w-[32rem]", "max-lg:shadow-[-16px_0_40px_-16px_rgb(0_0_0/0.4)] max-sm:w-full max-sm:border-l-0");
  const leftClass = cn(WINDOW, "pointer-events-auto hidden shrink-0 origin-left flex-col overflow-hidden will-change-transform group-data-[app]/app:border-r-2 group-data-[app]/app:border-w-line lg:flex", leftPane.custom ? "w-[var(--pane-w)]" : "w-[22rem] xl:w-[24rem]");
  const bottomClass = cn(WINDOW, "pointer-events-auto flex min-h-0 min-w-0 overflow-hidden group-data-[app]/app:border-t-2 group-data-[app]/app:border-w-line");
  const railToggle = (
    <button
      type="button"
      onClick={() => {
        cancelPendingNavigation();
        showSideChat(side.id, !workspaceLayout.chat);
      }}
      aria-pressed={workspaceLayout.chat}
      aria-label={workspaceLayout.chat ? "Hide the chat" : "Show the chat"}
      title={workspaceLayout.chat ? "Hide the chat" : "Show the room and your agents"}
      className={cn(CHUNKY, "hidden h-10 items-center gap-1.5 px-3.5 text-w-sm font-semibold lg:inline-flex", workspaceLayout.chat ? "bg-w-lemon" : "bg-w-card hover:bg-w-sand")}
    >
      <ChatCircleDots size={14} weight="bold" /> Chat
    </button>
  );
  const renderRailAgent = (agent: WorldAgent) =>
    renderAgentDialog(agent, {
      key: `side:${agent.id}`,
      embedded: true,
      compact: true,
      surface: "side",
      foreground: { ...conversationForeground, sideMounted: true },
      onClose: () => {
        cancelPendingNavigation();
        showSideChat(agent.id, false);
      },
      onOpenAgent: (id) => (chatAgents.some((a) => a.id === id) ? showWorkspaceChat("chat", id) : openAgent(id)),
    });
  const showWorkspaceChat = (pane: ChatPane, agentId?: string) => {
    cancelPendingNavigation();
    if (agentId) setSide({ id: agentId, open: true, auto: side.auto });
    changeWorkspace({ rail: pane, chat: true });
  };
  workspaceQuoteRef.current = () => {
    if (inWorkspace) changeWorkspace({ rail: "chat", chat: true });
  };
  const ownWorkspace = Boolean(railDetail && me?.id && railDetail.report.owner_user_id === me.id);
  const callAboutWorkspace =
    inWorkspace && ownWorkspace && mainId && reportsId
      ? () => {
          showWorkspaceChat("chat", mainId);
          window.dispatchEvent(new CustomEvent(CALL_ABOUT_EVENT, { detail: { about: `report:${reportsId}` } }));
        }
      : null;
  const renderRailChannel = (channelId: string, readOnly: boolean) => (
    <ChatPanel
      key={`room:${channelId}`}
      compact
      locked
      meId={me?.id ?? null}
      agents={agents}
      teams={worldTeams}
      canPost={canWrite && !readOnly}
      initialChannel={channelId}
      initialAgent={null}
      talkable={chatAgents}
      mainId={mainId}
      renderAgent={(agent, nav) =>
        renderAgentDialog(agent, { key: `room:${agent.id}`, embedded: true, foreground: nav.foreground, surface: "chat", onClose: nav.back, onOpenAgent: nav.open })
      }
      foreground={{ ...conversationForeground, top: windowKey === "reports" ? "chat" : conversationForeground.top }}
      onClose={() => showSideChat(side.id, false)}
      onOpenAgent={openAgent}
      onUnreadChange={() => {
        loadChatUnread();
        loadNotes();
      }}
      agentUnread={notes.by_agent}
      onSelect={({ agentId }) => {
        if (agentId) showWorkspaceChat("chat", agentId);
      }}
    />
  );
  const renderSideChannel = (channelId: string) => (
    <ChatPanel
      key={`side-channel:${channelId}`}
      compact
      docked
      meId={me?.id ?? null}
      agents={agents}
      teams={worldTeams}
      canPost={canWrite}
      initialChannel={channelId}
      initialAgent={null}
      talkable={chatAgents}
      mainId={mainId}
      renderAgent={(agent, nav) =>
        renderAgentDialog(agent, { key: `side-room:${agent.id}`, embedded: true, foreground: nav.foreground, surface: "chat", onClose: nav.back, onOpenAgent: nav.open })
      }
      foreground={conversationForeground}
      onClose={() => showSideChat(side.id, false)}
      onOpenAgent={openAgent}
      onUnreadChange={() => {
        loadChatUnread();
        loadNotes();
      }}
      agentUnread={notes.by_agent}
      onSelect={({ agentId, channelId: selectedChannelId, channel }) => {
        if (agentId) {
          if (agentId === sideValue || !chatAgents.some((agent) => agent.id === agentId)) return;
          cancelPendingNavigation();
          setSide({ id: agentId, open: true, auto: side.auto });
          return;
        }
        if (!selectedChannelId || selectedChannelId === channelId || !channel) return;
        setChannelList((current) => current.some((item) => item.id === channel.id) ? current : [...current, channel]);
        cancelPendingNavigation();
        setSide({ id: channelSide(selectedChannelId), open: true, auto: side.auto });
      }}
    />
  );
  const openTabHere = (tab: CompanionTab | null, pane?: number) => {
    if (!tab) return;
    cancelPendingNavigation();
    if (wide && (pane === undefined || pane < 0 || companionRef.current.panes[pane]?.region === "center")) {
      setCenterHosted(true);
    }
    changeCompanion((current) => rehomeHiddenMain(openTab(current, tab, pane !== undefined && pane >= 0 ? pane : centerIndex(current))));
  };
  newTabReady.current = !!me && canRead && !workbench;
  tabShortcut.current = (action, newTab) => {
    if (action === "newTab") return newTab();
    if (action === "browserTab") return openTabHere(newWebTab(companionRef.current));
    if (action === "terminalTab") {
      const device = terminalDevices[0];
      if (device) openTabHere(newShellTab(device.id, `Terminal on ${device.name}`));
      else runTerminalCommand({ dock: "window" });
      return;
    }
    if (action === "closeTab") {
      const key = activeKey(companionRef.current);
      if (key && key !== MAIN_TAB) closeCompanionTab(key);
      return;
    }
    const last = closedTabs.current[closedTabs.current.length - 1];
    if (!last) return;
    closedTabs.current = closedTabs.current.slice(0, -1);
    changeCompanion((c) => rehomeHiddenMain(openTab(c, last)));
  };
  const renderDockChannel = (channelId: string, tabKey: string) => (
    <ChatPanel
      key={`dock-channel:${channelId}`}
      companionTabKey={tabKey}
      compact
      docked
      meId={me?.id ?? null}
      agents={agents}
      teams={worldTeams}
      canPost={canWrite}
      initialChannel={channelId}
      initialAgent={null}
      talkable={chatAgents}
      mainId={mainId}
      renderAgent={(agent, nav) =>
        renderAgentDialog(agent, { key: `dock-room:${channelId}:${agent.id}`, embedded: true, foreground: nav.foreground, surface: "chat", onClose: nav.back, onOpenAgent: nav.open })
      }
      foreground={conversationForeground}
      onClose={() => closeCompanionTab(tabKey)}
      onOpenAgent={openAgent}
      onUnreadChange={() => {
        loadChatUnread();
        loadNotes();
      }}
      agentUnread={notes.by_agent}
      onSelect={({ agentId, channelId: picked, channel }) => {
        if (agentId) return openTabHere(makeTab("agent", agentId, allAgents.find((a) => a.id === agentId)?.name ?? null));
        if (!picked || picked === channelId) return;
        if (channel) setChannelList((current) => (current.some((item) => item.id === channel.id) ? current : [...current, channel]));
        openTabHere(makeTab("channel", picked, channel ? channelLabel(channel) : null));
      }}
    />
  );
  const newTabChoices = (pane: number): NewTabChoice[] => {
    const target = pane >= 0 ? pane : centerIndex(companion);
    const into = (tab: CompanionTab | null) => () => openTabHere(tab, target);
    const mine = chatAgents;
    const web = newWebTab(companion);
    const named = new Map<string, number>();
    for (const agent of mine) named.set(agent.name, (named.get(agent.name) ?? 0) + 1);
    const agentDetail = (agent: WorldAgent) => (agent.id === mainId ? "Main" : (named.get(agent.name) ?? 0) > 1 ? `@${agent.slug}` : null);
    const rooms = sideChannels;
    const views: NewTabChoice[] = [
      ...(canRead ? [{ key: "view:quests", group: "Views", label: "Quests", icon: <SLOT_ICONS.Quests size={14} weight="bold" />, run: into(makeViewTab("quests")) }] : []),
      ...(canRead ? [{ key: "view:chat", group: "Views", label: "Chat", icon: <SLOT_ICONS.Chat size={14} weight="bold" />, run: into(makeViewTab("chat")) }] : []),
      ...(canWrite ? [{ key: "view:lists", group: "Views", label: "Lists", icon: <SLOT_ICONS.Lists size={14} weight="bold" />, run: into(makeViewTab("lists")) }] : []),
      ...(canRead ? [{ key: "view:pages", group: "Views", label: "Pages", icon: <SLOT_ICONS.Reports size={14} weight="bold" />, run: into(makeViewTab("pages")) }] : []),
      ...(canRead ? [{ key: "view:workspaces", group: "Views", label: "Workspaces", icon: <SLOT_ICONS.Workspace size={14} weight="bold" />, run: into(makeViewTab("workspaces")) }] : []),
      ...(canWrite ? [{ key: "view:quick", group: "Views", label: "Quick chat", icon: <SLOT_ICONS.Quick size={14} weight="bold" />, run: into(makeViewTab("quick")) }] : []),
      ...(canWrite ? [{ key: "view:workshop", group: "Views", label: "Workshop", icon: <SLOT_ICONS.Workshop size={14} weight="bold" />, run: into(makeViewTab("workshop")) }] : []),
      ...(canRead ? [{ key: "view:academy", group: "Views", label: "Academy", icon: <BookOpenText size={14} weight="bold" />, run: into(makeViewTab("academy")) }] : []),
      ...(me ? [{ key: "view:settings", group: "Views", label: "Settings", icon: <GearSix size={14} weight="bold" />, run: into(makeViewTab("settings")) }] : []),
    ];
    const recent = recentAgents.current.filter((id) => id !== mainId).map((id) => chatAgents.find((agent) => agent.id === id)).filter((agent): agent is WorldAgent => !!agent);
    const quick = [...chatAgents.filter((agent) => agent.id === mainId), ...recent, ...chatAgents.filter((agent) => agent.id !== mainId && !recent.includes(agent))].slice(0, 3);
    const firstShell = terminalDevices[0];
    const suggested: NewTabChoice[] = [
      ...quick.map((agent) => ({ key: `top:agent:${agent.id}`, group: "Suggested", label: agent.name, icon: <AgentFace agent={agent} size={16} />, detail: agent.id === mainId ? "Main" : "Recent", run: into(makeTab("agent", agent.id, agent.name)) })),
      ...(web ? [{ key: "top:web", group: "Suggested", label: "Browser", icon: <Globe size={14} weight="bold" />, detail: isDesktopApp() ? null : "Mac app", run: into(web) }] : []),
      ...(firstShell ? [{ key: "top:shell", group: "Suggested", label: "Terminal", icon: <TerminalWindow size={14} weight="bold" />, detail: terminalDevices.length > 1 ? firstShell.name : null, run: into(newShellTab(firstShell.id, `Terminal on ${firstShell.name}`)) }] : []),
      ...views.filter((view) => view.key === "view:chat" || view.key === "view:workspaces" || view.key === "view:workshop").map((view) => ({ ...view, key: `top:${view.key}`, group: "Suggested" })),
    ];
    return [
      ...suggested,
      ...mine.map((agent) => ({ key: `agent:${agent.id}`, group: "Agents", label: agent.name, icon: <AgentFace agent={agent} size={16} />, detail: agentDetail(agent), run: into(makeTab("agent", agent.id, agent.name)) })),
      ...rooms.filter((channel) => channel.kind !== "dm").map((channel) => ({ key: `channel:${channel.id}`, group: "Channels", label: channelLabel(channel), icon: <Hash size={13} weight="bold" />, run: into(makeTab("channel", channel.id, channelLabel(channel))) })),
      ...rooms.filter((channel) => channel.kind === "dm").map((channel) => ({ key: `channel:${channel.id}`, group: "Direct messages", label: channelLabel(channel), icon: <UserIcon size={14} weight="bold" />, run: into(makeTab("channel", channel.id, channelLabel(channel))) })),
      ...terminalDevices.map((device) => ({ key: `shell:${device.id}`, group: "Terminals", label: device.name, icon: <TerminalWindow size={14} weight="bold" />, detail: "New shell", run: into(newShellTab(device.id, `Terminal on ${device.name}`)) })),
      ...(web ? [{ key: "web", group: "Browser", label: "New browser tab", icon: <Globe size={14} weight="bold" />, detail: isDesktopApp() ? null : "Mac app", run: into(web) }] : []),
      ...mine.filter((agent) => agent.runner_id).map((agent) => ({ key: `agentbrowser:${agent.id}`, group: "Agent browsers", label: `${agent.name}'s browser`, icon: <BrowserIcon size={14} weight="bold" />, detail: agentDetail(agent), run: into(makeTab("agentbrowser", agent.id, `${agent.name}'s browser`)) })),
      ...views,
    ];
  };
  const withRail = (panel: React.ReactNode) => (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1">{panel}</div>
      <AnimatePresence initial={false}>
      {railOpen && (
        <motion.div key="rail" {...SIDE_DRAWER_MOTION} className="hidden min-h-0 shrink-0 justify-end overflow-hidden lg:flex">
        <PaneResizer pane={sidePane} edge="left" label="Resize the room" className="mx-1.5 hidden group-data-[app]/app:mx-0 lg:block" />
        <motion.aside {...SIDE_CONTENT_MOTION} style={sidePane.style} aria-label="Workspace room" onKeyDown={blurOnEscape} className={sideClass}>
          <WorkspaceRail
            detail={railDetail}
            pane={chatPane(workspaceLayout.rail)}
            onPane={showWorkspaceChat}
            agentId={side.id}
            agents={agents}
            talkable={chatAgents}
            mainId={mainId}
            agentUnread={notes.by_agent}
            meId={me?.id ?? null}
            renderChannel={renderRailChannel}
            renderAgent={renderRailAgent}
            onOpenAgent={openAgent}
            onOpenSession={(sessionId, agentId) => {
              commitForeground(() => {
                setHistory(agentId);
                setHistoryFocus({ sessionId });
              });
            }}
            onOpenQuest={(id) => void navigate({ kind: "quest", id })}
            onClose={() => {
              cancelPendingNavigation();
              showSideChat(side.id, false);
            }}
          />
        </motion.aside>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
  const paneSelections = useRef(new Map<string, { id: string; collection: "reports" }>());
  const paneSelection = (id: string) => {
    const known = paneSelections.current.get(id);
    if (known) return known;
    const made = { id, collection: "reports" as const };
    paneSelections.current.set(id, made);
    return made;
  };
  const clearViewFlag = (key: string) => {
    commitForeground(() => {
      if (key === "view:chat") {
        setChatOpen(false);
        setChatChannel(null);
        setChatAgent(null);
      } else if (key === "view:lists") {
        setListsOpen(false);
        setTodoFocus(null);
        setFocusedList(undefined);
      } else if (key === "view:pages" || key === "view:workspaces") {
        setReports(null);
      } else if (key === "view:quests") {
        setBoard(false);
        setFocusedTeam(null);
      } else if (key === "view:settings") setYouOpen(false);
      else if (key === "view:quick") setQuick(false);
      else if (key === "view:workshop") setFolderShop(false);
      else if (key === "view:academy") setLoka(null);
      else if (key === "browser") setBrowserOpen(false);
      else if (key === "terminal") moveTerminal("cover");
      else if (key.startsWith("agent:")) {
        clearMessageFocus();
        setAgentTabRequest(null);
        setDialog(null);
      }
    });
  };
  const closeCompanionTabs = (keys: string[]) => {
    const targets = keys.filter((k) => k !== MAIN_TAB);
    if (!targets.length) return;
    const all = allTabs(companionRef.current);
    const closingList = targets.map((k) => all.find((t) => t.key === k)).filter((t): t is CompanionTab => Boolean(t));
    for (const closing of closingList) {
      if (closing.kind !== "patch") closedTabs.current = [...closedTabs.current.filter((t) => t.key !== closing.key), closing].slice(-12);
    }
    const current = companionRef.current;
    let next = current;
    for (const k of targets) next = closeTab(next, k);
    if (!showMainTab) next = rehomeHiddenMain(next);
    next = promoteToCenter(next, showMainTab);
    const nextCenterCount = centerTabsCount(next, showMainTab);
    changeCompanion(() => next);
    setWebStarts((current) => {
      const copy = { ...current };
      let changed = false;
      for (const k of targets) {
        if (k in copy) {
          delete copy[k];
          changed = true;
        }
      }
      return changed ? copy : current;
    });
    for (const closing of closingList) {
      if (closing.kind === "web" && isDesktopApp()) {
        const slot = webSlot(closing);
        if (slot !== null) void import("@/lib/desktop").then((m) => m.browserApi.close(slot)).catch(() => {});
      }
      if (closing.kind === "shell") {
        const live = new Set(shellIds(companionRef.current).filter((id) => !targets.includes(`shell:${id}`)));
        void import("./terminal").then((m) => m.releaseEmbedTerminals("dock", live));
      }
      if (closing.key.startsWith("patch:")) {
        const id = closing.key.slice(6);
        setPatchPresentations((current) => {
          if (!(id in current)) return current;
          const copy = { ...current };
          delete copy[id];
          return copy;
        });
      }
    }
    if (nextCenterCount === 0 && companionHost) {
      closeAllWindows();
      return;
    }
    if (nextCenterCount > 0 && companionHost) setCenterHosted(true);
    const activeWindowTab = viewTabForWindow?.key;
    if (activeWindowTab && targets.includes(activeWindowTab)) {
      lastWindowSync.current = "";
      commitForeground(() => clearViewFlag(activeWindowTab));
    }
  };
  const closeCompanionTab = (key: string) => {
    if (key === MAIN_TAB) {
      closeWindow();
      return;
    }
    closeCompanionTabs([key]);
  };
  const keptShells = (tabs: CompanionTab[], shown: CompanionTab | null, onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>) =>
    tabs
      .filter((tab) => tab.kind === "shell" && tab.id && tab.target)
      .map((tab) => (
        <div key={`shell:${tab.key}`} data-companion onKeyDown={onKeyDown} aria-hidden={tab.key !== shown?.key || undefined} className={cn("min-h-0 min-w-0 flex-1 flex-col", tab.key === shown?.key ? "flex" : "hidden")}>
          {renderCompanionTab(tab)}
        </div>
      ));
  const keptViews = (tabs: CompanionTab[], shown: CompanionTab | null, region: DockRegion, paneIndex: number, onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>) =>
    tabs
      .filter((tab) => tab.key === "view:chat")
      .map((tab) => (
        <div key={`kept:${tab.key}`} data-companion onKeyDown={onKeyDown} aria-hidden={tab.key !== shown?.key || undefined} inert={tab.key !== shown?.key ? true : undefined} className={cn("min-h-0 min-w-0 flex-1 flex-col", tab.key === shown?.key ? "flex" : "hidden")}>
          {renderCompanionTab(tab, region, paneIndex)}
        </div>
      ));
  const renderCompanionTab = (tab: CompanionTab, region: DockRegion = "right", paneIndex = 0) => {
    const isFocusedPane = companion.focus === paneIndex && tabShown(companion, tab.key);
    const closeThis = isFocusedPane ? () => closeCompanionTab(tab.key) : NOOP;
    if (tab.kind === "view" && isViewId(tab.id)) {
      const v = tab.id;
      if (v === "chat")
        return (
          <ChatPanel
            key="view:chat"
            meId={me?.id ?? null}
            agents={agents}
            teams={worldTeams}
            canPost={canWrite}
            initialChannel={chatChannel ?? (chatAgent ? null : chatLast.channelId)}
            initialAgent={
              chatChannel
                ? null
                : chatAgent ?? (chatLast.agentId && chatAgents.some((a) => a.id === chatLast.agentId) ? chatLast.agentId : chatLast.channelId ? null : mainId)
            }
            onSelect={rememberChat}
            onNavigate={(target, request) => void navigate(target, request)}
            onBeginNavigation={cancelPendingNavigation}
            talkable={chatAgents}
            mainId={mainId}
            renderAgent={(agent, nav) =>
              renderAgentDialog(agent, { key: `chat:${agent.id}`, embedded: true, foreground: nav.foreground, surface: "chat", onClose: nav.back, onOpenAgent: nav.open })
            }
            foreground={{ ...conversationForeground, top: isFocusedPane ? "chat" : "covered" }}
            onClose={closeThis}
            onClearMessageFocus={dismissMessageFocus}
            onOpenAgent={openAgent}
            onUnreadChange={() => {
              loadChatUnread();
              loadNotes();
            }}
            agentUnread={notes.by_agent}
            focusAgent={chatFocus}
            focusChannel={chatChannelFocus}
          />
        );
      if (v === "lists")
        return (
          <ListsPanel
            key="view:lists"
            active={isFocusedPane}
            items={items}
            agents={agents}
            meId={me?.id ?? null}
            canWrite={canWrite}
            focusId={worldLink?.kind === "list" ? worldLink.id : null}
            initialFocus={focusedList}
            onFocusChange={(id) => updateWorldLink("list", id)}
            todoFocus={todoFocus}
            onNavigateList={(item, request) => item ? void navigate({ kind: "list", id: item.id, item }, request) : navigateSurface(() => setListsOpen(true), true)}
            onNavigateTodo={(todo) => void navigate({ kind: "todo", id: todo.id, todo })}
            onBeginNavigation={cancelPendingNavigation}
            sideToggle={region === "center" ? sideToggle : undefined}
            onClose={closeThis}
            onChanged={() => void refreshItems()}
          />
        );
      if (v === "pages")
        return (
          <ReportsPanel
            key="view:pages"
            agents={agents}
            meId={me?.id ?? null}
            canWrite={canWrite}
            selection={pagesReport}
            leaveRequest={isFocusedPane ? reportLeaveRequest : undefined}
            onNavigate={(selection, request) => {
              if (selection.collection === "workspaces" || selection.workspace) {
                void navigate({ kind: "report", ...selection }, request);
                return;
              }
              commitForeground(() => {
                setPagesReport({ ...selection, collection: "reports" });
                setReports({ ...selection, collection: "reports" });
              }, request);
            }}
            onBeginNavigation={cancelPendingNavigation}
            onNotice={(text) => pushToast({ id: Date.now(), kind: "report.access", text })}
            sideToggle={region === "center" ? sideToggle : undefined}
            onClose={closeThis}
            onOpenAgent={openAgent}
          />
        );
      if (v === "workspaces") {
        const panel = (
          <ReportsPanel
            key="view:workspaces"
            agents={agents}
            meId={me?.id ?? null}
            canWrite={canWrite}
            selection={workspacesReport}
            workspace={{
              channel: railDetail && !railDetail.report.task_id ? (railDetail.report.channel_id ?? null) : null,
              onShowChannel: () => showWorkspaceChat("room"),
              onCall: callAboutWorkspace,
              onDetail: setWorkspaceDetail,
              summary: inWorkspace ? (
                <WorkspaceSummary
                  detail={railDetail}
                  agents={agents}
                  meId={me?.id ?? null}
                  onOpenAgent={openAgent}
                  onOpenSession={(sessionId, agentId) => {
                    commitForeground(() => {
                      setHistory(agentId);
                      setHistoryFocus({ sessionId });
                    });
                  }}
                  onOpenQuest={(id) => void navigate({ kind: "quest", id })}
                  onShowRoom={() => showWorkspaceChat("room")}
                />
              ) : null,
            }}
            leaveRequest={isFocusedPane ? reportLeaveRequest : undefined}
            onNavigate={(selection, request) => {
              if (selection.collection === "reports" && !selection.workspace) {
                void navigate({ kind: "report", ...selection }, request);
                return;
              }
              commitForeground(() => {
                setWorkspacesReport({ ...selection, collection: "workspaces" });
                setReports({ ...selection, collection: "workspaces" });
              }, request);
            }}
            onBeginNavigation={cancelPendingNavigation}
            onNotice={(text) => pushToast({ id: Date.now(), kind: "report.access", text })}
            sideToggle={inWorkspace ? railToggle : region === "center" ? sideToggle : undefined}
            onClose={closeThis}
            onOpenAgent={openAgent}
          />
        );
        return inWorkspace ? withRail(panel) : panel;
      }
      if (v === "quests")
        return (
          <Board
            key="view:quests"
            active={isFocusedPane}
            view={board || lastBoardView}
            onViewChange={(view) => {
              setLastBoardView(view);
              navigateSurface(() => setBoard(view));
            }}
            teamFocus={worldLink?.kind === "team" ? worldLink.id : null}
            focusedTeam={focusedTeamRecord}
            teams={worldTeams}
            onTeamFocus={(id) => id ? void navigate({ kind: "team", id }) : navigateSurface(() => setBoard("teams"))}
            agents={agents}
            archived={archivedAgents}
            viewer={me ? { id: me.id, role: me.role } : null}
            places={items.filter((i) => i.kind === "building" || i.kind === "decoration" || i.kind === "critter")}
            onVisitPlace={(id) => {
              navigateSurface(() => {
                const ok = engineRef.current?.walkToPlacement(id) ?? false;
                canvasRef.current?.focus();
                if (!ok) pushToast({ id: Date.now(), text: "No space on the map" });
              });
            }}
            onClose={closeThis}
            canCreate={canWrite}
            onCreate={openCreateAgent}
            onNewQuest={assistant ? () => openAgent(assistant.id, undefined, "work") : undefined}
            onOpen={openAgent}
            onOpenQuest={(task) => void navigate({ kind: "quest", id: task.id, agentId: task.assigned_agent_id, loaded: canWrite })}
            onVisit={(id) => {
              navigateSurface(() => {
                engineRef.current?.walkTo({ kind: "resident", id });
                canvasRef.current?.focus();
              });
            }}
          />
        );
      if (v === "settings")
        return (
          <YouPanel
            key={`view:settings:${focusSection?.at ?? 0}`}
            me={me}
            assistant={assistant}
            voiceReplies={voiceReplies}
            onToggleVoice={toggleVoiceReplies}
            onRename={rename}
            onStatus={setStatus}
            onNewArt={setNewArt}
            onBeforeBigWork={setBeforeBigWork}
            onOpenAssistant={() => void summonAssistant()}
            controlPlane={controlPlane}
            focusSection={focusSection}
            wide
            onNavigate={(select) => commitForeground(() => select())}
            onOpenPro={() => showAuxiliary(() => setProOpen(true))}
            onClose={closeThis}
          />
        );
      if (v === "quick")
        return (
          <QuickChatWindow
            key={`view:quick:${quick ? `${quick.agentId ?? ""}:${quick.sessionId ?? ""}` : ""}`}
            embedded={!isFocusedPane}
            agents={myAgents}
            mentionAgents={agents}
            mainAgentId={assistant?.id ?? null}
            meId={me?.id ?? null}
            initialAgentId={quick ? quick.agentId ?? null : null}
            initialSessionId={quick ? quick.sessionId ?? null : null}
            onOpenAgent={openAgent}
            onClose={closeThis}
            onBeginNavigation={cancelPendingNavigation}
            onNavigate={(show, request) => void navigate({ kind: "surface", show, preservePanels: true }, request)}
            call={{ quickId: call.quickId, minimised: call.minimised }}
            onCall={openQuickCall}
            onHangUp={hangUpCall}
            onCallSlot={onCallSlot}
          />
        );
      if (v === "workshop")
        return (
          <FolderWorkshop
            key="view:workshop"
            agents={agents}
            meId={me?.id ?? null}
            onClose={closeThis}
            onHistory={() => navigateSurface(() => {
              setFolderShop(false);
              setHistory(null);
            })}
          />
        );
      if (v === "academy") {
        const academyTarget = loka?.kind === "academy" ? loka : lastAcademy;
        return (
          <AcademySheet
            key="view:academy"
            meId={me?.id ?? null}
            target={academyTarget}
            initialTab={academyTarget.tab}
            waitingOn={waitingOn}
            agents={agents}
            onOpenAgent={openAgent}
            onFix={fixRefusal}
            onNavigate={() => cancelPendingNavigation().request}
            navigationCurrent={navigationRequest.current}
            onClose={closeThis}
          />
        );
      }
      return null;
    }
    if (tab.kind === "thread" && tab.id && tab.target) {
      if (tab.target.startsWith("channel:")) {
        const channelId = tab.target.slice("channel:".length);
        const root = Number(tab.id);
        const ch = channelList.find((c) => c.id === channelId);
        return (
          <ChannelThreadTab
            key={`companion:${tab.key}`}
            channelId={channelId}
            root={root}
            subtitleHint={ch ? channelLabel(ch) : undefined}
            agents={agents}
            meId={me?.id ?? null}
            canPost={canWrite}
            visible={tabShown(companion, tab.key)}
            onOpenAgent={openAgent}
            onTitle={(title) => changeCompanion((current) => titleTab(current, tab.key, title))}
            onClose={() => closeCompanionTab(tab.key)}
          />
        );
      }
      if (tab.target.startsWith("agent:")) {
        const agentId = tab.target.slice("agent:".length);
        const agent = allAgents.find((a) => a.id === agentId);
        if (!agent) return <p className="m-4 text-w-sm text-w-text2">This agent is not here anymore.</p>;
        return (
          <DockedAgentThread
            key={`companion:${tab.key}`}
            agent={agent}
            agents={agents}
            meId={me?.id ?? null}
            thread={tab.id}
            canPost={agentAccess(agent).use}
            ownsAgent={!agent.owner_user_id || agent.owner_user_id === me?.id}
            visible={tabShown(companion, tab.key)}
            onOpenAgent={openAgent}
            onVoiceSent={(id) => expectSpokenReply(`agent:${id}`)}
            onClose={() => closeCompanionTab(tab.key)}
          />
        );
      }
    }
    if (tab.kind === "report" && tab.id)
      return (
        <ReportsPanel
          key={`companion:${tab.key}`}
          pane
          agents={agents}
          meId={me?.id ?? null}
          canWrite={canWrite}
          selection={paneSelection(tab.id)}
          onTitle={(title) => changeCompanion((current) => titleTab(current, tab.key, title))}
          onClose={() => closeCompanionTab(tab.key)}
          onOpenAgent={openAgent}
          onNotice={(text) => pushToast({ id: Date.now(), kind: "report.access", text })}
        />
      );
    if (tab.kind === "quest" && tab.id)
      return (
        <QuestRoom
          key={`companion:${tab.key}`}
          pane
          taskId={tab.id}
          onTitle={(title) => changeCompanion((current) => titleTab(current, tab.key, title))}
          agents={agents}
          meId={me?.id ?? null}
          onOpenAgent={openAgent}
          onOpenSession={(sessionId, agentId) => {
            commitForeground(() => {
              setHistory(agentId);
              setHistoryFocus({ sessionId });
            });
          }}
          onClose={() => closeCompanionTab(tab.key)}
        />
      );
    if (tab.kind === "terminal") {
      if (terminalDocked) return <p className="m-4 text-w-sm text-w-text2">The terminal is docked.</p>;
      if (terminalPresence === "closed")
        return (
          <div className="grid flex-1 place-items-center p-4">
            <button type="button" onClick={() => commitForeground(() => { moveTerminal("open"); moveTerminal("minimize"); })} className={BTN_SECONDARY}>
              <TerminalWindow size={14} weight="bold" />
              Start the terminal
            </button>
          </div>
        );
      return <TerminalSlot node={terminalNode} holder={terminalHolder} />;
    }
    if (tab.kind === "browser") {
      return (
        <InAppBrowser
          inTab
          agents={agents.filter((a) => a.owner_user_id === me?.id)}
          visible={tabShown(companion, "browser") && !paletteOpen && !workbench && !dockMenu && !newTabAt && !draggingTab && !sourceMenu && !tabList}
          startUrl={browserUrl}
          show={browserShow}
          sideToggle={region === "center" ? sideToggle : undefined}
          onTalk={async (id) => {
            await loadChatUnread();
            cancelPendingNavigation();
            showSideChat(channelSide(id), true);
            changeCompanion((current) => showTab(current, 0, CHAT_TAB));
          }}
          onClose={() => closeCompanionTab(tab.key)}
        />
      );
    }
    if (tab.kind === "agent" && tab.id) {
      const agent = allAgents.find((a) => a.id === tab.id);
      if (!agent) return <p className="m-4 text-w-sm text-w-text2">This agent is not here anymore.</p>;
      if (region === "center") {
        return renderAgentDialog(agent, {
          key: `agent-tab:${agent.id}`,
          onClose: closeThis,
          onOpenAgent: openAgent,
          foreground: { ...conversationForeground, top: isFocusedPane ? `agent:${agent.id}` : "covered" },
          surface: "agent",
        });
      }
      return renderAgentDialog(agent, {
        key: `dock:${agent.id}`,
        embedded: true,
        compact: true,
        docked: true,
        companionTabKey: tab.key,
        surface: "side",
        foreground: conversationForeground,
        onClose: () => closeCompanionTab(tab.key),
        onOpenAgent: (id) => openTabHere(makeTab("agent", id, allAgents.find((a) => a.id === id)?.name ?? null)),
      });
    }
    if (tab.kind === "channel" && tab.id) return renderDockChannel(tab.id, tab.key);
    if (tab.kind === "shell" && tab.id && tab.target)
      return (
        <div className="flex min-h-0 flex-1 bg-w-term-bg">
          <TerminalPanel
            key={`dock:${tab.id}`}
            meId={me?.id ?? null}
            onClose={() => closeCompanionTab(tab.key)}
            source={{ kind: "embed", key: `dock:${tab.id}`, device: tab.target, shell: null, startsShell: true }}
            onTitle={(title) => {
              const label = [title.device, title.shell].filter(Boolean).join(" · ");
              if (label) changeCompanion((current) => titleTab(current, tab.key, label));
            }}
          />
        </div>
      );
    if (tab.kind === "web" && webSlot(tab) !== null)
      return <WebTab key={`dock:${tab.key}`} slot={webSlot(tab)!} visible={!paletteOpen && !workbench && !dockMenu && !newTabAt && !draggingTab && !sourceMenu && !tabList} startUrl={webStarts[tab.key] ?? null} onStartConsumed={() => setWebStarts((current) => { if (!(tab.key in current)) return current; const next = { ...current }; delete next[tab.key]; return next; })} onTitle={(title) => changeCompanion((current) => titleTab(current, tab.key, title))} />;
    if (tab.kind === "agentbrowser" && tab.id) {
      const agent = allAgents.find((a) => a.id === tab.id);
      return <BrowserTile key={`dock:${tab.key}`} agentId={tab.id} questId={null} name={agent?.name ?? "The agent"} hidden={paletteOpen || Boolean(workbench)} />;
    }
    if (tab.kind === "patch" && tab.id) {
      const patch = patchPresentations[tab.id];
      return patch?.scope === activeScope ? <PatchViewer key={`companion:${tab.key}`} {...patch.presentation} /> : <p className="m-4 text-w-sm text-w-text2">This patch is no longer open.</p>;
    }
    return null;
  };
  const companionKeys = blurOnEscape;
  const visiblePaneTabs = (p: CompanionPane) => p.tabs.filter((t) => t.key !== MAIN_TAB || showMainTab);
  const openDockMenu = (key: string, region: DockRegion, x: number, y: number) => {
    const from = paneOf(companion, key);
    const pane = companion.panes[from];
    const chatExtra = from === 0 && Boolean(sideAgent || sideChannel) ? 1 : 0;
    const paneTabCount = from === 0 ? pane.tabs.length + chatExtra : region === "center" ? visiblePaneTabs(pane).length : pane.tabs.length;
    const lone = paneTabCount < 2;
    const tab = allTabs(companion).find((t) => t.key === key);
    const centerLone = region === "center" && visiblePaneTabs(pane).length < 2;
    const centerTotal = centerTabsCount(companion, showMainTab);
    const canLeaveCenter = region !== "center" || centerTotal > 1;
    setDockMenu({ x, y, key, region, grouped: Boolean(tab?.group), main: tab?.kind === "agent" && tab.id ? tab.id : null, canSplit: companion.panes.length < MAX_PANES && !lone && !centerLone, canDock: key !== MAIN_TAB && canLeaveCenter && (companion.panes.length < MAX_PANES || lone || companion.panes.some((p, i) => i !== from && p.region !== region) )});
  };
  const dockKeys = (e: React.KeyboardEvent): boolean => {
    const mod = e.metaKey || e.ctrlKey;
    const key = activeKey(companion);
    if (mod && e.altKey && key && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const region: DockRegion = e.key === "ArrowLeft" ? "left" : e.key === "ArrowDown" ? "bottom" : e.key === "ArrowUp" ? "center" : "right";
      const from = paneOf(companion, key);
      if (from >= 0 && companion.panes[from].region === "center" && region !== "center" && centerTabsCount(companion, showMainTab) <= 1) return true;
      changeCompanion((c) => rehomeHiddenMain(dockTab(c, key, region)));
      return true;
    }
    if (mod && e.altKey && e.code === "KeyT") {
      e.preventDefault();
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setNewTabAt({ x: box.left + 16, y: box.top + 48, pane: companion.focus });
      return true;
    }
    const bound = matchShortcut(e.nativeEvent, isMac());
    if (bound === "reopenTab" || bound === "closeTab") {
      e.preventDefault();
      tabShortcut.current(bound, () => {});
      return true;
    }
    if (e.ctrlKey && !e.metaKey && e.key === "Tab") {
      e.preventDefault();
      changeCompanion((c) => cycleTab(c, e.shiftKey ? -1 : 1));
      return true;
    }
    if (mod && e.altKey && e.code === "Backslash" && key) {
      e.preventDefault();
      const from = paneOf(companion, key);
      const pane = companion.panes[from];
      if (!pane || (pane.region === "center" && visiblePaneTabs(pane).length < 2)) return true;
      const dir: SplitDir = e.shiftKey ? "down" : "right";
      changeCompanion((c) => rehomeHiddenMain(splitTab(c, key, dir)));
      return true;
    }
    return false;
  };
  const mainTitle = windowKey === "history" ? "Quest" : "Main";
  const VIEW_SLOT: Record<string, string> = { chat: "C", lists: "L", pages: "R", workspaces: "B", browser: "I", terminal: "T", quests: "Q", quick: "K", workshop: "O" };
  const openView = (view: ViewTab) => {
    if (view.startsWith("agent:")) {
      clearStage();
      openAgent(view.slice("agent:".length));
      return;
    }
    if (view === "academy") {
      clearStage();
      window.dispatchEvent(new CustomEvent(OPEN_ACADEMY, { detail: {} }));
      return;
    }
    if (view === "settings") {
      openSettings();
      return;
    }
    shellSlots.find((slot) => slot.key === VIEW_SLOT[view])?.onClick?.();
  };
  const closeGroup = (index: number) => {
    const group = companion.panes[index];
    if (!group) return;
    const keys = visiblePaneTabs(group).map((t) => t.key);
    if (!keys.length) return;
    const shut = () => {
      if (keys.length === 1 && keys[0] === MAIN_TAB) {
        closeWindow();
        return;
      }
      closeCompanionTabs(keys);
    };
    if (keys.length === 1) return shut();
    const shells = group.tabs.some((t) => t.kind === "shell");
    setConfirmRequest({
      title: group.name ? `Close the ${group.name} group?` : "Close this group?",
      body: `Its ${keys.length} tabs close${shells ? ", and the terminals in it stop" : ""}. You can open any of them again from the sidebar or the + button.`,
      confirm: "Close group",
      cancel: "Keep it",
      danger: true,
      onConfirm: shut,
    });
  };
  openViewRef.current = openView;
  const VIEW_ICON: Record<string, PhosphorIcon> = { chat: SLOT_ICONS.Chat, lists: SLOT_ICONS.Lists, pages: SLOT_ICONS.Reports, workspaces: SLOT_ICONS.Workspace, browser: SLOT_ICONS.Browser, terminal: SLOT_ICONS.Terminal, academy: BookOpenText, quests: SLOT_ICONS.Quests, settings: GearSix, quick: SLOT_ICONS.Quick, workshop: SLOT_ICONS.Workshop };
  const tabPill = (groupKey: string | number) => <motion.span layoutId={`tab-pill-${groupKey}`} transition={SEGMENT_SPRING} aria-hidden className="absolute inset-0 -z-10 rounded-lg border-2 border-w-ink bg-w-card shadow-[0_2px_0_rgb(var(--w-ink))]" />;
  const companionTabButton = (tab: CompanionTab, pane: number, on: boolean, region: DockRegion = "right", rawIndex = -1, rawCount = 0, groupKey: string | number = pane) => {
    const viewIcon = tab.kind === "view" && tab.id ? VIEW_ICON[tab.id] : undefined;
    const Icon = viewIcon ?? (tab.kind === "main" ? (windowKey === "history" ? Sword : Globe) : tab.kind === "report" ? (tab.target === "canvas" ? SLOT_ICONS.Workspace : FileText) : tab.kind === "quest" ? Sword : tab.kind === "terminal" || tab.kind === "shell" ? TerminalWindow : tab.kind === "patch" ? FileCode : tab.kind === "channel" ? Hash : tab.kind === "thread" ? ChatsCircle : tab.kind === "agentbrowser" ? BrowserIcon : Globe);
    const threadAgentId = tab.kind === "thread" && tab.target?.startsWith("agent:") ? tab.target.slice("agent:".length) : null;
    const tabAgent = tab.kind === "agent" && tab.id ? allAgents.find((a) => a.id === tab.id) : threadAgentId ? allAgents.find((a) => a.id === threadAgentId) : tab.kind === "main" ? dialogAgent ?? undefined : undefined;
    const label = tab.kind === "main" ? mainTitle : tabLabel(tab);
    const tabGroup = tab.group ? companion.panes[pane]?.groups?.find((g) => g.id === tab.group) ?? null : null;
    const groupsTab = (e: React.DragEvent) => {
      if (!draggingTab || draggingTab === tab.key || tab.key === MAIN_TAB || draggingTab === MAIN_TAB) return false;
      if (draggingTab !== CHAT_TAB && paneOf(companion, draggingTab) >= 0 && !canGroup(companion, draggingTab, tab.key)) return false;
      const box = e.currentTarget.getBoundingClientRect();
      const x = (e.clientX - box.left) / Math.max(box.width, 1);
      return x > 0.3 && x < 0.7;
    };
    const showBefore = rawIndex >= 0 && reorderHint?.pane === pane && reorderHint.position === rawIndex;
    const showAfter = rawIndex >= 0 && rawIndex === rawCount - 1 && reorderHint?.pane === pane && reorderHint.position === rawCount;
    const reorderTarget = (e: React.DragEvent) => {
      if (rawIndex < 0) return rawCount;
      const box = e.currentTarget.getBoundingClientRect();
      return e.clientX >= box.left + box.width / 2 ? rawIndex + 1 : rawIndex;
    };
  const singleOnly = rawCount <= 1;
    const widthCap = singleOnly
      ? "min-w-0 shrink max-w-[min(13rem,100%)]"
      : "shrink-0 max-w-[8.5rem] @[22rem]/strip:max-w-[10.5rem] @[34rem]/strip:max-w-[13rem]";
    return (
      <motion.span
        key={tab.key}
        layout="position"
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.14, ease: EASE_SMOOTH } }}
        transition={SEGMENT_SPRING}
        draggable
        onDragStart={(e) => {
          const event = e as unknown as React.DragEvent;
          event.dataTransfer?.setData(TAB_DRAG, tab.key);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          setDraggingTab(tab.key);
          setDropHint(null);
          setEdgeHover(null);
          setReorderHint(null);
        }}
        onDragEnd={() => {
          setDraggingTab(null);
          setDropHint(null);
          setEdgeHover(null);
          setReorderHint(null);
          setGroupHint(null);
        }}
        onDragOver={(e) => {
          if (!allowTabDrop(e) || rawIndex < 0) return;
          e.stopPropagation();
          if (edgeHover !== null) setEdgeHover(null);
          if (dropHint !== null) setDropHint(null);
          if (groupsTab(e)) {
            if (groupHint !== tab.key) setGroupHint(tab.key);
            if (reorderHint !== null) setReorderHint(null);
            return;
          }
          if (groupHint !== null) setGroupHint(null);
          const pos = reorderTarget(e);
          if (reorderHint?.pane !== pane || reorderHint.position !== pos) setReorderHint({ pane, position: pos });
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && groupHint === tab.key) setGroupHint(null);
        }}
        onDrop={(e) => {
          if (rawIndex < 0) return;
          e.stopPropagation();
          if (groupsTab(e)) {
            completeTabDrop(e, (current, key) => groupWith(current, key, tab.key));
            return;
          }
          dropTab(e, pane, reorderTarget(e));
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          openDockMenu(tab.key, region, e.clientX, e.clientY);
        }}
        onAuxClick={(e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          closeCompanionTab(tab.key);
        }}
        className={cn("group/tab relative isolate inline-flex h-7 cursor-grab items-center rounded-lg transition-[background-color,box-shadow] duration-150 active:cursor-grabbing", widthCap, !on && "hover:bg-w-card/60", groupHint === tab.key && "bg-w-card/80 ring-2 ring-inset ring-w-teal")}
      >
        {tabGroup && <span aria-hidden className={cn("pointer-events-none absolute inset-x-2 bottom-0 z-10 h-0.5 rounded-sm", GROUP_BAR[tabGroup.color])} />}
        {showBefore && <motion.span initial={{ opacity: 0, scaleY: 0.5 }} animate={{ opacity: 1, scaleY: 1 }} transition={{ duration: 0.12 }} aria-hidden className="pointer-events-none absolute -left-0.5 inset-y-1 z-20 w-[3px] rounded-full bg-w-teal shadow-[0_0_8px_rgb(var(--w-teal)/0.65)]" />}
        {showAfter && <motion.span initial={{ opacity: 0, scaleY: 0.5 }} animate={{ opacity: 1, scaleY: 1 }} transition={{ duration: 0.12 }} aria-hidden className="pointer-events-none absolute -right-0.5 inset-y-1 z-20 w-[3px] rounded-full bg-w-teal shadow-[0_0_8px_rgb(var(--w-teal)/0.65)]" />}
        {on && tabPill(groupKey)}
        <button type="button" role="tab" data-companion-tab={tab.key} aria-selected={on} onClick={() => changeCompanion((c) => showTab(c, pane, tab.key))} className={cn("inline-flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2.5 pr-1 text-w-xs font-semibold transition-colors duration-150", on ? "text-w-strong" : "text-w-text2")}>
          {tabAgent ? <AgentFace agent={tabAgent} size={14} /> : <Icon size={12} weight={on ? "fill" : "bold"} className="shrink-0" />}
          <span className="truncate">{label}</span>
        </button>
        <button type="button" onClick={(e) => { e.stopPropagation(); closeCompanionTab(tab.key); }} aria-label={`Close ${label}`} title="Close tab" className={cn("mr-1 grid h-5 w-5 shrink-0 place-items-center rounded text-w-muted transition-opacity duration-150 hover:bg-w-paper hover:text-w-text", on ? "opacity-100" : "pointer-events-none opacity-0 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100")}>
          <X size={10} weight="bold" />
        </button>
      </motion.span>
    );
  };
  const groupChip = (group: TabGroup, pane: number, members: CompanionTab[]) => {
    const firstKey = members[0]?.key;
    const label = group.name ?? (group.collapsed ? String(members.length) : "");
    return (
      <motion.span
        key={`group:${group.id}`}
        layout="position"
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.14, ease: EASE_SMOOTH } }}
        transition={SEGMENT_SPRING}
        onDragOver={(e) => {
          if (!allowTabDrop(e) || !firstKey || !draggingTab || draggingTab === MAIN_TAB) return;
          e.stopPropagation();
          if (reorderHint !== null) setReorderHint(null);
          if (groupHint !== firstKey) setGroupHint(firstKey);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && groupHint === firstKey) setGroupHint(null);
        }}
        onDrop={(e) => {
          if (!firstKey) return;
          e.stopPropagation();
          completeTabDrop(e, (current, key) => groupWith(current, key, firstKey));
        }}
        className="relative inline-flex shrink-0"
      >
        <button
          type="button"
          aria-expanded={!group.collapsed}
          aria-label={`${group.name ?? "Tab group"}, ${members.length} ${members.length === 1 ? "tab" : "tabs"}. ${group.collapsed ? "Expand" : "Collapse"}`}
          title={group.collapsed ? "Show the tabs in this group" : "Collapse this group. Right-click to rename or recolour"}
          onClick={() => changeCompanion((c) => updateGroup(c, group.id, { collapsed: !group.collapsed }))}
          onContextMenu={(e) => {
            e.preventDefault();
            setTabGroupMenu({ x: e.clientX, y: e.clientY, group, count: members.length });
          }}
          onDoubleClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setTabGroupMenu({ x: box.left, y: box.bottom, group, count: members.length });
          }}
          onKeyDown={(e) => {
            if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            setTabGroupMenu({ x: box.left, y: box.bottom, group, count: members.length });
          }}
          className={cn(
            "inline-flex h-6 min-w-6 max-w-[8rem] items-center justify-center rounded-md border-2 px-1.5 text-w-2xs font-semibold text-w-strong transition-[background-color,border-color,box-shadow] duration-150 hover:shadow-[0_2px_0_rgb(var(--w-ink))] active:shadow-none",
            FOCUS,
            "focus-visible:ring-offset-0",
            GROUP_CHIP[group.color],
            groupHint === firstKey && "ring-2 ring-w-teal",
          )}
        >
          {label ? <span className="truncate">{label}</span> : <span aria-hidden className={cn("size-2 rounded-sm", GROUP_BAR[group.color])} />}
        </button>
      </motion.span>
    );
  };
  const stripTabs = (pane: CompanionPane, index: number, current: string | null, region: DockRegion, tabs: CompanionTab[]) => {
    const out: React.ReactNode[] = [];
    const shown = new Set<string>();
    for (const tab of tabs) {
      const group = tab.group ? pane.groups?.find((g) => g.id === tab.group) : undefined;
      if (group && !shown.has(group.id)) {
        shown.add(group.id);
        out.push(groupChip(group, index, tabs.filter((t) => t.group === group.id)));
      }
      if (group?.collapsed && current !== tab.key) continue;
      out.push(companionTabButton(tab, index, current === tab.key, region, pane.tabs.indexOf(tab), pane.tabs.length, paneKeys[index]));
    }
    return out;
  };
  const implicitChatTab = sideAgent
    ? makeTab("agent", sideAgent.id, sideAgent.name)
    : sideChannel
      ? makeTab("channel", sideChannel.id, channelLabel(sideChannel))
      : null;
  const completeTabDrop = (e: React.DragEvent, move: (state: Companion, key: string) => Companion | null) => {
    const key = e.dataTransfer.getData(TAB_DRAG);
    const prepared = e.dataTransfer.types.includes(COMPANION_SOURCE_DRAG) ? sourceDrag.current : null;
    setGroupHint(null);
    setDraggingTab(null);
    setDropHint(null);
    setEdgeHover(null);
    setReorderHint(null);
    sourceDrag.current = null;
    if (!key && !prepared) return;
    e.preventDefault();
    e.stopPropagation();
    if (prepared) {
      placePreparedSource(prepared, move);
      return;
    }
    if (key !== CHAT_TAB) {
      changeCompanion((current) => {
        const next = move(current, key);
        if (!next) return current;
        return showMainTab ? next : rehomeHiddenMain(next);
      });
      return;
    }
    if (!implicitChatTab) return;
    let landed = false;
    flushSync(() =>
      changeCompanion((current) => {
        const existed = paneOf(current, implicitChatTab.key) >= 0;
        const staged = stageChatTab(current, implicitChatTab);
        if (!staged) return current;
        const next = move(staged, implicitChatTab.key);
        if (!next || (next === staged && !existed) || paneOf(next, implicitChatTab.key) < 0) return current;
        landed = true;
        return next;
      }),
    );
    if (landed) showSideChat(side.id, false);
  };
  const dropTab = (e: React.DragEvent, pane: number, position?: number) => {
    const implicitOwnPane = e.dataTransfer.getData(TAB_DRAG) === CHAT_TAB && pane === 0;
    completeTabDrop(e, (current, key) => (implicitOwnPane ? null : moveTab(current, key, pane, position)));
  };
  const allowTabDrop = (e: React.DragEvent) => {
    const tab = e.dataTransfer.types.includes(TAB_DRAG);
    const source = e.dataTransfer.types.includes(COMPANION_SOURCE_DRAG) && sourceDrag.current !== null;
    if (!tab && !source) return false;
    e.preventDefault();
    e.dataTransfer.dropEffect = source ? "copy" : "move";
    return true;
  };
  const withSide = (panel: React.ReactNode, active = true, conversation = false) => {
    const chatShown = !conversation && Boolean(sideAgent || sideChannel);
    const views = (companion.open ? companion.panes : [{ ...companion.panes[0], tabs: [], active: CHAT_TAB }])
      .map((pane, index) => {
        const current = pane.active !== CHAT_TAB && pane.tabs.some((t) => t.key === pane.active) ? pane.active : index === 0 && chatShown ? CHAT_TAB : (pane.tabs[0]?.key ?? null);
        return { pane, index, current };
      })
      .filter((view) => view.current !== null && view.pane.region !== "center");
    const inRegion = (region: DockRegion) => (active ? views.filter((view) => view.pane.region === region) : []);
    const right = inRegion("right");
    const left = inRegion("left");
    const bottom = inRegion("bottom");
    const first = right[0];
    const label = first?.index === 0 && first.current === CHAT_TAB ? (sideAgent ? `Talk to ${sideAgent.name}` : `Talk in ${sideChannel ? channelLabel(sideChannel) : "the channel"}`) : "Side pane";
    const anyTabs = views.some((view) => view.pane.tabs.length > 0);
    const hidePane = () => {
      setNarrowSide(false);
      cancelPendingNavigation();
      if (chatShown) showSideChat(side.id, false);
      changeCompanion((c) => (c.open ? { ...c, open: false } : c));
    };
    hideSideRef.current = hidePane;
    const draggedKey = draggingTab === CHAT_TAB ? implicitChatTab?.key ?? null : draggingTab;
    const draggedFrom = draggedKey ? paneOf(companion, draggedKey) : -1;
    const draggedPane = draggedFrom >= 0 ? companion.panes[draggedFrom] : null;
    const reusesPane = draggedFrom > 0 && (draggedPane?.region === "center" ? visiblePaneTabs(draggedPane).length === 1 : draggedPane?.tabs.length === 1);
    const draggedRegion = draggedPane?.region ?? null;
    const centerTotal = centerTabsCount(companion, showMainTab);
    const canLeaveDraggedCenter = showMainTab || draggedRegion !== "center" || centerTotal > 1;
    const canCreatePane = companion.panes.length < MAX_PANES || reusesPane;
    const hoverZone = (e: React.DragEvent, index: number, zone: "here" | "left" | "right" | "down") => {
      if (!allowTabDrop(e)) return;
      if (edgeHover !== null) setEdgeHover(null);
      if (dropHint?.pane !== index || dropHint.zone !== zone) setDropHint({ pane: index, zone });
    };
    const renderDropOverlay = (
      index: number,
      {
        allowHere,
        allowLeft,
        allowRight,
        allowDown,
        onDropZone,
      }: {
        allowHere: boolean;
        allowLeft: boolean;
        allowRight: boolean;
        allowDown: boolean;
        onDropZone: (e: React.DragEvent, zone: "here" | "left" | "right" | "down") => void;
      },
    ) => {
      if (!draggingTab || draggingTab === MAIN_TAB || (draggingTab === CHAT_TAB && index === 0)) return null;
      if (!allowHere && !allowLeft && !allowRight && !allowDown) return null;
      const hint = dropHint?.pane === index ? dropHint.zone : null;
      const hintAllowed =
        (hint === "here" && allowHere) ||
        (hint === "left" && allowLeft) ||
        (hint === "right" && allowRight) ||
        (hint === "down" && allowDown);
      const activeHint = hintAllowed ? hint : null;
      const hintLabel =
        activeHint === "here"
          ? "Release to open here"
          : activeHint === "left"
            ? "Release to split left"
            : activeHint === "right"
              ? "Release to split right"
              : "Release to split below";
      return (
        <div
          className="absolute inset-0 z-30 hidden lg:block"
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropHint((cur) => (cur?.pane === index ? null : cur))}
        >
          {allowHere && <div onDragEnter={(e) => hoverZone(e, index, "here")} onDragOver={(e) => hoverZone(e, index, "here")} onDrop={(e) => onDropZone(e, "here")} className="absolute inset-0" />}
          {allowLeft && <div onDragEnter={(e) => hoverZone(e, index, "left")} onDragOver={(e) => hoverZone(e, index, "left")} onDrop={(e) => onDropZone(e, "left")} className="absolute inset-y-0 left-0 w-1/4" />}
          {allowRight && <div onDragEnter={(e) => hoverZone(e, index, "right")} onDragOver={(e) => hoverZone(e, index, "right")} onDrop={(e) => onDropZone(e, "right")} className={cn("absolute inset-y-0 right-0", allowLeft ? "w-1/4" : "w-1/3")} />}
          {allowDown && <div onDragEnter={(e) => hoverZone(e, index, "down")} onDragOver={(e) => hoverZone(e, index, "down")} onDrop={(e) => onDropZone(e, "down")} className={cn("absolute bottom-0 h-1/3", allowLeft ? "left-1/4 right-1/4" : "inset-x-0")} />}
          <AnimatePresence>
            {activeHint && (
              <motion.div
                key="dim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14 }}
                className="pointer-events-none absolute inset-0 bg-w-ink/[0.06]"
              />
            )}
            {activeHint && (
              <motion.div
                key="dock-hint"
                initial={{ opacity: 0, scale: 0.96, ...DOCK_HINT[activeHint] }}
                animate={{ opacity: 1, scale: 1, ...DOCK_HINT[activeHint] }}
                exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }}
                transition={{ type: "spring", bounce: 0, visualDuration: 0.24, opacity: { duration: 0.12 } }}
                className="pointer-events-none absolute grid place-items-center rounded-xl border-2 border-dashed border-w-ink bg-w-teal/[0.16] text-w-xs font-semibold text-w-strong shadow-[0_8px_24px_-12px_rgb(0_0_0/0.4)]"
              >
                <span className="rounded-md bg-w-paper/95 px-2.5 py-1 shadow-sm">{hintLabel}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      );
    };
    const renderGroupBadge = (pane: CompanionPane, index: number) =>
      renamingGroup === index ? (
        <input
          autoFocus
          defaultValue={pane.name ?? ""}
          placeholder="Group name"
          aria-label="Group name"
          maxLength={40}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setRenamingGroup(null);
            }
          }}
          onBlur={(e) => {
            const value = e.currentTarget.value;
            changeCompanion((c) => renamePane(c, index, value));
            setRenamingGroup(null);
          }}
          className="h-7 w-28 shrink-0 rounded-md border-2 border-w-ink bg-w-field px-2 text-w-xs font-semibold text-w-strong outline-none motion-safe:animate-w-pop @[26rem]/strip:w-32"
        />
      ) : pane.name ? (
        <button type="button" onClick={() => setRenamingGroup(index)} title="Rename this group" className="mr-0.5 inline-flex h-7 max-w-[5.25rem] shrink-0 items-center rounded-md border-2 border-w-line2 bg-w-paper px-2 text-w-2xs font-semibold text-w-text2 transition-colors hover:border-w-ink hover:text-w-strong @[26rem]/strip:max-w-[9rem]">
          <span className="truncate">{pane.name}</span>
        </button>
      ) : null;
    const dropInDock = (e: React.DragEvent, index: number, region: DockRegion, zone: "here" | "left" | "right" | "down") => {
      completeTabDrop(e, (currentState, key) => {
        if (zone === "here") return moveTab(currentState, key, index);
        return moveTab(currentState, key, currentState.panes.length, undefined, region);
      });
    };
    const renderPane = ({ pane, index, current }: (typeof views)[number], region: DockRegion, position: number) => {
      const shownTab = pane.tabs.find((t) => t.key === current) ?? null;
      const chatHere = index === 0 && chatShown;
      const chatTabLabel = sideAgent ? sideAgent.name : sideChannel ? channelLabel(sideChannel) : "Chat";
      const chatTabTitle = sideChannel?.kind === "channel" ? sideChannel.name : chatTabLabel;
      const paneLabel = index === 0 ? label : `${region === "right" ? "Side" : region === "left" ? "Left" : "Bottom"} pane ${position + 1}`;
      const visibleCount = pane.tabs.length + (chatHere ? 1 : 0);
      const splitTarget = shownTab ?? pane.tabs[0] ?? null;
      const canSplitPane = Boolean(splitTarget) && visibleCount >= 2 && companion.panes.length < MAX_PANES;
      const splitDir: SplitDir = region === "bottom" ? "right" : "down";
      const splitIcon = region === "bottom" ? <SquareSplitHorizontal size={14} weight="bold" /> : <SquareSplitVertical size={14} weight="bold" />;
      const splitBtnClass = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-w-text2 transition-colors hover:bg-w-card disabled:opacity-40";
      const allowHere = draggedFrom !== index;
      const allowDockSplit = canCreatePane && (draggedFrom === index ? visibleCount >= 2 : canLeaveDraggedCenter && !(reusesPane && draggedRegion === region));
      return (
        <section
          key={index}
          data-companion-pane={index}
          aria-label={paneLabel}
          onPointerDownCapture={() => companion.focus !== index && changeCompanion((c) => focusPane(c, index))}
          onFocusCapture={() => companion.focus !== index && changeCompanion((c) => focusPane(c, index))}
          className={cn("flex min-h-0 min-w-0 flex-1 flex-col", position > 0 && (region === "bottom" ? "border-l-2 border-w-line" : "border-t-2 border-w-line"))}
        >
          {(anyTabs || index > 0 || chatHere) && (
            <div
              role="tablist"
              aria-label={`Tabs in ${paneLabel}`}
              onDragEnter={allowTabDrop}
              onDragOver={(e) => {
                if (!allowTabDrop(e)) return;
                if (edgeHover !== null) setEdgeHover(null);
                if (dropHint !== null) setDropHint(null);
                const end = pane.tabs.length;
                if (reorderHint?.pane !== index || reorderHint.position !== end) setReorderHint({ pane: index, position: end });
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setReorderHint((cur) => (cur?.pane === index ? null : cur))}
              onDrop={(e) => dropTab(e, index, pane.tabs.length)}
              className={cn(PANE_TAB_STRIP, "transition-colors duration-150", companion.focus === index ? "bg-w-sand" : "bg-w-sand/60")}
            >
              {renderGroupBadge(pane, index)}
              <div className="flex min-w-0 flex-1 items-center gap-1">
              <TabStripScroll focused={companion.focus === index}>
              <LayoutGroup id={`tabs-${paneKeys[index]}`}>
              {chatHere && (
                <span className={cn("relative isolate inline-flex h-7 max-w-[8.5rem] shrink-0 items-center rounded-lg transition-colors duration-150 @[22rem]/strip:max-w-[10.5rem] @[34rem]/strip:max-w-[13rem]", current !== CHAT_TAB && "hover:bg-w-card/60")}>
                  {current === CHAT_TAB && tabPill(paneKeys[index])}
                  <button
                    type="button"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(TAB_DRAG, CHAT_TAB);
                      e.dataTransfer.effectAllowed = "move";
                      setDraggingTab(CHAT_TAB);
                      setDropHint(null);
                      setEdgeHover(null);
                    }}
                    onDragEnd={() => {
                      setDraggingTab(null);
                      setDropHint(null);
                      setEdgeHover(null);
                    }}
                    role="tab"
                    aria-selected={current === CHAT_TAB}
                    aria-label={chatTabLabel}
                    onClick={() => changeCompanion((c) => showTab(c, 0, CHAT_TAB))}
                    className={cn("inline-flex h-full min-w-0 items-center gap-1.5 rounded-lg pl-2.5 pr-1 text-w-xs font-semibold transition-colors duration-150", FOCUS, "focus-visible:ring-inset focus-visible:ring-offset-0", current === CHAT_TAB ? "text-w-strong" : "text-w-text2")}
                  >
                    {sideAgent ? <AgentFace agent={sideAgent} size={16} /> : <Hash size={12} weight="bold" />}
                    <span className="truncate">{chatTabTitle}</span>
                  </button>
                  {current === CHAT_TAB && (
                    <ConversationPicker
                      agents={chatAgents}
                      channels={sidePickerChannels}
                      value={sideValue}
                      mainId={mainId}
                      agentUnread={notes.by_agent}
                      onSelect={(id) => {
                        cancelPendingNavigation();
                        if (id !== sideValue) setSide({ id, open: true, auto: side.auto });
                        changeCompanion((c) => showTab(c, 0, CHAT_TAB));
                      }}
                      variant="tab"
                    />
                  )}
                </span>
              )}
              <AnimatePresence initial={false} mode="popLayout">
                {stripTabs(pane, index, current, region, pane.tabs)}
              </AnimatePresence>
              </LayoutGroup>
              </TabStripScroll>
              <button
                type="button"
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setNewTabAt({ x: box.left, y: box.bottom + 2, pane: index });
                }}
                aria-label="Open a new tab"
                title="New tab: a chat, a terminal, a browser"
                className={splitBtnClass}
              >
                <Plus size={13} weight="bold" />
              </button>
              </div>
              <button
                type="button"
                disabled={!canSplitPane}
                onClick={() => splitTarget && changeCompanion((c) => rehomeHiddenMain(splitTab(c, splitTarget.key, splitDir)))}
                aria-label={region === "bottom" ? "Split right" : "Split down"}
                title={canSplitPane ? (region === "bottom" ? "Split right" : "Split down") : "Open a second tab here to split"}
                className={cn(splitBtnClass, "hidden @[20rem]/strip:grid")}
              >
                {splitIcon}
              </button>
              <GroupMenu
                named={!!pane.name}
                canClose={pane.tabs.length > 0}
                canSplit={canSplitPane}
                splitDirs={[splitDir]}
                onSplit={(dir) => splitTarget && changeCompanion((c) => rehomeHiddenMain(splitTab(c, splitTarget.key, dir)))}
                onDock={shownTab && !wide ? (trigger) => {
                  const box = trigger.getBoundingClientRect();
                  openDockMenu(shownTab.key, region, box.right - 224, box.bottom + 2);
                } : undefined}
                onRename={() => setRenamingGroup(index)}
                onClose={() => closeGroup(index)}
              />
              {index === 0 && (
                <button type="button" onClick={hidePane} aria-label="Hide the side pane" title="Hide the side pane" className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-md text-w-muted transition-colors hover:bg-w-card hover:text-w-text", FOCUS, "focus-visible:ring-offset-0")}>
                  <X size={12} weight="bold" />
                </button>
              )}
            </div>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col">
            {current === CHAT_TAB ? (
              <div className="min-h-0 flex-1">
                {sideChannel ? renderSideChannel(sideChannel.id) : sideAgent && renderAgentDialog(sideAgent, {
                  key: `side:${sideAgent.id}`,
                  embedded: true,
                  compact: true,
                  docked: true,
                  surface: "side",
                  foreground: { ...conversationForeground, sideMounted: active },
                  onClose: () => {
                    cancelPendingNavigation();
                    showSideChat(sideAgent.id, false);
                  },
                  onOpenAgent: (id) => {
                    if (!chatAgents.some((a) => a.id === id)) return openAgent(id);
                    cancelPendingNavigation();
                    setSide({ id, open: true, auto: side.auto });
                  },
                  attach: terminalFront ? terminalAttach : undefined,
                })}
              </div>
            ) : (
              shownTab && shownTab.kind !== "shell" && shownTab.key !== "view:chat" && <motion.div key={`shown:${shownTab.key}`} initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.16, ease: EASE_SMOOTH } }} className="flex min-h-0 flex-1 flex-col">{renderCompanionTab(shownTab, region, index)}</motion.div>
            )}
            {keptViews(pane.tabs, current === CHAT_TAB ? null : shownTab, region, index)}
            {keptShells(pane.tabs, current === CHAT_TAB ? null : shownTab)}
            {renderDropOverlay(index, {
              allowHere,
              allowLeft: false,
              allowRight: region === "bottom" && allowDockSplit,
              allowDown: region !== "bottom" && allowDockSplit,
              onDropZone: (e, zone) => dropInDock(e, index, region, zone),
            })}
          </div>
        </section>
      );
    };
    const edgeZone = (region: DockRegion) => {
      if (wide || !draggingTab || draggingTab === MAIN_TAB || !active || !canLeaveDraggedCenter || (!canCreatePane && region !== "right")) return null;
      const shown = region === "right" ? right.length > 0 : region === "left" ? left.length > 0 : bottom.length > 0;
      if (shown) return null;
      const hovered = edgeHover === region;
      const edgeLabel = region === "left" ? "Release to dock left" : region === "right" ? "Release to dock right" : "Release to dock at bottom";
      const onEdgeHover = (e: React.DragEvent) => {
        if (!allowTabDrop(e)) return;
        if (dropHint !== null) setDropHint(null);
        if (edgeHover !== region) setEdgeHover(region);
      };
      return (
        <div
          key={`edge-${region}`}
          onDragEnter={onEdgeHover}
          onDragOver={onEdgeHover}
          onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setEdgeHover((cur) => (cur === region ? null : cur))}
          onDrop={(e) => {
            setEdgeHover(null);
            completeTabDrop(e, (currentState, key) => (region === "right" ? moveTab(currentState, key, 0) : dockTab(currentState, key, region)));
          }}
          data-hover={hovered || undefined}
          className={cn(
            "pointer-events-auto absolute z-40 hidden transition-[width,height] duration-200 ease-w-out lg:block",
            region === "bottom" ? "inset-x-12 bottom-0 h-10 data-[hover]:h-28" : cn("top-4 w-10 data-[hover]:w-36", region === "left" ? "left-0" : "right-0", bottom.length === 0 ? "bottom-4" : "bottom-0"),
          )}
        >
          <AnimatePresence>
            {hovered && (
              <motion.div
                key={`edge-hint-${region}`}
                {...DROP_HINT_MOTION}
                className={cn(
                  "pointer-events-none absolute grid place-items-center rounded-xl border-2 border-dashed border-w-ink bg-w-teal/[0.16] text-w-xs font-semibold text-w-strong shadow-[0_8px_24px_-12px_rgb(0_0_0/0.4)]",
                  region === "bottom" ? "inset-x-2 inset-y-2" : "inset-2",
                )}
              >
                <span className="rounded-md bg-w-paper/95 px-2.5 py-1 text-center shadow-sm">{edgeLabel}</span>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      );
    };
    const regionKeys = (e: React.KeyboardEvent) => dockKeys(e) || companionKeys(e);
    const dropInCenter = (e: React.DragEvent, index: number, zone: "here" | "left" | "right" | "down") => {
      completeTabDrop(e, (currentState, key) => {
        const target = currentState.panes[index];
        if (!target) return null;
        if (zone === "here") return moveTab(currentState, key, index);
        const from = paneOf(currentState, key);
        const stacked = currentState.panes.some((p, i) => i !== index && p.region === "center" && p.column === target.column);
        if (from === index && currentState.panes[index].region === "center" && visiblePaneTabs(currentState.panes[index]).length < 2 && !(stacked && (zone === "left" || zone === "right"))) return null;
        const col = zone === "left" ? target.column - 0.5 : zone === "right" ? target.column + 0.5 : target.column;
        return moveTab(currentState, key, currentState.panes.length, undefined, "center", col);
      });
    };
    const renderCenterPane = (index: number, main: React.ReactNode, plain: boolean) => {
      const pane = companion.panes[index];
      const visibleTabs = visiblePaneTabs(pane);
      const hasMain = showMainTab && pane.tabs.some((t) => t.key === MAIN_TAB);
      const current = visibleTabs.some((t) => t.key === pane.active) ? pane.active : (visibleTabs[0]?.key ?? MAIN_TAB);
      const shownTab = visibleTabs.find((t) => t.key === current) ?? null;
      const splitBtn = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-w-text2 transition-colors hover:bg-w-card disabled:opacity-40";
      const lone = visibleTabs.length < 2;
      const draggedColumnCount = draggedPane?.region === "center" ? centerColumns(companion).find((col) => col.includes(draggedFrom))?.length ?? 1 : 1;
      const canSplitSide = canCreatePane && !(draggedFrom === index && lone && draggedColumnCount < 2);
      const canSplitHere = canCreatePane && !(draggedFrom === index && lone);
      const allowHere = draggedFrom !== index;
      return (
        <>
          {!plain && (
            <div
              role="tablist"
              aria-label="Tabs"
              onDragEnter={allowTabDrop}
              onDragOver={(e) => {
                if (!allowTabDrop(e)) return;
                if (edgeHover !== null) setEdgeHover(null);
                if (dropHint !== null) setDropHint(null);
                const end = pane.tabs.length;
                if (reorderHint?.pane !== index || reorderHint.position !== end) setReorderHint({ pane: index, position: end });
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setReorderHint((cur) => (cur?.pane === index ? null : cur))}
              onDrop={(e) => dropTab(e, index, pane.tabs.length)}
              onKeyDown={regionKeys}
              className={cn(PANE_TAB_STRIP, "transition-colors duration-150", companion.focus === index ? "bg-w-sand" : "bg-w-sand/60")}
            >
              {renderGroupBadge(pane, index)}
              <div className="flex min-w-0 flex-1 items-center gap-1">
              {centerColumns(companion).flat().length === 1 && savedSplits.length > 0 && (
                <div className="flex shrink-0 items-center gap-1 pl-1">
                  <AnimatePresence initial={false} mode="popLayout">
                    {savedSplits.map((split) => {
                      const label = splitLabel(split);
                      return (
                        <motion.span
                          key={split.id}
                          layout="position"
                          initial={{ opacity: 0, scale: 0.92 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.14, ease: EASE_SMOOTH } }}
                          transition={SEGMENT_SPRING}
                          className="group/split inline-flex h-7 shrink-0 items-center rounded-md border-2 border-dashed border-w-line2 bg-w-paper/70 text-w-xs font-semibold text-w-text2 transition-colors hover:border-w-ink hover:text-w-strong"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              writeSplits((list) => list.filter((s) => s.id !== split.id));
                              changeCompanion((c) => rehomeHiddenMain(restoreSplit(c, split)));
                            }}
                            aria-label={`Open the split view ${label}`}
                            className={cn("flex h-full min-w-0 max-w-[13rem] items-center gap-1.5 pl-2 pr-1", FOCUS, "focus-visible:ring-offset-0")}
                          >
                            <SquareSplitHorizontal size={13} weight="bold" className="shrink-0" />
                            <span className="truncate">{label}</span>
                          </button>
                          <button type="button" onClick={() => writeSplits((list) => list.filter((s) => s.id !== split.id))} aria-label={`Close the split view ${label}`} className={cn("mr-1 grid size-5 shrink-0 place-items-center rounded opacity-60 transition-opacity hover:bg-w-sand hover:opacity-100", FOCUS)}>
                            <X size={11} weight="bold" />
                          </button>
                        </motion.span>
                      );
                    })}
                  </AnimatePresence>
                  <span aria-hidden className="mx-0.5 h-4 w-0.5 rounded-sm bg-w-line2" />
                </div>
              )}
              <TabStripScroll focused={companion.focus === index}>
              <LayoutGroup id={`tabs-${paneKeys[index]}`}>
                <AnimatePresence initial={false} mode="popLayout">
                  {stripTabs(pane, index, current, "center", visibleTabs)}
                </AnimatePresence>
              </LayoutGroup>
              </TabStripScroll>
              <button
                type="button"
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setNewTabAt({ x: box.left, y: box.bottom + 2, pane: index });
                }}
                aria-label="Open a new tab"
                title="New tab: a browser, a chat, a terminal"
                className={splitBtn}
              >
                <Plus size={13} weight="bold" />
              </button>
              </div>
              <button type="button" disabled={lone || companion.panes.length >= MAX_PANES} onClick={() => shownTab && changeCompanion((c) => rehomeHiddenMain(splitTab(c, shownTab.key, "right")))} aria-label="Split right" title={lone ? "Open a second tab here to split" : "Split right"} className={cn(splitBtn, "hidden @[22rem]/strip:grid")}>
                <SquareSplitHorizontal size={14} weight="bold" />
              </button>
              <button type="button" disabled={lone || companion.panes.length >= MAX_PANES} onClick={() => shownTab && changeCompanion((c) => rehomeHiddenMain(splitTab(c, shownTab.key, "down")))} aria-label="Split down" title={lone ? "Open a second tab here to split" : "Split down"} className={cn(splitBtn, "hidden @[22rem]/strip:grid")}>
                <SquareSplitVertical size={14} weight="bold" />
              </button>
              <GroupMenu
                named={!!pane.name}
                canClose={visibleTabs.length > 0}
                canSplit={!lone && companion.panes.length < MAX_PANES}
                splitDirs={["right", "down"]}
                onSplit={(dir) => shownTab && changeCompanion((c) => rehomeHiddenMain(splitTab(c, shownTab.key, dir)))}
                onCombine={companion.panes.filter((p) => p.region === "center").length > 1 ? () => (stashSplit(), changeCompanion((c) => {
                  const others = c.panes.flatMap((p, i) => (i !== index && p.region === "center" ? [i] : []));
                  return rehomeHiddenMain(collapsePanes(c, others, index));
                })) : undefined}
                onDock={shownTab && !wide ? (trigger) => {
                  const box = trigger.getBoundingClientRect();
                  openDockMenu(shownTab.key, "center", box.right - 224, box.bottom + 2);
                } : undefined}
                onRename={() => setRenamingGroup(index)}
                onClose={() => closeGroup(index)}
              />
            </div>
          )}
          <div
            data-companion-pane={index}
            data-find-scope={companion.focus === index ? "" : undefined}
            className="relative flex min-h-0 min-w-0 flex-1"
            onPointerDownCapture={() => companion.focus !== index && changeCompanion((c) => focusPane(c, index))}
            onFocusCapture={() => companion.focus !== index && changeCompanion((c) => focusPane(c, index))}
          >
            {hasMain && <div className={cn("min-h-0 min-w-0 flex-1", current === MAIN_TAB ? "flex" : "hidden")}>{main}</div>}
            {current !== MAIN_TAB && shownTab && shownTab.kind !== "shell" && shownTab.key !== "view:chat" && (
              <motion.div key={`shown:${shownTab.key}`} initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.16, ease: EASE_SMOOTH } }} data-companion onKeyDown={regionKeys} className="flex min-h-0 min-w-0 flex-1 flex-col">
                {renderCompanionTab(shownTab, "center", index)}
              </motion.div>
            )}
            {keptViews(pane.tabs, current === MAIN_TAB ? null : shownTab, "center", index, regionKeys)}
            {keptShells(pane.tabs, current === MAIN_TAB ? null : shownTab, regionKeys)}
            {renderDropOverlay(index, {
              allowHere,
              allowLeft: canSplitSide,
              allowRight: canSplitSide,
              allowDown: canSplitHere,
              onDropZone: (e, zone) => dropInCenter(e, index, zone),
            })}
          </div>
        </>
      );
    };
    const renderCenter = (main: React.ReactNode) => {
      const columns = centerColumns(companion);
      const centerTabs = columns.flat().reduce((n, i) => n + companion.panes[i].tabs.length, 0);
      const hasDocks = left.length > 0 || right.length > 0 || bottom.length > 0;
      const plain = !wide && !hasDocks && centerTabs <= 1 && columns.length === 1 && columns[0].length === 1;
      const paneKey = (i: number) => paneKeys[i] ?? companion.panes[i].tabs[0]?.key ?? `pane-${i}`;
      return (
        <FlexPanes
          className="flex min-h-0 min-w-0 flex-1"
          panes={columns.map((col, ci) => ({
            key: `col:${paneKey(col[0])}`,
            grow: companion.panes[col[0]].w,
            className: cn("flex min-h-0 min-w-0 flex-col", ci > 0 && "group-data-[app]/app:border-l-2 group-data-[app]/app:border-w-line"),
            before: ci > 0 ? (
              <SplitHandle
                dir="col"
                before={companion.panes[columns[ci - 1][0]].w}
                after={companion.panes[col[0]].w}
                label="Resize the columns"
                onDone={(a, b) => changeCompanion((c) => resizePanes(c, [...columns[ci - 1].map((i) => ({ index: i, w: a })), ...col.map((i) => ({ index: i, w: b }))]))}
                onCollapse={(side) => {
                  const prevCol = columns[ci - 1];
                  changeCompanion((c) => rehomeHiddenMain(side === "before" ? collapsePanes(c, prevCol, col[0]) : collapsePanes(c, col, prevCol[0])));
                }}
              />
            ) : null,
            node: (
              <FlexPanes
                className="flex min-h-0 min-w-0 flex-1 flex-col"
                panes={col.map((index, ri) => ({
                  key: `pane:${paneKey(index)}`,
                  grow: companion.panes[index].h,
                  className: cn("flex min-h-0 min-w-0 flex-col", !plain && "overflow-hidden", ri > 0 && "group-data-[app]/app:border-t-2 group-data-[app]/app:border-w-line"),
                  before: ri > 0 ? (
                    <SplitHandle
                      dir="row"
                      before={companion.panes[col[ri - 1]].h}
                      after={companion.panes[index].h}
                      label="Resize the panes"
                      onDone={(a, b) => changeCompanion((c) => resizePanes(c, [{ index: col[ri - 1], h: a }, { index, h: b }]))}
                      onCollapse={(side) => changeCompanion((c) => rehomeHiddenMain(side === "before" ? collapsePanes(c, [col[ri - 1]], index) : collapsePanes(c, [index], col[ri - 1])))}
                    />
                  ) : null,
                  node: renderCenterPane(index, main, plain),
                }))}
              />
            ),
          }))}
        />
      );
    };
    return (
      <div className="relative flex min-h-0 flex-1">
        <AnimatePresence initial={false}>
          {left.length > 0 && (
            <motion.div key="dock-left" {...SIDE_DRAWER_MOTION} className="hidden min-h-0 shrink-0 overflow-hidden lg:flex">
              <motion.aside {...LEFT_CONTENT_MOTION} style={leftPane.style} aria-label="Left dock" data-companion onKeyDown={regionKeys} className={leftClass}>
                {left.map((view, position) => renderPane(view, "left", position))}
              </motion.aside>
              <PaneResizer pane={leftPane} edge="right" label="Resize the left dock" className="mx-1.5 hidden group-data-[app]/app:mx-0 lg:block" />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {renderCenter(panel)}
          {edgeZone("bottom")}
          <AnimatePresence initial={false}>
            {bottom.length > 0 && (
              <motion.div
                key="dock-bottom"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto", transition: { type: "spring", bounce: 0, visualDuration: 0.36, opacity: { duration: 0.18 } } }}
                exit={{ opacity: 0, height: 0, transition: { duration: 0.26, ease: EASE_SMOOTH, opacity: { duration: 0.18 } } }}
                className="hidden min-w-0 shrink-0 flex-col overflow-hidden lg:flex"
              >
                <PaneResizer pane={bottomPane} edge="top" label="Resize the bottom dock" className="my-1.5 hidden group-data-[app]/app:my-0 lg:block" />
                <motion.aside {...BOTTOM_CONTENT_MOTION} style={{ height: `${bottomPane.width}rem` }} aria-label="Bottom dock" data-companion onKeyDown={regionKeys} className={bottomClass}>
                  {bottom.map((view, position) => renderPane(view, "bottom", position))}
                </motion.aside>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <AnimatePresence initial={false}>
          {right.length > 0 && (wideScreen || narrowSide) && (
            <motion.div
              key="side"
              {...(wideScreen ? SIDE_DRAWER_MOTION : SIDE_PANE_MOTION)}
              {...(companion.open && companion.panes.some((p) => p.active === "browser") ? { exit: { opacity: 1, transition: { duration: 0 } } } : {})}
              className="flex min-h-0 shrink-0 justify-end overflow-hidden max-lg:absolute max-lg:inset-0 max-lg:z-20"
            >
              {!wideScreen && (
                <motion.button
                  type="button"
                  aria-label="Hide the side pane"
                  tabIndex={-1}
                  onClick={hidePane}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1, transition: { duration: 0.2 } }}
                  exit={{ opacity: 0, transition: { duration: 0.2 } }}
                  data-swipe-scrim
                  className="absolute inset-0 cursor-default bg-w-scrim/40"
                />
              )}
              <PaneResizer pane={sidePane} edge="left" label="Resize the side pane" className="mx-1.5 hidden group-data-[app]/app:mx-0 lg:block" />
              <motion.aside ref={swipeSide} {...(wideScreen ? SIDE_CONTENT_MOTION : SIDE_OVERLAY_MOTION)} style={sidePane.style} aria-label={label} data-companion onKeyDown={regionKeys} className={sideClass}>
                {right.map((view, position) => renderPane(view, "right", position))}
              </motion.aside>
            </motion.div>
          )}
        </AnimatePresence>
        {edgeZone("left")}
        {edgeZone("right")}
      </div>
    );
  };

  const workshopFeature = useFeature("workshop");
  const callReady = useFeature("live_voice")?.state === "ready";
  useEffect(() => {
    if (!canWrite) return;
    let stopped = false;
    const loadRunners = () => {
      void worldApi.runners().then((list) => !stopped && setRunners(list)).catch(() => {});
    };
    loadRunners();
    const stop = pollWhileVisible(loadRunners, 60_000);
    window.addEventListener("world-reconnected", loadRunners);
    return () => {
      stopped = true;
      stop();
      window.removeEventListener("world-reconnected", loadRunners);
    };
  }, [canWrite]);
  const myAgents = useMemo(() => agents.filter((a) => a.owner_user_id === me?.id).sort((a, b) => Number(b.id === mainId) - Number(a.id === mainId)), [agents, me?.id, mainId]);
  const devices = useMemo(
    () =>
      runners.map((r) => ({
        id: r.id,
        name: r.name,
        state: (r.status !== "online" ? "offline" : agents.some((a) => a.runner_id === r.id && a.jobs?.length) ? "busy" : "online") as "busy" | "online" | "offline",
      })),
    [runners, agents],
  );
  const appRunner = useAppRunner();
  const terminalDevices = useMemo(
    () =>
      deviceChoices(
        runners.filter((r) => r.status === "online" && r.owner_user_id === me?.id).map((r) => ({ id: r.id, name: r.name })),
        appRunner?.homeTerminal ? appRunner.id : null,
      ),
    [runners, me?.id, appRunner],
  );
  const activeTimers = items.filter((i) => i.kind === "timer" && i.status === "active" && i.owner_user_id === me?.id);
  const nextTimer = activeTimers.reduce<{ label: string; at: number } | null>((best, i) => {
    const at = i.fires_at ? Date.parse(i.fires_at) : NaN;
    return Number.isFinite(at) && (!best || at < best.at) ? { label: i.name, at } : best;
  }, null);
  const runCount = agents.reduce((n, a) => n + (a.jobs?.length ?? 0), 0);
  const reading = agents.some((a) => a.jobs?.some((j) => j.kind === "review"));
  const signsKey = JSON.stringify([nextTimer, notes.unread + chatUnread, runCount, devices, sightingAt, reading]);
  useEffect(() => {
    engineRef.current?.setSigns({ nextTimer, unread: notes.unread + chatUnread, runs: runCount, devices, sightingAt, reading });
  }, [signsKey, engineGen]);
  const civicCtx: CivicContext = {
    agents: myAgents.map((a) => ({ id: a.id, name: a.name })),
    devices,
    unread: notes.unread,
    chatUnread,
    timers: activeTimers.length,
    budgetAlarm: agents.some(budgetPaused) || Date.now() - budgetAlarmAt < 600_000,
    runs: runCount,
  };
  const roomFor = (placeId: string): PlaceRoom | null => {
    const place = engineRef.current?.placeOf(placeId);
    if (!place) return null;
    if (place.kind === "civic") return civicRoom(place.ref as CivicId, civicCtx);
    if (place.kind === "campus") return campusRoom(scene?.placeId === placeId ? scene.room : undefined, campusRef.current);
    if (place.kind !== "house") return null;
    const agent = agents.find((a) => a.id === place.ref);
    if (!agent) return null;
    const kit = kits[agent.id];
    return houseRoom({
      agentId: agent.id,
      name: agent.name,
      skills: kit?.skills ?? [],
      servers: kit?.servers ?? [],
      hasNotes: kit?.notes ?? false,
      workshops: canWrite && agentAccess(agent).use,
      busy: Boolean(agent.jobs?.length),
    });
  };
  const mentors = useMemo(
    () =>
      [...items, ...(regionDetail?.items ?? [])]
        .filter((i) => i.kind === "npc" && (typeof i.data.skill === "string" || typeof i.data.classroom === "string"))
        .map((i) => ({ id: i.id, name: i.name, skill: skillSlug(String(i.data.classroom ?? i.data.skill)), look: lookOfNpc(i, agents) })),
    [items, regionDetail, agents],
  );
  campusRef.current = { ...campusCards, mentors };
  const inCampus = scene?.placeId === "campus";
  const loadCampus = useCallback(() => {
    void Promise.all([lokaApi.challenges(), lokaApi.adventures()])
      .then(([cards, adventures]) => setCampusCards({ cards, adventures }))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!inCampus) return;
    loadCampus();
    const on = (e: Event) => {
      const type = (e as CustomEvent<WorldEvent>).detail.type;
      if (type.startsWith("challenge.") || type.startsWith("adventure.")) loadCampus();
    };
    window.addEventListener("world-event", on);
    return () => window.removeEventListener("world-event", on);
  }, [inCampus, loadCampus, loka]);
  exitRef.current = (to: string) => {
    setScene((s) => {
      if (!s) return s;
      const from = s.room?.startsWith("class:") ? s.room.slice(6) : null;
      const door = from && to === "hall" ? buildRoom(hallRoom(campusRef.current).spec).things.find((th) => th.id === classDoor(from)) : null;
      return { ...s, room: to, at: door ? { x: door.x, y: door.y + 4 } : undefined };
    });
  };
  const sceneRoom = scene ? roomFor(scene.placeId) : null;
  sceneRoomRef.current = sceneRoom;
  const sceneKey = sceneRoom ? JSON.stringify(sceneRoom.spec) : "";
  useEffect(() => {
    const room = sceneRoomRef.current;
    const engine = engineRef.current;
    if (!room || !scene || !engine) return;
    roomActions.current = room.actions;
    engine.enterRoom(buildRoom(room.spec), scene.placeId, { at: scene.at });
  }, [sceneKey, scene, engineGen]);

  const loadKit = (agent: WorldAgent) => {
    void worldApi
      .kit(agent.id)
      .then((k) =>
        setKits((prev) => ({
          ...prev,
          [agent.id]: {
            skills: k.skills.filter((x) => x.name !== notesName(agent)).map((x) => ({ id: x.id, name: x.name })),
            servers: k.mcp_servers.map((m) => ({ id: m.id, name: m.name, enabled: m.enabled })),
            notes: k.skills.some((x) => x.name === notesName(agent)),
          },
        })),
      )
      .catch(() => {});
  };
  const openWorkshopFor = (agentId: string | null, navigation?: NavigationRequest) => {
    commitForeground(() => {
      if (workshopFeature?.state === "unavailable") {
        setSheet({ kind: "setup", feature: "workshop", title: "Workshop" });
        return;
      }
      if (!agentId) {
        setWorkbench({});
        return;
      }
      const agent = agentsRef.current.find((a) => a.id === agentId);
      const sessions = [...new Set((agent?.jobs ?? []).filter((j) => j.kind !== "review" && j.session_id).map((j) => j.session_id as string))];
      setWorkbench(sessions.length === 1 ? sessions[0] : { agentId });
    }, navigation);
  };
  const openSurface = (surface: Surface, navigation: NavigationRequest) => {
    if (surface === "inbox") {
      if (!notesOpen) showAuxiliary(() => setNotesOpen(true), navigation);
      return;
    }
    if (surface === "reports") {
      void navigate({ kind: "report", id: null, loaded: true }, navigation);
      return;
    }
    commitForeground(() => {
      if (surface === "timers") setListsOpen(true);
      else if (surface === "schedules" || surface === "usage" || surface === "feeds") setSheet({ kind: "agents", surface });
      else if (surface === "sessions") setHistory(null);
      else if (surface === "workshop") openWorkshopFor(null, navigation);
      else if (surface === "terminal") {
        if (terminalFeature?.state === "unavailable") setSheet({ kind: "setup", feature: "terminal", title: "Terminal" });
        else showTerminal();
      } else if (surface === "devices") openDevices();
    }, navigation);
  };
  const followOpens = (opens: Opens, name: string, navigation: NavigationRequest) => {
    if (opens.kind === "channel") void navigate({ kind: "channel", id: opens.ref }, navigation);
    else if (opens.kind === "quest") void navigate({ kind: "quest", id: opens.ref }, navigation);
    else if (opens.kind === "list") void navigate({ kind: "list", id: opens.ref }, navigation);
    else if (opens.kind === "url") window.open(opens.ref, "_blank", "noopener,noreferrer");
    else if (opens.kind === "surface" && opens.ref === "reports") void navigate({ kind: "report", id: null, loaded: true }, navigation);
    else if (opens.kind === "surface") void navigate({ kind: "surface", show: (request) => openSurface(opens.ref, request) }, navigation);
    else if (opens.kind === "challenge") void navigate({ kind: "academy", target: { challengeId: opens.ref } }, navigation);
    else void travel(opens.ref, name);
  };
  const runAction = (a: PlaceAction, navigation: NavigationRequest) => {
    if (a.kind === "room") {
      setScene((s) => (s ? { ...s, room: a.room, at: undefined } : s));
      return;
    }
    if (a.kind === "academy") {
      void navigate({ kind: "academy", target: { challengeId: a.challengeId ?? null } }, navigation);
      return;
    }
    if (a.kind === "npc") {
      const item = itemsRef.current.find((i) => i.id === a.id) ?? regionDetailRef.current?.items.find((i) => i.id === a.id);
      if (item) commitForeground(() => setLoka({ kind: "npc", id: item.id, name: item.name, data: item.data }), navigation);
      return;
    }
    if (a.kind === "surface" && a.surface === "reports") void navigate({ kind: "report", id: null, loaded: true }, navigation);
    else if (a.kind === "surface") void navigate({ kind: "surface", show: (request) => openSurface(a.surface, request) }, navigation);
    else if (a.kind === "agent") openAgent(a.agentId, navigation);
    else if (a.kind === "skills" || a.kind === "notes" || a.kind === "kit") void navigate({ kind: "surface", show: () => setSheet({ kind: a.kind, agentId: a.agentId }) }, navigation);
    else if (a.kind === "notes-all") void navigate({ kind: "surface", show: () => setSheet({ kind: "notes-all" }) }, navigation);
    else if (a.kind === "workbench") void navigate({ kind: "surface", show: (request) => openWorkshopFor(a.agentId, request) }, navigation);
    else if (a.kind === "history") void navigate({ kind: "surface", show: () => setHistory(a.agentId) }, navigation);
    else if (a.kind === "chat") void navigate({ kind: "surface", show: () => { raiseLayer("chat"); setChatOpen(true); } }, navigation);
    else if (a.kind === "slack") openSection("world-slack", undefined, navigation);
    else {
      const target = assistant ?? myAgents[0];
      if (target) openAgent(target.id, navigation);
      else void navigate({ kind: "surface", show: () => { raiseLayer("chat"); setChatOpen(true); } }, navigation);
    }
  };
  interactRef.current = (t: Target) => {
    const navigation = cancelPendingNavigation();
    if (t.kind === "board") {
      void navigate({ kind: "surface", show: () => setBoard("quests") }, navigation);
      return;
    }
    if (t.kind === "thing") {
      const action = roomActions.current[t.id];
      if (action) runAction(action, navigation);
      return;
    }
    if (t.kind === "place") {
      const place = engineRef.current?.placeOf(t.id);
      if (!place) return;
      if (place.kind === "portal" || place.kind === "exit") {
        void travel(place.to ?? HEARTH, place.name);
        return;
      }
      if (place.kind === "academy") {
        void navigate({ kind: "academy", target: {} }, navigation);
        return;
      }
      if (place.kind === "campus") {
        setScene({ placeId: t.id, title: place.name, room: "hall" });
        return;
      }
      if (place.kind === "building") {
        const item = itemsRef.current.find((i) => i.id === place.ref) ?? regionDetailRef.current?.items.find((i) => i.id === place.ref);
        const opens = parseOpens(item?.data.opens);
        if (item && opens) followOpens(opens, item.name, navigation);
        return;
      }
      if (!roomFor(t.id)) return;
      const agent = place.kind === "house" ? agentsRef.current.find((a) => a.id === place.ref) : null;
      if (agent) loadKit(agent);
      setScene({ placeId: t.id, title: place.name });
      return;
    }
    if (t.kind === "folk") {
      const item = itemsRef.current.find((i) => i.id === t.id) ?? regionDetailRef.current?.items.find((i) => i.id === t.id);
      if (item) commitForeground(() => setLoka({ kind: "npc", id: item.id, name: item.name, data: item.data }), navigation);
      return;
    }
    if (t.kind === "resident") openAgent(t.id, navigation);
    else commitForeground(() => setDialog(t), navigation);
  };

  const fixRefusal = (fix: "budget" | "keys") => {
    if (fix === "budget") navigateSurface(() => {
      setLoka(null);
      setSheet({ kind: "agents", surface: "usage" });
    });
    else openSection("world-environment");
  };

  useEffect(() => {
    if (!inside && !engineReady) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("open");
    viewRestored.current = true;
    const settle = () => window.requestAnimationFrame(() => window.requestAnimationFrame(() => setRestoreSettled(true)));
    if (!wanted) {
      let last: string | null = null;
      try {
        last = window.localStorage.getItem(`${viewStore}.active`);
      } catch {}
      const lastKey = !last ? null : last === "browser" || last === "terminal" ? last : last.startsWith("agent:") ? last : isViewId(last) ? `view:${last}` : null;
      if (isViewTab(last) && lastKey && (paneOf(companionRef.current, lastKey) >= 0 || centerTabsCount(companionRef.current) > 0) && window.matchMedia("(min-width: 1024px)").matches) {
        setCenterHosted(true);
        openViewRef.current(last);
      }
      settle();
      return;
    }
    params.delete("open");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
    const action = OPEN_ACTIONS[wanted];
    if (action) {
      openActionRef.current(action);
      settle();
      return;
    }
    if (wanted.startsWith("section:")) {
      openSection(wanted.slice(8));
      settle();
      return;
    }
    const slot = openSlotsRef.current.find((s) => s.key === wanted.toUpperCase());
    if (slot?.onClick) slot.onClick();
    settle();
  }, [inside, engineReady]);
  useEffect(() => setNarrowSide(false), [windowKey]);

  const questIdentity = me?.id ?? null;
  const closeAllWindows = () => {
    lastWindowSync.current = "";
    setCenterHosted(false);
    closePanelsForNavigation();
    commitForeground(() => {
      setChangelogOpen(false);
      setBrowserOpen(false);
      setFolderShop(false);
      setYouOpen(false);
      setCreatingAgent(false);
      if (!terminalDockedRef.current) moveTerminal("cover");
    });
    canvasRef.current?.focus();
  };
  const closeWindow = () => {
    if (companionHost && !questRoomInMain) {
      closeAllWindows();
      return;
    }
    if (windowKey === "board") closeBoard();
    else if (windowKey === "quick") commitForeground(() => setQuick(false));
    else if (windowKey === "history") commitForeground(() => {
      setHistory(false);
      setHistoryFocus(null);
    });
    else if (windowKey === "chat") closeChat();
    else if (windowKey === "lists") closeLists();
    else if (windowKey === "reports") void closeReports();
    else if (windowKey === "changelog") commitForeground(() => setChangelogOpen(false));
    else if (windowKey === "browser") commitForeground(() => setBrowserOpen(false));
    else if (windowKey === "workshop") commitForeground(() => setFolderShop(false));
    else if (windowKey === "you") commitForeground(() => setYouOpen(false));
    else if (windowKey === "create") commitForeground(() => setCreatingAgent(false));
    else if (windowKey.startsWith("loka:")) commitForeground(() => setLoka(null));
    else if (windowKey === "sheet") commitForeground(() => setSheet(null));
    else if (terminalFront) terminalCloser.current?.("outside");
    else closeDialog();
  };
  const railActive = workbench ? "O"
    : companionHost ? (
      questRoomInMain && focusedCenterTab?.key === MAIN_TAB ? "Q"
      : focusedView ? (focusedView.startsWith("agent:") ? (mainId && focusedView === `agent:${mainId}` ? "P" : null) : VIEW_SLOT[focusedView] ?? null)
      : null
    )
    : windowKey === "board" || windowKey === "history" ? "Q"
    : windowKey === "chat" ? "C"
    : windowKey === "lists" ? "L"
    : windowKey === "reports" ? (reports?.collection === "workspaces" ? "B" : "R")
    : mainId && windowKey === `agent:${mainId}` ? "P"
    : windowKey === "quick" ? "K"
    : windowKey === "workshop" ? "O"
    : windowKey === "browser" ? "I"
    : windowKey === "terminal" ? "T"
    : null;
  const bare = immersive && started && !windowOpen;
  const viewMotion = menu ? VIEW_MOTION : MODAL_MOTION;
  const clearStage = () => {
    lastWindowSync.current = "";
    closePanelsForNavigation();
    commitForeground(() => {
      setLoka(null);
      setSheet(null);
      if (!terminalDockedRef.current) moveTerminal("cover");
    });
  };
  openActionRef.current = (action: OpenAction) => {
    if (action === "settings") openSettings();
    else if (action === "notes") openNotes();
    else if (action === "search") openPalette();
    else if (action === "devices") openDevices();
    else profileAction(action);
  };
  const openPalette = () => showAuxiliary(() => {
    setPaletteQuery("");
    setPaletteOpen(true);
  });
  const profileAction = (action: ProfileAction) => {
    if (action === "status") openSection("page:profile");
    else if (action === "settings") openSettings();
    else if (action === "appearance") openSection("page:appearance");
    else if (action === "shortcuts") openSection("page:shortcuts");
    else if (action === "progress") void navigate({ kind: "academy", target: { tab: "progress" } });
    else navigateSurface(() => setChangelogOpen(true));
  };
  const orgPill = (
    <span className="flex h-9 items-center gap-2 px-1 text-w-strong">
      <LokaMark className="h-6 w-6 shrink-0" />
      <span className={cn(PIXEL, "text-w-lg leading-none")}>Loka</span>
    </span>
  );
  const bellButton = <BellButton unread={notes.unread} onClick={openNotes} />;
  const stopExploring = () => {
    setImmersive(false);
    engineRef.current?.rest();
    setStarted(false);
  };
  const exitButton = (
    <button
      type="button"
      onClick={stopExploring}
      aria-label="Stop exploring"
      title="Stop exploring"
      className={cn(BAR_CHIP, "flex h-9 shrink-0 items-center gap-1.5 px-2.5 text-w-sm font-semibold text-w-text")}
    >
      <ArrowsIn size={16} weight="bold" />
      Exit
    </button>
  );
  const profileMenu = <ProfileMenu me={me} progress={record} onAction={profileAction} />;
  const dockSlots: Slot[] = [
    { key: "C", label: "Chat", group: 0, icon: SLOT_ICONS.Chat, badge: chatUnread, onClick: () => navigateSurface(() => { raiseLayer("chat"); setChatOpen(true); }, undefined, undefined, false) },
    ...(canWrite ? [{ key: "P", label: assistant ? assistant.name : "Main agent", hint: assistant ? `${assistant.name}, your main agent` : "Summon your main agent", group: 0, icon: SLOT_ICONS.Main, image: assistant ? assistantPortrait : undefined, tone: "gold" as const, onClick: () => void summonAssistant(undefined, false) }] : []),
    ...(canWrite ? [{ key: "K", label: "Quick chat", hint: "A side chat with an agent's memory", group: 0, icon: SLOT_ICONS.Quick, onClick: () => navigateSurface(() => setQuick({}), undefined, undefined, false) }] : []),
    { key: "Q", label: "Quests", group: 1, icon: SLOT_ICONS.Quests, badge: agents.reduce((n, a) => n + (a.jobs?.length ?? 0), 0), onClick: () => navigateSurface(() => setBoard("quests"), undefined, undefined, false) },
    ...(canWrite
      ? [{ key: "L", label: "Lists", group: 1, icon: SLOT_ICONS.Lists, badge: items.filter((i) => i.kind === "timer" && i.status === "active").length, onClick: () => navigateSurface(() => setListsOpen(true), undefined, undefined, false) }]
      : []),
    { key: "B", label: "Workspaces", hint: SOLO ? "Boards with a room for your agents" : "Shared boards with a room for your people and agents", group: 4, icon: SLOT_ICONS.Workspace, onClick: () => window.dispatchEvent(new CustomEvent(OPEN_WORKSPACE, { detail: { keepConversations: false } })) },
    { key: "R", label: "Pages", group: 4, icon: SLOT_ICONS.Reports, onClick: () => void navigate({ kind: "report", id: null, loaded: true, keepConversations: false }) },
    ...(canWrite ? [{ key: "O", label: "Workshop", group: 2, icon: SLOT_ICONS.Workshop, onClick: () => navigateSurface(() => setFolderShop(true), undefined, undefined, false) }] : []),
    ...(canRead && isDesktopApp() ? [{ key: "I", label: "Browser", hint: "Browse the web with your agents beside you", group: 2, icon: SLOT_ICONS.Browser, onClick: () => window.dispatchEvent(new CustomEvent(OPEN_BROWSER, { detail: { keepConversations: false } })) }] : []),
    ...(canWrite && terminalFeature?.state !== "unavailable" ? [{ key: "T", label: "Terminal", hint: !terminalOpen && terminalsRunning ? `Terminal, ${terminalsRunning} still running` : undefined, group: 2, icon: SLOT_ICONS.Terminal, badge: terminalOpen ? 0 : terminalsRunning, badgeLabel: "running", onClick: () => (terminalDockedRef.current ? openTerminal() : runTerminalCommand({ dock: "window" })) }] : []),
    ...(canWrite
      ? [
          {
            key: "V",
            label: callReady ? "Call" : talk.state === "listening" ? "Listening" : "Talk",
            hint: callReady ? "Call your agent" : "Hold to talk, tap for voice chat",
            group: 3,
            icon: SLOT_ICONS.Talk,
            tone: talk.state === "listening" ? ("live" as const) : ("plain" as const),
            onClick: () => openVoice(),
            ...(callReady ? {} : { onPress: () => {
              talkPressedAt.current = Date.now();
              talkNavigation.current = cancelPendingNavigation();
              talk.start();
            },
            onRelease: () => {
              const pressedAt = talkPressedAt.current;
              talkPressedAt.current = 0;
              const tap = pressedAt > 0 && Date.now() - pressedAt < 300;
              void talk.stop();
              if (tap) openVoice();
            },
            onCancel: () => {
              talkPressedAt.current = 0;
              talkNavigation.current = null;
              talk.cancel();
            } }),
          },
        ]
      : []),
  ];
  openSlotsRef.current = dockSlots;

  const workspaceDetailOpen = inWorkspace || (focusedView === "workspaces" && Boolean(workspacesReport.id));
  const talkSlot = dockSlots.find((slot) => slot.group === 3) ?? null;
  const shellSlots = dockSlots.filter((slot) => slot.group !== 3).map((slot) => ({
    ...slot,
    onClick: () => {
      if (windowOpen && railActive === slot.key && !(slot.key === "B" && workspaceDetailOpen)) return;
      slot.onClick?.();
    },
  }));
  const railSlots = shellSlots
    .filter((slot) => slot.key !== "P" && slot.key !== "U")
    .map((slot) => ({
      ...slot,
      onClick: () => {
        railNavigation.current = true;
        window.setTimeout(() => {
          railNavigation.current = false;
        }, 600);
        slot.onClick?.();
      },
    }));
  const shellHome = (explore: boolean) => {
    if (workbench) {
      closeWorkbench.current?.();
      if (windowOpen) {
        setCenterHosted(false);
        clearStage();
      }
    } else if (windowOpen) {
      setCenterHosted(false);
      clearStage();
    } else if (explore) setImmersive(true);
    canvasRef.current?.focus();
  };
  return (
    <MotionConfig reducedMotion="user">
    <LiveQuestsProvider identity={questIdentity}>
    <>
    {terminalDocked && (
      <DockFrame place={terminalPlace} style={dockBox(terminalPlace, bare, canRead)}>
        <DockResizer place={terminalPlace} onSize={(size) => setTerminalPlace((prev) => ({ ...prev, size }))} />
        <TerminalSlot node={terminalNode} holder={terminalHolder} />
      </DockFrame>
    )}
    <div aria-hidden className="fixed inset-0 bg-w-paper">
      <div className="absolute inset-0 bg-w-sand/50" />
    </div>
    <div className="pointer-events-none fixed inset-0 z-20 text-w-text [&>*]:pointer-events-auto">
      <AppHeader
        hidden={bare && !pinned}
        floating={bare}
        boot={shellBoot}
        org={orgPill} search={<TopSearch onSearch={openPalette} />}>
        <AnimatePresence initial={false}>{bare && <motion.div key="exit-explore" {...POPOVER_MOTION} className="origin-right">{exitButton}</motion.div>}</AnimatePresence>
        {worldLink?.kind === "place" && linkedPlaceName && (
          <div className={cn(HUD_GROUP, "h-9 shadow-[0_2px_0_rgb(var(--w-ink))]")} role="group" aria-label={`Linked place ${linkedPlaceName}`}>
            <button type="button" onClick={() => openWorldLink("place", worldLink.id)} className="flex max-w-[12rem] items-center gap-1.5 px-2 text-w-sm font-semibold hover:bg-w-field">
              <MapPin size={14} weight="fill" />
              <span className="truncate">{linkedPlaceName}</span>
            </button>
            <WorldLinkButton kind="place" id={worldLink.id} label={linkedPlaceName} className="grid w-8 place-items-center rounded-none p-0 hover:bg-w-field" />
            <button type="button" aria-label={`Close ${linkedPlaceName} link`} onClick={clearWorldLink} className="grid w-8 place-items-center hover:bg-w-field">
              <X size={13} weight="bold" />
            </button>
          </div>
        )}
        <div className={cn("flex items-center gap-1.5", PHONE_HIDE)}>
        {talkSlot && <TalkButton slot={talkSlot} />}
        {canWrite && <DesktopStatusButton key={me?.id ?? "guest"} controlPlane={controlPlane} onOpen={openDevices} />}
        <MoreMenu
          times={TIMES.map(({ id, label, Icon }) => ({ id, label, icon: Icon }))}
          time={time}
          onTime={(id) => setTime(id as TimeOfDay)}
          toggles={[
            { id: "music", label: "Music player", icon: MusicNotes, on: musicOpen, onToggle: () => commitForeground(() => setMusicOpen((v) => !v)) },
            ...(canWrite ? [{ id: "voice", label: "Spoken replies", icon: SpeakerHigh, on: voiceReplies, onToggle: toggleVoiceReplies }] : []),
            { id: "map", label: "Map", icon: MapTrifold, on: Boolean(mapShown), onToggle: () => commitForeground(() => setMapShown((o) => !o)) },
          ]}
        />
        <span aria-hidden className="mx-1 h-5 w-0.5 shrink-0 rounded-full bg-w-line2" />
        </div>
        {bellButton}
        <button type="button" onClick={() => profileAction("settings")} aria-label="Settings" title="Settings (Y)" className={cn(BAR_ICON, PHONE_HIDE)}>
          <GearSix size={17} weight="bold" />
        </button>
        {profileMenu}
      </AppHeader>
      {canRead && (
        <AppRail
          slots={railSlots}
          hidden={bare && !pinned}
          floating={bare}
          boot={shellBoot}
          active={windowOpen || workbench ? railActive : null}
          home={!windowOpen && !workbench}
          onHome={() => shellHome(true)}
        />
      )}
      {canRead && (
        <AppTabBar
          slots={railSlots}
          active={windowOpen || workbench ? railActive : null}
          home={!windowOpen && !workbench}
          onHome={() => shellHome(false)}
          hidden={bare && !pinned}
          extra={[{ key: "settings", label: "Settings", icon: GearSix, active: windowKey === "you", onClick: () => profileAction("settings") }]}
        />
      )}
    </div>
    <div
      ref={rootRef}
      style={stageInset(terminalDocked ? terminalPlace : null, bare, canRead)}
      className={cn(
        "fixed inset-0 overflow-clip bg-[#17361f] text-w-text select-none",
        bare ? "z-10 rounded-none" : canRead ? "z-30 rounded-tl-2xl [clip-path:inset(0_round_1rem_0_0_0)] max-md:rounded-none max-md:[clip-path:none]" : "z-30 border-t-2 border-w-line",
      )}
    >
      {!bare && canRead && <div aria-hidden className="pointer-events-none absolute inset-0 z-[90] rounded-tl-2xl border-l-2 border-t-2 border-w-line max-md:rounded-none max-md:border-l-0" />}
      {started && !windowOpen && (
        <div
          style={{ transform: bare && pinned ? `translate(${SHELL_LEFT}, ${SHELL_TOP})` : "translate(0px, 0px)" }}
          className={cn("absolute left-3 top-3 z-30 flex items-center gap-1.5 transition-[transform,opacity,visibility] duration-300 ease-w-drawer motion-reduce:transition-none", hudHide)}
        >
          <button
            type="button"
            onClick={() => (bare ? setPinned((v) => !v) : setImmersive(true))}
            aria-pressed={bare ? pinned : undefined}
            aria-label={!bare ? "Explore full screen" : pinned ? "Hide the sidebar and top bar" : "Show the sidebar and top bar"}
            title={!bare ? "Explore full screen (Cmd \\)" : pinned ? "Hide menu (Cmd \\)" : "Show menu (Cmd \\)"}
            className={cn(BAR_CHIP, "flex h-9 items-center gap-1.5 px-2.5 text-w-sm font-semibold text-w-text")}
          >
            <span className="grid">
              <ArrowsOut size={16} weight="bold" className={cn("col-start-1 row-start-1 transition-opacity duration-150", bare ? "opacity-0" : "opacity-100")} />
              <SidebarSimple size={16} weight={pinned ? "fill" : "bold"} className={cn("col-start-1 row-start-1 transition-opacity duration-150", bare ? "opacity-100" : "opacity-0")} />
            </span>
            <span className="grid">
              {(["Full screen", "Menu", "Hide menu"] as const).map((label) => (
                <span key={label} className={cn("col-start-1 row-start-1 transition-opacity duration-150", label === (!bare ? "Full screen" : pinned ? "Hide menu" : "Menu") ? "opacity-100" : "opacity-0")}>{label}</span>
              ))}
            </span>
          </button>
          <AnimatePresence initial={false}>
            {!(bare && pinned) && (
              <motion.div key="explore-exit" {...POPOVER_MOTION} className="flex origin-left items-center gap-1.5">
                {exitButton}
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {bare && !pinned && (
              <motion.div key="bare-tools" {...POPOVER_MOTION} className="flex origin-left items-center gap-1.5">
                {bellButton}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="Loka, where your agents live and work. Open Chat or the quest board to reach everyone without walking."
        className={cn(PIXEL, "absolute inset-0 h-full w-full touch-none outline-none")}
      />

      <div style={{ transform: bare && pinned ? `translateY(${SHELL_TOP})` : "translateY(0px)" }} className={cn("pointer-events-none inset-x-0 z-[42] flex justify-center px-3 transition-transform duration-300 ease-w-drawer motion-reduce:transition-none sm:absolute sm:px-4", overlay ? "absolute top-[4.25rem]" : "fixed top-[max(4.5rem,calc(env(safe-area-inset-top)+4rem))] sm:top-20")}>
        <OfflineBanner controlPlane={controlPlane} onHeightChange={setBannerHeight} />
      </div>

      <AnimatePresence>
      {notesOpen && (
        <Fragment key="notes">
          <div className="absolute inset-0 z-[45]" onPointerDown={() => commitForeground(() => setNotesOpen(false))} />
          <motion.div {...POPOVER_MOTION} className={cn("absolute z-50 flex max-h-[min(70vh,36rem)] w-[min(24rem,calc(100%-1.5rem))]", bare ? "left-3 top-14 origin-top-left" : "right-2 top-2 origin-top-right")}>
            <NotificationsPanel
              notes={notes}
              agents={agents}
              onChanged={loadNotes}
              onClose={() => commitForeground(() => setNotesOpen(false))}
              onOpenAgent={openAgent}
            />
          </motion.div>
        </Fragment>
      )}
      </AnimatePresence>

      <AnimatePresence>
        {offer && (
          <motion.div
            key={offer.challengeId}
            {...BOTTOM_TOAST_MOTION}
            aria-hidden={overlay || undefined}
            className={cn("pointer-events-none fixed inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex justify-center px-3 sm:absolute sm:bottom-4", HUD_FADE, hudHide)}
          >
            <OfferCard
              title={offer.title}
              minutes={offer.minutes}
              from={assistant?.name ?? "A mentor"}
              onDismiss={dismissOffer}
              onAccept={() => {
                const challengeId = offer.challengeId;
                dismissOffer();
                void navigate({ kind: "academy", target: { challengeId } });
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {todoPeek && (
          <TodoPeek
            key={todoPeek}
            id={todoPeek}
            agents={allAgents}
            onClose={() => setTodoPeek(null)}
            onExpand={() => {
              const id = todoPeek;
              setTodoPeek(null);
              window.dispatchEvent(new CustomEvent("world:todo-focus", { detail: { id, full: true } }));
            }}
          />
        )}
      </AnimatePresence>
      <SpeechPill status={speechStatus} talk={talk.state} onCancel={talk.cancel} />
      <GlobalDictation />

      <Toasts toasts={toasts} dismiss={dismissToast} bannerHeight={bannerHeight} overlay={overlay} />
      <AwayCard meId={me?.id ?? null} agents={agents} ready={inside && canWrite} />
      <QuoteSelection />
      <BrowserViews agents={allAgents} />

      <AnimatePresence>
        {!started && (
          <motion.div
            key="welcome"
            initial={false}
            exit={{ opacity: 0, transition: { duration: 0.25, ease: EASE_SMOOTH } }}
            aria-hidden={overlay || undefined}
            className={cn(HUD_FADE, hudHide, "absolute inset-0 z-10 flex items-center justify-center bg-w-scrim/35 p-4 max-md:p-3 sm:p-8")}
          >
            <motion.section
              aria-labelledby="welcome-title"
              initial={{ opacity: 0, y: 16, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: { type: "spring", bounce: 0, visualDuration: 0.4, delay: 0.15 } }}
              exit={{ opacity: 0, y: 8, scale: 0.985, transition: { duration: 0.16, ease: EASE_SMOOTH } }}
              className={cn(PANEL, "@container w-full max-w-[36rem] overflow-hidden")}
            >
              <div className="p-4 @md:p-5 sm:p-6">
                <div className="flex items-center gap-3.5">
                  <span className="shrink-0 rounded-lg border-2 border-w-ink bg-w-aqua p-0.5 shadow-[0_2px_0_rgb(var(--w-ink))]">
                    <PlayerAvatar userId={me?.id} name={me?.name ?? me?.email} portrait={playerPortrait} size="2.5rem" tall />
                  </span>
                  <div className="min-w-0">
                    <h1 id="welcome-title" className={cn(PIXEL, "text-balance text-w-xl leading-tight text-w-strong")}>
                      {(() => {
                        const first = me?.name ? me.name.split(" ")[0] : "";
                        if (!returning || me?.onboarding) return first ? `Welcome to Loka, ${first}` : "Welcome to Loka";
                        const hour = new Date().getHours();
                        const part = hour < 5 ? "evening" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
                        return first ? `Good ${part}, ${first}` : `Good ${part}`;
                      })()}
                    </h1>
                    <p className="mt-1 text-pretty text-w-sm leading-snug text-w-text2">
                      {me?.onboarding
                        ? "Your AI teammates live here. Give them a quest and they write the code, open the pull request and tell you how it went."
                        : !agents.length
                          ? "Nobody lives here yet. Summon your main agent and ask it to bring in a few residents."
                          : agents.some((a) => a.jobs?.length)
                            ? "Your crew is hard at work. Step outside to catch up with them."
                            : "Everyone is home. Step outside and say hi."}
                    </p>
                  </div>
                </div>
                {!me?.onboarding && agents.length > 0 && (
                  <div className="mt-5 grid grid-cols-3 gap-2">
                    {([
                      { icon: UsersThree, value: agents.length, label: agents.length === 1 ? "agent" : "agents", warm: false, onClick: undefined },
                      { icon: Sword, value: agents.filter((a) => a.jobs?.length).length, label: "on quests", warm: false, onClick: undefined },
                      { icon: BellSimple, value: notes.unread, label: "need you", warm: notes.unread > 0, onClick: notes.unread > 0 ? openNotes : undefined },
                    ] as const).map((stat) => {
                      const body = (
                        <>
                          <stat.icon size={16} weight="duotone" className={cn("shrink-0", stat.warm ? "text-w-warn" : "text-w-muted")} />
                          <span className="min-w-0">
                            <span className={cn(PIXEL, "block text-w-lg leading-none tabular-nums text-w-strong")}>{stat.value}</span>
                            <span className="mt-1 block whitespace-nowrap text-w-2xs leading-none text-w-muted @md:truncate">{stat.label}</span>
                          </span>
                        </>
                      );
                      const tile = cn("flex min-w-0 flex-col items-start gap-2 rounded-lg border-2 px-3 py-2.5 text-left @md:flex-row @md:items-center @md:gap-2.5", stat.warm ? "border-w-warn/45 bg-w-lemon/60" : "border-w-line bg-w-field/70");
                      return stat.onClick ? (
                        <button key={stat.label} type="button" onClick={stat.onClick} className={cn(tile, "transition-colors duration-150 hover:bg-w-lemon", FOCUS, "focus-visible:ring-offset-0")}>
                          {body}
                        </button>
                      ) : (
                        <div key={stat.label} className={tile}>
                          {body}
                        </div>
                      );
                    })}
                  </div>
                )}
                {touch ? (
                  <p className="mt-4 text-w-xs text-w-muted">Tap to walk. Tap someone to talk.</p>
                ) : (
                  <ul className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-w-xs text-w-muted" aria-label="Controls">
                    <li className="flex items-center gap-1.5">
                      <span className="flex gap-1">
                        <Keycap size="sm">⌘</Keycap>
                        <Keycap size="sm">K</Keycap>
                      </span>
                      <span>open anything</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <span className="flex gap-1">
                        {["W", "A", "S", "D"].map((k) => (
                          <Keycap key={k} size="sm">
                            {k}
                          </Keycap>
                        ))}
                      </span>
                      <span>walk</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Keycap size="sm">Shift</Keycap>
                      <span>run</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Keycap size="sm">E</Keycap>
                      <span>talk</span>
                    </li>
                    <li className="flex items-center gap-1.5">
                      <Keycap size="sm">?</Keycap>
                      <span>all shortcuts</span>
                    </li>
                  </ul>
                )}
                {me && !me.name && (
                  <form onSubmit={(e) => void startNamed(e)} className="mt-5">
                    <label htmlFor="call-me" className="block text-w-sm font-semibold text-w-strong">
                      What should your agents call you?
                    </label>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <input
                        id="call-me"
                        autoFocus
                        value={callMe}
                        maxLength={40}
                        onChange={(e) => {
                          setCallMe(e.target.value);
                          setNameProblem(null);
                        }}
                        placeholder="Your name"
                        className={cn(INPUT, "h-10 py-0")}
                      />
                      <button type="submit" disabled={!callMe.trim() || naming} className={BTN_PRIMARY}>
                        Continue
                        <ArrowRight size={15} weight="bold" />
                      </button>
                    </div>
                    {nameProblem && (
                      <p role="alert" className="mt-2 text-w-sm text-w-danger">
                        {nameProblem}
                      </p>
                    )}
                  </form>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-3 border-t-2 border-w-line bg-w-sand/40 px-4 py-3 @md:px-5 sm:px-6">
                <span className="flex-1" />
                {!(me && !me.name) && (
                  <>
                    <button type="button" onClick={begin} className="ml-auto shrink-0 px-1 text-w-xs font-medium text-w-text2 underline decoration-w-text2/30 underline-offset-4 transition-[color,text-decoration-color] duration-150 hover:text-w-strong hover:decoration-w-strong">
                      Explore the town
                    </button>
                  <div className="flex w-full items-center gap-2 @lg:w-auto">
                    <button type="button" onClick={() => enterLoka(openPalette)} className={cn(BTN_SECONDARY, "flex-1 justify-center @lg:flex-none")}>
                      Search
                      {!touch && (
                        <span className="flex gap-0.5">
                          <Keycap size="sm">⌘</Keycap>
                          <Keycap size="sm">K</Keycap>
                        </span>
                      )}
                    </button>
                    <button type="button" onClick={openWelcomeMain} autoFocus={!touch} className={cn(BTN_PRIMARY, "min-w-0 flex-[1.4] justify-center @lg:flex-none")}>
                      <span className="truncate">{welcomeMain ? `Open ${welcomeMain.name}` : "Open Loka"}</span>
                      <ArrowRight size={15} weight="bold" />
                    </button>
                  </div>
                  </>
                )}
              </div>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      {started && (
        <div aria-hidden={overlay || undefined} className={cn("pointer-events-none absolute inset-x-0 flex p-3 sm:p-4", HUD_FADE, hudHide, touch && focus ? "bottom-24 justify-center sm:bottom-28" : "bottom-0 justify-start")}>
          {touch && focus ? (
            <button
              type="button"
              onClick={() => focus && engineRef.current?.interact(focus)}
              className={cn(PIXEL, "pointer-events-auto animate-w-rise rounded-xl border-[3px] border-w-ink bg-w-paper px-6 py-3 text-w-lg shadow-[0_4px_0_rgb(var(--w-ink))] transition-[transform,box-shadow] active:translate-y-[4px] active:shadow-none motion-reduce:animate-none")}
            >
              {focusAgent ? `Talk to ${focusAgent.name}` : engineRef.current?.labelOf(focus) ?? "Take a look"}
            </button>
          ) : scene ? null : (
            touch ? (
              <p className={cn(PIXEL, "rounded-lg bg-w-scrim/70 px-3 py-1.5 text-w-xs text-w-onscrim/85")}>Tap to walk. Tap someone to talk.</p>
            ) : (
              <p style={{ transform: bare && pinned ? `translateX(${SHELL_LEFT})` : "translateX(0px)" }} className="hidden items-center gap-3 rounded-lg bg-w-scrim/70 px-2.5 py-1.5 text-w-xs text-w-onscrim/85 backdrop-blur-[2px] transition-transform duration-300 ease-w-drawer motion-reduce:transition-none xl:flex">
                <span className="flex items-center gap-1.5">
                  <span className="flex gap-0.5">{["W", "A", "S", "D"].map((k) => <Keycap key={k} tone="scrim" size="sm">{k}</Keycap>)}</span>
                  walk
                </span>
                <span className="flex items-center gap-1.5"><Keycap tone="scrim" size="sm">E</Keycap>talk</span>
                <span className="flex items-center gap-1.5"><Keycap tone="scrim" size="sm">?</Keycap>shortcuts</span>
              </p>
            )
          )}
        </div>
      )}

      <div className="pointer-events-none absolute right-3 top-3 z-40 flex flex-col items-end gap-2">
        <MusicDock open={musicOpen && inside} meId={me?.id ?? null} onClose={() => setMusicOpen(false)} />
        {mapShown && started && !scene && (
          <div aria-hidden={overlay || undefined} className={cn(HUD_FADE, hudHide)}>
          <Minimap
            engine={engineRef}
            area={regionId === HEARTH || districtOf(regionId) ? areaName(regionId) : regionDetail?.region.name ?? "Loka"}
            open={mapOpen}
            onToggle={() => setMapOpen((o) => !o)}
            onTravel={() => {
              commitForeground(() => {
                setMapOpen(false);
                setLoka({ kind: "travel" });
              });
            }}
          />
          </div>
        )}
      </div>

      {started && scene && (
        <div aria-hidden={overlay || undefined} className={cn("pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3", HUD_FADE, hudHide)}>
          <div className="pointer-events-auto flex items-center gap-2 rounded-lg border-2 border-w-ink bg-w-paper/95 py-1 pl-3 pr-1 text-w-sm shadow-[0_3px_0_rgb(var(--w-ink))]">
            <span className={cn(PIXEL, "max-w-[12rem] truncate")}>{sceneRoom?.spec.title ?? scene.title}</span>
            {!touch && <span className="hidden text-w-muted sm:inline">Esc or the door to leave</span>}
            <button type="button" onClick={() => engineRef.current?.leaveRoom()} className={BTN_SECONDARY}>
              Leave
            </button>
          </div>
        </div>
      )}

      <ul
        aria-hidden={overlay || undefined}
        style={{ transform: bare && pinned ? `translateX(${SHELL_LEFT})` : "translateX(0px)" }}
        className={cn("pointer-events-none fixed bottom-[max(3rem,calc(2.75rem+env(safe-area-inset-bottom)))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 flex max-w-[calc(100vw-1.5rem)] flex-col items-start gap-2 transition-transform duration-300 ease-w-drawer motion-reduce:transition-none sm:absolute sm:bottom-12 sm:left-3", HUD_FADE, hudHide)}
      >
        <AnimatePresence mode="popLayout" initial={false}>
          {feed.map((f) => (
            <motion.li
              key={f.id}
              layout="position"
              {...BOTTOM_TOAST_MOTION}
              className={cn(TOAST_CARD, "w-auto max-w-full")}
            >
              <div className={cn(TOAST_INNER, "flex items-center gap-2.5 p-2 pr-3 text-w-sm font-medium text-w-strong")}>
                <span aria-hidden className={cn(TOAST_TILE, "bg-w-lemon text-w-warn")}>
                  <Scroll size={15} weight="duotone" />
                </span>
                <span className="min-w-0 break-words">{f.text}</span>
                {f.count > 1 && <span className="shrink-0 whitespace-nowrap rounded-md bg-w-sand px-1.5 py-0.5 text-w-2xs font-semibold tabular-nums text-w-warn">x{f.count}</span>}
              </div>
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>

      <AnimatePresence>
      {windowOpen && (
        <motion.div
          key="window"
          {...scrimMotion(0)}
          initial={keyboardOpen.current ? false : scrimMotion(0).initial}
          data-app={menu ? "" : undefined}
          data-app-rail={menu && canRead ? "" : undefined}
          data-tabs={menu && companionHost ? "" : undefined}
          className={cn(
            "absolute inset-0 z-30 flex",
            callPill && "pt-[calc(max(0.5rem,env(safe-area-inset-top))_+_3.25rem)] sm:pt-[calc(max(0.5rem,env(safe-area-inset-top))_+_3.25rem)]",
            menu ? "group/app bg-w-paper" : "items-end justify-center bg-w-scrim/30 p-3 sm:p-6",
          )}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) closeWindow();
          }}
        >
          <div className={menu ? "relative flex min-h-0 min-w-0 flex-1" : "contents"}>
          <PanelBoundary resetKey={companionHost ? (focusedCenterTab?.key ?? windowKey) : windowKey} onLeave={closeAllWindows}>
          {companionHost ? (
            <motion.div
              key="companion-host"
              initial={keyboardOpen.current ? false : viewMotion.initial}
              animate={viewMotion.animate}
              className="mx-auto flex h-full w-full origin-bottom flex-col"
            >
              {withSide(
                questRoomInMain && historyFocus?.taskId ? (
                  <QuestRoom
                    key={historyFocus.taskId}
                    taskId={historyFocus.taskId}
                    initial={historyFocus.page}
                    initialRequest={historyFocus.request}
                    focus={historyFocus.item}
                    sideToggle={sideToggle}
                    agents={agents}
                    meId={me?.id ?? null}
                    onOpenAgent={openAgent}
                    onOpenSession={(sessionId, agentId) => {
                      commitForeground(() => {
                        setHistory(agentId);
                        setHistoryFocus({ sessionId });
                      });
                    }}
                    onClose={() => {
                      commitForeground(() => {
                        setHistory(false);
                        setHistoryFocus(null);
                      });
                    }}
                  />
                ) : null,
                true,
                focusedView === "chat" || (typeof focusedView === "string" && focusedView.startsWith("agent:")),
              )}
            </motion.div>
          ) : (
          <>
          {chatOpen && (
            <motion.div key="chat-layer" initial={keyboardOpen.current ? false : viewMotion.initial} animate={viewMotion.animate} data-find-scope={windowKey === "chat" ? "" : undefined} inert={windowKey !== "chat"} className={cn("mx-auto h-full w-full origin-bottom flex-col", windowKey === "chat" ? "flex" : "hidden")}>
              <PanelBoundary resetKey={`${windowKey}:${chatChannel ?? chatAgent ?? ""}`} onLeave={closeAllWindows}>
              {withSide(<ChatPanel
                meId={me?.id ?? null}
                agents={agents}
                teams={worldTeams}
                canPost={canWrite}
                initialChannel={chatChannel ?? (chatAgent ? null : chatLast.channelId)}
                initialAgent={
                  chatChannel
                    ? null
                    : chatAgent ?? (chatLast.agentId && chatAgents.some((a) => a.id === chatLast.agentId) ? chatLast.agentId : chatLast.channelId ? null : mainId)
                }
                onSelect={rememberChat}
                onNavigate={(target, request) => void navigate(target, request)}
                onBeginNavigation={cancelPendingNavigation}
                talkable={chatAgents}
                mainId={mainId}
                renderAgent={(agent, nav) =>
                  renderAgentDialog(agent, { key: `chat:${agent.id}`, embedded: true, foreground: nav.foreground, surface: "chat", onClose: nav.back, onOpenAgent: nav.open })
                }
                foreground={conversationForeground}
                onClose={closeChat}
                onClearMessageFocus={dismissMessageFocus}
                onOpenAgent={openAgent}
                onUnreadChange={() => {
                  loadChatUnread();
                  loadNotes();
                }}
                agentUnread={notes.by_agent}
                focusAgent={chatFocus}
                focusChannel={chatChannelFocus}
              />, windowKey === "chat", true)}
              </PanelBoundary>
            </motion.div>
          )}
          {dialogAgent && (
            <motion.div key="agent-layer" initial={keyboardOpen.current ? false : viewMotion.initial} animate={viewMotion.animate} data-find-scope={lowerWindow === "agent" && windowKey.startsWith("agent:") ? "" : undefined} inert={!windowKey.startsWith("agent:")} className={cn("mx-auto h-full w-full origin-bottom flex-col", windowKey.startsWith("agent:") ? "flex" : "hidden")}>
              <PanelBoundary resetKey={`${windowKey}:${dialogAgent.id}`} onLeave={closeAllWindows}>
              {withSide(renderAgentDialog(dialogAgent, { onClose: closeDialog, key: targetKey(dialog), onOpenAgent: openAgent, foreground: conversationForeground, surface: "agent" }), windowKey.startsWith("agent:"), true)}
              </PanelBoundary>
            </motion.div>
          )}
          <AnimatePresence mode="popLayout">
          {baseWindowKey !== "chat" && !baseWindowKey.startsWith("agent:") && (
          <motion.div
            key={baseWindowKey}
            {...viewMotion}
            initial={keyboardOpen.current ? false : viewMotion.initial}
            data-find-scope={!reports ? "" : undefined}
            inert={reports ? true : undefined}
            className={cn("w-full origin-bottom", menu ? "mx-auto flex h-full flex-col" : "max-w-3xl 2xl:max-w-4xl", reports && "hidden")}
          >
            {creatingAgent ? (
              <CreateAgentDialog
                onBeginNavigation={cancelPendingNavigation}
                onCreated={(agent, request) => {
                  storeAgent(agent);
                  void refreshSnapshot();
                  if (request.current()) void navigate({ kind: "agent", id: agent.id, agent }, request);
                }}
                onClose={() => commitForeground(() => setCreatingAgent(false))}
              />
            ) : youOpen ? (
              <YouPanel
                key={focusSection?.at ?? 0}
                me={me}
                assistant={assistant}
                voiceReplies={voiceReplies}
                onToggleVoice={toggleVoiceReplies}
                onRename={rename}
                onStatus={setStatus}
                onNewArt={setNewArt}
                onBeforeBigWork={setBeforeBigWork}
                onOpenAssistant={() => void summonAssistant()}
                onOpenPro={() => showAuxiliary(() => setProOpen(true))}
                controlPlane={controlPlane}
                focusSection={focusSection}
                onNavigate={(select) => commitForeground(() => select())}
                onClose={() => commitForeground(() => setYouOpen(false))}
              />
            ) : folderShop ? (
              withSide(
<FolderWorkshop
                agents={agents}
                meId={me?.id ?? null}
                onClose={() => commitForeground(() => setFolderShop(false))}
                onHistory={() => navigateSurface(() => {
                  setFolderShop(false);
                  setHistory(null);
                })}
              />,
              !reports,
              )
            ) : browserOpen ? (
              withSide(
                <InAppBrowser
                  agents={agents.filter((a) => a.owner_user_id === me?.id)}
                  visible={windowKey === "browser" && !paletteOpen && !workbench && !dockMenu && !newTabAt && !draggingTab && !sourceMenu && !tabList}
                  startUrl={browserUrl}
                  show={browserShow}
                  sideToggle={sideToggle}
                  onTalk={async (id) => {
                    await loadChatUnread();
                    cancelPendingNavigation();
                    showSideChat(channelSide(id), true);
                  }}
                  onClose={() => commitForeground(() => setBrowserOpen(false))}
                />,
                !reports,
              )
            ) : changelogOpen ? (
              <ChangelogPanel onClose={() => commitForeground(() => setChangelogOpen(false))} />
            ) : loka?.kind === "academy" ? (
              withSide(
                <AcademySheet
                  key="academy"
                  meId={me?.id ?? null}
                  target={loka}
                  initialTab={loka.tab}
                  waitingOn={waitingOn}
                  agents={agents}
                  onOpenAgent={openAgent}
                  onFix={fixRefusal}
                  onNavigate={() => cancelPendingNavigation().request}
                  navigationCurrent={navigationRequest.current}
                  onClose={reports ? NOOP : () => {
                    commitForeground(() => {
                      setLoka(null);
                      setWaitingOn(null);
                      canvasRef.current?.focus();
                    });
                  }}
                />,
                !reports,
              )
            ) : listsOpen ? (
              withSide(
                <ListsPanel
                  active={!reports}
                  items={items}
                  agents={agents}
                  meId={me?.id ?? null}
                  canWrite={canWrite}
                  focusId={worldLink?.kind === "list" ? worldLink.id : null}
                  initialFocus={focusedList}
                  onFocusChange={(id) => updateWorldLink("list", id)}
                  todoFocus={todoFocus}
                  onNavigateList={(item, request) => item ? void navigate({ kind: "list", id: item.id, item }, request) : navigateSurface(() => setListsOpen(true), true)}
                  onNavigateTodo={(todo) => void navigate({ kind: "todo", id: todo.id, todo })}
                  onBeginNavigation={cancelPendingNavigation}
                  sideToggle={sideToggle}
                  onClose={reports ? NOOP : closeLists}
                  onChanged={() => void refreshItems()}
                />,
                !reports,
              )
            ) : quick !== false ? (
              withSide(
<QuickChatWindow
                key={`${quick.agentId ?? ""}:${quick.sessionId ?? ""}`}
                agents={myAgents}
                mentionAgents={agents}
                mainAgentId={assistant?.id ?? null}
                meId={me?.id ?? null}
                initialAgentId={quick.agentId ?? null}
                initialSessionId={quick.sessionId ?? null}
                onOpenAgent={openAgent}
                onClose={reports ? NOOP : () => commitForeground(() => setQuick(false))}
                onBeginNavigation={cancelPendingNavigation}
                onNavigate={(show, request) => void navigate({ kind: "surface", show, preservePanels: true }, request)}
                call={{ quickId: call.quickId, minimised: call.minimised }}
                onCall={openQuickCall}
                onHangUp={hangUpCall}
                onCallSlot={onCallSlot}
              />,
              !reports,
              )
            ) : history !== false && historyFocus?.taskId && !historyFocus.sessionId ? (
              withSide(
              <QuestRoom
                key={historyFocus.taskId}
                taskId={historyFocus.taskId}
                initial={historyFocus.page}
                initialRequest={historyFocus.request}
                focus={historyFocus.item}
                sideToggle={sideToggle}
                agents={agents}
                meId={me?.id ?? null}
                onOpenAgent={openAgent}
                onOpenSession={(sessionId, agentId) => {
                  commitForeground(() => {
                    setHistory(agentId);
                    setHistoryFocus({ sessionId });
                  });
                }}
                onClose={reports ? NOOP : () => {
                  commitForeground(() => {
                    setHistory(false);
                    setHistoryFocus(null);
                  });
                }}
              />,
              !reports,
              )
            ) : history !== false ? (
              <HistoryPanel
                key={`${history}:${historyFocus?.sessionId ?? historyFocus?.taskId ?? ""}`}
                agents={agents}
                initialAgentId={history}
                focus={historyFocus}
                onNavigate={(select) => commitForeground(() => select())}
                onClose={reports ? NOOP : () => {
                  commitForeground(() => {
                    setHistory(false);
                    setHistoryFocus(null);
                  });
                }}
              />

            ) : board ? (
              withSide(
<Board
                active={!reports}
                view={board}
                onViewChange={(view) => navigateSurface(() => setBoard(view))}
                teamFocus={worldLink?.kind === "team" ? worldLink.id : null}
                focusedTeam={focusedTeamRecord}
                teams={worldTeams}
                onTeamFocus={(id) => id ? void navigate({ kind: "team", id }) : navigateSurface(() => setBoard("teams"))}
                agents={agents}
                archived={archivedAgents}
                viewer={me ? { id: me.id, role: me.role } : null}
                places={items.filter((i) => i.kind === "building" || i.kind === "decoration" || i.kind === "critter")}
                onVisitPlace={(id) => {
                  navigateSurface(() => {
                    const ok = engineRef.current?.walkToPlacement(id) ?? false;
                    canvasRef.current?.focus();
                    if (!ok) pushToast({ id: Date.now(), text: "No space on the map" });
                  });
                }}
                onClose={reports ? NOOP : closeBoard}
                canCreate={canWrite}
                onCreate={openCreateAgent}
                onNewQuest={assistant ? () => openAgent(assistant.id, undefined, "work") : undefined}
                onOpen={openAgent}
                onOpenQuest={(task) => void navigate({ kind: "quest", id: task.id, agentId: task.assigned_agent_id, loaded: canWrite })}
                onVisit={(id) => {
                  navigateSurface(() => {
                    engineRef.current?.walkTo({ kind: "resident", id });
                    canvasRef.current?.focus();
                  });
                }}
              />,
              !reports,
              )
            ) : loka ? (
              <div className="mx-auto flex max-h-full w-full max-w-3xl">
                {loka.kind === "npc" ? (
                  <NpcTalkSheet
                    key={loka.id}
                    npc={loka}
                    meId={me?.id ?? null}
                    agents={agents}
                    onFix={fixRefusal}
                    onSay={(text) => engineRef.current?.folkSay(loka.id, text)}
                    onClose={reports ? NOOP : () => {
                      commitForeground(() => {
                        setLoka(null);
                        canvasRef.current?.focus();
                      });
                    }}
                  />
                ) : (
                  <TravelSheet
                    regions={regions}
                    current={regionId}
                    visited={visited}
                    onTravel={(id) => {
                      commitForeground(() => setLoka(null));
                      void travel(id);
                    }}
                    onClose={reports ? NOOP : () => commitForeground(() => setLoka(null))}
                  />
                )}
              </div>
            ) : sheet ? (
              <div className="mx-auto flex max-h-full w-full max-w-3xl">
                <PlaceSheetView
                  sheet={sheet}
                  agents={agents}
                  meId={me?.id ?? null}
                  isAdmin={isAdmin}
                  canInstall={isAdmin}
                  onSheet={(next) => commitForeground(() => setSheet(next))}
                  onClose={reports ? NOOP : () => {
                    commitForeground(() => {
                      setSheet(null);
                      canvasRef.current?.focus();
                    });
                  }}
                  onOpenAgent={openAgent}
                  onAgentUpdated={storeAgent}
                />
              </div>
            ) : dialog?.kind === "plot" ? (
              <PlotDialog hasAssistant={Boolean(assistant)} canCreate={canWrite} onCreate={openCreateAgent} onAsk={() => void summonAssistant()} onClose={reports ? NOOP : closeDialog} />
            ) : terminalFront ? (
              withSide(<TerminalSlot node={terminalNode} holder={terminalHolder} />, !reports)
            ) : null}
          </motion.div>
          )}
          {reports && (
            <motion.div
              key="reports"
              {...viewMotion}
              initial={keyboardOpen.current ? false : viewMotion.initial}
              data-find-scope
              className="mx-auto flex h-full w-full origin-bottom flex-col"
            >
              {(inWorkspace ? withRail : withSide)(
                <ReportsPanel
                  agents={agents}
                  meId={me?.id ?? null}
                  canWrite={canWrite}
                  selection={reports}
                  workspace={{
                    channel: railDetail && !railDetail.report.task_id ? (railDetail.report.channel_id ?? null) : null,
                    onShowChannel: () => showWorkspaceChat("room"),
                    onCall: callAboutWorkspace,
                    onDetail: setWorkspaceDetail,
                    summary: inWorkspace ? (
                      <WorkspaceSummary
                        detail={railDetail}
                        agents={agents}
                        meId={me?.id ?? null}
                        onOpenAgent={openAgent}
                        onOpenSession={(sessionId, agentId) => {
                          commitForeground(() => {
                            setHistory(agentId);
                            setHistoryFocus({ sessionId });
                          });
                        }}
                        onOpenQuest={(id) => void navigate({ kind: "quest", id })}
                        onShowRoom={() => showWorkspaceChat("room")}
                      />
                    ) : null,
                  }}
                  leaveRequest={reportLeaveRequest}
                  onNavigate={(selection, request) => void navigate({ kind: "report", ...selection }, request)}
                  onBeginNavigation={cancelPendingNavigation}
                  onNotice={(text) => pushToast({ id: Date.now(), kind: "report.access", text })}
                  sideToggle={inWorkspace ? railToggle : sideToggle}
                  onClose={() => void closeReports()}
                  onOpenAgent={openAgent}
                />,
              )}
            </motion.div>
          )}
          </AnimatePresence>
          </>
          )}
          </PanelBoundary>
          </div>
        </motion.div>
      )}
      </AnimatePresence>

      <div ref={terminalHolder} hidden />
      {presenceMounted(terminalPresence) &&
        terminalNode &&
        createPortal(
          <TerminalPanel
            meId={me?.id ?? null}
            front={terminalFront || terminalDocked || terminalInPane}
            place={terminalPlace}
            inPane={terminalInPane}
            onBeside={wide ? terminalBeside : undefined}
            onPlace={(next) => {
              changeCompanion((c) => closeTab(c, "terminal"));
              if (next.dock === "window" && terminalPlace.dock !== "window") navigateSurface(() => {
                setTerminalPlace(next);
                showTerminal();
              });
              else setTerminalPlace(next);
            }}
            command={terminalCommand}
            sideToggle={sideToggle}
            readerRef={terminalReader}
            closerRef={terminalCloser}
            request={terminalRequest}
            notice={terminalTalkNote}
            onTyped={onTerminalTyped}
            onMinimize={() => commitForeground(() => moveTerminal("minimize"))}
            onClose={() => commitForeground(() => moveTerminal("close"))}
          />,
          terminalNode,
        )}

      {voiceAgent && (
        <VoiceMode
          key={`${voiceAgent.id}:${call.quickId ?? ""}`}
          agent={voiceAgent}
          quickId={call.quickId}
          about={call.about}
          minimised={call.minimised}
          slot={callSlot}
          onMinimise={minimiseCall}
          onRestore={restoreCall}
          onHangUp={() => {
            callDispatch({ type: "hang_up" });
            if (!windowOpen) canvasRef.current?.focus();
          }}
          onPill={setCallPill}
        />
      )}

      {workbench && (
        <Workbench
          frame={bare ? undefined : stageInset(terminalDocked ? terminalPlace : null, false, canRead)}
          framed={canRead}
          request={workbench}
          agents={agents}
          closeRequest={closeWorkbench}
          renderAgent={(agent, attach) =>
            renderAgentDialog(agent, {
              key: `workbench:${agent.id}`,
              embedded: true,
              attach,
              surface: "workbench",
              foreground: { ...conversationForeground, workbenchOpen: Boolean(workbench) },
              onClose: () => {},
              onOpenAgent: openAgent,
            })
          }
          onOpenAgent={openAgent}
          onClose={() => {
            const request = workbenchCloseNavigation.current ?? undefined;
            commitForeground(() => {
              setWorkbench(null);
              canvasRef.current?.focus();
            }, request);
          }}
        />
      )}

      <DesktopCommandPalette
        open={paletteOpen}
        initialSearch={paletteQuery}
        canWorkshop={canWrite}
        onOpenWorkshop={() => {
          const target = dialog?.kind === "resident" ? dialog.id : focus?.kind === "resident" ? focus.id : scene?.placeId.startsWith("house:") ? scene.placeId.slice(6) : null;
          navigateSurface(() => setWorkbench(target ? { agentId: target } : {}));
        }}
        agents={agents}
        canRead={canRead}
        canWrite={canWrite}
        isAdmin={isAdmin}
        onOpenChange={(open, request) => {
          if (open) showAuxiliary(() => setPaletteOpen(true), request);
          else commitForeground(() => setPaletteOpen(false), request);
        }}
        onBeginNavigation={cancelPendingNavigation}
        onOpenAgent={openAgent}
        onOpenQuests={() => navigateSurface(() => setBoard("quests"))}
        onOpenChat={() => navigateSurface(() => { raiseLayer("chat"); setChatOpen(true); })}
        onOpenHistory={() => navigateSurface(() => setHistory(null))}
        onOpenFolderWorkshop={() => navigateSurface(() => setFolderShop(true))}
        onOpenAssistant={summonAssistant}
        onOpenYou={openSettings}
        onOpenDevices={openDevices}
        onOpenPro={() => showAuxiliary(() => setProOpen(true))}
        onOpenLists={() => navigateSurface(() => setListsOpen(true), true)}
        onOpenTerminal={() => openTerminal()}
        onTerminalChat={() => navigateSurface(() => {
          setSide({ id: sideAgent?.id ?? side.id ?? mainId ?? null, open: true });
          setTerminalPlace((prev) => ({ ...prev, dock: "window" }));
          showTerminal();
        })}
        onTerminal={(command) => runTerminalCommand(command)}
        terminalDevices={terminalDevices}
        canTerminal={canWrite && terminalFeature?.state !== "unavailable"}
        browserAgents={browserFeature?.state === "ready" ? agents.filter((a) => ownsAgent(a, me?.id)) : []}
        onOpenShortcuts={(request) => showAuxiliary(() => setShortcutsOpen(true), request)}
        mainAgent={assistant}
        onJump={(to, request) => {
          const navigation = request ?? cancelPendingNavigation();
          if (to.kind === "rules") return openSection("world-rules", to.id, navigation);
          if (to.kind === "device") return openSection("world-devices", to.id, navigation);
          if (to.kind === "you") {
            return void navigate({ kind: "surface", show: (accepted) => {
              try {
                window.localStorage.setItem("world.you.page", to.page);
              } catch {}
              setYouOpen(true);
              setFocusSection({ id: to.focus ?? `page:${to.page}`, at: accepted.request });
            } }, navigation);
          }
          if (to.kind === "map") return void commitForeground(() => setMapShown((o) => !o), navigation);
          if (to.kind === "music") return void commitForeground(() => setMusicOpen(true), navigation);
          if (to.kind === "notifications") return void showAuxiliary(() => setNotesOpen(true), navigation);
          if (to.kind === "academy") return void navigate({ kind: "academy", target: { tab: to.tab, challengeId: to.challengeId ?? null, courseId: to.courseId ?? null } }, navigation);
          if (to.kind === "teams" && to.id) return void navigate({ kind: "team", id: to.id }, navigation);
          if (to.kind === "list" || to.kind === "region" || to.kind === "place") return void navigate({ kind: to.kind, id: to.id }, navigation);
          if ((to.kind === "schedules" || to.kind === "feeds" || to.kind === "kit") && !agentsRef.current.some((a) => a.id === to.agentId)) {
            pushToast({ id: Date.now(), text: "Link unavailable" });
            return;
          }
          navigateSurface(() => {
            if (to.kind === "schedules" || to.kind === "feeds") setSheet({ kind: "agents", surface: to.kind, agentId: to.agentId, focusId: to.id });
            else if (to.kind === "kit") setSheet({ kind: "kit", agentId: to.agentId, focus: { id: to.id, kind: to.itemKind } });
            else if (to.kind === "teams") setBoard("teams");
            else if (to.kind === "surface") setSheet({ kind: "agents", surface: to.surface });
            else if (to.kind === "travel") setLoka({ kind: "travel" });
            else if (to.kind === "new-agent") setCreatingAgent(true);
          }, undefined, navigation);
        }}
      />
      <ConfirmDialog request={confirmRequest} onDone={() => setConfirmRequest(null)} />
      <ConfirmHost />
      <NewTabMenu at={newTabAt} onClose={() => setNewTabAt(null)} choices={newTabAt ? newTabChoices(newTabAt.pane) : []} />
      <SourceMenu
        at={sourceMenu?.at ?? null}
        onClose={() => setSourceMenu(null)}
        onHere={(pane) => {
          if (!sourceMenu) return false;
          return placePreparedSource(sourceMenu.prepared, (current, key) => moveTab(current, key, pane));
        }}
        onCenter={() => {
          if (!sourceMenu) return false;
          return placePreparedSource(sourceMenu.prepared, (current, key) => moveTab(current, key, centerIndex(current)));
        }}
      />
      <TabListMenu
        at={tabList}
        onClose={() => setTabList(null)}
        onFocus={(key) => {
          changeCompanion((current) => {
            const pane = paneOf(current, key);
            if (pane < 0) return current;
            const next = showTab(current, pane, key);
            return next.panes[pane].region === "center" || next.open ? next : { ...next, open: true };
          });
          focusCompanionTabButton(key);
        }}
        onCopy={(key) => {
          void navigator.clipboard.writeText(key).then(() => pushToast({ id: Date.now(), text: "Tab key copied." })).catch(() => {});
        }}
      />
      <DockMenu
        at={dockMenu}
        onClose={() => setDockMenu(null)}
        onDock={(key, region) => changeCompanion((c) => dockTab(c, key, region))}
        onSplit={(key, dir) => changeCompanion((c) => splitTab(c, key, dir))}
        onCloseTab={closeCompanionTab}
        onMain={(key, agentId) => {
          closeCompanionTab(key);
          openAgent(agentId);
        }}
        onGroup={(key) => changeCompanion((c) => newGroup(c, key))}
        onUngroup={(key) => changeCompanion((c) => ungroupTab(c, key))}
      />
      <TabGroupMenu
        at={tabGroupMenu}
        onClose={() => setTabGroupMenu(null)}
        onRename={(id, name) => changeCompanion((c) => updateGroup(c, id, { name }))}
        onColor={(id, color) => {
          changeCompanion((c) => updateGroup(c, id, { color }));
          setTabGroupMenu((at) => (at && at.group.id === id ? { ...at, group: { ...at.group, color } } : at));
        }}
        onCollapse={(id, collapsed) => changeCompanion((c) => updateGroup(c, id, { collapsed }))}
        onUngroup={(id) => changeCompanion((c) => dissolveGroup(c, id))}
        onCloseGroup={(id) => closeCompanionTabs(groupTabKeys(companionRef.current, id))}
      />
      <AnimatePresence>
      {proOpen && (
        <motion.div
          key="pro"
          {...SCRIM_MOTION}
          className={cn(SCRIM, "z-50 p-4")}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) commitForeground(() => setProOpen(false));
          }}
        >
          <motion.div {...MODAL_MOTION} className="flex w-full max-w-md justify-center">
            <ProSheet onClose={() => commitForeground(() => setProOpen(false))} />
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>
      <AnimatePresence>{shortcutsOpen && <ShortcutSheet key="shortcuts" onClose={() => commitForeground(() => setShortcutsOpen(false))} />}</AnimatePresence>
      <FindBar
        onNoScope={() => {
          showAuxiliary(() => {
            setPaletteQuery("");
            setPaletteOpen(true);
          });
        }}
      />
    </div>
    <AnimatePresence>{(engineGen === 0 || !restoreSettled || !loaded) && <WorldSplash key="splash" exit />}</AnimatePresence>
    </>
    </LiveQuestsProvider>
    </MotionConfig>
  );
}
