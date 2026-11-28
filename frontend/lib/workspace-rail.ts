export type BoardConversation = { kind: "quest"; taskId: string } | { kind: "channel"; channelId: string } | { kind: "main" };

export type BoardAccess = {
  access?: "owner" | "admin" | "member" | "org" | null;
  member_role?: "view" | "edit" | null;
  can_manage?: boolean | null;
  can_edit?: boolean | null;
};

export interface Decided {
  id: string;
  kind: string;
  label: string;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export function boardConversation(report: { task_id?: string | null; channel_id?: string | null } | null | undefined): BoardConversation {
  const taskId = text(report?.task_id);
  if (taskId) return { kind: "quest", taskId };
  const channelId = text(report?.channel_id);
  if (channelId) return { kind: "channel", channelId };
  return { kind: "main" };
}

export function roomReadOnly(access: BoardAccess | null | undefined): boolean {
  return access?.member_role === "view";
}

export function decidedItems<T extends { id: string; locked?: boolean }>(items: T[] | null | undefined, describe: (item: T) => { kind: string; label: string }, limit = 12): Decided[] {
  return (items ?? [])
    .filter((item) => item.locked)
    .slice(0, limit)
    .map((item) => ({ id: item.id, ...describe(item) }));
}
