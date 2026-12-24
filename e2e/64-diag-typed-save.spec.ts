import { expect, test } from "./fixtures";
import {
  TYPED,
  seedUnnumberedExpense,
  typeExpense,
} from "./typed-expense-rows";

// Throwaway diagnosis: Save right after typing while the tax ID check answer is late.
for (const cpu of [1, 4]) {
  for (const delay of [0, 400, 1000]) {
    for (let n = 0; n < 4; n++) {
      test(`diag cpu ${cpu} delay ${delay} #${n}`, async ({
        page,
        account,
        gotoReady,
      }) => {
        test.setTimeout(30_000);
        await seedUnnumberedExpense(account.email);
        await gotoReady("/expenses/new");
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
        const t0 = Date.now();
        const log: string[] = [];
        const isSave = (d: string | null | undefined) =>
          !!d && d.includes("attemptId");
        page.on("request", (r) => {
          if (r.method() === "POST" && r.headers()["next-action"])
            log.push(
              `${Date.now() - t0} req ${isSave(r.postData()) ? "save" : "other"}`,
            );
        });
        page.on("response", (r) => {
          const q = r.request();
          if (q.method() === "POST" && q.headers()["next-action"])
            log.push(
              `${Date.now() - t0} res ${isSave(q.postData()) ? "save" : "other"}`,
            );
        });
        await page.route("**/expenses/new", async (route) => {
          const req = route.request();
          const lookup =
            req.method() === "POST" &&
            !!req.headers()["next-action"] &&
            !isSave(req.postData()) &&
            !!req.postData()?.includes(TYPED.taxId);
          if (!lookup || delay === 0) return route.continue();
          const res = await route.fetch();
          await new Promise((r) => setTimeout(r, delay));
          return route.fulfill({ response: res });
        });
        await typeExpense(page, TYPED.number);
        const save = page.getByTestId("expense-save");
        const box0 = await save.boundingBox();
        log.push(`${Date.now() - t0} click save y=${box0?.y}`);
        await save.click();
        try {
          await page.waitForURL("**/expenses", { timeout: 8000 });
        } catch {
          const box1 = await save.boundingBox().catch(() => null);
          const alerts = await page
            .getByRole("alert")
            .allTextContents()
            .catch(() => []);
          throw new Error(
            `NO NAV cpu=${cpu} delay=${delay} url=${page.url()} saveLabel=${await save.textContent()} disabled=${await save.isDisabled()} y0=${box0?.y} y1=${box1?.y} alerts=${JSON.stringify(alerts)} panel=${await page.getByTestId("expense-match-panel").count()} log=${log.join(" | ")}`,
          );
        }
        await expect(page.getByTestId("expense-match-panel")).toHaveCount(0);
        await page.unrouteAll({ behavior: "wait" });
      });
    }
  }
}
