import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs entry point without types
import { backupLogin } from "../../scripts/migrate.mjs";

describe("the login that db-sync judges for backups", () => {
  it("is none when BACKUP_DATABASE_URL is set", () => {
    expect(
      backupLogin({
        BACKUP_DATABASE_URL: "postgres://b:p@h/d",
        SYSTEM_DATABASE_URL: "postgres://w:p@h/d",
      }),
    ).toBeNull();
  });

  it("is the user of SYSTEM_DATABASE_URL, by name only", () => {
    expect(
      backupLogin({ SYSTEM_DATABASE_URL: "postgres://op%20w:secret@h/d" }),
    ).toBe("op w");
  });

  it("is this user (undefined) when neither is set or the URL is unreadable", () => {
    expect(backupLogin({})).toBeUndefined();
    expect(
      backupLogin({ BACKUP_DATABASE_URL: "", SYSTEM_DATABASE_URL: "" }),
    ).toBeUndefined();
    expect(backupLogin({ SYSTEM_DATABASE_URL: "not a url" })).toBeUndefined();
  });
});
