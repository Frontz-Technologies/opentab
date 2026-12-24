/** What the browser gets for a proposal card: only what the card shows. */
export type Prim = string | number | boolean | null;

export type CardStatus =
  "pending" | "done" | "rejected" | "withdrawn" | "expired";

/** A failure the card can translate. `reason` is set for the demo account only. */
export type ErrorView = { code: string; reason?: "demo" };

export type CardModel = {
  id: string;
  revision: number;
  status: CardStatus;
  entity: string;
  operation: string;
  /** The record's name, read from the database, never from the proposal. */
  record: { state: "none" | "found" | "missing" | "failed"; name?: string };
  diff: Record<string, { before: Prim; after: Prim }>;
  /** The proposed input, flat; edited as a whole. Null when a value is not flat. */
  fields: Record<string, Prim> | null;
  edited: string[];
  note: string | null;
  /** The row holds an error text; the text itself stays on the server. */
  failed: boolean;
};

export type LoadReply =
  { ok: true; card: CardModel } | { ok: false; error: ErrorView };

/** What an approve, edit or reject did; the card then reloads from the row. */
export type Reply =
  | {
      ok: true;
      result: "done" | "rejected" | "changed" | "saved" | "reload";
    }
  | { ok: false; error: ErrorView };

export type ProposalApi = {
  load: (id: string) => Promise<LoadReply>;
  approve: (id: string, revision: number) => Promise<Reply>;
  edit: (
    id: string,
    revision: number,
    input: Record<string, Prim>,
  ) => Promise<Reply>;
  reject: (id: string, note: string) => Promise<Reply>;
};
