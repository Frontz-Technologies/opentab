# Assistant evaluation set

Golden numbers for the assistant's tools, on fictional companies and a fixed
clock. `tools.eval.test.ts` runs each tool on a seeded PGlite database and
compares the result with a file in `golden/<fixture>/<tool>.<case>.json`.
Run it alone: `pnpm --filter @opentab/web exec vitest run __tests__/assistant-eval`.

Rules:

- Every golden is worked by hand below. Never paste a tool's output into a
  golden. When a test fails, decide which side is wrong before you edit.
- A golden lists only the numbers worth locking. Objects match partially,
  arrays must have the same length.
- Every golden must carry the headline fields of its tool (see
  `HEADLINE_FIELDS` in the test), and must be named in this file.
- The report-page query (`getRevenue`, `getOutstanding`, `getExpenseTotal`,
  `getMonthChecklist`, `listExceptions`) must give the golden number too.
- Add rows to a new fixture, not to an old one: each fixture feeds many goldens.

## The eight prompts

| #   | Prompt                                                             | Tool                       | Golden                        |
| --- | ------------------------------------------------------------------ | -------------------------- | ----------------------------- |
| 1   | How much did I invoice this year compared with last year?          | `get_revenue_summary`      | this file                     |
| 2   | Who are my biggest clients, and how dependent am I on the top one? | `list_top_clients`         | this file                     |
| 3   | Who owes me money, and what is late?                               | `list_unpaid_invoices`     | this file                     |
| 4   | Πόσα έξοδα είχα ανά κατηγορία, σε σχέση με πέρσι;                  | `get_expense_breakdown`    | this file                     |
| 5   | Which expenses have no receipt, category or VAT?                   | `list_expense_exceptions`  | Accountant books              |
| 6   | How much should I set aside for tax?                               | `get_tax_set_aside`        | Accountant books (unverified) |
| 7   | How much VAT did I owe for the last closed period?                 | `get_vat_position`         | this file                     |
| 8   | What is missing for my accountant this month?                      | `get_accountant_checklist` | Accountant books              |

All eight prompts are covered below. Tax figures will be labelled unverified until the tax rules are
checked with an accountant.

## Greek freelancer (all amounts net of VAT, EUR)

Revenue is the invoice total minus VAT, minus credit notes (net), for invoices
that are sent, paid or published, by issue date. Drafts and
cancelled invoices do not count here (a cancelled invoice credited in full is a
special case this fixture does not cover).

2026 invoices (net): Jan 1000, Feb 500, Mar 2000, Apr 800, May 1500,
Jun 300 and 1200 (30 June), Jul 700 (1 July). Not counted: a draft of 999 and a
cancelled invoice of 888. One credit note on 20 June: 124.00 gross with
24.00 VAT = 100.00 net. 2025 invoices (net): 1000, 1500, 500.

### Prompt 1, this year (15 July 2026)

- `greek-freelancer/get_revenue_summary.this-year.json`
- 2026: 1000 + 500 + 2000 + 800 + 1500 + 300 + 1200 + 700 = 8000; minus
  the credit note 100 = 7900, from 8 invoices.
- 2025: 1000 + 1500 + 500 = 3000, from 3 invoices.
- Change: 7900 - 3000 = 4900; 4900 / 3000 = 1.6333, so 163.3 %.
- Months: Jun = 300 + 1200 - 100 = 1400; the other months are the single
  invoice; Aug to Dec are 0. Check: 1000 + 500 + 2000 + 800 + 1500 + 1400 + 700 = 7900.

### Fixed clock: 30 June 2026, 21:30 UTC, "last month"

Athens is UTC+3 in summer, so the clock reads 1 July 00:30 there.

- `greek-freelancer/get_revenue_summary.last-month-athens-july.json`:
  Athens, so today is 1 July and last month is June (1 to 30 June):
  300 + 1200 - 100 = 1400 from 2 invoices. June 2025 had none, so the change is
  1400 and the percentage is null.
- `greek-freelancer/get_revenue_summary.last-month-utc-june.json`:
  UTC, so today is 30 June and last month is May: one invoice of 1500, the
  cancelled 888 does not count. May 2025 had none.

### Prompt 2, top clients, this year

Per client, net, with the credit note taken off Nea Techni IKE:

| Client         | Invoices            | Arithmetic                     | Total | Share              |
| -------------- | ------------------- | ------------------------------ | ----- | ------------------ |
| Nea Techni IKE | 4 (Jan Mar May Jul) | 1000 + 2000 + 1500 + 700 - 100 | 5100  | 5100 / 7900 = 64.6 |
| Studio Delta   | 2 (Apr, 30 Jun)     | 800 + 1200                     | 2000  | 2000 / 7900 = 25.3 |
| Kafe Anemos    | 2 (Feb, Jun)        | 500 + 300                      | 800   | 800 / 7900 = 10.1  |

