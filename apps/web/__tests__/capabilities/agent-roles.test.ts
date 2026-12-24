import { describe, expect, it } from "vitest";
import { registry } from "@/lib/capabilities";
import { offeredCapabilities } from "@/lib/capabilities/tools/catalogue";
import { offered } from "@/lib/capabilities/tools/offered";
import { agentCtx, toolsFor } from "../helpers/agent-tools";

describe("agent tools by role (AC-8)", () => {
  const accountant = agentCtx("accountant");

  it("gives an accountant read tools only", () => {
    const caps = offeredCapabilities(accountant);
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((c) => c.effect === "read")).toBe(true);
    expect(Object.keys(toolsFor(accountant)).sort()).toEqual([
      "describe",
      "report",
      "search",
    ]);
  });

  it("hides update_user_preferences, which an accountant may call as a user", () => {
    const cap = registry.get("update_user_preferences")!;
    expect(cap.permission).toBe("self.manage");
    expect(offered(accountant, cap)).toBe(false);
    expect(offered(agentCtx("owner"), cap)).toBe(true);
  });

  it("offers writes to a member", () => {
    const names = Object.keys(toolsFor(agentCtx("member")));
    expect(names).toEqual(
      expect.arrayContaining(["create", "update", "search", "act"]),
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
});
