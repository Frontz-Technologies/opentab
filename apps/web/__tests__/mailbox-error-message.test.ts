import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isMicrosoftHost,
  MAILBOX_ERROR_CODES,
  mailboxErrorKey,
} from "@/app/(app)/settings/integrations/mailbox/error-message";

type Tree = { settings: { mailbox: { errors: Record<string, string> } } };

describe("mailbox error words", () => {
  it("has a text in every language for every code", () => {
    for (const locale of ["en", "el", "es"]) {
      const tree = JSON.parse(
        fs.readFileSync(
          path.resolve(__dirname, `../messages/${locale}.json`),
          "utf8",
        ),
      ) as Tree;
      const errors = tree.settings.mailbox.errors;
      for (const code of MAILBOX_ERROR_CODES) {
        expect(errors[code], `${locale} ${code}`).toBeTruthy();
      }
    }
  });

  it("maps a code and falls back to unknown for anything else", () => {
    expect(mailboxErrorKey("auth_failed")).toBe("errors.auth_failed");
    expect(mailboxErrorKey("<script>")).toBe("errors.unknown");
    expect(mailboxErrorKey(null)).toBe("errors.unknown");
  });

  it("recognises Microsoft hosts and not look-alikes", () => {
    expect(isMicrosoftHost("outlook.office365.com")).toBe(true);
    expect(isMicrosoftHost("imap-mail.outlook.com")).toBe(true);
    expect(isMicrosoftHost("OUTLOOK.com")).toBe(true);
    expect(isMicrosoftHost("notoutlook.com")).toBe(false);
    expect(isMicrosoftHost("imap.gmail.com")).toBe(false);
  });
});
