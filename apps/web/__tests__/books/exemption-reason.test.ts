import { eq } from "drizzle-orm";
import { documentLineTaxes } from "@opentab/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  applyTransition,
  createDocument,
  InvalidContentError,
  updateDocument,
  type ContentInput,
} from "@/lib/books";
import { asApp, createDraftInvoice, createOrg } from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let orgId: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  orgId = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

const exempt = (
  reason?: { code?: string; text?: string },
  categoryCode = "E",
) => ({
  name: "Work",
  quantity: "2",
  unitPrice: "50.00",
  taxes: [
    {
      taxType: "vat" as const,
      categoryCode,
      rate: categoryCode === "O" ? null : "0",
      exemptionReasonCode: reason?.code,
      exemptionReasonText: reason?.text,
    },
  ],
});
const content = (...lines: ReturnType<typeof exempt>[]): ContentInput => ({
  mode: "computed",
  lines,
});

async function refusal(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    return e as InvalidContentError;
  }
  return null;
}

async function draftWith(c: ContentInput, kind = "invoice") {
  const id = await createDraftInvoice(db, orgId, {
    kind,
    ...(kind === "credit_note" && { typeCode: "381", reason: "return" }),
  });
  await asApp(db, orgId, (tx) =>
    updateDocument(tx, { orgId, documentId: id, changes: {}, content: c }),
  );
  return id;
}
const issue = (documentId: string) =>
  asApp(db, orgId, (tx) =>
    applyTransition(tx, { orgId, documentId, action: "issue" }),
  );

describe("an exempt line without a reason", () => {
  it("saves in a draft with rate 0 and amount 0", async () => {
    const id = await draftWith(content(exempt()));
    expect(id).toBeTruthy();
  });

  it("refuses issue with the number of the first such line", async () => {
    const id = await draftWith(
      content(exempt({ code: "VATEX-EU-132-1C" }), exempt(), exempt()),
    );
    const e = await refusal(() => issue(id));
    expect(e).toBeInstanceOf(InvalidContentError);
    expect(e).toMatchObject({ code: "exemption_reason_required", line: 2 });
  });

  it("counts blank text and blank code as no reason", async () => {
    const id = await draftWith(content(exempt({ code: " ", text: "  " })));
    expect(await refusal(() => issue(id))).toMatchObject({ line: 1 });
  });

  it("issues once the reason is there, text alone is enough", async () => {
    const id = await draftWith(content(exempt({ text: "Article 24" })));
    expect(await issue(id)).toMatchObject({ status: "issued" });
  });

  it("refuses a credit note the same way", async () => {
    const id = await draftWith(content(exempt()), "credit_note");
    expect(await refusal(() => issue(id))).toMatchObject({
      code: "exemption_reason_required",
    });
  });

  it("refuses a sale OpenTab issues, but stores one issued elsewhere", async () => {
    const make = (
      kind: "invoice" | "bill",
      c: ContentInput,
      issuer: "opentab" | "external",
    ) =>
      asApp(db, orgId, (tx) =>
        createDocument(tx, {
          orgId,
          kind,
          origin: "import",
          status: kind === "bill" ? "booked" : "issued",
          issuer,
          issueDate: "2026-02-10",
          dueDate: "2026-03-10",
          number: "X-1",
          currencyCode: "EUR",
          counterpartyName: "Acme",
          content: c,
        }),
      );
    expect(
      await refusal(() => make("invoice", content(exempt()), "opentab")),
    ).toMatchObject({ code: "exemption_reason_required", line: 1 });
    expect(
      await refusal(() => make("invoice", content(exempt()), "external")),
    ).toBeNull();
    expect(
      await refusal(() => make("bill", content(exempt()), "external")),
    ).toBeNull();
  });
});