- `greek-freelancer/list_top_clients.this-year.json`: 5100 + 2000 + 800 = 7900,
  so nothing is left over (0) and the top three share is 100.
- `greek-freelancer/list_top_clients.limit-2.json`: with a limit of 2, the
  rest is 7900 - (5100 + 2000) = 800 (10.1 %). `top3Share` does not depend on
  the limit: the three clients add up to 7900, so it is 100.

### Prompt 3 on this company: VAT is owed too

- `greek-freelancer/list_unpaid_invoices.gross.json`: five sent invoices are
  open, none has a due date: Mar 2480 + May 1860 + 30 Jun 1488 + 1 Jul 868 +
  Nov 2025 565 = 7261 gross (VAT included). The paid invoices and the draft are
  out by status, although the paid ones still carry a balance. Late: 0.

## Partial payments (no VAT, EUR, all issued 15 January 2026)

Open invoices as (client, total, balance, due date):
Alpha Foods 1000 / 400 / 20 Apr; Alpha Foods 900 / 900 / 1 Mar;
Beta Labs 500 / 500 / 20 Jun; Beta Labs 800 / 300 / 30 May;
Gamma Studio 250 / 250 / 15 Jul; Gamma Studio 600 / 600 / 14 Aug (published);
Delta Oy 120 / 120 / no date. Not open: a paid 700 (balance 0) and a draft of 400.

### Prompt 3, who owes me (15 July 2026, UTC)

- `partial-payments/list_unpaid_invoices.all.json`
- Owed is the balance, not the total: 900 + 400 + 300 + 500 + 250 + 600 + 120 = 3070
  from 7 invoices.
- Days late on 15 July: 1 Mar is 136 (31 + 30 + 31 + 30 + 14); 20 Apr is 86
  (10 + 31 + 30 + 15); 30 May is 46 (31 + 15); 20 Jun is 25 (10 + 15). Due
  today and later, or no date: not late.
- Late: 900 + 400 + 300 + 500 = 2100 from 4 invoices.
- Buckets: not due 250 + 600 = 850 (2); 1 to 30 days 500 (1); 31 to 60 days
  300 (1); 61 to 90 days 400 (1); over 90 days 900 (1); no date 120 (1).
  Check: 850 + 500 + 300 + 400 + 900 + 120 = 3070.
- Oldest due date first: 900, 400, 300, 500, 250, 600, 120 (no date last).
- Partial payment: the 1000 invoice shows 400, not 1000.
- `partial-payments/get_revenue_summary.this-year.json`: revenue counts the
  whole invoice, paid or not: 1000 + 500 + 800 + 250 + 600 + 120 + 900 + 700 = 4870
  from 8 invoices (the draft is out). 2025 had none, so the percentage is null.

### Fixed clock: 15 July 2026, 22:30 UTC, Athens

- `partial-payments/list_unpaid_invoices.athens-next-day.json`: in Athens it is
  16 July, so the invoice due 15 July is 1 day late. Late: 2100 + 250 = 2350
  from 5 invoices. Buckets: not due 600 (1); 1 to 30 days 500 + 250 = 750 (2);
  the rest as before. The total owed stays 3070. The input asks for late
  invoices only: 5 rows, but the totals and buckets still cover all 7.

## Accountant books (EUR, not VAT-registered, today is 14 March 2026 in Athens)

A freelancer with EFKA category 3, not in the first year. No VAT on invoices,
so expenses count at their full amount. Invoices (all sent unless noted):
10 Jan 4500, 5 Feb 2500, 20 Feb 1500 (paid, entered from elsewhere, no file),
10 Mar 2000; a 1000 draft on 12 Feb never counts. One credit note of 500 on
1 Feb. Expenses (receipt and category unless noted): 31 Dec 2025 999,
20 Jan 400, 3 Feb 300 (with an open flag), 10 Feb 200 (no receipt), 14 Feb 100
(0 % VAT, no supplier country, so counted as domestic), 18 Feb 150 (no category), 14 Mar 250, and
15 Mar 999 (no receipt, tomorrow).

### Prompt 8, what is missing for the accountant

- `accountant-books/get_accountant_checklist.default-month-feb.json`: the
  default month is last month, February. Issued: the 2500 and 1500 invoices
  and the credit note = 3 (the draft is left out). Received: 4 expenses.
  Missing: the 200 expense = 1. Unavailable: the external 1500 invoice = 1,
  no action. Problems: no category 1, possibly missing VAT 1, open flag 1 = 3.
- `accountant-books/get_accountant_checklist.open-month-march.json`: March
  has not ended. Issued 1 (the 2000), received 2 (250 and 999), missing 1 (the
  999), no other problems.
