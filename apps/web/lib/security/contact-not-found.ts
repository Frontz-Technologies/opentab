/**
 * A contact id that is not in the organisation: deleted, or another
 * organisation's. Expected when a card is approved late, so the callers that
 * show it to a user match on the class, not on the text.
 */
export class ContactNotFoundError extends Error {
  constructor() {
    super("Contact not found");
    this.name = "ContactNotFoundError";
  }
}
