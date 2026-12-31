import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { deleteBills, seedBills, type E2eBill } from "./bills";
import { TEST_USER } from "./helpers";
import { seedItemFile } from "./item-file";

/**
 * Test data for specs that need rows the UI cannot create (documents found
 * in a tax-authority source, open flags). Plain SQL against the database the
 * app under test uses. It lives under `e2e/`, is never imported by the app
 * and ships in no bundle.
 *
 * Guard: it refuses to run unless the database host is local and the run is
 * either a local Playwright run (`E2E_DATABASE_URL`) or CI (`CI` is set and
 * `DATABASE_URL` is the workflow's service database).
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function resolveSeedDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.E2E_DATABASE_URL || (env.CI ? env.DATABASE_URL : undefined);
  if (!url) {
    throw new Error(
      "[e2e seed] no database: set E2E_DATABASE_URL (local) or run in CI",
    );
  }
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`[e2e seed] refusing non-local database host "${host}"`);
  }
  return url;
}

function loadPostgres() {
  const mod = createRequire(
    path.join(process.cwd(), "packages/db/package.json"),
  )("postgres");
  return mod.default ?? mod;
}

/** Day range every seeded row falls in, far from other specs' data. */
export const SEED_PERIOD = { from: "2031-05-01", to: "2031-05-31" };

const tag = TEST_USER.email.split("@")[0].replace(/^e2e-/, "");

/** Document numbers of the seeded rows, unique per run. */
export const SEEDED = {
  linked: `LNK-${tag}`,
  mismatch: `MIS-${tag}`,
  /** The same total on both sides; only the VAT differs. */
  vatMismatch: `VAT-${tag}`,
  duplicate: `DUP-${tag}`,
  duplicateSource: `DUPSRC-${tag}`,
  noVat: `NOV-${tag}`,
  /** Written like the CSV importer does: amounts on the header, no line items. */
  imported: `IMP-${tag}`,
  cancelled: `CAN-${tag}`,
  cancelledSource: `CANSRC-${tag}`,
  receivedRecord: `REC-${tag}`,
  creditNote: `CRN-${tag}`,
  issuedRecord: `ISS-${tag}`,
  /** A record that needs review (supplier VAT charged): its own flag, no expense. */
  reverseCharge: `RCV-${tag}`,
  /** A reverse charge whose calculation line has another base than the cost lines (base_differs), next to an expense of the user: a candidate only, never linked. */
  reverseChargeMatched: `RCM-${tag}`,
  /** A reconciled reverse-charge purchase against a typed expense of 124 with 24 VAT: "Use myDATA values" writes 100, tax 0. */
  reconciled: `RCR-${tag}`,
  /** A received 1.1 whose lines (124) differ from its amount (119): "Use myDATA values" is not offered. */
  deductions: `DED-${tag}`,
  /** A transmitted purchase: stored with the business as counterparty, the issuer in the payload. */
  purchaseRecord: `PUR-${tag}`,
  purchaseSupplier: `Issuer ${tag} SA`,
  purchaseBusiness: `Own Business ${tag}`,
  exoticRecord: `EXO-${tag}`,
  /** A record two expenses of one number could be: a `several` card with a line per candidate. */
  several: `SEV-${tag}`,
  /** The longest number and name the columns hold, no spaces: must not stretch the page. */
  longRecord: `LONG-${tag}-`.padEnd(100, "x"),
};

/** Removes what an earlier seed or its specs booked in the period. */
async function deleteBillsBetween(
  sql: Sql,
  orgId: string,
  period: { from: string; to: string },
): Promise<void> {
  const rows = await sql`
    SELECT id FROM document WHERE org_id = ${orgId}
      AND kind IN ('bill', 'supplier_credit')
      AND issue_date BETWEEN ${period.from} AND ${period.to}`;
  await deleteBills(
    sql,
    rows.map((r: { id: string }) => r.id),
  );
}

/**
 * Inserts the documents-page rows for a user's organisation (the shared e2e
 * user's by default). Call it after the user is registered. Reruns never collide: every number carries
 * the run tag, and earlier seeded rows are removed first.
 */
