"use client";

import { useEffect, useMemo, useState } from "react";
import { ChatCircleDots, Eye, Hash, Scales, UsersThree, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { worldApi, type ChannelSummary, type WorldAgent } from "@/lib/world";
import { REPORTS_STALE, ReportError, reportsApi, type ReportDetail } from "@/lib/reports";
import type { RailTab } from "@/lib/workspace-layout";
import { boardConversation, canAttachChannel, railTab, railTabLabel, railTabs, roomAudience, roomReadOnly } from "@/lib/workspace-rail";
import { QuestRoom } from "./quest-room";
import { WSelect } from "./controls";
import { Shimmer } from "./work-ui";
import { FOCUS } from "./styles";

type ChannelState = { id: string; status: "loading" | "ok" | "denied" | "error"; name: string | null };

const TAB_ICON = { room: ChatCircleDots, decisions: Scales, people: UsersThree, chat: ChatCircleDots } as const;

const NONE = "";

function AttachChannel({ reportId, current }: { reportId: string; current: string | null }) {
  const [channels, setChannels] = useState<ChannelSummary[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void worldApi.channels().then((list) => live && setChannels(list.filter((c) => c.kind !== "dm"))).catch(() => live && setChannels([]));
    load();
    window.addEventListener("world-reconnected", load);
    return () => {
      live = false;
      window.removeEventListener("world-reconnected", load);
    };
  }, []);
  const choose = async (value: string) => {
    const next = value || null;
    if (next === current || saving) return;
    setSaving(true);
    setNote(null);
    try {
      await reportsApi.update(reportId, { channel_id: next });
      window.dispatchEvent(new CustomEvent(REPORTS_STALE, { detail: { report_id: reportId } }));
      setNote(next ? "Everyone on the board now talks in that channel." : "The board is back to each person's own chat.");
    } catch (error) {
      setNote(error instanceof ReportError && error.status === 403 ? "Only the board owner or an admin can attach a channel you can read." : "Could not attach that channel. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const options = [{ value: NONE, label: "No channel", hint: "each person's own chat" }, ...(channels ?? []).map((c) => ({ value: c.id, label: `#${c.name}`, hint: c.kind === "team" ? "team" : undefined }))];
  return (
    <div className="space-y-1">
      <WSelect
        size="sm"
        ariaLabel="Attach a channel to this board"
        value={current ?? NONE}
        onChange={(value) => void choose(value)}
        disabled={saving || channels === null}
        placeholder="Attach a channel"
        icon={<Hash size={12} weight="bold" />}
        options={options}
        className="w-full"
      />
      {note && <p className="text-w-2xs text-w-text2" role="status">{note}</p>}
    </div>
  );
}

export function WorkspaceRail({
  detail,
  tab,
  onTab,
  agents,
  meId,
  privateChat,
  renderChannel,
  onOpenAgent,
  onOpenSession,
  onOpenQuest,
  onClose,
}: {
  detail: ReportDetail | null;
  tab: RailTab;
  onTab: (tab: RailTab) => void;
  agents: WorldAgent[];
  meId: string | null;
  privateChat: React.ReactNode | null;
  renderChannel: (channelId: string) => React.ReactNode;
  onOpenAgent: (id: string) => void;
  onOpenSession: (sessionId: string, agentId: string) => void;
  onOpenQuest: (taskId: string) => void;
  onClose: () => void;
}) {
  const conversation = useMemo(() => boardConversation(detail?.report), [detail?.report]);
  const tabs = railTabs(conversation, Boolean(privateChat));
  const active = railTab(tab, tabs);
  const readOnly = roomReadOnly(detail);
  const manage = canAttachChannel(detail);
  const channelId = conversation.kind === "channel" ? conversation.channelId : null;
  const [channel, setChannel] = useState<ChannelState | null>(null);
  useEffect(() => {
    if (!channelId) {
      setChannel(null);
      return;
    }
    let live = true;
    setChannel((current) => (current?.id === channelId ? current : { id: channelId, status: "loading", name: null }));
    const load = () =>
      void worldApi
        .channel(channelId)
        .then((found) => live && setChannel({ id: channelId, status: "ok", name: found.name ?? null }))
        .catch((error: unknown) => {
          if (!live) return;
          const denied = error instanceof Error && /^(403|404)\b/.test(error.message);
          setChannel((current) => ({ id: channelId, status: denied ? "denied" : current?.status === "ok" ? "ok" : "error", name: current?.name ?? null }));
        });
    load();
    window.addEventListener("world-reconnected", load);
    return () => {
      live = false;
      window.removeEventListener("world-reconnected", load);
    };
  }, [channelId]);
  const channelName = channel?.id === channelId ? channel?.name ?? null : null;
  const questRail = conversation.kind === "quest" && active !== "chat" ? active : "room";

  const roomBody = () => {
    if (!detail) return <p className="p-4 text-w-sm text-w-muted"><Shimmer>Opening the board</Shimmer></p>;
    if (conversation.kind === "channel") {
      if (!channel || channel.id !== conversation.channelId || channel.status === "loading") return <p className="p-4 text-w-sm text-w-muted"><Shimmer>Opening the channel</Shimmer></p>;
      if (channel.status === "denied")
        return (
          <p className="m-3 rounded-lg border-2 border-w-line bg-w-card/70 px-3 py-2 text-w-sm text-w-text2">
            This board talks in a channel you are not in, so you cannot read it here. Ask the board owner to add you to it{privateChat ? ", or use My chat" : ""}.
          </p>
        );
      if (channel.status === "error") return <p className="m-3 text-w-sm text-w-danger">Could not open the channel. It will retry when you reconnect.</p>;
      return <div className="flex min-h-0 flex-1 flex-col">{renderChannel(conversation.channelId)}</div>;
    }
    if (conversation.kind === "main") {
      return privateChat ? (
        <div className="flex min-h-0 flex-1 flex-col">{privateChat}</div>
      ) : (
        <p className="m-3 rounded-lg border-2 border-w-line bg-w-card/70 px-3 py-2 text-w-sm text-w-text2">
          This board has no shared conversation yet, and you have no agent to talk to here.{manage ? " Attach a channel so everyone on the board can talk in one place." : ""}
        </p>
      );
    }
    return null;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b-2 border-dashed border-w-line2 bg-w-sand px-2 py-1.5">
        <div role="tablist" aria-label="Workspace conversation" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const Icon = TAB_ICON[t];
            return (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={active === t}
                onClick={() => onTab(t)}
                className={cn("inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-w-xs font-semibold", FOCUS, active === t ? "bg-w-card text-w-strong shadow-[0_2px_0_rgb(var(--w-ink))]" : "text-w-text2 hover:bg-w-card/60")}
              >
                <Icon size={12} weight={active === t ? "fill" : "bold"} />
                {railTabLabel(t)}
              </button>
            );
          })}
        </div>
        <button type="button" onClick={onClose} aria-label="Hide the room" title="Hide the room" className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-md text-w-text2 hover:bg-w-card", FOCUS)}>
          <X size={14} weight="bold" />
        </button>
      </div>
      {(active === "room" || active === "chat") && detail && (
        <p className="flex shrink-0 items-center gap-1.5 border-b-2 border-dashed border-w-line2 px-3 py-1.5 text-w-2xs text-w-text2">
          <Eye size={12} weight="bold" className="shrink-0" />
          <span className="min-w-0 flex-1">{active === "chat" ? "Only you see this chat. Others on the board see their own." : roomAudience(conversation, channelName)}</span>
          {active === "room" && readOnly && conversation.kind !== "main" && <span className="shrink-0 font-semibold">Read only</span>}
        </p>
      )}
      {active === "room" && manage && detail && conversation.kind !== "quest" && (
        <div className="shrink-0 border-b-2 border-dashed border-w-line2 px-3 py-2">
          <AttachChannel reportId={detail.report.id} current={channelId} />
        </div>
      )}
      {conversation.kind === "quest" && detail && (
        <div className={cn("flex min-h-0 flex-1 flex-col", active === "chat" && "hidden")}>
          <QuestRoom
            key={conversation.taskId}
            taskId={conversation.taskId}
            agents={agents}
            meId={meId}
            onClose={onClose}
            onOpenAgent={onOpenAgent}
            onOpenSession={onOpenSession}
            rail={{ tab: questRail, onTab, readOnly, canAnswer: !readOnly && detail.member_role === "edit", onOpenFull: () => onOpenQuest(conversation.taskId) }}
          />
        </div>
      )}
      {active === "room" && conversation.kind !== "quest" && roomBody()}
      {active === "chat" && privateChat && <div className="flex min-h-0 flex-1 flex-col">{privateChat}</div>}
    </div>
  );
}
