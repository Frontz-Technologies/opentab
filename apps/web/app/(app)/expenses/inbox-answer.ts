/** The text key of an inbox write that booked nothing and names no document. */
export function inboxRefusalKey(kind: string): string {
  const keys: Record<string, string> = {
    busy: "inboxBusy",
    ignored: "inboxIgnored",
    changed: "changedElsewhere",
    file_gone: "inboxFileGone",
    credit_note: "inboxCreditNote",
    refused: "refused",
  };
  return keys[kind] ?? "inboxGone";
}
