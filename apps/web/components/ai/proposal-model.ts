/** What the browser gets for a proposal card: only what the card shows. */
export type Prim = string | number | boolean | null;

type CardStatus = "pending" | "done" | "rejected" | "withdrawn" | "expired";

/** A failure the card can translate. `reason` is set for the demo account only. */
export type ErrorView = { code: string; reason?: "demo" };

export type CardModel = {
  id: string;
  revision: number;
  status: CardStatus;
  entity: string;
  operation: string;
  /**
   * The record's name as stored, read from the database, never from the
   * proposal. "unread": no name reader exists for this kind of record.
   */
  record: {
    state: "none" | "found" | "failed" | "unread";
    name?: string;
    href?: string;
  };
  diff: Record<string, { before: Prim; after: Prim }>;
  /** Too large to show: it cannot be approved, only rejected. */
  tooLarge: boolean;
  /** Who proposed it: the assistant, or a connected app by the name it gave. */
  source: { kind: "assistant" } | { kind: "app"; name: string | null };
  /** The note of a rejection. */
  note: string | null;
  /** The row holds an error text; the text itself stays on the server. */
  failed: boolean;
};

export type LoadReply =
  { ok: true; card: CardModel } | { ok: false; error: ErrorView };

/** What an approve or reject did; the card then reloads from the row. */
export type Reply =
  | {
      ok: true;
      result: "done" | "rejected" | "changed" | "reload";
    }
  | { ok: false; error: ErrorView };

export type ProposalApi = {
  load: typeof import("@/app/(app)/proposals/actions").getProposalCard;
  approve: typeof import("@/app/(app)/proposals/actions").approveProposal;
  reject: typeof import("@/app/(app)/proposals/actions").rejectProposalCard;
};
