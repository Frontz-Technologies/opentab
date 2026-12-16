export type MailboxCardState =
  | "not_connected"
  | "paused"
  | "needs_attention"
  | "reading";

/**
 * What the card on the integrations list says, from the same facts the
 * settings page shows: paused, or the last run failed, or reading.
 */
export function mailboxCardState(
  view: { enabled: boolean; sync: { lastError: string | null } | null } | null,
): MailboxCardState {
  if (!view) return "not_connected";
  if (!view.enabled) return "paused";
  return view.sync?.lastError ? "needs_attention" : "reading";
}
