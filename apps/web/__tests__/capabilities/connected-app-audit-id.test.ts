import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);

import { registry } from "@/lib/capabilities";

const audit = registry.get("disconnect_connected_app")!.audit!;
const named = (id: string, found = true) =>
  audit({ id }, { id, found })!.entityId;

describe("the audit id of disconnect_connected_app", () => {
  it.each([
    ["https://client.example.com/client.json", true],
    ["https://client.example.com/", true],
    ["aB3dE6gH9jK2mN5pQ8sT1vW4yZ7", true],
    ["https://user:pw@client.example.com/c", false],
    ["https://user@client.example.com/c", false],
    ["https://client.example.com/c?x=1", false],
    ["https://client.example.com/c#frag", false],
    ["https://client.example.com/c?", false],
    [`https://client.example.com/${"a".repeat(240)}`, false],
    ["http://client.example.com/c", false],
    ["free typed text", false],
    ["a\u0000b", false],
    ["short", false],
  ])("%j is named: %s", (id, named_) => {
    expect(named(id)).toBe(named_ ? id : null);
  });

  it("names nothing when no connection was found", () => {
    expect(named("https://client.example.com/client.json", false)).toBeNull();
  });
});
