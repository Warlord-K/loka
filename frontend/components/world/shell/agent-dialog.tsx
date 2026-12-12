"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChatCircleDots, ClockCounterClockwise, Ear, GearSix, GitFork, Info, Lightning, Pause, Play, Star, Sword, TerminalWindow, Waveform } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { createAgentMessageCache, latestMessageCreatedAt, mergeMessageDelta, type AgentProgressStore } from "@/lib/agent-chat";
import { conversationIsForeground, conversationIsForegroundNow, type ConversationForeground, type ConversationSurface, type NavigationRequest } from "@/lib/exact-world-navigation";
import { canAutoFocusComposer } from "@/lib/focus-guard";
import { settleCompletedRuns, stableMessageKey, useLiveChatDraft, wasRunStreamed } from "@/lib/live-stream";
import { runtimeName } from "@/lib/model-names";
import { reportsApi } from "@/lib/reports";
import { SEND_RETRY_DELAYS, notSent, sendFailure } from "@/lib/send-failure";
import { attachesByDefault } from "@/lib/terminal-context";
import { OFFLINE_WAIT_MS, SLOW_SEND_MS, browserOnline, waitForOnline } from "@/lib/use-online";
import { cn } from "@/lib/utils";
import { answeredAsks, deviceLabel, formatUsage, tradeFor, worldApi, type AgentMessage, type Attachment, type WorldAgent, type WorldEvent } from "@/lib/world";
import { dedupeAgentJobs } from "@/lib/world-jobs";
import { TagChips } from "../agent-manage";
import { BrowserHelpButton, WatchBrowserButton } from "../browser-view";
import { AgentFace, portraitOf, startsGroup, useArtVersion } from "../channel-ui";
import {
  AsideControls,
  AskChoices,
  AttachButton,
  AttachmentGrid,
  DayDivider,
  DayPill,
  DraftQueue,
  DropHint,
  MessageEditor,
  MessageStamp,
  NewMessagesPill,
  PendingStrip,
  QuestCard,
  RichText,
  RunCommandContext,
  SendButton,
  TurnControls,
  useAgentHandles,
  useAsideChoice,
  useAttachments,
  useConversationReveal,
  useFollowBottom,
  useRefetchOnResume,
  useTurnOptions,
} from "../chat-kit";
import { ChatStart } from "../chat-start";
import { confirmAction } from "../confirm-dialog";
import { ContextButton, useAgentContext } from "../context-control";
import { saveDraft, useDraft } from "../drafts";
import { InlineError, StatusNotice } from "../error-ui";
import { TabUnderline } from "../glide";
import { UiCard } from "../lazy";
import { useLiveQuests, useSetLiveQuests } from "../live-quests";
import { LiveThinkingBlock, SettledThinkingDisclosure, useChatThinkingPref } from "../live-thinking";
import { LocalPathContext } from "../local-path";
import { buildMentionCandidates, useMentionPicker } from "../mention-picker";
import { HIGHLIGHT, LinkButton, useMessageJump } from "../message-links";
import { MESSAGE_BODY_INDENT, MSG_IN, MSG_OUT, MSG_SEND, MessageAuthor, MessageRow, MessageToolbar, useFreshMessages, type MessageActions } from "../message-row";
import { EASE_SMOOTH } from "../motion";
import { OutcomeOfferCard, RuleOfferCard } from "../offer-cards";
import { EquipCard } from "../omp-models";
import { HistoryPanel, type SessionFocus } from "../panels";
import { AuthorProfilePopover } from "../profile-card";
import type { QuestViewer } from "../quest-ui";
import { openQuickChat } from "../quick-chat";
import { QuotePreview, QuotedBlock, quoteProps, useQuote, type MessageQuote } from "../quote";
import { openInTerminal, useRunCommand } from "../run-command";
import { CliMark } from "../runtime-controls";
import { CloseButton, GHOST_ICON_BTN } from "../settings-shell";
import { useFeature } from "../setup-hint";
import { ShellRunCard } from "../shell-run";
import { BTN_SECONDARY, BTN_SECONDARY_SM, CHUNKY, FOCUS, PILL_INFO, PILL_NEUTRAL, PILL_WARN, TAB, TAB_OFF, TAB_ON, TABS, WINDOW } from "../styles";
import { useTabTitle } from "../tab-title";
import { RepliesButton } from "../thread-panel";
import { SpokenMark, VoiceField } from "../voice-ui";
import { AgentStatus, JobList, LiveJobLine, Shimmer, STATUS_LABEL, StatusMark } from "../work-ui";
import { AgentRelay, AgentSettingsPanel, AgentThreadView, AgentWorkTab, TypingBubble } from "./agent-dialog-parts";
import { SelfAvatar } from "./board-view";
import { mergeLatestMessages, reportTitleFrom, reportWorthy, useEscape } from "./helpers";
import { AGENT_TAB_NAMES, CHAT_REFRESH_MS, CHAT_STILL_EVENTS, HOST_SCOPED_CHOICES, NOOP, NOT_ASSIGNED_NOTE, type AgentMessageFocus } from "./types";

