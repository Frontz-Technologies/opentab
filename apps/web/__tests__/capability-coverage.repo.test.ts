import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { QUEUE } from "@/lib/jobs/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registry } from "@/lib/capabilities";
import { ACTIONS, resolveEntry } from "./helpers/action-permissions";
import { actionFiles } from "./helpers/server-actions";
import {
  bookingProblems,
  coverageProblems,
  factsOf,
  jobContextProblems,
  queueProblems,
  readTree,
  writeMethodsOf,
  type CoverageLists,
  type Exemption,
  type QueueUse,
} from "./helpers/capability-scan";

const state = vi.hoisted(() => ({
  touched: [] as string[],
  runAction: vi.fn(),
}));

vi.mock("@/lib/web-context", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runAction: state.runAction,
}));

vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        state.touched.push(String(prop));
        throw new Error(`db touched: ${String(prop)}`);
      },
    },
  ),
}));

/**
 * Never capabilities, with the reason and all each may export: a route's write
 * methods, or every value of an action file. A GET route and a page are not
 * checked here, though nothing stops one from writing.
 */
const EXEMPT: Record<string, Exemption> = {
  "app/(app)/import/[entity]/temp-file-actions.ts": {
    reason:
      "temporary upload of the import wizard and the AI column match, no record is written",
    exports: ["uploadImportCsv", "cleanupImport", "getAiSuggestions"],
  },
  "app/api/import/cleanup/route.ts": {
    reason:
      "temporary upload of the import wizard, no record is written; a beacon cannot call an action",
    exports: ["POST"],
  },
  "app/(auth)/login/actions.ts": {
    reason: "public demo login, no principal",
    exports: ["getDemoCredentialsAction"],
  },
  "app/(app)/expenses/upload-actions.ts": {
    reason:
      "takes a file's bytes, which no capability input holds; its writes are claim_file and confirm_file",
    exports: ["uploadFile", "uploadReceipt"],
  },
  "app/(app)/proposals/actions.ts": {
    reason:
      "approving runs the proposals service: a command cannot run inside a command",
    exports: [
      "getProposalCard",
      "approveProposal",
      "editProposalFields",
      "rejectProposalCard",
    ],
  },
  "app/api/ai/chat/route.ts": {
    reason: "streams the assistant; its tool calls run capabilities",
    exports: ["POST"],
  },
  "app/api/mcp/route.ts": {
    reason: "the MCP transport; its tools run capabilities",
    exports: ["POST", "PUT", "PATCH", "DELETE"],
  },
  "app/api/auth/[...all]/route.ts": {
    reason: "Better Auth, before any principal exists",
    exports: ["POST"],
  },
  "app/share/package/[token]/unlock/route.ts": {
    reason: "the accountant's link and password, no principal",
    exports: ["POST"],
  },
  "app/.well-known/oauth-authorization-server/api/auth/route.ts": {
    reason: "OAuth discovery, answers the same on every method",
    exports: ["POST", "PUT", "PATCH", "DELETE"],
  },
  "app/.well-known/oauth-protected-resource/[[...path]]/route.ts": {
    reason: "OAuth discovery, answers the same on every method",
    exports: ["POST", "PUT", "PATCH", "DELETE"],
  },
};

const entriesOf = (file: string) =>
  Object.entries(ACTIONS).filter(([k]) => k.startsWith(`${file}#`));

const ALLOWED_IMPORTS = [
  "@/lib/capabilities",
  "@/lib/web-context",
  "next/navigation",
];

const tree = readTree();
const writeRoutes = Object.entries(tree)
  .filter(([f]) => /(^|\/)route\.tsx?$/.test(f))
  .filter(([f, src]) => writeMethodsOf(factsOf(f, src)).length > 0)
  .map(([f]) => f);
const files = [...new Set([...actionFiles(), ...writeRoutes])].sort();
const moved = files.filter((f) => !(f in EXEMPT));

const LISTS: CoverageLists = {
  exempt: EXEMPT,
  allowedImports: ALLOWED_IMPORTS,
  noSharedDb: ["app/(app)/expenses/upload-actions.ts"],
};

/**
 * The one write that pages run while they render, outside any capability: it
 * adds the fixed system categories of a country, so it is safe to repeat.
 */
