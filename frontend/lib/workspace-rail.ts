import type { RailTab } from "./workspace-layout";

export type BoardConversation = { kind: "quest"; taskId: string } | { kind: "channel"; channelId: string } | { kind: "main" };

export type BoardAccess = {
  access?: "owner" | "admin" | "member" | "org" | null;
  member_role?: "view" | "edit" | null;
  can_manage?: boolean | null;
  can_edit?: boolean | null;
};

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export function boardConversation(report: { task_id?: string | null; channel_id?: string | null } | null | undefined): BoardConversation {
  const taskId = text(report?.task_id);
  if (taskId) return { kind: "quest", taskId };
  const channelId = text(report?.channel_id);
  if (channelId) return { kind: "channel", channelId };
  return { kind: "main" };
}

export function railTabs(conversation: BoardConversation, privateChat: boolean): RailTab[] {
  const tabs: RailTab[] = ["room"];
  if (conversation.kind === "quest") tabs.push("decisions", "people");
  if (privateChat && conversation.kind !== "main") tabs.push("chat");
  return tabs;
}

export function railTab(saved: RailTab | null | undefined, tabs: RailTab[]): RailTab {
  return saved && tabs.includes(saved) ? saved : tabs[0] ?? "room";
}

export function sharedConversation(conversation: BoardConversation): boolean {
  return conversation.kind !== "main";
}

export function roomReadOnly(access: BoardAccess | null | undefined): boolean {
  return access?.member_role === "view";
}

export function canAttachChannel(access: BoardAccess | null | undefined): boolean {
  return access?.can_manage === true;
}

export function roomAudience(conversation: BoardConversation, channelName?: string | null): string {
  if (conversation.kind === "quest") return "Everyone on this board sees this quest room.";
  if (conversation.kind === "channel") return channelName ? `Everyone in #${channelName} sees this channel. Board members who are not in it see a note instead.` : "Everyone in the attached channel sees it. Board members who are not in it see a note instead.";
  return "Only you see this chat. Others on the board see their own.";
}

export function railTabLabel(tab: RailTab): string {
  return tab === "room" ? "Room" : tab === "decisions" ? "Decisions" : tab === "people" ? "People" : "My chat";
}