describe.each(["E", "O", "AE", "K", "G"])(
  "category %s without a reason",
  (cat) => {
    const make = (
      kind: "invoice" | "bill",
      issuer: "opentab" | "external",
      reason?: { code: string },
    ) =>
      asApp(db, orgId, (tx) =>
        createDocument(tx, {
          orgId,
          kind,
          origin: "import",
          status: kind === "bill" ? "booked" : "issued",
          issuer,
          issueDate: "2026-02-10",
          dueDate: "2026-03-10",
          number: `C-${cat}-${kind}-${issuer}`,
          currencyCode: "EUR",
          counterpartyName: "Acme",
          content: content(exempt(reason, cat)),
        }),
      );

    it("issued by OpenTab: refused with the line number", async () => {
      const id = await draftWith(
        content(exempt({ code: "VATEX-EU-132-1C" }), exempt(undefined, cat)),
      );
      expect(await refusal(() => issue(id))).toMatchObject({
        code: "exemption_reason_required",
        line: 2,
      });
      expect(await refusal(() => make("invoice", "opentab"))).toMatchObject({
        code: "exemption_reason_required",
        line: 1,
      });
    });

    it("issued elsewhere: stored; a supplier's bill too", async () => {
      expect(await refusal(() => make("invoice", "external"))).toBeNull();
      expect(await refusal(() => make("bill", "external"))).toBeNull();
    });
  },
);

describe("an exemption code", () => {
  const coded = (code: string, categoryCode = "E", rate = "0") => ({
    ...exempt({ code }, categoryCode),
    taxes: [{ ...exempt({ code }, categoryCode).taxes[0], rate }],
  });
  const make = (
    c: ContentInput,
    issuer: "opentab" | "external",
    kind = "invoice",
  ) =>
    asApp(db, orgId, (tx) =>
      createDocument(tx, {
        orgId,
        kind: kind as "invoice",
        issuer,
        origin: issuer === "opentab" ? "manual" : "import",
        status:
          issuer === "opentab"
            ? "draft"
            : kind === "bill"
              ? "booked"
              : "issued",
        number: issuer === "opentab" ? undefined : `X-${kind}`,
        counterpartyName: "Acme",
        issueDate: "2026-03-10",
        currencyCode: "EUR",
        content: c,
      }),
    );

  it.each(["invoice", "quote"])(
    "outside the list is refused in a new %s draft, with the line",
    async (kind) => {
      const c = content(exempt({ text: "Article 24" }), coded("VATEX-EU-ZZ"));
      expect(await refusal(() => make(c, "opentab", kind))).toMatchObject({
        code: "exemption_reason_unknown",
        line: 2,
      });
    },
  );

  it("of another VAT category is refused", async () => {
    const c = content(coded("VATEX-EU-G"));
    expect(await refusal(() => make(c, "opentab"))).toMatchObject({
      code: "exemption_reason_unknown",
      line: 1,
    });
  });

  it("is refused on a line with VAT", async () => {
    const c = content(coded("VATEX-EU-AE", "S", "24"));
    expect(await refusal(() => make(c, "opentab"))).toMatchObject({
      code: "exemption_reason_not_allowed",
      line: 1,
    });
  });

  it("outside the list is refused when a draft is saved again", async () => {
    expect(
      await refusal(() => draftWith(content(coded("VATEX-EU-ZZ")))),
    ).toMatchObject({ code: "exemption_reason_unknown", line: 1 });
  });

  it("is kept as written on a sale issued elsewhere and on an expense", async () => {
    const c = content(coded("VATEX-FR-FRANCHISE"));
    expect(await make(c, "external")).toBeTruthy();
    expect(await make(c, "external", "bill")).toBeTruthy();
  });

  it("stored in a draft from before the rule is refused at issue", async () => {
    const id = await draftWith(content(exempt({ text: "Article 24" })));
    await db
      .update(documentLineTaxes)
      .set({ exemptionReasonCode: "VATEX-EU-ZZ" })
      .where(eq(documentLineTaxes.documentId, id));
    expect(await refusal(() => issue(id))).toMatchObject({
      code: "exemption_reason_unknown",
      line: 1,
    });
  });
});
