import { describe, it, expect } from "vitest";
import { EXPENSE_SOURCE, INBOUND_DOCUMENT_SOURCE } from "@opentab/db/schema";
import { deriveBadges } from "@/lib/documents/badges";

describe("deriveBadges", () => {
  it("gives a manual expense the upload badge", () => {
    expect(
      deriveBadges({
        type: "expense",
        expenseSource: EXPENSE_SOURCE.MANUAL,
        linkedSources: [],
      }),
    ).toEqual(["upload"]);
  });

  it("gives a linked myDATA draft only the myDATA badge", () => {
    expect(
      deriveBadges({
        type: "expense",
        expenseSource: "mydata",
        linkedSources: ["mydata_received"],
      }),
    ).toEqual(["mydata"]);
  });

  it("adds upload when the user attached a file to a myDATA expense", () => {
    expect(
      deriveBadges({
        type: "expense",
        expenseSource: "mydata",
        linkedSources: ["mydata_received"],
        hasManualAttachment: true,
      }),
    ).toEqual(["mydata", "upload"]);
  });

  it("gives an app-issued invoice the OpenTab badge", () => {
    expect(
      deriveBadges({
        type: "invoice",
        invoiceOrigin: "opentab",
        linkedSources: [],
      }),
    ).toEqual(["opentab"]);
  });

  it("gives an external invoice no OpenTab badge", () => {
    expect(
      deriveBadges({
        type: "invoice",
        invoiceOrigin: "external",
        linkedSources: ["mydata_transmitted"],
      }),
    ).toEqual(["mydata"]);
  });

  it("gives a mailbox expense the email badge", () => {
    expect(
      deriveBadges({
        type: "expense",
        expenseSource: "mailbox",
        linkedSources: [INBOUND_DOCUMENT_SOURCE.MAILBOX],
      }),
    ).toEqual(["email"]);
  });

  it("shows both badges for a document linked to two sources", () => {
    expect(
      deriveBadges({
        type: "expense",
        expenseSource: "mydata",
        linkedSources: ["mydata_received", INBOUND_DOCUMENT_SOURCE.MAILBOX],
      }),
    ).toEqual(["mydata", "email"]);
  });

  it("gives a recurring expense the OpenTab badge", () => {
    expect(
      deriveBadges({
        type: "expense",
        expenseSource: EXPENSE_SOURCE.RECURRING,
        linkedSources: [],
      }),
    ).toEqual(["opentab"]);
  });

  it("derives a source row's badge from its own source", () => {
    expect(
      deriveBadges({
        type: "source",
        linkedSources: [INBOUND_DOCUMENT_SOURCE.MAILBOX],
      }),
    ).toEqual(["email"]);
  });

  it("never repeats a badge", () => {
    expect(
      deriveBadges({
        type: "source",
        linkedSources: ["mydata_received", "mydata_transmitted"],
      }),
    ).toEqual(["mydata"]);
  });
});
