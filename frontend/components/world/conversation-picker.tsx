"use client";

import { useMemo, type ReactNode } from "react";
import { CaretDown, ChatCircleDots, Hash, Rows, UsersThree } from "@phosphor-icons/react";
import type { WorldAgent } from "@/lib/world";
import { channelLabel, channelSide, sideTarget, type SideChannel } from "@/lib/side-target";
import { cn } from "@/lib/utils";
import { AgentFace, PersonAvatar } from "./channel-ui";
import { SearchPicker, type SearchPickerGroup, type SearchPickerItem } from "./search-picker";
import { BTN_SECONDARY_SM, FOCUS } from "./styles";

type ConversationChannel = SideChannel & { topic?: string | null; unread?: number };

function channelIdentity(kind: SideChannel["kind"]): string {
  if (kind === "team") return "Team channel";
  if (kind === "room") return "Workspace room";
  if (kind === "dm") return "Direct message";
  return "Channel";
}

function ChannelFace({ channel }: { channel: ConversationChannel }) {
  if (channel.kind === "dm") return <PersonAvatar id={channel.peer_id || channel.id} name={channelLabel(channel)} size={28} soft />;
  const Icon = channel.kind === "team" ? UsersThree : channel.kind === "room" ? Rows : Hash;
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-md bg-w-field text-w-muted ring-1 ring-inset ring-w-line2">
      <Icon size={14} weight="duotone" />
    </span>
  );
}

function RoomFace() {
  return (
    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-md bg-w-field text-w-muted ring-1 ring-inset ring-w-line2">
      <Rows size={14} weight="duotone" />
    </span>
  );
}

export function ConversationPicker({
  agents,
  channels = [],
  room,
  value,
  mainId,
  agentUnread = {},
  onSelect,
  variant = "inline",
}: {
  agents: WorldAgent[];
  channels?: (SideChannel & { topic?: string | null; unread?: number })[];
  room?: { value: string; label: string; detail: string };
  value: string | null;
  mainId: string | null;
  agentUnread?: Record<string, number>;
  onSelect: (value: string) => void;
  variant?: "header" | "inline" | "tab";
}) {
  const currentValue = value;
  const orderedChannels = useMemo(() => [...channels].sort((a, b) => channelLabel(a).localeCompare(channelLabel(b))), [channels]);
  const channelItems = (kind: SideChannel["kind"]): SearchPickerItem[] => orderedChannels
    .filter((channel) => channel.kind === kind && channelSide(channel.id) !== room?.value)
    .map((channel) => {
      const label = channelLabel(channel);
      const identity = channelIdentity(channel.kind);
      const topic = channel.topic?.trim();
      return {
        value: channelSide(channel.id),
        title: label,
        detail: topic ? `${identity} · ${topic}` : identity,
        search: `${channel.name} ${channel.peers ?? ""} ${channel.topic ?? ""} ${label}`,
        icon: <ChannelFace channel={channel} />,
        unread: channel.unread,
      };
    });
  const roomItems: SearchPickerItem[] = [
    ...(room ? [{ value: room.value, title: room.label, detail: room.detail, search: `${room.label} ${room.detail}`, icon: <RoomFace /> }] : []),
    ...channelItems("room"),
  ];
  const groups: SearchPickerGroup[] = [
    {
      label: "Agents",
      items: agents.map((agent) => ({
        value: agent.id,
        title: agent.name,
        detail: [agent.slug && `@${agent.slug}`, agent.id === mainId && "Main agent"].filter(Boolean).join(" · "),
        search: `${agent.name} ${agent.slug} @${agent.slug}`,
        icon: <AgentFace agent={agent} size={28} />,
        unread: agentUnread[agent.id],
      })),
    },
    { label: "Channels", items: channelItems("channel") },
    { label: "Teams", items: channelItems("team") },
    { label: "Workspace rooms", items: roomItems },
    { label: "Direct messages", items: channelItems("dm") },
  ];

  const selectedAgent = currentValue ? agents.find((agent) => agent.id === currentValue) : undefined;
  const selectedChannelTarget = sideTarget(currentValue);
  const selectedChannel = selectedChannelTarget?.kind === "channel" ? channels.find((channel) => channel.id === selectedChannelTarget.id) : undefined;
  const selectedRoom = room && room.value === currentValue ? room : undefined;
  let selectedIcon: ReactNode = <ChatCircleDots size={16} weight="duotone" />;
  let selectedTitle = "Choose a chat";
  let selectedDetail = "Agents, channels and rooms";
  if (selectedAgent) {
    selectedIcon = <AgentFace agent={selectedAgent} size={28} />;
    selectedTitle = selectedAgent.name;
    selectedDetail = [selectedAgent.slug && `@${selectedAgent.slug}`, selectedAgent.id === mainId && "Main agent"].filter(Boolean).join(" · ");
  } else if (selectedRoom) {
    selectedIcon = <RoomFace />;
    selectedTitle = selectedRoom.label;
    selectedDetail = selectedRoom.detail;
  } else if (selectedChannel) {
    selectedIcon = <ChannelFace channel={selectedChannel} />;
    selectedTitle = channelLabel(selectedChannel);
    const identity = channelIdentity(selectedChannel.kind);
    const topic = selectedChannel.topic?.trim();
    selectedDetail = topic ? `${identity} · ${topic}` : identity;
  }

  const trigger = variant === "header" ? (
    <button type="button" className={cn(BTN_SECONDARY_SM, "group shrink-0")}>
      Switch chat
      <CaretDown size={12} weight="bold" aria-hidden className="text-w-muted transition-transform duration-150 group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
    </button>
  ) : variant === "tab" ? (
    <button type="button" aria-label={`Switch chat, current: ${selectedTitle}`} title="Switch chat" className={cn("group mr-0.5 grid h-5 w-5 shrink-0 place-items-center rounded text-w-muted transition-colors hover:bg-w-paper hover:text-w-text", FOCUS, "focus-visible:ring-offset-0")}>
      <CaretDown size={10} weight="bold" aria-hidden className="transition-transform duration-150 group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
    </button>
  ) : (
    <button type="button" aria-label={`Switch chat, current: ${selectedTitle}`} className={cn("group flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg border-2 border-w-line2 bg-w-paper px-2 py-1.5 text-left transition-colors hover:bg-w-sand/50 data-[state=open]:bg-w-sand/50", FOCUS)}>
      {selectedIcon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-w-sm font-semibold text-w-strong">{selectedTitle}</span>
        <span className="block truncate text-w-xs text-w-muted">{selectedDetail}</span>
      </span>
      <CaretDown size={12} weight="bold" aria-hidden className="shrink-0 text-w-muted transition-transform duration-150 group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
    </button>
  );

  return (
    <SearchPicker
      trigger={trigger}
      groups={groups}
      currentValue={currentValue}
      onSelect={onSelect}
      ariaLabel="Switch chat"
      searchLabel="Search chats"
      emptyMessage="No chats are available."
      noMatchesMessage="No chats match."
      align={variant === "inline" ? "start" : "end"}
    />
  );
}
