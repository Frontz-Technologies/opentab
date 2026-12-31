/** What the browser gets for a proposal card: only what the card shows. */
export type Prim = string | number | boolean | null;

type CardStatus = "pending" | "done" | "rejected" | "withdrawn" | "expired";

/** A failure the card can translate. `reason` is set for the demo account only. */
export type ErrorView = {
  code: string;
  reason?: "demo";
  /** The field the service refused, a plain key. */
  field?: string;
  /** Why the books refused: a text of `saleErrors` and what it names. */
  refusal?: {
    key: string;
    amount?: string;
    line?: number;
    start?: string;
    end?: string;
  };
};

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
  /** The proposed input, flat, edited as a whole. Null when a value is not flat or the change is too large. */
  fields: Record<string, Prim> | null;
  /** Who proposed it: the assistant, or a connected app: its host first, then the name it chose. */
  source:
    | { kind: "assistant" }
    | {
        kind: "app";
        host: string | null;
        /** False when the app's client id is no URL, so nothing vouches for the host. */
        verified: boolean;
        name: string | null;
      };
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
      result: "done" | "rejected" | "changed" | "saved" | "reload";
    }
  | { ok: false; error: ErrorView };
