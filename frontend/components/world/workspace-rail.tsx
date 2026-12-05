"use client";

import { SOLO } from "@/lib/edition";
import { useEffect, useMemo, useState } from "react";
import { ArrowsOut, Eye, LockSimple, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, type ChannelDetail, type WorldAgent } from "@/lib/world";
import { REPORTS_STALE, canvasItemKind, canvasItemLabel, reportsApi, type ReportDetail } from "@/lib/reports";
import { boardConversation, decidedItems, roomAudience, roomReadOnly, type BoardConversation, type ChatPane } from "@/lib/workspace-rail";
import { QuestRoom } from "./quest-room";
import { ConversationPicker } from "./conversation-picker";
import { AgentStatus, Shimmer } from "./work-ui";
import { AgentFace, PersonAvatar } from "./channel-ui";
import { FOCUS } from "./styles";
import { FULL_VIEW_LABEL, type OwnView } from "@/lib/companion";

type ChannelState = { id: string; status: "loading" | "ok" | "denied" | "error"; detail: ChannelDetail | null };

const ROOM = "room";

function useBoardChannel(channelId: string | null): ChannelState | null {
  const [channel, setChannel] = useState<ChannelState | null>(null);
  useEffect(() => {
    if (!channelId) {
      setChannel(null);
      return;
    }
    let live = true;
    setChannel((current) => (current?.id === channelId ? current : { id: channelId, status: "loading", detail: null }));
    const load = () =>
      void worldApi
        .channel(channelId)
        .then((found) => live && setChannel({ id: channelId, status: "ok", detail: found }))
        .catch((error: unknown) => {
          if (!live) return;
          const denied = error instanceof Error && /^(403|404)\b/.test(error.message);
          setChannel((current) => ({ id: channelId, status: denied ? "denied" : current?.status === "ok" ? "ok" : "error", detail: current?.detail ?? null }));
        });
    load();
    window.addEventListener("world-reconnected", load);
    return () => {
      live = false;
      window.removeEventListener("world-reconnected", load);
    };
  }, [channelId]);
  return channel?.id === channelId ? channel : null;
}

type Room = { status: "none" | "opening" | "ready" | "failed"; channelId: string | null };

function useRoom(detail: ReportDetail | null): Room {
  const reportId = detail?.report.id ?? null;
  const wanted = Boolean(detail && detail.report.kind === "canvas" && !detail.report.practice && boardConversation(detail.report).kind !== "quest");
  const hadRoom = Boolean(detail?.report.channel_id);
  const [state, setState] = useState<{ id: string; status: "opening" | "ready" | "failed"; channelId: string | null } | null>(null);
  useEffect(() => {
    if (!wanted || !reportId) return;
    let live = true;
    setState((current) => (current?.id === reportId ? current : { id: reportId, status: "opening", channelId: null }));
    reportsApi
      .room(reportId)
      .then((made) => {
        if (!live) return;
        setState({ id: reportId, status: made.channel_id ? "ready" : "failed", channelId: made.channel_id });
        if (made.channel_id && !hadRoom) window.dispatchEvent(new CustomEvent(REPORTS_STALE, { detail: { report_id: reportId } }));
      })
      .catch(() => live && setState({ id: reportId, status: "failed", channelId: null }));
    return () => {
      live = false;
    };
  }, [wanted, reportId, hadRoom]);
  if (!wanted) return { status: "none", channelId: null };
  return state?.id === reportId ? { status: state.status, channelId: state.channelId } : { status: "opening", channelId: null };
}

function useConversation(detail: ReportDetail | null): { conversation: BoardConversation; room: Room } {
  const room = useRoom(detail);
  const base = useMemo(() => boardConversation(detail?.report), [detail?.report]);
  const conversation: BoardConversation = base.kind === "quest" ? base : room.status === "ready" && room.channelId ? { kind: "channel", channelId: room.channelId } : room.status === "none" ? base : { kind: "main" };
  return { conversation, room };
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="m-3 rounded-lg border-2 border-w-line bg-w-card/70 px-3 py-2 text-w-sm text-w-text2">{children}</p>;
}

function Heading({ children, tone = "text-w-muted" }: { children: React.ReactNode; tone?: string }) {
  return <h3 className={cn("text-w-xs font-semibold", tone)}>{children}</h3>;
}

