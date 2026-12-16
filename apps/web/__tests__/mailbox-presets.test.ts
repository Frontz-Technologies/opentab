import { describe, it, expect } from "vitest";
import { MAILBOX_PRESETS } from "@/lib/mailbox/presets";
import en from "@/messages/en.json";
import el from "@/messages/el.json";
import es from "@/messages/es.json";

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

function lookup(messages: unknown, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      messages,
    );
}

describe("MAILBOX_PRESETS", () => {
  it("has unique ids and always includes custom", () => {
    const ids = MAILBOX_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("custom");
    expect(ids).toEqual([
      "gmail",
      "fastmail",
      "icloud",
      "yahoo",
      "proton-bridge",
      "self-hosted",
      "custom",
    ]);
  });

  it.each(MAILBOX_PRESETS.map((p) => [p.id, p] as const))(
    "%s has a valid host or null, a standard port and TLS",
    (_id, preset) => {
      if (preset.host !== null) expect(preset.host).toMatch(HOST);
      expect([993, 143, 1143]).toContain(preset.port);
      expect(["tls", "starttls"]).toContain(preset.security);
    },
  );

  it("marks only private-network presets as needing the opt-in", () => {
    const needing = MAILBOX_PRESETS.filter((p) => p.needsPrivateHosts).map(
      (p) => p.id,
    );
    expect(needing).toEqual(["proton-bridge", "self-hosted"]);
  });

  it("keeps the public providers on implicit TLS 993", () => {
    for (const id of ["gmail", "fastmail", "icloud", "yahoo"]) {
      const p = MAILBOX_PRESETS.find((x) => x.id === id);
      expect(p).toMatchObject({ port: 993, security: "tls" });
    }
  });

  it.each([
    ["en", en],
    ["el", el],
    ["es", es],
  ])("every help key exists in %s", (_locale, messages) => {
    for (const p of MAILBOX_PRESETS) {
      expect(typeof lookup(messages, p.helpKey)).toBe("string");
    }
    expect(
      typeof lookup(messages, "settings.mailbox.presets.passwordNotAccepted"),
    ).toBe("string");
    expect(
      typeof lookup(messages, "settings.mailbox.presets.useForwardingOrUpload"),
    ).toBe("string");
  });
});
