import { describe, it, expect } from "vitest";
import { saveMailboxSchema } from "@/lib/entities/mailbox";
import {
  limitStructure,
  MAX_STRUCTURE_DEPTH,
  MAX_STRUCTURE_PARTS,
} from "@/lib/mailbox/structure";

const valid = {
  preset: "custom" as const,
  host: "imap.acme-books.test",
  port: 993,
  security: "tls" as const,
  username: "robot@acme-books.test",
  password: "pw",
  folder: "INBOX",
};

describe("mailbox input", () => {
  it("accepts a normal login", () => {
    expect(saveMailboxSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ["username", "robot\r\nA2 DELETE INBOX"],
    ["username", "robot\u0000"],
    ["password", "pw\nA2 LOGOUT"],
    ["folder", "INBOX\r\nA2 LOGOUT"],
  ])("rejects a control character in %s", (field, value) => {
    expect(
      saveMailboxSchema.safeParse({ ...valid, [field]: value }).success,
    ).toBe(false);
  });

  it("still allows quotes, spaces and non-ASCII characters in a password", () => {
    const password = `p"a ss\\wörd 密码`;
    expect(saveMailboxSchema.safeParse({ ...valid, password }).success).toBe(
      true,
    );
  });
});

describe("limitStructure", () => {
  const node = (children: unknown[] = []) =>
    ({
      type: "multipart/mixed",
      childNodes: children,
    }) as never;

  it("keeps a normal structure and drops a missing one", () => {
    const tree = node([node(), node()]);
    expect(limitStructure(tree)).toBe(tree);
    expect(limitStructure(undefined)).toBeNull();
  });

  it("drops a tree with too many parts", () => {
    const wide = node(
      Array.from({ length: MAX_STRUCTURE_PARTS }, () => node()),
    );
    expect(limitStructure(wide)).toBeNull();
  });

  it("drops a tree that is too deep, without overflowing the stack", () => {
    let deep = node();
    for (let i = 0; i < MAX_STRUCTURE_DEPTH + 5; i++) deep = node([deep]);
    expect(limitStructure(deep)).toBeNull();
  });
});