const CATEGORY_SEED = "ensureCategoriesSeeded";
const CATEGORY_SEED_CALLERS = [
  "app/(app)/expenses/[id]/page.tsx",
  "app/(app)/expenses/categories/page.tsx",
  "app/(app)/expenses/new/load-form.ts",
  "app/(app)/expenses/page.tsx",
  "lib/demo/populate.ts",
  "lib/expenses/category-seed.ts",
  "lib/import/resolve-expense-rows.ts",
];

/** Every queue of the worker. A new one is listed here with what it writes. */
const QUEUES: Record<string, QueueUse> = {
  DOCUMENT_FETCH: { command: "lib/worker/document-fetch.ts" },
  INTEGRATION_SYNC: {
    pending: "cancellations have no command",
  },
  PROCESS_SOURCE_RECORD: { command: "lib/worker/source-records.ts" },
  CLEANUP_TEMP_FILES: { technical: "temporary files, expiry and purges" },
  DELETE_STORED_FILES: { technical: "storage objects of removed files" },
  SWEEP_FILES: { technical: "files nothing refers to" },
  FX_PREWARM_RATES: { technical: "the exchange rate cache" },
  FX_PRUNE_CACHE: { technical: "the exchange rate cache" },
  INTEGRATION_RECONCILE: { technical: "the sync schedulers" },
  SEND_DOCUMENT: {
    technical:
      "a person's send or cancel is the audited command; the job records the attempt",
  },
  OUTBOX_DRAIN: { technical: "the job outbox" },
  MAILBOX_POLL_TICK: { technical: "schedules the polls" },
  MAILBOX_POLL: { technical: "stores received mail and the read cursor" },
  BUILD_ACCOUNTANT_PACKAGE: { technical: "the package file and its state" },
  BACKUP: { technical: "the database backup" },
};

const MYDATA = "lib/country/providers/gr/integrations/mydata/inbound";

/** Writes to the books that no job decides on. They stay. */
const KEPT: Record<string, string[]> = {
  // A person's "mark all as paid", run by a command.
  [`${MYDATA}/mark-paid.ts`]: ["recordPayment"],
  // Saves a contact inside the command that asked for it.
  "lib/contacts/save.ts": [
    "insert contactIdentifiers",
    "delete contactIdentifiers",
  ],
  // The messages of one locale.
  "lib/accountant-package/share-i18n.ts": ["computed import()"],
  // The fixed categories of a country, safe to repeat.
  "lib/expenses/category-seed.ts": ["insert expenseCategories"],
  // The record of a send attempt; the person's send is the audited command.
  "lib/country/preflight-failure.ts": ["insert countryIntegrationSubmissions"],
  "lib/country/retry-check.ts": [
    "update countryIntegrationSubmissions",
    "insert countryIntegrationSubmissions",
  ],
  "lib/country/submit-outcome.ts": ["update countryIntegrationSubmissions"],
  // A person's cancel of a sent document, run by its send job.
  "lib/country/cancel-document.ts": ["update countryIntegrationSubmissions"],
  // A person's answer to an unclear send, run by a command.
  "lib/country/resolve-submission.ts": ["update countryIntegrationSubmissions"],
  // Our own sent copy read back, run by confirm_sent_document and book_source_record.
  [`${MYDATA}/confirm-sent-copy.ts`]: ["update countryIntegrationSubmissions"],
};

/** Writes to the books without a job command of their own. Only shrinks. */
const BOOKING: Record<string, string[]> = {
  // Sync booking.
  [`${MYDATA}/cancel-sale-document.ts`]: [
    "applyTransition",
    "voidPayment",
    "update inboxItems",
    "insert documentFlags",
    "update documentFlags",
  ],
  [`${MYDATA}/page-processor.ts`]: ["storeDamagedRecord"],
  [`${MYDATA}/record-dispatch.ts`]: [
    "ingestSourceRecord",
    "noteBuildFailure",
    "refreshStoredRow",
    "insert documentFlags",
    "update documentFlags",
  ],
  // A supplier of a synced record.
  "lib/contacts/source-contact.ts": ["insert contacts"],
  // The PDF fetch's own state on the record.
  "lib/document-fetch/fetch-document.ts": ["update inboxItems"],
  "lib/document-fetch/states.ts": ["update inboxItems"],
  "lib/document-fetch/sweep.ts": ["update inboxItems"],
  // Mail booking.
  "lib/mailbox/handle-message.ts": ["stageSourceFile"],
  "lib/mailbox/run.ts": ["claimUnsettledSources", "releaseUnsettledTries"],
  "lib/worker/process-source-record.ts": [
    "completeSourceRecord",
    // Sets aside a mailed file that is no invoice; nothing is booked.
    "ignoreStagedSource",
    "releaseUnsettledTries",
    "saveIncompleteReading",
    "setReadState",
  ],
};