export async function seedDocuments(email: string): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    // A rerun (a retry, or the second viewport project) shares this
    // organisation: clear what an earlier seed and its specs left in the period.
    await sql`
      DELETE FROM inbox_item WHERE org_id = ${orgId}
        AND issue_date BETWEEN ${SEED_PERIOD.from} AND ${SEED_PERIOD.to}`;
    await deleteBillsBetween(sql, orgId, SEED_PERIOD);

    // Every bill of the page in one call: each call is a process of its own.
    const bill = (
      supplierNumber: string,
      net: string,
      over: Partial<E2eBill> = {},
    ): E2eBill => ({
      supplier: `Supplier ${supplierNumber}`,
      number: supplierNumber,
      date: "2031-05-10",
      net,
      ...over,
    });
    // A rate with no VAT stated: a line that is not a "missing VAT" case.
    const taxed = { rate: "24.00" };
    const [
      linked,
      mismatch,
      vatMismatch,
      duplicate,
      cancelled,
      ,
      ,
      rcExpense,
      recon,
      ded,
      severalA,
      severalB,
    ] = seedBills({ orgId }, [
      bill(SEEDED.linked, "124.00", { ...taxed, origin: "integration" }),
      bill(SEEDED.mismatch, "100.00", taxed),
      bill(SEEDED.vatMismatch, "124.00"),
      bill(SEEDED.duplicate, "55.00", taxed),
      bill(SEEDED.cancelled, "40.00", taxed),
      bill(SEEDED.noVat, "50.00"),
      bill(SEEDED.imported, "80.65", { vat: "19.35", origin: "import" }),
      bill(SEEDED.reverseChargeMatched, "120.00"),
      bill(SEEDED.reconciled, "100.00", { vat: "24.00" }),
      bill(SEEDED.deductions, "130.00"),
      bill(SEEDED.several, "100.00", taxed),
      bill(SEEDED.several, "110.00", taxed),
    ]);

    const source = async (
      number: string,
      fields: {
        amount: string;
        source?: string;
        kind?: string;
        currency?: string;
        status?: number;
        expenseId?: string;
        counterparty?: string;
        direction?: string;
        bookedVat?: string;
        reviewReason?: string;
        payload?: object;
      },
    ): Promise<string> => {
      const [row] = await sql`
        INSERT INTO inbox_item (org_id, kind, source,
          direction, external_ref, document_number, counterparty_name, amount, currency,
          issue_date, status, document_id, booked_vat, review_reason,
          raw_payload_json)
        VALUES (${orgId}, ${fields.kind ?? (fields.direction === "sale" ? "invoice" : "bill")},
          ${fields.source ?? "mydata_received"}, ${fields.direction ?? "purchase"}, ${`SEED-${number}`}, ${number},
          ${fields.counterparty ?? `Supplier ${number}`}, ${fields.amount}, ${fields.currency ?? "EUR"},
          '2031-05-10', ${fields.status ?? 1}, ${fields.expenseId ?? null},
          ${fields.bookedVat ?? null}, ${fields.reviewReason ?? null},
          ${fields.payload ? sql.json(fields.payload) : null})
        RETURNING id`;
      return row.id;
    };

    const flag = (
      kind: string,
      expenseId: string,
      docId: string,
      detail: object,
    ) => sql`
      INSERT INTO document_flag (org_id, kind, document_id, inbox_item_id,
        detail_json)
      VALUES (${orgId}, ${kind}, ${expenseId}, ${docId}, ${sql.json(detail)})`;

    await source(SEEDED.linked, {
      amount: "124.00",
      status: 2,
      expenseId: linked,
    });

    // The record's own lines: "Use myDATA values" writes them to the expense.
    const mismatchDoc = await source(`${SEEDED.mismatch}-SRC`, {
      amount: "130.00",
      bookedVat: "0.00",
      payload: {
        invoiceHeader: {
          series: "",
          aa: "1",
          issueDate: "2031-05-10",
          invoiceType: "1.1",
          currency: "EUR",
        },
        invoiceDetails: [
          {
            lineNumber: "1",
            netValue: "130.00",
            vatCategory: "7",
            vatAmount: "0.00",
            incomeClassification: [],
            expensesClassification: [],
          },
        ],
        invoiceSummary: {
          totalNetValue: "130.00",
          totalVatAmount: "0.00",
          totalWithheldAmount: "0.00",
          totalFeesAmount: "0.00",
          totalStampDutyAmount: "0.00",
          totalOtherTaxesAmount: "0.00",
          totalDeductionsAmount: "0.00",
          totalGrossValue: "130.00",
        },
      },
    });
    await flag("amount_mismatch", mismatch, mismatchDoc, {
      documentAmount: "130.00",
      canonicalAmount: "100.00",
      reason: "values_differ",
    });

    const vatMismatchDoc = await source(`${SEEDED.vatMismatch}-SRC`, {
      amount: "124.00",
    });
    await flag("amount_mismatch", vatMismatch, vatMismatchDoc, {
      documentAmount: "124.00",
      canonicalAmount: "124.00",
      documentVat: "24.00",
      canonicalVat: "0.00",
      reason: "values_differ",
    });

    // What a sync stores with a record; a bill is built from its lines.
    const synced = (
      amount: string,
      issuer: { name: string; vatNumber: string },
      invoiceType = "1.1",
    ) => ({
      invoiceHeader: {
        series: "",
        aa: "1",
        issueDate: "2031-05-10",
        invoiceType,
        currency: "EUR",
      },
      issuer,
      invoiceDetails: [
        {
          lineNumber: "1",
          netValue: amount,
          vatCategory: "7",
          vatAmount: "0.00",
          incomeClassification: [],
          expensesClassification: [],
        },
      ],
      invoiceSummary: {
        totalNetValue: amount,
        totalVatAmount: "0.00",
        totalWithheldAmount: "0.00",
        totalFeesAmount: "0.00",
        totalStampDutyAmount: "0.00",
        totalOtherTaxesAmount: "0.00",
        totalDeductionsAmount: "0.00",
        totalGrossValue: amount,
      },
    });

    const duplicateDoc = await source(SEEDED.duplicateSource, {
      amount: "55.00",
      payload: synced("55.00", {
        name: `Supplier ${SEEDED.duplicateSource}`,
        vatNumber: "094014201",
      }),
    });
    await flag("possible_duplicate", duplicate, duplicateDoc, {
      documentAmount: "55.00",
      canonicalAmount: "55.00",
      reason: "number_missing",
    });

    const cancelledDoc = await source(SEEDED.cancelledSource, {
      amount: "40.00",
    });
    await flag("cancelled_in_source", cancelled, cancelledDoc, {});

    await source(SEEDED.receivedRecord, {
      amount: "77.00",
      payload: synced("77.00", {
        name: `Supplier ${SEEDED.receivedRecord}`,
        vatNumber: "094019245",
      }),
    });
    await source(SEEDED.purchaseRecord, {
      amount: "66.00",
      source: "mydata_transmitted",
      counterparty: SEEDED.purchaseSupplier,
      payload: synced(
        "66.00",
        { name: SEEDED.purchaseSupplier, vatNumber: "123456789" },
        "14.2",
      ),
    });
    const rcDoc = await source(SEEDED.reverseCharge, {
      amount: "124.00",
      reviewReason: "supplier_vat_charged",
      source: "mydata_transmitted",
      payload: {
        invoiceHeader: { invoiceType: "14.2" },
        issuer: {
          name: `Supplier ${SEEDED.reverseCharge}`,
          vatNumber: "123456789",
        },
        invoiceDetails: [
          {
            netValue: "100.00",
            vatAmount: "24.00",
            vatCategory: "1",
            expensesClassification: [],
          },
        ],
        invoiceSummary: {
          totalNetValue: "100.00",
          totalVatAmount: "24.00",
          totalWithheldAmount: "0.00",
          totalGrossValue: "124.00",
        },
      },
    });
    await sql`
      INSERT INTO document_flag (org_id, kind, inbox_item_id, detail_json)
      VALUES (${orgId}, 'source_review', ${rcDoc},
        ${sql.json({ documentAmount: "124.00", canonicalAmount: null })})`;
    // A real base_differs record: the cost line (base 100) and the line of the
    // buyer's own VAT calculation (base 80) do not carry the same base.
    const rcMatchedDoc = await source(`${SEEDED.reverseChargeMatched}-SRC`, {
      amount: "199.20",
      reviewReason: "base_differs",
      source: "mydata_transmitted",
      payload: {
        invoiceHeader: { invoiceType: "14.2" },
        issuer: { name: `Supplier ${tag}`, vatNumber: "123456789" },
        invoiceDetails: [
          {
            netValue: "100.00",
            vatAmount: "0.00",
            vatCategory: "7",
            expensesClassification: [
              {
                classificationType: "E3_102_001",
                classificationCategory: "category2_1",
              },
            ],
          },
          {
            netValue: "80.00",
            vatAmount: "19.20",
            vatCategory: "1",
            expensesClassification: [
              {
                classificationType: "E3_102_001",
                classificationCategory: "category2_95",
              },
            ],
          },
        ],
        invoiceSummary: {
          totalNetValue: "180.00",
          totalVatAmount: "19.20",
          totalWithheldAmount: "0.00",
          totalGrossValue: "199.20",
        },
      },
    });
    await flag("source_review", rcExpense, rcMatchedDoc, {
      documentAmount: "199.20",
      canonicalAmount: null,
    });
    const classified = (category: string) => [
      { classificationType: "E3_102_001", classificationCategory: category },
    ];
    const summary = (
      net: string,
      vat: string,
      gross: string,
      ded = "0.00",
    ) => ({
      totalNetValue: net,
      totalVatAmount: vat,
      totalWithheldAmount: "0.00",
      totalFeesAmount: "0.00",
      totalStampDutyAmount: "0.00",
      totalOtherTaxesAmount: "0.00",
      totalDeductionsAmount: ded,
      totalGrossValue: gross,
    });
    const header = (type: string) => ({
      series: "",
      aa: "1",
      issueDate: "2031-05-10",
      invoiceType: type,
      currency: "EUR",
    });
    const reconDoc = await source(`${SEEDED.reconciled}-SRC`, {
      amount: "100.00",
      bookedVat: "0.00",
      source: "mydata_transmitted",
      payload: {
        invoiceHeader: header("14.1"),
        issuer: { name: `Supplier ${tag}`, vatNumber: "123456789" },
        invoiceDetails: [
          {
            lineNumber: "1",
            netValue: "100.00",
            vatCategory: "7",
            vatAmount: "0.00",
            incomeClassification: [],
            expensesClassification: classified("category2_1"),
          },
          {
            lineNumber: "2",
            netValue: "100.00",
            vatCategory: "1",
            vatAmount: "24.00",
            incomeClassification: [],
            expensesClassification: classified("category2_95"),
          },
        ],
        invoiceSummary: summary("200.00", "24.00", "224.00"),
      },
    });
    await flag("amount_mismatch", recon, reconDoc, {
      documentAmount: "100.00",
      canonicalAmount: "124.00",
      reason: "values_differ",
    });
    const dedDoc = await source(`${SEEDED.deductions}-SRC`, {
      amount: "119.00",
      payload: {
        invoiceHeader: header("1.1"),
        issuer: { name: `Supplier ${tag}`, vatNumber: "123456789" },
        invoiceDetails: [
          {
            lineNumber: "1",
            netValue: "100.00",
            vatCategory: "1",
            vatAmount: "24.00",
            incomeClassification: [],
            expensesClassification: [],
          },
        ],
        invoiceSummary: summary("100.00", "24.00", "119.00", "5.00"),
      },
    });
    await flag("amount_mismatch", ded, dedDoc, {
      documentAmount: "119.00",
      canonicalAmount: "130.00",
      reason: "values_differ",
    });
    const severalDoc = await source(`${SEEDED.several}-SRC`, {
      amount: "105.00",
    });
    const dateDiff = {
      field: "date",
      ours: "2031-05-10",
      theirs: "2031-05-12",
    };
    await sql`
      INSERT INTO document_flag (org_id, kind, inbox_item_id, detail_json)
      VALUES (${orgId}, 'possible_duplicate', ${severalDoc},
        ${sql.json({
          documentAmount: "105.00",
          canonicalAmount: null,
          reason: "several",
          differences: [],
          candidates: [
            {
              type: "expense",
              id: severalA,
              differences: [
                { field: "amount", ours: "100.00", theirs: "105.00" },
                dateDiff,
              ],
            },
            {
              type: "expense",
              id: severalB,
              differences: [
                { field: "amount", ours: "110.00", theirs: "105.00" },
              ],
            },
          ],
        })})`;
    await source(SEEDED.creditNote, {
      amount: "20.00",
      kind: "supplier_credit",
    });
    await source(SEEDED.issuedRecord, {
      amount: "88.00",
      source: "mydata_transmitted",
      direction: "sale",
    });
    await source(SEEDED.exoticRecord, { amount: "9.00", currency: "XYZ" });
    await source(SEEDED.longRecord, {
      amount: "6.00",
      counterparty: "y".repeat(255),
    });
  } finally {
    await sql.end();
  }
}

