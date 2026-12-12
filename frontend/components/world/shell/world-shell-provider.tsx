"use client";

import { SOLO } from "@/lib/edition";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  activeKey,
  allTabs,
  centerColumns,
  centerIndex,
  centerTabsCount,
  closeTab,
  isViewId,
  MAIN_TAB,
  makeTab,
  makeViewTab,
  newWebTab,
  openBeside,
  openChatSplit,
  openInPlace,
  openTab,
  paneOf,
  rehomeHiddenMain,
  restoreSplit,
  showMain,
  showTab,
  splitLabel,
  tabLabel,
  tabShown,
  type CompanionTab,
} from "@/lib/companion";
import { markChangelogSeen, takeChangelogToast } from "@/lib/changelog";
import { isDesktopApp } from "@/lib/desktop";
import type { ConversationForeground } from "@/lib/exact-world-navigation";
import { useFeature } from "../setup-hint";
import { OPEN_WORKSPACE } from "@/lib/workspace-layout";
import { channelLabel, channelSide, sideTarget, tabQuoteTarget } from "@/lib/side-target";
import { presenceMounted } from "@/lib/terminal-close";
import { deviceChoices } from "@/lib/terminal-layout";
import { isViewTab, type ViewTab } from "@/lib/view-tabs";
import { residentFor, worldApi, type WorldAgent } from "@/lib/world";
import { dedupeAgentJobs } from "@/lib/world-jobs";
import type { WorldStartupSnapshot } from "@/lib/world-startup";
import { CALL_ABOUT_EVENT } from "@/lib/canvas-quote";
import { useDesktopApp } from "@/lib/use-desktop";
import { usePortrait } from "../channel-ui";
import { PLAYER_LOOK, type LokaEngine } from "../engine";
import { atLeast, SLOT_ICONS, type Me, type Slot } from "../hud";
import { OPEN_BROWSER, useBrowserShow } from "../in-app-browser";
import { preloadPanels } from "../lazy";
import { useMediaQuery } from "../mobile-shell";
import { MODAL_MOTION, VIEW_MOTION } from "../motion";
import { parseOpens } from "../places";
import { setTerminalShown, useAppRunner } from "../run-command";
import { HEARTH } from "../world";
import { useCompanionStore } from "./companion-store";
import { useLokaEvents, useWorldEvents } from "./event-stream";
import { besideSide, documentIsVisible, documentVisibleOnServer, OPEN_ACTIONS, subscribeDocumentVisibility } from "./helpers";
import { useWorldNavigation, VIEW_SLOT } from "./navigation-store";
import { WELCOMED_KEY, WINDOW_NAMES } from "./types";
import { useWorldData } from "./use-world-data";
import { useWorldEngine } from "./use-world-engine";
import { useWorldVoice } from "./use-world-voice";