beforeEach(() => {
  state.touched.length = 0;
  state.runAction.mockReset();
  state.runAction.mockResolvedValue({ ok: true, data: {} });
});

describe("capability coverage", () => {
  it("moved at least the contact and product files", () => {
    expect(moved).toEqual(
      expect.arrayContaining([
        "app/(app)/contacts/actions.ts",
        "app/(app)/products/actions.ts",
      ]),
    );
  });

  it("exempts only files that exist and are not thin", () => {
    const stale = Object.keys(EXEMPT).filter(
      (f) =>
        !files.includes(f) ||
        (entriesOf(f).length > 0 &&
          entriesOf(f).every(([, e]) => "capability" in e)),
    );
    expect(stale).toEqual([]);
  });

  it("seeds categories only from the places named here", () => {
    const callers = Object.keys(tree)
      .filter((f) => tree[f].includes(`${CATEGORY_SEED}(`))
      .sort();
    expect(callers).toEqual(CATEGORY_SEED_CALLERS);
  });

  it.each(moved)(
    "%s: every export runs a registered capability",
    async (file) => {
      const mod = (await import(/* @vite-ignore */ `@/${file}`)) as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const listed = entriesOf(file);
      expect(Object.keys(mod).sort()).toEqual(
        listed.map(([k]) => k.slice(file.length + 1)).sort(),
      );
      for (const [key, entry] of listed) {
        state.runAction.mockClear();
        await mod[key.slice(file.length + 1)](new FormData(), new FormData());
        const [name] = state.runAction.mock.calls[0] ?? [];
        expect("capability" in entry, key).toBe(true);
        expect(name, key).toBe((entry as { capability: string }).capability);
        expect(registry.get(name)?.effect, key).toBe(resolveEntry(entry).kind);
      }
      expect(state.touched).toEqual([]);
    },
  );

  it("knows what every queue of the worker writes", () => {
    expect(queueProblems(tree, QUEUES, Object.keys(QUEUE))).toEqual([]);
  });

  it("books outside a command only where listed", () => {
    expect(bookingProblems(tree, { ...BOOKING, ...KEPT })).toEqual([]);
  }, 30_000);

  it("lets only the jobs build a job context", () => {
    expect(jobContextProblems(tree)).toEqual([]);
  }, 30_000);

  // Scans the whole source tree; on a busy CI machine it can exceed the default 5 s.
  it("finds nothing wrong in the tree", () => {
    expect(coverageProblems(tree, LISTS)).toEqual([]);
  }, 30_000);
});

/**
 * The check itself: each way past it, tried on a small tree, turns it red.
 */