/** Day range of the unread mail files: a month no other seeded row uses. */
export const UNREAD_PERIOD = { from: "2031-06-01", to: "2031-06-30" };

/** File names of the seeded mail files nobody has read, unique per run. */
export const UNREAD_FILES = {
  failed: `scan-${tag}-failed.pdf`,
  reading: `scan-${tag}-reading.pdf`,
  waitingAi: `scan-${tag}-ai.pdf`,
};

/**
 * Three stored mail files with no amount: one that could not be read, one
 * still being read and one waiting for AI. They carry no document date, only
 * the mail date, so the page must place them by that day.
 */
export async function seedUnreadMail(email: string): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    const [member] = await sql`
      SELECT m.org_id AS "orgId"
      FROM "user" u JOIN org_membership m ON m.user_id = u.id
      WHERE u.email = ${email}`;
    if (!member) throw new Error("[e2e seed] test user has no organisation");
    const orgId: string = member.orgId;

    await sql`
      DELETE FROM inbox_item WHERE org_id = ${orgId}
        AND external_ref LIKE ${`SEED-MAIL-${tag}-%`}`;
    await deleteBillsBetween(sql, orgId, UNREAD_PERIOD);

    for (const [key, state] of [
      ["failed", "failed"],
      ["reading", "pending"],
      ["waitingAi", "no_ai"],
    ] as const) {
      // The mail's file, stored as a fetch stores it.
      const bytes = Buffer.from(`%PDF-1.4\n% ${orgId} ${key}\n%%EOF\n`);
      const sha = createHash("sha256").update(bytes).digest("hex");
      const storageKey = `${orgId}/sources/${sha}.pdf`;
      const stored = path.join(uploadsDir(), storageKey);
      await mkdir(path.dirname(stored), { recursive: true });
      await writeFile(stored, bytes);
      const fileId = await seedItemFile(sql, {
        orgId,
        name: UNREAD_FILES[key],
        storageKey,
        sha256: sha,
        size: bytes.length,
        stored: true,
      });
      // The one that could not be read gave up its date, but no total.
      const issueDate = state === "failed" ? "2031-06-12" : null;
      await sql`
        INSERT INTO inbox_item (org_id, kind, source,
          direction, external_ref, file_id, issue_date, status, fetched_at,
          raw_payload_json)
        VALUES (${orgId}, 'bill', 'mailbox', 'purchase',
          ${`SEED-MAIL-${tag}-${key}`}, ${fileId}, ${issueDate},
          1, now(), ${sql.json({ read: { state }, mail: { date: "2031-06-12" } })})`;
    }
  } finally {
    await sql.end();
  }
}

