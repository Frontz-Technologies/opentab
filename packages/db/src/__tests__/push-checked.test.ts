import { spawnSync } from "child_process";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

const script = resolve(__dirname, "../../push-checked.sh");

/** Runs push-checked.sh with a fake drizzle command (a shell snippet). */
function run(fake: string, timeout = 600) {
  const started = Date.now();
  const res = spawnSync("sh", [script], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      ...process.env,
      PUSH_CMD: fake,
      PUSH_TIMEOUT: String(timeout),
    },
  });
  return {
    code: res.status,
    out: `${res.stdout}${res.stderr}`,
    seconds: (Date.now() - started) / 1000,
  };
}

describe("push-checked.sh", () => {
  it("passes when drizzle applies the changes", () => {
    const r = run("echo '[✓] Changes applied'");
    expect(r.code).toBe(0);
  });

  it("passes when there is nothing to change", () => {
    expect(run("echo '[i] No changes detected'").code).toBe(0);
  });

  it("fails when drizzle fails", () => {
    const r = run("echo boom; exit 3");
    expect(r.code).toBe(1);
    expect(r.out).toContain("exited with code 3");
  });

  it("fails when drizzle exits 0 without the success message", () => {
    const r = run("echo 'error: relation exists'");
    expect(r.code).toBe(1);
    expect(r.out).toContain("without confirming");
  });

  it("stops within seconds at the data-loss prompt and never says yes", () => {
    const fake =
      'echo "· You\'re about to delete users table with 4 items"; ' +
      "echo 'THIS ACTION WILL CAUSE DATA LOSS AND CANNOT BE REVERSED'; " +
      "echo 'Do you still want to push changes?'; " +
      'read answer; echo "[✓] Changes applied"; sleep 60';
    const r = run(fake);
    expect(r.code).toBe(1);
    expect(r.seconds).toBeLessThan(10);
    expect(r.out).toContain("SCHEMA SYNC STOPPED");
    expect(r.out).toContain("about to delete users table");
    expect(r.out).toContain("Back up the database");
    expect(r.out).not.toContain("Changes applied");
  });

  it("stops at a rename question too", () => {
    const r = run(
      "echo 'Is name column in users table created or renamed from another column?'; sleep 60",
    );
    expect(r.code).toBe(1);
    expect(r.seconds).toBeLessThan(10);
  });

  it("gives up after the time limit when drizzle hangs silently", () => {
    const r = run("sleep 60", 2);
    expect(r.code).toBe(1);
    expect(r.seconds).toBeLessThan(10);
    expect(r.out).toContain("no result after 2 seconds");
  });
});