function useWorldShellValue({
  initialMe,
  initialWorld,
}: {
  initialMe: Me | null;
  initialWorld?: Promise<WorldStartupSnapshot | null>;
}) {
  const documentVisible = useSyncExternalStore(subscribeDocumentVisibility, documentIsVisible, documentVisibleOnServer);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [tabbed, setTabbed] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 768px)");
    const update = () => setTabbed(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const phoneScreen = useMediaQuery("(max-width: 767px)", false);
  const desktopApp = useDesktopApp();
  const [returning] = useState(() => {
    try {
      return window.localStorage.getItem(WELCOMED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [callMe, setCallMe] = useState("");
  const [naming, setNaming] = useState(false);
  const [nameProblem, setNameProblem] = useState<string | null>(null);

  const data = useWorldData({ initialMe, initialWorld });
  const { me, agents, allAgents, mainId, assistant, canRead, canWrite, isAdmin, loaded, items, notes, chatUnread, channelList, runners, openTargetsRef, dismissToasts, pushToast, refreshSnapshot, reloadMe, rename } = data;
  useEffect(() => {
    if (loaded) return preloadPanels();
  }, [loaded]);
  useBrowserShow(me?.id ?? null);

  const engineRefBridge = useRef<LokaEngine | null>(null);
  const canvasRefBridge = useRef<HTMLCanvasElement | null>(null);
  const travelRefBridge = useRef<(to: string, label?: string) => Promise<void>>(async () => {});
  const setSceneBridge = useRef<React.Dispatch<React.SetStateAction<{ placeId: string; title: string; room?: string; at?: { x: number; y: number } } | null>>>(() => {});
  const setImmersiveBridge = useRef<(on: boolean) => void>(() => {});
  const clearInjectedBridge = useRef<() => void>(() => {});
  const insideRefBridge = useRef(false);
  const voiceAgentIdRefBridge = useRef<string | null>(null);
  const shellSlotsRef = useRef<Slot[]>([]);
  const openSlotsRef = useRef<Slot[]>([]);

  const nav = useWorldNavigation({
    initialMe,
    data,
    tabbed,
    inside: insideRefBridge.current,
    setImmersive: useCallback((on: boolean) => setImmersiveBridge.current(on), []),
    engineRef: engineRefBridge,
    canvasRef: canvasRefBridge,
    voiceAgentId: voiceAgentIdRefBridge.current,
    travelRef: travelRefBridge,
    setScene: useCallback((arg) => setSceneBridge.current(arg), []),
    shellSlotsRef,
    onClearInjected: useCallback(() => clearInjectedBridge.current(), []),
  });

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
  nav.chatAgentsRef.current = chatAgents;

  const companionStore = useCompanionStore({
    me,
    initialMe,
    activeScope: data.activeScope,
    allAgents,
    tabbed,
    canWrite,
    cancelPendingNavigation: nav.cancelPendingNavigation,
    onStartTerminalTab: (device) => nav.startTerminalTab(device),
    onMessageJump: (link, tabKey, request) => {
      if (link.agent_id) nav.setAgentMessageFocus({ agentId: link.agent_id, nonce: request.request, surface: "agent" });
      nav.setMessageJump({ link, current: request.current, tabKey });
    },
    onCloseAllWindows: () => nav.closeAllWindows(),
    onCloseWindow: () => nav.closeWindow(companionHost),
    onClearHostedWindowFlags: () => nav.clearHostedWindowFlags(),
    onClearViewFlag: (key) => nav.clearViewFlag(key),
  });
  nav.attachCompanion(companionStore);

  const { companion, companionRef, changeCompanion, liveTitles, setLiveTitles, titleClears, centerHosted, setCenterHosted, hintPane, stashSplit, openWithPaneHint, openTabHere, closeCompanionTab, tabLibrary } = companionStore;

  const engine = useWorldEngine({
    loaded,
    art: data.art,
    roster: data.roster,
    mapKey: data.mapKey,
    mainId,
    me,
    meRef: data.meRef,
    agents,
    agentsRef: data.agentsRef,
    items,
    itemsRef: data.itemsRef,
    regionId: data.regionId,
    setRegionId: data.setRegionId,
    regionRef: data.regionRef,
    regionDetail: data.regionDetail,
    setRegionDetail: data.setRegionDetail,
    regionDetailRef: data.regionDetailRef,
    setVisited: data.setVisited,
    runners,
    notesUnread: notes.unread,
    chatUnread,
    sightingAt: data.sightingAt,
    budgetAlarmAt: data.budgetAlarmAt,
    worldTeams: data.worldTeams,
    myAgents: data.myAgents,
    canWrite,
    agentAccess,
    documentVisible,
    overlay: nav.overlay,
    menu: nav.menu,
    benchOver: nav.benchOver,
    loka: nav.loka,
    lokaRef: nav.lokaRef,
    linkedMap: nav.linkedMap,
    setLinkedMap: nav.setLinkedMap,
    worldLinkRequest: nav.worldLinkRequest,
    linkedTravelPending: nav.linkedTravelPending,
    traveling: nav.traveling,
    travelRun: nav.travelRun,
    navigationRequest: nav.navigationRequest,
    clearWorldLink: nav.clearWorldLink,
    onOpenNpc: nav.openNpc,
    pushToast,
    windowOpenRef: nav.windowOpenRef,
    overlayRef: nav.overlayRef,
  });

  engineRefBridge.current = engine.engineRef.current;
  canvasRefBridge.current = engine.canvasRef.current;
  travelRefBridge.current = engine.travelRef.current;
  setSceneBridge.current = engine.setScene;
  setImmersiveBridge.current = engine.setImmersive;
  insideRefBridge.current = engine.inside;

  const voice = useWorldVoice({
    agents,
    allAgents,
    assistant,
    mainId,
    dialog: nav.dialog,
    focus: engine.focus,
    quick: nav.quick,
    inside: engine.inside,
    canWrite,
    otherMenu: nav.otherMenu,
    cancelPendingNavigation: nav.cancelPendingNavigation,
    onInjectVoiceToAgent: nav.injectVoiceToAgent,
    onOpenVoiceDialog: nav.openVoiceDialog,
    onRestoreCall: (id, quickId, callSlot) => {
      if (callSlot?.isConnected) return;
      if (quickId) {
        if (nav.quick === false) nav.openQuickForCall(id, quickId);
        return;
      }
      const agentTab = `agent:${id}`;
      if (tabbed && paneOf(companion, agentTab) >= 0) {
        const existing = paneOf(companion, agentTab);
        changeCompanion((c) => {
          const at = paneOf(c, agentTab);
          return at < 0 ? c : showTab(c, at, agentTab);
        });
        if (centerColumns(companion).flat().length > 1 || companion.panes[existing]?.active === agentTab) hintPane(existing);
        return;
      }
      if (nav.dialog?.kind === "resident" && nav.dialog.id === id && !nav.reports && !nav.listsOpen && !nav.terminalFront) return;
      nav.openAgent(id);
    },
    pushToast,
  });
  voiceAgentIdRefBridge.current = voice.voiceAgentId;
  clearInjectedBridge.current = () => voice.setInjected(null);

  useWorldEvents({
    setControlPlane: data.setControlPlane,
    setAgents: data.setAgents,
    setAsides: data.setAsides,
    setFeed: data.setFeed,
    setSightingAt: data.setSightingAt,
    setBudgetAlarmAt: data.setBudgetAlarmAt,
    agentsRef: data.agentsRef,
    meRef: data.meRef,
    engineRef: engine.engineRef,
    scopeIdentityRef: data.scopeIdentityRef,
    loadInFlight: data.loadInFlight,
    agentRefreshInFlight: data.agentRefreshInFlight,
    voiceRepliesRef: data.voiceRepliesRef,
    inCallRef: voice.inCallRef,
    talkingToRef: data.talkingToRef,
    navigateRef: nav.navigateRef,
    onOpenUsageSheet: nav.openUsageSheet,
    onOpenLists: nav.openListsSurface,
    pushToast,
    dismissToasts,
    load: data.load,
    refreshItems: data.refreshItems,
    refreshSnapshot,
    scheduleItems: data.scheduleItems,
    refreshAgents: data.refreshAgents,
    invalidateAgentReads: data.invalidateAgentReads,
    loadNotes: data.loadNotes,
    loadChatUnread: data.loadChatUnread,
    scheduleChatUnread: data.scheduleChatUnread,
    reloadMe,
    progress: data.progress,
  });

  useLokaEvents({
    meRef: data.meRef,
    agentsRef: data.agentsRef,
    regionRef: data.regionRef,
    lokaRef: nav.lokaRef,
    offerRef: engine.offerRef,
    academyOn: data.academyOn,
    engineRef: engine.engineRef,
    travelRef: engine.travelRef,
    navigateRef: nav.navigateRef,
    loadRegions: data.loadRegions,
    loadRegion: data.loadRegion,
    showOffer: engine.showOffer,
    setWaitingOn: nav.setWaitingOn,
    onOpenHistoryForAgent: nav.openHistoryForAgent,
    pushToast,
  });

  useEffect(() => {
    const reports = nav.reports;
    if (!reports) return;
    const isWorkspace = reports.collection === "workspaces" || reports.workspace;
    const viewKey = isWorkspace ? "view:workspaces" : "view:pages";
    if (isWorkspace) nav.setWorkspacesReport(reports);
    else nav.setPagesReport(reports);
    const title = reports.id ? (reports.detail?.report.title ?? reports.title ?? null) : null;
    const pending = titleClears.current.get(viewKey);
    if (pending) {
      window.clearTimeout(pending);
      titleClears.current.delete(viewKey);
    }
    setLiveTitles((current) => {
      if (title) return current[viewKey] === title ? current : { ...current, [viewKey]: title };
      if (!reports.id && viewKey in current) {
        const next = { ...current };
        delete next[viewKey];
        return next;
      }
      return current;
    });
  }, [nav.reports]);

  const terminalHasTab = tabbed && !nav.benchOver && paneOf(companion, "terminal") >= 0;
  const terminalInPane = tabbed && tabShown(companion, "terminal") && presenceMounted(nav.terminalPresence);
  const terminalActive = nav.terminalOpen || (terminalHasTab && presenceMounted(nav.terminalPresence));
  nav.terminalTabShown.current = terminalInPane && !nav.terminalFront;
  nav.terminalHasTabRef.current = terminalHasTab && presenceMounted(nav.terminalPresence);
  nav.tabbedTerminalHostRef.current = tabbed && !nav.benchOver;
  useEffect(() => {
    setTerminalShown(nav.terminalOpen || terminalInPane);
    return () => setTerminalShown(false);
  }, [nav.terminalOpen, terminalInPane]);
  useEffect(() => {
    if (terminalActive) return;
    nav.terminalQuote.current = null;
    nav.setTerminalCommand(null);
    nav.setTerminalRequest(null);
    nav.setTerminalTalk(null);
  }, [terminalActive]);

  nav.reportsVisible.current = nav.windowKey === "reports" || (tabbed && !nav.benchOver && !nav.hasNonTabModal && (tabShown(companion, "view:pages") || tabShown(companion, "view:workspaces")));
  nav.browserFrontRef.current = nav.windowKey === "browser" || (tabbed && !nav.benchOver && !nav.hasNonTabModal && tabShown(companion, "browser"));

  const chatInitialTitle = (() => {
    const canTalk = (a: WorldAgent) => canWrite && (isAdmin || a.visibility === "public" || a.owner_user_id === me?.id);
    const agentTarget = nav.chatChannel ? null : nav.chatAgent ?? (nav.chatLast.agentId && agents.some((a) => a.id === nav.chatLast.agentId && canTalk(a)) ? nav.chatLast.agentId : nav.chatLast.channelId ? null : mainId);
    if (agentTarget) return allAgents.find((a) => a.id === agentTarget)?.name ?? null;
    const channelTarget = nav.chatChannel ?? nav.chatLast.channelId;
    const ch = channelTarget ? channelList.find((c) => c.id === channelTarget) : null;
    return ch ? channelLabel(ch) : null;
  })();
  const reportInitialTitle = nav.reports?.id ? (nav.reports.detail?.report.title ?? nav.reports.title ?? tabLibrary.find((r) => r.id === nav.reports?.id)?.title ?? null) : null;

  const viewTabForWindow: CompanionTab | null =
    !tabbed || nav.benchOver || nav.hasNonTabModal || nav.questRoomInMain
      ? null
      : nav.windowKey === "chat"
        ? makeViewTab("chat", chatInitialTitle)
        : nav.windowKey === "lists"
          ? makeViewTab("lists")
          : nav.windowKey === "reports"
            ? makeViewTab(nav.reports?.collection === "workspaces" ? "workspaces" : "pages", reportInitialTitle)
            : nav.windowKey === "browser"
              ? makeTab("browser", null, "Browser")
              : nav.windowKey === "terminal"
                ? makeTab("terminal", null, "Terminal")
                : nav.windowKey === "loka:academy"
                  ? makeViewTab("academy")
                  : nav.windowKey === "board"
                    ? makeViewTab("quests")
                    : nav.windowKey === "home"
                        ? makeViewTab("home")
                          : nav.windowKey === "you" && !!me
                            ? makeViewTab("settings")
                            : nav.windowKey === "quick"
                              ? makeViewTab("quick")
                              : nav.windowKey === "workshop"
                                ? makeViewTab("workshop")
                                : nav.windowKey === "history"
                                  ? makeViewTab("history")
                                  : nav.windowKey === "changelog"
                                    ? makeViewTab("changelog")
                                    : nav.windowKey === "sheet" && nav.sheet?.kind === "agents"
                                      ? makeViewTab(nav.sheet.surface)
                                      : nav.windowKey.startsWith("agent:") && nav.dialogAgent
                                        ? makeTab("agent", nav.dialogAgent.id, nav.dialogAgent.name)
                                        : null;

  const companionHost = tabbed && !nav.benchOver && !nav.hasNonTabModal && (Boolean(viewTabForWindow) || centerHosted || nav.questRoomInMain);
  const showMainTab = nav.questRoomInMain;
  companionStore.syncRuntimeRefs({
    showMainTab,
    questRoomInMain: nav.questRoomInMain,
    companionHost,
    viewTabForWindowKey: viewTabForWindow?.key,
    lastWindowSync: nav.lastWindowSync,
  });

  const viewIdOfTab = (tab: CompanionTab | null | undefined): ViewTab | null => {
    if (!tab) return null;
    if (tab.kind === "view" && isViewId(tab.id)) return tab.id;
    if (tab.kind === "browser") return "browser";
    if (tab.kind === "terminal") return "terminal";
    if (tab.kind === "agent" && tab.id) return `agent:${tab.id}`;
    return null;
  };
  const activeTabInPane = (p: { tabs: CompanionTab[]; active: string | null }): CompanionTab | null => {
    const visible = p.tabs.filter((t) => t.key !== MAIN_TAB || showMainTab);
    return visible.find((t) => t.key === p.active) ?? visible[0] ?? null;
  };
  const focusedCenterTab: CompanionTab | null = !companionHost
    ? null
    : (() => {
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
  const windowTitleKey = viewTabForWindow?.key ?? MAIN_TAB;
  const benchInFront = Boolean(nav.workbench) && tabbed && (focusedView === "workshop" || (nav.windowKey === "workshop" && (!focusedCenterTab || focusedCenterTab.key === MAIN_TAB)));
  const strayBenchSession = !benchInFront && allTabs(companion).some((t) => t.kind === "session");
  useEffect(() => {
    if (!strayBenchSession) return;
    changeCompanion((c) => allTabs(c).filter((t) => t.kind === "session").reduce((state, t) => closeTab(state, t.key), c));
  }, [strayBenchSession, changeCompanion]);

  const windowName = nav.workbench
    ? "Folders"
    : nav.windowKey.startsWith("agent:")
      ? nav.dialogAgent?.name ?? null
      : nav.windowKey === "chat"
        ? allAgents.find((a) => a.id === nav.chatAgent)?.name ??
          (() => {
            const channel = nav.chatChannel ? channelList.find((c) => c.id === nav.chatChannel) : null;
            return channel ? channelLabel(channel) : "Chat";
          })()
        : WINDOW_NAMES[nav.windowKey] ?? null;
  const tabName = focusedCenterTab && focusedCenterTab.kind !== "main" ? liveTitles[focusedCenterTab.key] ?? tabLabel(focusedCenterTab) : null;
  const titleName = !nav.windowOpen && !nav.workbench && !tabName ? null : tabName ?? windowName;
  useEffect(() => {
    const base = titleName ? `${titleName} - Loka` : "Loka";
    const wanted = data.titleUnread > 0 ? `(${data.titleUnread > 99 ? "99+" : data.titleUnread}) ${base}` : base;
    document.title = wanted;
    const keep = new MutationObserver(() => {
      if (document.title !== wanted) document.title = wanted;
    });
    keep.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => keep.disconnect();
  }, [data.titleUnread, titleName]);

  useEffect(() => {
    if (companionStore.viewStore.endsWith(".anon") || !companionStore.viewRestored.current) return;
    const key = `${companionStore.viewStore}.active`;
    try {
      if (companionHost && focusedView) window.localStorage.setItem(key, focusedView);
      else if (!nav.windowOpen) window.localStorage.removeItem(key);
    } catch {}
  }, [companionHost, focusedView, nav.windowOpen, companionStore.viewStore]);

  useEffect(() => {
    const syncId = nav.questRoomInMain ? `quest-main:${nav.historyFocus?.taskId ?? ""}:${nav.windowSyncNonce}` : viewTabForWindow ? `${viewTabForWindow.key}:${nav.windowSyncNonce}` : "";
    if (nav.lastWindowSync.current === syncId) return;
    nav.lastWindowSync.current = syncId;
    if (nav.questRoomInMain) {
      changeCompanion((c) => showMain(c));
      return;
    }
    if (!viewTabForWindow) return;
    setCenterHosted(true);
    const inPlace = nav.railNavigation.current;
    nav.railNavigation.current = false;
    if (inPlace) stashSplit();
    if (!inPlace) {
      const prev = companionRef.current;
      const existing = paneOf(prev, viewTabForWindow.key);
      if (existing >= 0 && (centerColumns(prev).flat().length > 1 || prev.panes[existing]?.active === viewTabForWindow.key)) {
        hintPane(existing);
      }
    }
    changeCompanion((c) => {
      if (inPlace) return rehomeHiddenMain(openInPlace(c, viewTabForWindow));
      return rehomeHiddenMain(openTab(c, viewTabForWindow, centerIndex(c)));
    });
  }, [nav.questRoomInMain, nav.historyFocus?.taskId, viewTabForWindow, nav.windowSyncNonce, changeCompanion, hintPane, stashSplit]);

  const openTargets = useMemo(() => {
    const open = new Set<string>();
    if (nav.dialog?.kind === "resident") open.add(`agent:${nav.dialog.id}`);
    if (nav.chatOpen && nav.chatAgent) open.add(`agent:${nav.chatAgent}`);
    if (nav.chatOpen && nav.chatChannel) open.add(`channel:${nav.chatChannel}`);
    if (nav.reports) open.add("reports");
    if (nav.listsOpen) open.add("lists");
    if (nav.loka?.kind === "academy") open.add("academy");
    if (nav.changelogOpen) open.add("changelog");
    if (typeof nav.history === "string") open.add(`history:${nav.history}`);
    if (tabbed && !nav.benchOver) {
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
  }, [nav.dialog, nav.chatOpen, nav.chatAgent, nav.chatChannel, nav.reports, nav.listsOpen, nav.loka, nav.changelogOpen, nav.history, tabbed, nav.benchOver, companion]);
  openTargetsRef.current = openTargets;
  useEffect(() => {
    if (openTargets.size) dismissToasts((t) => !!t.target && openTargets.has(t.target));
  }, [openTargets, dismissToasts]);
  useEffect(() => {
    if (nav.notesOpen) dismissToasts((t) => !!t.bell);
  }, [nav.notesOpen, dismissToasts]);
  useEffect(() => {
    if (!notes.items) return;
    const open = new Set(notes.items.filter((item) => !item.cleared_at).map((item) => item.seq));
    const settled = Date.now() - 4000;
    dismissToasts((t) => t.kind === "attention.requested" && (t.at ?? 0) < settled && !open.has(t.id));
  }, [notes, dismissToasts]);

  nav.terminalBesideRef.current = (nav.windowKey === "chat" || nav.windowKey.startsWith("agent:")) && !nav.terminalOpen;
  nav.sideHostRef.current = !!nav.reports || nav.listsOpen || nav.terminalFront || nav.loka?.kind === "academy" || nav.windowKey === "browser" || nav.questRoomOpen;
  const activeChatViewTarget = nav.chatChannel ? `channel:${nav.chatChannel}` : nav.chatAgent ? `agent:${nav.chatAgent}` : nav.chatLast.channelId ? `channel:${nav.chatLast.channelId}` : nav.chatLast.agentId ? `agent:${nav.chatLast.agentId}` : null;
  const activeRoomChannels = nav.boardId && nav.railDetail?.report.channel_id ? { [nav.boardId]: nav.railDetail.report.channel_id } : {};
  if (focusedCenterTab && tabQuoteTarget(focusedCenterTab, activeChatViewTarget, activeRoomChannels)) {
    nav.lastChatTabKeyRef.current = focusedCenterTab.key;
  }
  nav.quoteStateRef.current = {
    companion,
    companionHost,
    lastChatTabKey: nav.lastChatTabKeyRef.current,
    chatViewTarget: activeChatViewTarget,
    roomChannels: activeRoomChannels,
    openDialogAgentId: nav.dialog?.kind === "resident" ? nav.dialog.id : null,
    chatOpenTarget: nav.chatOpen ? activeChatViewTarget : null,
    sideHost: nav.sideHostRef.current,
    mainAgentId: me?.main_agent_id ?? null,
  };

  const chatTabFor = (target: string | null): CompanionTab | null => {
    const aim = sideTarget(target);
    const channel = aim?.kind === "channel" ? channelList.find((c) => c.id === aim.id) : undefined;
    if (channel) return makeTab("channel", channel.id, channelLabel(channel));
    const agent = (aim?.kind === "agent" ? chatAgents.find((a) => a.id === aim.id) : undefined) ?? chatAgents.find((a) => a.id === mainId) ?? chatAgents[0];
    return agent ? makeTab("agent", agent.id, agent.name) : null;
  };
  const openChatBeside = (target: string | null, anchor?: number) => {
    const tab = chatTabFor(target);
    if (!tab?.id) return;
    nav.rememberSide(tab.kind === "channel" ? channelSide(tab.id) : tab.id);
    const request = nav.cancelPendingNavigation();
    if (!tabbed) {
      if (tab.kind === "agent") nav.openAgent(tab.id);
      else void nav.navigate({ kind: "channel", id: tab.id }, request);
      return;
    }
    setCenterHosted(true);
    openWithPaneHint(tab, anchor, (c) => openChatSplit(c, tab, besideSide(), anchor !== undefined && c.panes[anchor] ? anchor : centerIndex(c)));
  };
  nav.chatBesideRef.current = openChatBeside;
  nav.quoteHintRef.current = (pane) => {
    if (centerColumns(companionRef.current).flat().length > 1) hintPane(pane);
  };
  nav.quoteTabRef.current = (tabKey, pane, splitBeside) => {
    const tab = allTabs(companionRef.current).find((t) => t.key === tabKey);
    if (!tab) return;
    if (splitBeside) {
      setCenterHosted(true);
      openWithPaneHint(tab, pane, (c) => openBeside(c, tab, besideSide(), pane));
    } else {
      changeCompanion((c) => showTab(c, pane, tabKey));
      hintPane(pane);
    }
  };
  const openTerminalTab = (device: string | null, pane?: number) => {
    if (!tabbed || nav.benchOver) {
      nav.openTerminal(device ? "new_tab" : "focus", undefined, device ?? undefined);
      return;
    }
    const tab = makeTab("terminal", null, "Terminal")!;
    nav.cancelPendingNavigation();
    setCenterHosted(true);
    openWithPaneHint(tab, pane, (c) => openTab(c, tab, pane !== undefined && pane >= 0 ? pane : centerIndex(c)));
    nav.startTerminalTab(device);
  };
  const openWebBeside = () => {
    const tab = newWebTab(companionRef.current);
    if (!tab) return;
    nav.cancelPendingNavigation();
    setCenterHosted(true);
    openWithPaneHint(tab, undefined, (c) => openBeside(c, tab, besideSide()));
  };
  const watchAgentBrowser = (agentId: string) => {
    const tab = makeTab("agentbrowser", agentId, `${allAgents.find((a) => a.id === agentId)?.name ?? "Agent"}'s browser`);
    if (!tab) return;
    nav.cancelPendingNavigation();
    setCenterHosted(true);
    openWithPaneHint(tab, undefined, (c) => openBeside(c, tab, besideSide()));
  };
  const benchSessionKey = allTabs(companion).find((t) => t.kind === "session")?.key ?? null;
  const openBenchSession = (sessionId: string, _agentId: string | null, title: string, show: boolean) => {
    const tab = makeTab("session", sessionId, title);
    if (!tab) return;
    if (show) changeCompanion((c) => rehomeHiddenMain(openBeside(c, tab, besideSide())));
    else changeCompanion((c) => closeTab(c, tab.key));
  };
  const roomTabFor = (reportId: string) => {
    const title = reportId === nav.boardId ? nav.railDetail?.report.title ?? nav.boardSelection.title ?? null : tabLibrary.find((r) => r.id === reportId)?.title ?? null;
    return makeTab("room", reportId, title ? `${title} room` : "Room");
  };
  const showWorkspaceRoom = (anchor?: number) => {
    if (!nav.boardId) return;
    nav.cancelPendingNavigation();
    const tab = roomTabFor(nav.boardId);
    if (!tab || !tabbed) return;
    setCenterHosted(true);
    openWithPaneHint(tab, anchor, (c) => openChatSplit(c, tab, besideSide(), anchor !== undefined && c.panes[anchor] ? anchor : centerIndex(c)));
  };

  const appRunner = useAppRunner();
  const terminalDevices = useMemo(
    () => deviceChoices(runners.filter((r) => r.status === "online" && r.owner_user_id === me?.id).map((r) => ({ id: r.id, name: r.name })), appRunner?.homeTerminal ? appRunner.id : null),
    [runners, me?.id, appRunner],
  );
  companionStore.newTabReady.current = !!me && canRead && !nav.benchOver;
  companionStore.tabShortcut.current = (action, newTab) => {
    if (action === "newTab") return newTab();
    if (action === "browserTab") return openTabHere(newWebTab(companionRef.current));
    if (action === "terminalTab") {
      openTerminalTab(terminalDevices[0]?.id ?? null);
      return;
    }
    if (action === "closeTab") {
      const key = activeKey(companionRef.current);
      if (key && companionStore.canCloseTab(companionRef.current, key)) closeCompanionTab(key);
      return;
    }
    const last = companionStore.closedTabs.current[companionStore.closedTabs.current.length - 1];
    if (!last) return;
    companionStore.closedTabs.current = companionStore.closedTabs.current.slice(0, -1);
    changeCompanion((c) => rehomeHiddenMain(openTab(c, last)));
  };

  engine.interactRef.current = (t) => {
    const navigation = nav.cancelPendingNavigation();
    if (t.kind === "board") {
      nav.openBoardForInteract(navigation);
      return;
    }
    if (t.kind === "thing") {
      const action = engine.roomActions.current[t.id];
      if (action) nav.runAction(action, navigation);
      return;
    }
    if (t.kind === "place") {
      const place = engine.engineRef.current?.placeOf(t.id);
      if (!place) return;
      if (place.kind === "portal" || place.kind === "exit") {
        void engine.travel(place.to ?? HEARTH, place.name);
        return;
      }
      if (place.kind === "academy") {
        void nav.navigate({ kind: "academy", target: {} }, navigation);
        return;
      }
      if (place.kind === "campus") {
        engine.setScene({ placeId: t.id, title: place.name, room: "hall" });
        return;
      }
      if (place.kind === "building") {
        const item = data.itemsRef.current.find((i) => i.id === place.ref) ?? data.regionDetailRef.current?.items.find((i) => i.id === place.ref);
        const opens = parseOpens(item?.data.opens);
        if (item && opens) nav.followOpens(opens, item.name, navigation);
        return;
      }
      if (!engine.roomFor(t.id)) return;
      const agent = place.kind === "house" ? data.agentsRef.current.find((a) => a.id === place.ref) : null;
      if (agent) engine.loadKit(agent);
      engine.setScene({ placeId: t.id, title: place.name });
      return;
    }
    if (t.kind === "folk") {
      const item = data.itemsRef.current.find((i) => i.id === t.id) ?? data.regionDetailRef.current?.items.find((i) => i.id === t.id);
      if (item) nav.openNpc(item, navigation);
      return;
    }
    if (t.kind === "resident") nav.openAgent(t.id, navigation);
    else nav.openDialogTarget(t, navigation);
  };

  const changelogChecked = useRef(false);
  useEffect(() => {
    if (!me || changelogChecked.current) return;
    if (me.onboarding) {
      changelogChecked.current = true;
      markChangelogSeen();
      return;
    }
    if (!engine.inside) return;
    changelogChecked.current = true;
    const headline = takeChangelogToast()?.title;
    if (headline) pushToast({ id: Date.now(), text: "What's new", detail: headline, kind: "changelog", target: "changelog", onClick: () => window.dispatchEvent(new CustomEvent("world:open-changelog")) });
  }, [me, engine.inside, pushToast]);

  const onboardingStarted = useRef(false);
  useEffect(() => {
    if (!engine.inside || !me?.onboarding || !canWrite || onboardingStarted.current) return;
    onboardingStarted.current = true;
    const request = nav.cancelPendingNavigation();
    void worldApi
      .startOnboarding()
      .then(async ({ pending, agent_id }) => {
        if (!pending || !agent_id) return;
        const [list] = await Promise.all([refreshSnapshot(), reloadMe()]);
        const agent = list?.find((item) => item.id === agent_id);
        if (agent && request.current()) void nav.navigate({ kind: "agent", id: agent.id, agent }, request);
      })
      .catch(() => {
        onboardingStarted.current = false;
      });
  }, [nav.cancelPendingNavigation, engine.inside, me?.onboarding, canWrite, refreshSnapshot, nav.navigate, reloadMe]);

  useEffect(() => {
    if (!companionStore.resumeMain.current || !mainId || !me) return;
    companionStore.resumeMain.current = false;
    if (me.onboarding) return;
    if (atLeast(me, "write")) {
      if (!returning && !me.name?.trim()) return;
      nav.openHomeDefault();
      try {
        window.localStorage.setItem(WELCOMED_KEY, "1");
      } catch {}
    } else if (returning) void nav.summonRef.current(undefined, false);
  }, [mainId, me, returning]);

  useEffect(() => {
    if (!me || me.onboarding || !atLeast(me, "write") || !mainId || !me.name?.trim()) return;
    if (engine.started || engine.immersive || nav.windowOpen || companionStore.resumeMain.current || engine.onboardingFinishing.current) return;
    nav.openHomeDefault();
  }, [me, mainId, engine.started, engine.immersive, nav.windowOpen]);

  useEffect(() => {
    if (!engine.inside && !engine.engineReady) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("open");
    companionStore.viewRestored.current = true;
    const settle = () => window.requestAnimationFrame(() => window.requestAnimationFrame(() => companionStore.setRestoreSettled(true)));
    if (!wanted) {
      let last: string | null = null;
      try {
        last = window.localStorage.getItem(`${companionStore.viewStore}.active`);
      } catch {}
      const lastKey = !last ? null : last === "browser" || last === "terminal" ? last : last.startsWith("agent:") ? last : isViewId(last) ? `view:${last}` : null;
      if (isViewTab(last) && lastKey && (paneOf(companionRef.current, lastKey) >= 0 || centerTabsCount(companionRef.current) > 0) && window.matchMedia("(min-width: 768px)").matches) {
        setCenterHosted(true);
        nav.openViewRef.current(last);
      }
      settle();
      return;
    }
    params.delete("open");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
    const action = OPEN_ACTIONS[wanted];
    if (action) {
      nav.openActionRef.current(action);
      settle();
      return;
    }
    if (wanted.startsWith("section:")) {
      nav.openSection(wanted.slice(8));
      settle();
      return;
    }
    const slot = openSlotsRef.current.find((s) => s.key === wanted.toUpperCase());
    if (slot?.onClick) slot.onClick();
    settle();
  }, [engine.inside, engine.engineReady]);

  const callReady = useFeature("live_voice")?.state === "ready";
  const assistantLook = useMemo(() => (assistant ? residentFor(assistant).look : null), [assistant]);
  const assistantPortrait = usePortrait(assistantLook, 4);
  const playerPortrait = usePortrait(PLAYER_LOOK, 4);

  const railActive = nav.benchOver
    ? "O"
    : companionHost
      ? nav.questRoomInMain && focusedCenterTab?.key === MAIN_TAB
        ? "Q"
        : focusedView
          ? focusedView.startsWith("agent:")
            ? mainId && focusedView === `agent:${mainId}`
              ? "P"
              : null
            : VIEW_SLOT[focusedView] ?? null
          : null
      : nav.windowKey === "board" || nav.windowKey === "history"
        ? "Q"
        : nav.windowKey === "chat"
          ? "C"
          : nav.windowKey === "lists"
            ? "L"
            : nav.windowKey === "reports"
              ? nav.reports?.collection === "workspaces"
                ? "B"
                : "R"
              : mainId && nav.windowKey === `agent:${mainId}`
                ? "P"
                : nav.windowKey === "quick"
                  ? "K"
                  : nav.windowKey === "workshop"
                    ? "O"
                    : nav.windowKey === "browser"
                      ? "I"
                      : nav.windowKey === "terminal"
                        ? "T"
                            : nav.windowKey === "home"
                              ? "H"
                              : null;

  const dockSlots: Slot[] = [
    { key: "C", label: "Chat", group: 0, icon: SLOT_ICONS.Chat, badge: chatUnread, onClick: nav.openChatSurface },
    ...(canWrite ? [{ key: "P", label: assistant ? assistant.name : "Main agent", hint: assistant ? `${assistant.name}, your main agent` : "Summon your main agent", group: 0, icon: SLOT_ICONS.Main, image: assistant ? assistantPortrait : undefined, tone: "gold" as const, onClick: () => void nav.summonAssistant(undefined, false) }] : []),
    ...(canWrite ? [{ key: "K", label: "Quick chat", hint: "A side chat with an agent's memory", group: 0, icon: SLOT_ICONS.Quick, onClick: nav.openQuickSurface }] : []),
    { key: "Q", label: "Tasks", group: 1, icon: SLOT_ICONS.Quests, badge: agents.reduce((n, a) => n + dedupeAgentJobs(a.jobs).length, 0), onClick: nav.openBoardQuestsSurface },
    ...(canWrite ? [{ key: "L", label: "Lists", group: 1, icon: SLOT_ICONS.Lists, badge: items.filter((i) => i.kind === "timer" && i.status === "active").length, onClick: nav.openListsKeepSurface }] : []),
    { key: "B", label: "Workspaces", hint: SOLO ? "Boards with a room for your agents" : "Shared boards with a room for your people and agents", group: 4, icon: SLOT_ICONS.Workspace, onClick: () => window.dispatchEvent(new CustomEvent(OPEN_WORKSPACE, { detail: { keepConversations: false } })) },
    { key: "R", label: "Pages", group: 4, icon: SLOT_ICONS.Reports, onClick: () => void nav.navigate({ kind: "report", id: null, loaded: true, keepConversations: false }) },
    ...(canWrite ? [{ key: "O", label: "Folders", group: 2, icon: SLOT_ICONS.Workshop, onClick: nav.openFolderShopSurface }] : []),
    ...(canRead && isDesktopApp() ? [{ key: "I", label: "Browser", hint: "Browse the web with your agents beside you", group: 2, icon: SLOT_ICONS.Browser, onClick: () => window.dispatchEvent(new CustomEvent(OPEN_BROWSER, { detail: { keepConversations: false } })) }] : []),
    ...(canWrite && nav.terminalFeature?.state !== "unavailable" ? [{ key: "T", label: "Terminal", hint: !nav.terminalOpen && nav.terminalsRunning ? `Terminal, ${nav.terminalsRunning} still running` : undefined, group: 2, icon: SLOT_ICONS.Terminal, badge: nav.terminalOpen ? 0 : nav.terminalsRunning, badgeLabel: "running", onClick: () => nav.openTerminal() }] : []),
    ...(canWrite
      ? [
          {
            key: "V",
            label: callReady ? "Call" : voice.talk.state === "listening" ? "Listening" : "Talk",
            hint: callReady ? "Call your agent" : "Hold to talk, tap for voice chat",
            group: 3,
            icon: SLOT_ICONS.Talk,
            tone: voice.talk.state === "listening" ? ("live" as const) : ("plain" as const),
            onClick: () => voice.openVoice(),
            ...(callReady
              ? {}
              : {
                  onPress: () => {
                    voice.talkPressedAt.current = Date.now();
                    voice.talkNavigation.current = nav.cancelPendingNavigation();
                    voice.talk.start();
                  },
                  onRelease: () => {
                    const pressedAt = voice.talkPressedAt.current;
                    voice.talkPressedAt.current = 0;
                    const tap = pressedAt > 0 && Date.now() - pressedAt < 300;
                    void voice.talk.stop();
                    if (tap) voice.openVoice();
                  },
                  onCancel: () => {
                    voice.talkPressedAt.current = 0;
                    voice.talkNavigation.current = null;
                    voice.talk.cancel();
                  },
                }),
          },
        ]
      : []),
  ];
  openSlotsRef.current = dockSlots;

  const workspaceDetailOpen = nav.inWorkspace || (focusedView === "workspaces" && Boolean(nav.workspacesReport.id));
  const talkSlot = dockSlots.find((slot) => slot.group === 3) ?? null;
  const shellSlots = dockSlots
    .filter((slot) => slot.group !== 3)
    .map((slot) => ({
      ...slot,
      onClick: () => {
        if (nav.windowOpen && railActive === slot.key && !(slot.key === "B" && workspaceDetailOpen)) return;
        slot.onClick?.();
      },
    }));
  shellSlotsRef.current = shellSlots;

  const railSlots = shellSlots
    .filter((slot) => slot.key !== "P" && slot.key !== "U")
    .map((slot) => ({
      ...slot,
      onClick: () => {
        nav.railNavigation.current = true;
        window.setTimeout(() => {
          nav.railNavigation.current = false;
        }, 600);
        slot.onClick?.();
      },
    }));

  const homeFront = !nav.benchOver && nav.windowOpen && railActive === "H";
  const homeInFront = useRef(false);
  homeInFront.current = focusedView === "home" || nav.windowKey === "home";
  const bare = engine.immersive && engine.started && !nav.windowOpen;
  const chromeHidden = (bare && !engine.pinned) || engine.onboardingFull;
  const stageFull = bare || engine.onboardingFull;
  const viewMotion = nav.menu ? VIEW_MOTION : MODAL_MOTION;
  const hudHide = nav.overlay ? "invisible opacity-0" : "visible opacity-100";
  const questIdentity = me?.id ?? null;
  const conversationUncovered = !nav.proOpen && !nav.paletteOpen && !nav.shortcutsOpen && !nav.notesOpen;
  const conversationTop = !conversationUncovered ? "covered" : nav.workbench ? "workbench" : nav.windowKey;
  const conversationForeground: ConversationForeground = { documentVisible, top: conversationTop, wide };
  const activeTerminalAttach = terminalActive
    ? {
        on: "Sends your terminal selection, or its last lines",
        off: "Terminal not sent",
        read: () => nav.terminalReader.current?.() ?? null,
      }
    : undefined;
  const besideChat = chatTabFor(nav.sideId);
  const besideShown = tabbed && !!besideChat && tabShown(companion, besideChat.key);
  const roomTab = nav.boardId ? roomTabFor(nav.boardId) : null;
  const roomShown = !!roomTab && tabShown(companion, roomTab.key);
  const ownWorkspace = Boolean(nav.railDetail && me?.id && nav.railDetail.report.owner_user_id === me.id);
  const callAboutWorkspace =
    nav.inWorkspace && ownWorkspace && mainId && nav.boardId
      ? () => {
          openChatBeside(mainId);
          window.dispatchEvent(new CustomEvent(CALL_ABOUT_EVENT, { detail: { about: `report:${nav.boardId}` } }));
        }
      : null;

  const welcomeMain = mainId ? agents.find((a) => a.id === mainId) ?? null : null;
  const openWelcomeMain = () => engine.enterLoka(welcomeMain ? () => nav.openAgent(welcomeMain.id) : undefined);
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

  return {
    data,
    nav,
    companionStore,
    engine,
    voice,
    documentVisible,
    wide,
    tabbed,
    phoneScreen,
    desktopApp,
    returning,
    callMe,
    setCallMe,
    naming,
    nameProblem,
    setNameProblem,
    startNamed,
    openWelcomeMain,
    welcomeMain,
    agentAccess,
    chatAgents,
    chatInitialTitle,
    viewTabForWindow,
    companionHost,
    showMainTab,
    focusedCenterTab,
    focusedView,
    windowTitleKey,
    terminalInPane,
    terminalActive,
    activeTerminalAttach,
    conversationForeground,
    besideChat,
    besideShown,
    roomTab,
    roomShown,
    callAboutWorkspace,
    assistantLook,
    onboardingStarted,
    openTabHere,
    openWithPaneHint,
    chatTabFor,
    roomTabFor,
    closeCompanionTab,
    closeCompanionTabs: companionStore.closeCompanionTabs,
    homeInFront,
    openChatBeside,
    openTerminalTab,
    openWebBeside,
    watchAgentBrowser,
    benchSessionKey,
    openBenchSession,
    showWorkspaceRoom,
    terminalDevices,
    callReady,
    playerPortrait,
    railActive,
    dockSlots,
    talkSlot,
    shellSlots,
    railSlots,
    homeFront,
    bare,
    chromeHidden,
    stageFull,
    viewMotion,
    hudHide,
    questIdentity,
    restoreSavedSplit: (id: string) => {
      const split = companionStore.savedSplits.find((x) => x.id === id);
      if (!split) return;
      companionStore.writeSplits((all) => all.filter((x) => x.id !== split.id));
      setCenterHosted(true);
      changeCompanion((c) => rehomeHiddenMain(restoreSplit(c, split)));
    },
  };
}

export type WorldShellContextValue = ReturnType<typeof useWorldShellValue>;

const WorldShellContext = createContext<WorldShellContextValue | null>(null);

export function WorldShellProvider({
  initialMe,
  initialWorld,
  children,
}: {
  initialMe: Me | null;
  initialWorld?: Promise<WorldStartupSnapshot | null>;
  children: ReactNode;
}) {
  const value = useWorldShellValue({ initialMe, initialWorld });
  return <WorldShellContext.Provider value={value}>{children}</WorldShellContext.Provider>;
}

export function useWorldShell(): WorldShellContextValue {
  const value = useContext(WorldShellContext);
  if (!value) throw new Error("useWorldShell must be used inside WorldShellProvider");
  return value;
}