/**
 * Changes the role of the e2e user in its organisation, so a spec can see a
 * page as an accountant. Put the role back when the spec is done.
 */
export async function setTestUserRole(
  role: "owner" | "accountant",
  email: string,
): Promise<void> {
  const postgres = loadPostgres();
  const sql = postgres(resolveSeedDatabaseUrl(), {
    max: 1,
    onnotice: () => {},
  });
  try {
    await sql`
      UPDATE org_membership SET role = ${role}
      WHERE user_id = (SELECT id FROM "user" WHERE email = ${email})`;
  } finally {
    await sql.end();
  }
}

// Rows for the accountant package specs (e2e/35-accountant-package.spec.ts).
// Same guard as above, plus: only the database named below.

/** The only database name these helpers will write to. */
const E2E_DATABASE = "opentab_e2e";

type Sql = ReturnType<ReturnType<typeof loadPostgres>>;

let connection: Sql | undefined;

function getSql(): Sql {
  if (connection) return connection;
  const url = resolveSeedDatabaseUrl();
  const name = new URL(url).pathname.slice(1);
  if (name !== E2E_DATABASE) {
    throw new Error(`[e2e seed] refusing to write to database "${name}"`);
  }
  connection = loadPostgres()(url, { max: 1, onnotice: () => {} }) as Sql;
  return connection;
}

