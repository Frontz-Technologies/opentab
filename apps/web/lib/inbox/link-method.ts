import { INBOX_ITEM_LINK_METHOD } from "@opentab/db/schema";
import type { Decision } from "./reconcile-types";

type LinkMethod =
  (typeof INBOX_ITEM_LINK_METHOD)[keyof typeof INBOX_ITEM_LINK_METHOD];

const METHOD_OF_VIA = {
  uid: INBOX_ITEM_LINK_METHOD.UID,
  mark: INBOX_ITEM_LINK_METHOD.MARK,
  number_amount: INBOX_ITEM_LINK_METHOD.VAT_NUMBER_AMOUNT,
} as const satisfies Record<
  Extract<Decision, { kind: "link" }>["via"],
  LinkMethod
>;

/** The link method a stored row gets for the way the decision found its target. */
export const methodOfVia = (via: keyof typeof METHOD_OF_VIA) =>
  METHOD_OF_VIA[via];
