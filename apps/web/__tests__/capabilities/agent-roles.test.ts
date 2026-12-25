import { describe, expect, it } from "vitest";
import { registry, type Capability } from "@/lib/capabilities";
import { offeredCapabilities } from "@/lib/capabilities/tools/catalogue";
import { offered } from "@/lib/capabilities/tools/offered";
import { agentCtx, toolsFor } from "../helpers/agent-tools";
import { FACTS_LATER } from "../helpers/capability-contract";

describe("agent tools by role (AC-8)", () => {
  const accountant = agentCtx("accountant");

  it("gives an accountant read tools only", () => {
    const caps = offeredCapabilities(accountant);
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((c) => c.effect === "read")).toBe(true);
    expect(Object.keys(toolsFor(accountant)).sort()).toEqual([
      "describe",
      "get",
      "report",
      "search",
    ]);
  });

  it("hides update_user_preferences, which an accountant may call as a user", () => {
    // With a diff it would be offered to an owner; the role alone hides it.
    const cap = {
      ...registry.get("update_user_preferences")!,
      facts: async () => ({}),
    } as Capability;
    expect(cap.permission).toBe("self.manage");
    expect(offered(accountant, cap)).toBe(false);
    expect(offered(agentCtx("owner"), cap)).toBe(true);
  });

  it("offers writes to a member", () => {
    const names = Object.keys(toolsFor(agentCtx("member")));
    expect(names).toEqual(
      expect.arrayContaining(["create", "update", "search", "report"]),
    );
  });

  it("offers nothing that is R3, off the channel or above the role", () => {
    const member = agentCtx("member");
    const cap = (name: string) => registry.get(name)!;
    expect(offered(member, cap("delete_product"))).toBe(false);
    expect(offered(member, cap("update_company_settings"))).toBe(false);
    expect(offered({ ...member, channel: "web" }, cap("search_contacts"))).toBe(
      false,
    );
  });

  it("offers no write that cannot show a diff, to anyone", () => {
    const owner = agentCtx("owner");
    for (const name of FACTS_LATER) {
      expect(offered(owner, registry.get(name)!), name).toBe(false);
    }
    const listed = offeredCapabilities(owner);
    expect(listed.filter((c) => c.effect === "write" && !c.facts)).toEqual([]);
    expect(listed.some((c) => c.effect === "write")).toBe(true);
  });
});