/** Closes the connection. Call it in `afterAll`. */
export async function closeSeed(): Promise<void> {
  await connection?.end();
  connection = undefined;
}

const currentPeriod = () => new Date().toISOString().slice(0, 7);

/** The user and organisation behind a registered e2e account. */
export async function getTestOrg(
  email: string,
): Promise<{ userId: string; orgId: string }> {
  const sql = getSql();
  const rows = await sql`
    SELECT u.id AS user_id, m.org_id
    FROM "user" u JOIN org_membership m ON m.user_id = u.id
    WHERE u.email = ${email}`;
  if (rows.length !== 1) throw new Error(`[e2e seed] no org for ${email}`);
  return { userId: rows[0].user_id, orgId: rows[0].org_id };
}

/** Puts the e2e account's organisation in a country, so its provider's integrations show. */
export async function setTestOrgCountry(
  email: string,
  countryCode: string,
): Promise<void> {
  const { orgId } = await getTestOrg(email);
  const sql = getSql();
  await sql`UPDATE organisation SET country_code = ${countryCode} WHERE id = ${orgId}`;
}

/**
 * Where the app under test reads stored files: UPLOADS_DIR, else `uploads`
 * in the web app's working directory (CI and the local Playwright server both
 * start it from `apps/web`).
 */