const MESSAGE_CACHE = createAgentMessageCache();

export function AgentDialog({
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
  renderQuick?: (agentId: string, active?: boolean) => ReactNode;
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
  useTabTitle(tab === "talk" || tab === "aside" ? agent.name : `${agent.name} · ${AGENT_TAB_NAMES[tab]}`);
  const [inlineHistoryFocus, setInlineHistoryFocus] = useState<SessionFocus | null>(null);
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
  const activeRef = useRef(active);
  activeRef.current = active;
  useEscape(embedded || !active ? NOOP : onClose);
  useEffect(() => {
    if (!activeRef.current || (tab !== "talk" && tab !== "aside")) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const focus = () => {
      if (!activeRef.current) return;
      const el = composerRef.current;
      if (!canAutoFocusComposer(el)) return;
      el?.focus({ preventScroll: true });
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
        settleCompletedRuns(id);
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

  const persistedRunIds = useMemo(
    () => new Set(messages.filter((m) => m.author_kind === "agent" && m.run_id).map((m) => m.run_id as string)),
    [messages],
  );
  const ownsAgentEarly = !!meId && agent.owner_user_id === meId;
  const [showChatThinking] = useChatThinkingPref();
  const rawLiveDraft = useLiveChatDraft(ownsAgentEarly && (tab === "talk" || tab === "aside") ? agent.id : "", {
    surface: tab === "aside" ? "aside" : "main",
    persistedRunIds,
  });
  const liveDraft = tab === "talk" || tab === "aside" ? rawLiveDraft : null;
  const lastId = messages[messages.length - 1]?.id;
  const followSignal = liveDraft ? `${liveDraft.runId}:${liveDraft.text.length}:${liveDraft.thinking?.text.length ?? 0}` : lastId;
  const follow = useFollowBottom(endRef, followSignal, tab);
  const chatBody = useRef<HTMLDivElement>(null);
  useConversationReveal(tab === "talk" || tab === "aside" ? `${agent.id}:${tab}` : null, historyFor === agent.id, chatBody);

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
      const m = visible.find((x) => x.id === id);
      if (m?.author_kind === "agent" && wasRunStreamed(m.run_id)) return true;
      const sentNow = lastSent.current;
      if (!sentNow || Date.now() - sentNow.at > 60_000) return false;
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
  const usage = formatUsage(
    agent.cost_usd,
    agent.tokens,
    false,
    agent.input_tokens != null && agent.cached_input_tokens != null
      ? { inputTokens: agent.input_tokens, cachedInputTokens: agent.cached_input_tokens }
      : undefined,
  );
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

  const headerActions = (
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
      {ownsAgent && !agent.archived_at && browserFeature?.state === "ready" && <WatchBrowserButton agentId={agent.id} iconOnly className={cn(GHOST_ICON_BTN, compact && "h-8! w-8!")} />}
      {access.use && !agent.archived_at && (ownsAgent || agent.runner_id) && (
        <button
          type="button"
          onClick={() => openInTerminal({ runnerId: agent.runner_id, agentId: agent.id })}
          aria-label="Open in terminal"
          title="Open in terminal"
          className={cn(GHOST_ICON_BTN, compact && "h-8! w-8!")}
        >
          <TerminalWindow size={18} />
        </button>
      )}
      {access.manage && !compact && !agent.archived_at && (
        <button
          type="button"
          disabled={pausing}
          onClick={() => void togglePause()}
          aria-label={agent.paused_reason ? `Resume ${agent.name}` : `Pause ${agent.name}`}
          title={agent.paused_reason ? `Resume ${agent.name}: work through what arrived while paused` : `Pause ${agent.name}: messages and tasks wait, no tokens are spent. Work already running finishes its current step.`}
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
          className={cn(forkArmed ? cn(BTN_SECONDARY, "bg-w-lemon") : GHOST_ICON_BTN, "hidden! @xl:inline-flex! @xl:items-center @xl:justify-center")}
        >
          <GitFork size={18} />
          {forking ? "Forking" : forkArmed ? "Fork a private copy?" : null}
        </button>
      )}
      {!embedded && <CloseButton onClose={onClose} className="ml-1 group-data-app-rail/app:hidden" />}
    </div>
  );
  const statusIcon = compact && agent.status !== "idle" && !(agent.status === "error" && agent.status_detail) ? (
    <span title={agent.status_detail ? `${STATUS_LABEL[agent.status]}: ${agent.status_detail}` : STATUS_LABEL[agent.status]} className="flex h-7 shrink-0 items-center px-1 text-w-2xs font-semibold text-w-muted">
      {agent.status === "thinking" ? <Shimmer>{STATUS_LABEL.thinking}</Shimmer> : <><StatusMark status={agent.status} working={!!agent.jobs?.length} size={13} /><span className="sr-only">{STATUS_LABEL[agent.status]}</span></>}
    </span>
  ) : null;
  return (
    <div
      data-message-jump-tab={companionTabKey}
      role={embedded ? "region" : "dialog"}
      aria-modal={embedded ? undefined : true}
      aria-label={`Talk to ${agent.name}`}
      className={cn(!embedded && WINDOW, "pointer-events-auto relative flex h-full w-full min-w-0 flex-col overflow-hidden @container [@media(max-height:500px)]:overflow-y-auto")}
    >
      <div className={cn("shrink-0 border-b-2 border-dashed border-w-line2", compact && !(agent.status === "error" && agent.status_detail) && "hidden", compact ? "px-3 py-2" : embedded ? "px-3 py-2.5 @lg:px-5 [@media(max-height:500px)]:py-1.5" : "px-4 py-2.5 @lg:px-5 [@media(max-height:500px)]:py-1.5")}>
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
          {!compact && headerActions}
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
            if (job.task_id) {
              window.dispatchEvent(new CustomEvent("world:open-quest", { detail: { taskId: job.task_id, agentId: agent.id, loaded: access.use } }));
            } else if (job.session_id && access.use) {
              setInlineHistoryFocus({ sessionId: job.session_id });
              onNavigate(() => setTab("history"));
            } else {
              onHistory({ sessionId: job.session_id ?? null });
            }
          } : undefined}
        />
      </div>

      <div className={cn(TABS, compact && "gap-0.5 px-1.5 sm:px-1.5")} role="tablist">
        <TabUnderline />
        {(
          [
            ["talk", "Talk", ChatCircleDots],
            ["aside", "Pull aside", Ear],
            ["quick", "Quick chat", Lightning],
            ["work", "Tasks", Sword],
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
                className={cn(TAB, TAB_OFF, compact && "px-2")}
              >
                <Icon size={14} weight="bold" />
                {!compact && <span className="hidden @2xl:inline">{label}</span>}
              </button>
            ) : (
              <button key={id} type="button" role="tab" aria-selected={tab === id} aria-label={label} title={compact && tab !== id ? label : undefined} onClick={() => onNavigate(() => setTab(id))} className={cn(TAB, tab === id ? TAB_ON : TAB_OFF, compact && "px-2")}>
                <Icon size={14} weight="bold" />
                {(!compact || tab === id) && <span className={cn(tab !== id && "hidden @2xl:inline", compact && "hidden @sm:inline")}>{label}</span>}
              </button>
            ),
          )}
        {compact && (
          <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
            {statusIcon}
            {headerActions}
          </div>
        )}
      </div>
      {onCallSlot && <div ref={callSlotRef} className="shrink-0" />}

      {tab === "quick" && renderQuick && <div className="flex min-h-0 flex-1 flex-col [@media(max-height:500px)]:min-h-28">{renderQuick(agent.id, active)}</div>}
      {tab === "history" && (access.read || access.use) && (
        <div className="flex min-h-0 flex-1 animate-[fade-in_160ms_ease-out] flex-col motion-reduce:animate-none [@media(max-height:500px)]:min-h-28">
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
        <AgentSettingsPanel
          agent={agent}
          meId={meId}
          isMain={isMain}
          canInstall={canInstall}
          manage={access.manage}
          onMakeMain={onMakeMain}
          onAgentUpdated={onAgentUpdated}
          onClose={onClose}
        />
      )}
      <div key={tab} className={cn("relative flex min-h-0 flex-1 animate-[fade-in_160ms_ease-out] flex-col motion-reduce:animate-none [@media(max-height:500px)]:min-h-28", ((tab === "quick" && renderQuick) || ((tab === "history" || tab === "settings") && (access.read || access.use))) && "hidden")}>
        <div ref={chatBody} className={cn("min-h-0 flex-1 overflow-y-auto px-4 pt-4 @lg:px-5 @lg:pt-5 [@media(max-height:500px)]:pt-2", (tab === "talk" || tab === "aside") ? "flex flex-col pb-4 mask-[linear-gradient(to_bottom,#000_calc(100%-1rem),transparent)]" : "pb-2")}>
          {!access.read && !access.use ? (
            <p className="text-w-md text-w-text2">You can watch {agent.name} around Loka. Ask an admin for more access to see their tasks or talk to them.</p>
          ) : tab === "work" ? (
            <AgentWorkTab
              agent={agent}
              active={active}
              busy={busy}
              setBusy={setBusy}
              setError={setError}
              tasks={tasks}
              setTasks={setTasks}
              agents={agents}
              viewer={viewer}
              canUse={access.use}
              onOpenQuest={(id) => onHistory({ taskId: id })}
              onChanged={refreshMessages}
            />
          ) : visible.length || (tab === "talk" && (outgoing || waiting)) || liveDraft ? (
            <div className="mt-auto flex flex-col" aria-live="polite">
              {(() => {
                const seenRuns = new Set<string>();
                const seenThoughtRuns = new Set<string>();
                const hasSettledThought = (m: (typeof visible)[number]) =>
                  tab === "talk" &&
                  ownsAgent &&
                  m.author_kind === "agent" &&
                  !!m.run_id &&
                  !m.meta?.partial &&
                  liveDraft?.runId !== m.run_id &&
                  !["quest", "shell", "reset", "voice", "phone", "equip"].includes(m.meta?.kind ?? "");
                const latestThoughtRunId = liveDraft ? null : visible.findLast(hasSettledThought)?.run_id;
                const rows = visible.map((m, i) => {
                  const stableKey = stableMessageKey(m, seenRuns);
                  const showSettledThought =
                    hasSettledThought(m) &&
                    (showChatThinking || m.run_id === latestThoughtRunId) &&
                    !seenThoughtRuns.has(m.run_id!);
                  if (showSettledThought && m.run_id) seenThoughtRuns.add(m.run_id);
                  const sender = m.author_agent_id && m.author_agent_id !== agent.id ? agents.find((a) => a.id === m.author_agent_id) : null;
                  const divider = <DayDivider at={m.created_at} previous={visible[i - 1]?.created_at} />;
                  if (m.meta?.kind === "quest") {
                    return (
                      <Fragment key={m.id}>
                        {divider}
                        <div data-message-id={m.id} className={cn("group my-2 max-w-240 rounded-lg", MESSAGE_BODY_INDENT, highlighted === m.id && HIGHLIGHT)}>
                          <QuestCard
                            meta={m.meta}
                            body={m.body}
                            handles={handles}
                            onOpenAgent={onOpenAgent}
                            onOpenSession={(sessionId) => onHistory({ sessionId, taskId: m.meta?.task_id ?? null })}
                            live={(() => {
                              if (m.meta.status !== "started") return null;
                              const job = dedupeAgentJobs(agent.jobs).find((j) => j.task_id === m.meta?.task_id);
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
                        <div data-message-id={m.id} className={cn("group my-2 max-w-240 rounded-lg", MESSAGE_BODY_INDENT, highlighted === m.id && HIGHLIGHT)}>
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
                        <div className={cn("my-1", MESSAGE_BODY_INDENT, fresh(m.id) && MSG_IN)}>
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
                    <Fragment key={stableKey}>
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
                          pendingAsk && "bg-w-lemon/50 before:absolute before:inset-y-0 before:left-0 before:w-0.75 before:bg-w-gold",
                          m.author_kind === "system" && "text-w-muted",
                        )}
                        avatar={
                          speaker ? (
                            <AuthorProfilePopover subject={{ kind: "agent", agent: speaker, onOpen: () => onOpenAgent(speaker.id) }}>
                              <button type="button" aria-label={`Inspect ${speaker.name}`} className="block rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-w-teal">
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
                        {showSettledThought && m.run_id && (
                          <SettledThinkingDisclosure
                            runId={m.run_id}
                            agentName={agent.name}
                            deviceName={agent.runner_name}
                          />
                        )}
                        {editing === m.id ? (
                          <MessageEditor rewind initial={m.body} onSave={(text) => saveEdit(m, text)} onCancel={() => setEditing(null)} />
                        ) : m.meta?.kind === "rule_offer" && m.meta.rule_offer ? (
                          <RuleOfferCard
                            agentId={agent.id}
                            agentName={m.meta.rule_offer.agent_name || agent.name}
                            messageId={m.id}
                            offer={m.meta.rule_offer}
                            answered={m.meta.rule_offer_answered ?? null}
                            canAct={ownsAgent && access.use}
                            isAdmin={canInstall}
                            onUpdated={(updated) => {
                              setMessages((cur) => cur.map((item) => (item.id === updated.id ? updated : item)));
                            }}
                          />
                        ) : m.meta?.kind === "outcome_offer" && m.meta.outcome_offer ? (
                          <OutcomeOfferCard
                            agentId={agent.id}
                            messageId={m.id}
                            offer={m.meta.outcome_offer}
                            answered={m.meta.outcome_offer_answered ?? null}
                            canAct={ownsAgent && access.use}
                            onUpdated={(updated, reply) => {
                              setMessages((cur) => {
                                const next = cur.map((item) => (item.id === updated.id ? updated : item));
                                if (reply && !next.some((item) => item.id === reply.id)) next.push(reply);
                                return next;
                              });
                            }}
                          />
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
                            scopes={m.meta.host_access?.scopes}
                            scoped={m.meta.host_access ? HOST_SCOPED_CHOICES : undefined}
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
                });
                if (liveDraft) {
                  rows.push(
                    <Fragment key={`run:${liveDraft.runId}`}>
                      <DayDivider at={liveDraft.startedAt} previous={visible[visible.length - 1]?.created_at} />
                      <MessageRow
                        first
                        createdAt={liveDraft.startedAt}
                        hover={false}
                        className="-mx-4 @lg:-mx-5 @lg:px-5"
                        avatar={<AgentFace agent={agent} size={36} />}
                        header={<MessageAuthor name={agent.name} createdAt={liveDraft.startedAt} />}
                      >
                        {liveDraft.thinking && <LiveThinkingBlock block={liveDraft.thinking} />}
                        {liveDraft.text ? (
                          <LocalPathContext.Provider value={ownsAgent ? agent : null}>
                            <RichText text={liveDraft.text} handles={handles} onOpenAgent={onOpenAgent} className="text-w-text" />
                          </LocalPathContext.Provider>
                        ) : !liveDraft.thinking ? (
                          <Shimmer>{liveText ?? "Thinking"}</Shimmer>
                        ) : null}
                      </MessageRow>
                    </Fragment>,
                  );
                }
                return rows;
              })()}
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
              {!liveDraft && liveText && <TypingBubble key="live" agent={agent} text={liveText} progress={tab === "talk" && agent.status === "thinking" ? progress : undefined} />}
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
              description={isMain ? `${agent.name} is your main agent. Ask for anything and they hand work to the right agent.` : agent.expertise || `${agent.name} remembers what you talk about here and can take on tasks for you.`}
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
            onClose={() => {
              setThread(null);
              onClearMessageFocus?.();
            }}
            className="absolute inset-0 z-20 @3xl:left-auto @3xl:w-104 @3xl:border-l-2 @3xl:border-w-line @3xl:shadow-[-8px_0_24px_rgb(var(--w-ink)/0.12)]"
          />
        )}
      </AnimatePresence>
    </div>
  );
}