describe("the coverage check turns red for", () => {
  const THIN = `"use server";
import { runAction } from "@/lib/web-context";
export async function a() { return runAction("x", {}); }
`;
  const lists: CoverageLists = {
    exempt: {
      "app/(app)/upload/actions.ts": {
        reason: "takes bytes",
        exports: ["upload"],
      },
    },
    allowedImports: ALLOWED_IMPORTS,
    noSharedDb: ["app/(app)/upload/actions.ts"],
  };
  const base = {
    "app/(app)/new/actions.ts": THIN,
    "app/(app)/upload/actions.ts": `"use server";\nimport { putFile } from "@/lib/files";\nexport async function upload() { return putFile; }\n`,
    "lib/assistant/tools/add.ts": `import { defaultDueDate } from "@/lib/books";\nimport type { Kind } from "@/lib/books";\n`,
  };
  const problems = (extra: Record<string, string>) =>
    coverageProblems({ ...base, ...extra }, lists);

  it("a clean tree", () => {
    expect(problems({})).toEqual([]);
  });

  it("1. a use-server file outside app and lib", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cov-"));
    try {
      fs.mkdirSync(path.join(dir, "components"));
      const src = `"use server";\nimport { db } from "@/lib/db";\nexport async function z() { return db; }\n`;
      fs.writeFileSync(path.join(dir, "components", "z.ts"), src);
      expect(actionFiles(dir)).toEqual(["components/z.ts"]);
      expect(problems({ "components/z.ts": src })).toEqual([
        "components/z.ts: value import of @/lib/db",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("2. a function with its own use-server directive", () => {
    const src = `export function Form() {\n  async function save() {\n    "use server";\n  }\n  return save;\n}\n`;
    expect(problems({ "components/form.tsx": src })).toEqual([
      'components/form.tsx: inline "use server" (move it into a capability)',
    ]);
  });

  it("3. a dynamic import inside a thin action", () => {
    const src = THIN.replace(
      "return runAction",
      'const { enqueue } = await import("@/lib/jobs");\n  void enqueue;\n  return runAction',
    );
    expect(problems({ "app/(app)/new/actions.ts": src })).toEqual([
      "app/(app)/new/actions.ts: dynamic import of @/lib/jobs",
    ]);
  });

  it("4. a write route nobody listed", () => {
    const src = `import { db } from "@/lib/db";\nexport async function DELETE() { return db; }\n`;
    expect(problems({ "app/api/fresh/route.ts": src })).toEqual([
      "app/api/fresh/route.ts: value import of @/lib/db",
    ]);
  });

  it("5. an exempt writer that takes the shared db", () => {
    const src = `"use server";\nimport { db } from "@/lib/db";\nexport async function upload() { return db; }\n`;
    expect(problems({ "app/(app)/upload/actions.ts": src })).toEqual([
      "app/(app)/upload/actions.ts: imports the shared db",
    ]);
  });

  it("6. an assistant tool that reaches the database or writes the books", () => {
    expect(
      problems({
        "lib/assistant/tools/add.ts": `import { db } from "@/lib/db";\nimport { createSale, defaultDueDate } from "@/lib/books";\n`,
        "lib/assistant/tools/all.ts": `import * as books from "@/lib/books";\n`,
      }),
    ).toEqual([
      "lib/assistant/tools/add.ts: imports the shared db",
      "lib/assistant/tools/add.ts: imports createSale of @/lib/books",
      "lib/assistant/tools/all.ts: imports * of @/lib/books",
    ]);
  });

  it("7. a new action in an exempt file", () => {
    const src = `"use server";
import { inOrg } from "@/lib/tenancy";
export async function upload() { return inOrg; }
export async function book() { return inOrg; }
`;
    expect(problems({ "app/(app)/upload/actions.ts": src })).toEqual([
      "app/(app)/upload/actions.ts#book: not among its exempt exports",
    ]);
  });

  it("8. an assistant tool that re-exports, loads or deep-imports the books", () => {
    expect(
      problems({
        "lib/assistant/tools/again.ts": `export { createSale } from "@/lib/books";\n`,
        "lib/assistant/tools/late.ts": `export const f = () => import("@/lib/books");\n`,
        "lib/assistant/tools/deep.ts": `import { createSale } from "@/lib/books/create-sale";\n`,
      }),
    ).toEqual([
      "lib/assistant/tools/again.ts: re-exports @/lib/books",
      "lib/assistant/tools/late.ts: dynamic import of @/lib/books",
      "lib/assistant/tools/deep.ts: imports inside @/lib/books/create-sale",
    ]);
  });

  it("9. a route that exports everything of another module", () => {
    const src = `export * from "@/lib/books";\n`;
    expect(problems({ "app/api/all/route.ts": src })).toEqual([
      "app/api/all/route.ts: export * (name what it exports)",
    ]);
  });

  it("a queue nobody listed, a listed one that is gone or runs no command", () => {
    const worker = {
      "worker.ts": `import { Worker } from "bullmq";
        new Worker(QUEUE.A, a); new Worker<Data>(name, b);`,
      "lib/x/side.ts": `import { Worker as W } from "bullmq";
        new W<Data>(QUEUE.D, d);`,
    };
    expect(
      queueProblems(
        worker,
        {
          A: { command: "lib/worker/a.ts" },
          B: { technical: "t" },
          C: { technical: "t" },
        },
        ["A", "C", "E"],
      ),
    ).toEqual([
      "?: a worker nobody listed",
      "D: a worker nobody listed",
      "E: not listed",
      "A: lib/worker/a.ts runs no command",
      "B: listed but there is no such queue",
      "C: listed but no worker takes it",
    ]);
  });

  it("a new booking path and an entry no longer needed", () => {
    const job = {
      "lib/worker/a.ts": `import { createBill, Money } from "@/lib/books";
        import { someNewWriter } from "../inbox/new";`,
    };
    expect(
      bookingProblems(job, { "lib/worker/b.ts": ["voidPayment"] }),
    ).toEqual([
      "lib/worker/a.ts#createBill: books outside a command",
      "lib/worker/a.ts#someNewWriter: books outside a command",
      "lib/worker/b.ts#voidPayment: listed but no longer written",
    ]);
  });

  it("a row written past the books, whatever the table is called", () => {
    const job = {
      "lib/worker/a.ts": `import { documents as d, fxRateCache } from "@opentab/db/schema";
        import * as schema from "@opentab/db/schema";
        db.insert(d); db.update(schema.payments); db.delete(inboxItems);
        db.insert(fxRateCache); seen.delete(key);`,
    };
    expect(bookingProblems(job, {})).toEqual([
      "lib/worker/a.ts#insert documents: books outside a command",
      "lib/worker/a.ts#update payments: books outside a command",
    ]);
  });

  it("a writer of the files, the import or the demo, or a computed import", () => {
    const job = {
      "lib/worker/a.ts": `import { attachReceiptFile } from "@/lib/document-files";
        import { isDemoOrgClosed } from "@/lib/demo";
        export const f = (m: string) => import(m);`,
    };
    expect(bookingProblems(job, {})).toEqual([
      "lib/worker/a.ts#computed import(): books outside a command",
      "lib/worker/a.ts#attachReceiptFile: books outside a command",
    ]);
  });

  it("the pure parts of the books and the inbox are free, their neighbours are not", () => {
    const job = {
      "lib/worker/a.ts": `import { anyRule } from "@/lib/books/client";`,
      "lib/worker/b.ts": `import { anyRule } from "@/lib/books/client-writes";`,
      "lib/worker/c.ts": `import { anyRule } from "@/lib/inbox/client";`,
    };
    expect(bookingProblems(job, {})).toEqual([
      "lib/worker/b.ts#anyRule: books outside a command",
    ]);
  });

  it("the books or the inbox taken whole, late or passed on", () => {
    const job = {
      "lib/worker/a.ts": `import * as books from "@/lib/books";
        export { Money } from "@/lib/inbox";
        export const f = () => import("@/lib/inbox");`,
    };
    expect(bookingProblems(job, {})).toEqual([
      "lib/worker/a.ts: re-exports @/lib/inbox",
      "lib/worker/a.ts: dynamic import of @/lib/inbox",
      "lib/worker/a.ts: imports * of @/lib/books",
    ]);
  });

  it("a job context taken outside the jobs, however it is reached", () => {
    const files = {
      "app/(app)/x/actions.ts": `import { contextForJob as own } from "@/lib/capabilities";`,
      "lib/x/a.ts": `import * as caps from "../capabilities/core/context";`,
      "lib/x/b.ts": `export { execute } from "@/lib/capabilities";`,
      "lib/x/c.ts": `export const f = () => import("@/lib/capabilities/index");`,
      "lib/worker/ok.ts": `import { contextForJob } from "@/lib/capabilities";`,
      "lib/x/ok.ts": `import { execute } from "@/lib/capabilities";`,
    };
    expect(jobContextProblems(files)).toEqual([
      "app/(app)/x/actions.ts: imports contextForJob of @/lib/capabilities",
      "lib/x/a.ts: imports * of ../capabilities/core/context",
      "lib/x/b.ts: re-exports @/lib/capabilities",
      "lib/x/c.ts: dynamic import of @/lib/capabilities/index",
    ]);
  });

  it("an exempt file that is gone", () => {
    const { "app/(app)/upload/actions.ts": _gone, ...rest } = base;
    expect(coverageProblems(rest, lists)).toEqual([
      "app/(app)/upload/actions.ts: listed but missing",
    ]);
  });
});