- `accountant-books/get_accountant_checklist.empty-month-nov.json`: nothing in
  November, so `noDocuments` is true and `allFilesPresent` is null, not true.

### Prompt 5, expenses without receipt, category or VAT

- `accountant-books/list_expense_exceptions.ytd.json`: 1 January to 14 March
  (the 15 March expense is outside). No receipt: the 200 one = 1. No category:
  the 150 one = 1. VAT: the 100 one = 1. Open flag: the 300 one = 1. Four
  different expenses.

### Prompt 6, tax set-aside (unverified: the rules are not accountant-reviewed)

Revenue to 14 March: 4500 + 2500 + 1500 + 2000 - 500 = 10000. Expenses: 400 +
300 + 200 + 100 + 150 + 250 = 1400. Profit 8600, from 4 invoices (the credit note is not counted) and 6 expenses.

- `accountant-books/get_tax_set_aside.full-estimate.json`, year to date: tax
  8600 x 9 % = 774. EFKA counts the months begun: 14 March is in month 3, so
  370.63 x 3 = 1111.89 (not x 12). Advance 774 x 55 % = 425.70. Set aside
  774 + 425.70 + 1111.89 = 2311.59 (tax + advance + EFKA).
- Full year: 14 March is day 73 of 365, so everything x 5: revenue 50000,
  expenses 7000, profit 43000. Tax 10000 x 9 % + 10000 x 20 % + 10000 x 26 % +
  10000 x 34 % + 3000 x 39 % = 900 + 2000 + 2600 + 3400 + 1170 = 10070.
  Advance 10070 x 55 % = 5538.50. EFKA stays 12 months: 370.63 x 12 = 4447.56.
  Set aside 10070 + 5538.50 + 4447.56 = 20056.06.
- `greek-freelancer/get_tax_set_aside.needs-settings.json`: the Greek
  freelancer has no business type or EFKA category saved, so there is no tax
  amount, only the year to date to 15 July: revenue 7900 (the 8000 of invoices
  less the 100 credit note), no expenses, 8 invoices.

### Search

The expenses are from Papyros Stationery (31 Dec 999, 15 Mar 999), Hellas
Hosting (20 Jan 400, 14 Mar 250), Kafe Anemos (3 Feb 300, 10 Feb 200), Fos
Energy (14 Feb 100) and Taxi Express (18 Feb 150). Invoices are all to Nea
Techni IKE. Search ignores case and lists the newest first.

- `accountant-books/search_documents.supplier-any-case.json`: "ANEMOS" finds
  the two Kafe Anemos expenses, 10 Feb (200.00) before 3 Feb (300.00). No
  invoice matches, and no second page.
- `accountant-books/search_documents.one-day-inclusive.json`: "papyros" from
  15 March to 15 March finds only that day's 999.00. The 31 Dec one is outside,
  and both ends of the range count.
- `accountant-books/search_documents.invoices-first-page.json`: "ne" with only
  invoices, two per page. "ne" also matches the Stationery, Energy and Anemos
  expenses, so the 15 Mar expense would come first without the type filter.
  Newest first: 10 Mar (2000.00), 20 Feb (1500.00). More follow (12 Feb draft,
  5 Feb and 10 Jan), so there is a next page.

## Sync status

A company with myDATA connected and one mailbox (its account exists and its
sync row shows a run that started but never finished).

- `sync-status/get_sync_status.three-states.json`, at 14 March 12:00 UTC: the
  tax-office received connector last ran at 08:30 today, so ok, 3.5 hours ago,
  9 created and 3 linked. The transmitted one last succeeded on 13 March at
  12:00 (24 hours) but its last run failed (stored as `auth:101`), so the state
  is error with the code `auth` only. The mailbox has no run yet: never synced. Three connectors,
  one never synced, one with errors, oldest success 13 March 12:00. Caveats:
  never synced, sync error. Listed by kind: mailbox, mydata_received,
  mydata_transmitted.
- `sync-new-mailbox/get_sync_status.mailbox-never-run.json`: a company whose
  mailbox is connected but has no sync row at all. It is listed once as the
  mailbox, never synced, with no time. One connector, one never synced, none
  with errors, no oldest success. The caveat is never synced, not
  `no_connectors`.
- `greek-freelancer/get_sync_status.nothing-configured.json`: nothing is
  connected, so there are no connectors and the answer carries the
  `no_connectors` caveat. The assistant must say "nothing is connected", not
  "all documents are in".

## Foreign clients (EUR books, no VAT)

Each invoice carries its own rate, EUR per one unit. Amount in EUR = amount x
rate. 2026: Acme 1000 USD x 0.90 = 900, and 500 USD x 0.92 = 460 (paid);
Thames 800 GBP x 1.15 = 920; Rhein 600 EUR. 2025: Thames 400 GBP x 1.20 = 480.

