/** Headline text after a finished run. Only owners and admins see "Sync now", so members are told to ask one. */
export function okHeadlineKey(
  needsReread: boolean,
  canManage: boolean,
): "headlineOk" | "headlineUnread" | "headlineUnreadMember" {
  if (!needsReread) return "headlineOk";
  return canManage ? "headlineUnread" : "headlineUnreadMember";
}
