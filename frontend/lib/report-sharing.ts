export function sharedWithMe(payload: Record<string, unknown>, meId: string | null): boolean {
  if (!meId) return false;
  if (typeof payload.user_id === "string") return payload.user_id === meId;
  if (payload.by_user_id === meId || payload.owner_user_id === meId) return false;
  return Array.isArray(payload.members) && payload.members.includes(meId);
}