export function WorkspaceSummary({
  detail,
  agents,
  meId,
  onOpenAgent,
  onOpenSession,
  onOpenQuest,
  onShowRoom,
}: {
  detail: ReportDetail | null;
  agents: WorldAgent[];
  meId: string | null;
  onOpenAgent: (id: string) => void;
  onOpenSession: (sessionId: string, agentId: string) => void;
  onOpenQuest: (taskId: string) => void;
  onShowRoom: () => void;
}) {
  const { conversation } = useConversation(detail);
  const channel = useBoardChannel(conversation.kind === "channel" ? conversation.channelId : null);
  const readOnly = roomReadOnly(detail);
  const decided = useMemo(() => decidedItems(detail?.report.canvas?.items, (item) => ({ kind: canvasItemKind(item), label: canvasItemLabel(item) })), [detail?.report.canvas?.items]);
  if (!detail) return <p className="p-4 text-w-sm text-w-muted"><Shimmer>Opening the board</Shimmer></p>;
  if (conversation.kind === "quest") {
    return (
      <QuestRoom
        key={`summary:${conversation.taskId}`}
        taskId={conversation.taskId}
        agents={agents}
        meId={meId}
        onClose={onShowRoom}
        onOpenAgent={onOpenAgent}
        onOpenSession={onOpenSession}
        rail={{ tab: "summary", onTab: onShowRoom, readOnly, canAnswer: !readOnly && detail.member_role === "edit", onOpenFull: () => onOpenQuest(conversation.taskId) }}
      />
    );
  }
  const members = conversation.kind === "main" ? [] : (channel?.detail?.members ?? []);
  const byId = new Map(agents.map((a) => [a.id, a]));
  const crew = members.filter((m) => m.member_kind === "agent").map((m) => byId.get(m.member_id)).filter((a): a is WorldAgent => Boolean(a));
  const people = members.filter((m) => m.member_kind === "user");
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
      <section aria-label={SOLO ? "Agents" : "People"} className="space-y-2">
        <Heading>{members.length ? `${SOLO ? "Agents" : "People"} · ${members.length} here` : SOLO ? "Agents" : "People"}</Heading>
        {conversation.kind === "main" || !channel || channel.status === "loading" ? (
          <p className="text-w-xs text-w-muted"><Shimmer>Finding who is here</Shimmer></p>
        ) : members.length === 0 ? (
          <p className="text-w-xs text-w-muted">{SOLO ? "@mention an agent in the room to bring it in." : "Share the board to bring people in, or @mention an agent in the room."}</p>
        ) : (
          <ul className="space-y-1.5">
            {crew.map((agent) => (
              <li key={agent.id}>
                <button type="button" onClick={() => onOpenAgent(agent.id)} className={cn("flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-w-card/70", FOCUS)}>
                  <AgentFace agent={agent} size={28} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-w-sm font-semibold text-w-strong">{agent.name}</span>
                    <span className="flex min-w-0 items-center gap-1 truncate text-w-2xs text-w-text2">
                      <AgentStatus agent={agent} size={11} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
            {people.map((person) => (
              <li key={person.member_id} className="flex items-center gap-2 px-1.5 py-1">
                <PersonAvatar id={person.member_id} name={person.name} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-w-sm font-semibold text-w-strong">{person.member_id === meId ? `${person.name} (you)` : person.name}</span>
                  <span className="block text-w-2xs text-w-text2">Person</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Decisions" className="space-y-2">
        <Heading>{decided.length ? `Decisions · ${decided.length}` : "Decisions"}</Heading>
        {decided.length === 0 ? (
          <p className="text-w-xs text-w-muted">Lock an item on the board to mark it decided. Locked picks show up here.</p>
        ) : (
          <ul className="space-y-1.5">
            {decided.map((d) => (
              <li key={d.id} className="flex items-start gap-2 rounded-md border-2 border-w-line bg-w-card/70 px-2 py-1.5">
                <LockSimple size={12} weight="bold" className="mt-0.5 shrink-0 text-w-text2" />
                <span className="min-w-0 flex-1">
                  <span className="block text-w-2xs font-semibold text-w-muted">{d.kind}</span>
                  <span className="block text-w-sm text-w-strong">{d.label || "Untitled"}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function WorkspaceRail({
  detail,
  pane,
  onPane,
  agentId,
  agents,
  talkable,
  mainId,
  agentUnread = {},
  meId,
  renderChannel,
  renderAgent,
  onOpenAgent,
  onOpenSession,
  onOpenQuest,
  onOpenFull,
  onClose,
}: {
  detail: ReportDetail | null;
  pane: ChatPane;
  onPane: (pane: ChatPane, agentId?: string) => void;
  agentId: string | null;
  agents: WorldAgent[];
  talkable: WorldAgent[];
  mainId: string | null;
  agentUnread?: Record<string, number>;
  meId: string | null;
  renderChannel: (channelId: string, readOnly: boolean) => React.ReactNode;
  renderAgent: (agent: WorldAgent) => React.ReactNode;
  onOpenAgent: (id: string) => void;
  onOpenSession: (sessionId: string, agentId: string) => void;
  onOpenQuest: (taskId: string) => void;
  onOpenFull: (view: OwnView) => void;
  onClose: () => void;
}) {
  const { conversation, room } = useConversation(detail);
  const readOnly = roomReadOnly(detail);
  const channel = useBoardChannel(conversation.kind === "channel" ? conversation.channelId : null);
  const agent = pane === "chat" ? (talkable.find((a) => a.id === agentId) ?? talkable.find((a) => a.id === mainId) ?? talkable[0] ?? null) : null;
  const active = agent ? agent.id : ROOM;
  const fullView: OwnView | null = agent ? { kind: "agent", id: agent.id } : conversation.kind === "quest" ? { kind: "quest", id: conversation.taskId } : conversation.kind === "channel" ? { kind: "channel", id: conversation.channelId } : null;

  const roomBody = () => {
    if (!detail) return <p className="p-4 text-w-sm text-w-muted"><Shimmer>Opening the board</Shimmer></p>;
    if (conversation.kind === "main") {
      return room.status === "failed" ? <Note>Could not open this board&apos;s room. It will try again when you reopen the board.</Note> : <p className="p-4 text-w-sm text-w-muted"><Shimmer>Opening the room</Shimmer></p>;
    }
    if (conversation.kind !== "channel") return null;
    if (!channel || channel.status === "loading") return <p className="p-4 text-w-sm text-w-muted"><Shimmer>Opening the room</Shimmer></p>;
    if (channel.status === "denied") return <Note>This board talks in a channel you are not in. Ask the board owner to add you to it.</Note>;
    if (channel.status === "error") return <Note>Could not open the room. It will retry when you reconnect.</Note>;
    return <div className="flex min-h-0 flex-1 flex-col">{renderChannel(conversation.channelId, readOnly && channel.detail?.kind === "room")}</div>;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b-2 border-dashed border-w-line2 bg-w-sand px-3">
        <ConversationPicker
          agents={talkable}
          room={{ value: ROOM, label: conversation.kind === "quest" ? "Quest room" : "Room", detail: "Everyone on the board" }}
          value={active}
          mainId={mainId}
          agentUnread={agentUnread}
          onSelect={(value) => {
            if (value === active) return;
            if (value === ROOM) onPane("room");
            else onPane("chat", value);
          }}
          variant="inline"
        />
        {fullView && (
          <button type="button" onClick={() => onOpenFull(fullView)} aria-label={FULL_VIEW_LABEL} title={FULL_VIEW_LABEL} className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-md text-w-text2 hover:bg-w-card", FOCUS)}>
            <ArrowsOut size={14} weight="bold" />
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Hide the chat" title="Hide the chat" className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-md text-w-text2 hover:bg-w-card", FOCUS)}>
          <X size={14} weight="bold" />
        </button>
      </div>
      {!agent && detail && (
        <p className="flex shrink-0 items-center gap-1.5 border-b-2 border-dashed border-w-line2 px-3 py-1.5 text-w-2xs text-w-text2">
          <Eye size={12} weight="bold" className="shrink-0" />
          <span className="min-w-0 flex-1">{roomAudience(conversation, channel?.detail)}</span>
          {readOnly && (conversation.kind === "quest" || channel?.detail?.kind === "room") && <span className="shrink-0 font-semibold">Read only</span>}
        </p>
      )}
      {!agent && conversation.kind === "quest" && detail && (
        <div className="flex min-h-0 flex-1 flex-col">
          <QuestRoom
            key={conversation.taskId}
            taskId={conversation.taskId}
            agents={agents}
            meId={meId}
            onClose={onClose}
            onOpenAgent={onOpenAgent}
            onOpenSession={onOpenSession}
            rail={{ tab: "room", onTab: () => onPane("room"), readOnly, canAnswer: !readOnly && detail.member_role === "edit", onOpenFull: () => onOpenQuest(conversation.taskId) }}
          />
        </div>
      )}
      {!agent && conversation.kind !== "quest" && roomBody()}
      {agent && <div className="flex min-h-0 flex-1 flex-col">{renderAgent(agent)}</div>}
    </div>
  );
}