function uploadsDir(): string {
  return path.resolve(
    process.env.UPLOADS_DIR || path.join(__dirname, "../apps/web/uploads"),
  );
}

// An empty ZIP: the 22-byte end-of-central-directory record.
const EMPTY_ZIP = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.alloc(18),
]);

/**
 * A `ready` package of this month with a real ZIP on disk, so the download
 * route answers 200 until a guard (org, end date) refuses it.
 */
export async function seedPackage(
  orgId: string,
  userId: string,
): Promise<string> {
  const sql = getSql();
  const id = randomUUID();
  const key = `${orgId}/packages/${id}.zip`;
  const file = path.join(uploadsDir(), key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, EMPTY_ZIP);
  await sql`
    INSERT INTO accountant_package
      (id, org_id, period, status, file_path, file_size, entry_count, missing_count, created_by, expires_at)
    VALUES
      (${id}, ${orgId}, ${currentPeriod()}, 'ready', ${key}, ${EMPTY_ZIP.length}, 3, 0, ${userId},
       (now() AT TIME ZONE 'UTC') + interval '10 days')`;
  return id;
}

/** Moves a package to another organisation. Its file stays where it is. */
export async function movePackageToOrg(
  packageId: string,
  orgId: string,
): Promise<void> {
  const sql = getSql();
  await sql`UPDATE accountant_package SET org_id = ${orgId} WHERE id = ${packageId}`;
}

/** Sets a package's end date to two days ago. */
export async function expirePackage(packageId: string): Promise<void> {
  const sql = getSql();
  await sql`
    UPDATE accountant_package
    SET expires_at = (now() AT TIME ZONE 'UTC') - interval '2 days'
    WHERE id = ${packageId}`;
}

/** A new, empty organisation. */
export async function seedOtherOrg(): Promise<string> {
  const sql = getSql();
  const slug = `e2e-other-${randomUUID().slice(0, 8)}`;
  const [org] = await sql`
    INSERT INTO organisation (name, slug, country_code, default_currency)
    VALUES (${slug}, ${slug}, 'GR', 'EUR') RETURNING id`;
  return org.id;
}

/** A myDATA bill of this month with no attachment. Returns its id and supplier name. */
export async function seedMydataExpenseWithoutPdf(
  orgId: string,
): Promise<{ id: string; supplier: string }> {
  const supplier = `E2E Supplier ${randomUUID().slice(0, 8)}`;
  const [id] = seedBills({ orgId }, [
    {
      supplier,
      date: `${currentPeriod()}-01`,
      net: "10.00",
      origin: "integration",
    },
  ]);
  return { id, supplier };
}

/** Removes rows made by the helpers above. Deleting an organisation removes its rows. */
export async function removeSeeded(ids: {
  packages?: string[];
  expenses?: string[];
  orgs?: string[];
}): Promise<void> {
  const sql = getSql();
  for (const id of ids.packages ?? []) {
    const rows = await sql`
      DELETE FROM accountant_package WHERE id = ${id} RETURNING file_path`;
    if (rows[0]?.file_path) {
      await rm(path.join(uploadsDir(), rows[0].file_path), { force: true });
    }
  }
  await deleteBills(sql, ids.expenses ?? []);
  for (const id of ids.orgs ?? []) {
    await sql`DELETE FROM organisation WHERE id = ${id}`;
  }
}