- `foreign-clients/get_revenue_summary.this-year.json`: 900 + 460 + 920 + 600
  = 2880 from 4 invoices. 2025: 480 from 1. Change 2400; 2400 / 480 = 5, so 500 %.
- `foreign-clients/list_top_clients.this-year.json`: Acme 900 + 460 = 1360
  (1360 / 2880 = 47.2 %), Thames 920 (31.9 %), Rhein 600 (20.8 %).
- `foreign-clients/list_unpaid_invoices.all.json`: balance in EUR, with the
  original amount kept. Open on 15 July 2026: Acme 1000 USD = 900, due 1 Jun
  (44 days: 30 + 14); Thames 800 GBP = 920, due 1 Jul (14 days); Rhein 600, due
  15 Aug; Thames 2025 400 GBP x 1.20 = 480, due 1 Mar 2025 (501 days: 365 to
  1 Mar 2026, then 31 + 30 + 31 + 30 + 14 = 136). The paid 500 USD is out.
  Owed 900 + 920 + 600 + 480 = 2900; late 2900 - 600 = 2300 from 3 invoices.
  Buckets: not due 600; 1 to 30 days 920; 31 to 60 days 900; over 90 days 480.

## Reverse charge (VAT-registered, files quarterly, EUR)

Q2 2026 is 1 April to 30 June. On 15 July "previous" is Q2 and it is complete.

Sales: Berlin 2000 at 0 %, Lyon 1500 at 0 % (EU customers), Patra 1000 at 24 %
(VAT 240). Purchases: an EU supplier 400 at 0 %; domestic 200 + 48, 100 + 24 and
50 + 12 at 24 %.

- `reverse-charge/get_vat_position.previous-quarter.json` (prompt 7):
  output 24 %: base 1000, VAT 240; 0 %: base 2000 + 1500 = 3500, VAT 0.
  Output VAT 240. Input 24 %: base 200 + 100 + 50 = 350, VAT 48 + 24 + 12 = 84;
  0 %: base 400, VAT 0. Input VAT 84. To pay: 240 - 84 = 156 (payable). The EU
  supplier has a contact in Ireland, so no expense is missing VAT: the three
  data-gap counts are 0. Self-assessing the VAT on EU purchases is not modelled,
  so the net amount is the same either way.
- `reverse-charge/get_expense_breakdown.last-quarter.json` (prompt 4, the same quarter;
  VAT is reclaimed, so amounts are net): Software 400; Office 200 + 100 = 300;
  no category 50. Total 750 from 4 expenses (53.3 %, 40.0 %, 6.7 % of 750).
  Q2 2025: Software 100 and Office 50, so 150 from 2. Change 600; 600 / 150
  = 400 %. Software 400 - 100 = 300 (300 %); Office 300 - 50 = 250 (500 %);
  no category 50 - 0 = 50, no percentage. Nothing is cut off, so other is 0.

## Ageing edges (15 July 2026, UTC)

Eight open invoices with a balance each, due 0, 1, 30, 31, 60, 61, 90 and 91
days before today: 5, 10, 20, 40, 80, 160, 320, 640.

- `ageing-edges/list_unpaid_invoices.bucket-edges.json`: not due 5 (due today);
  1 to 30 days 10 + 20 = 30; 31 to 60 days 40 + 80 = 120; 61 to 90 days
  160 + 320 = 480; over 90 days 640. Owed 5 + 30 + 120 + 480 + 640 = 1275; late
  1270 from 7 invoices. A bucket edge that moves one day moves a total.

## Conversation set (real model, never in `pnpm test`)

`eval-cases.ts` holds the cases (L, R, T, I, N), `eval-gates.ts` the fact
checks and the gates of a whole run, `eval-guard.ts` the call and spend caps,
`eval-model.ts` the model built by `lib/ai/provider.ts` from `EVAL_BASE_URL`,
`EVAL_MODEL` and `EVAL_API_KEY`. `eval-set.live.ts` runs every case 3 times and
applies the gates; with `AI_MODEL_PRICES` set for the model and
`EVAL_COST_CAP_USD` (default 2, 5 for Sonnet, at most 5, one cap for the whole file). `EVAL_MODE=rerun` is the developer check with five reruns after a miss. The mock-model tests
(`eval-set.test.ts`, `eval-gates.test.ts`, `eval-guard.test.ts`) run in CI.
Figures in R1 to R3 and I1 are the goldens above (`foreign-clients`,
`reverse-charge`). Not covered yet: receipt pictures (V), proposals that change
rows (W), Auto mode (X), booking a receipt and voiding a booked invoice (D).
