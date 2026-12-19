import { describe, it, expect } from "vitest";
import {
  can,
  PERMISSIONS,
  type Role,
  type Permission,
} from "@/lib/permissions/permissions";

const table: Array<[Role, Permission, boolean]> = [
  ["owner", "books.read", true],
  ["owner", "books.write", true],
  ["owner", "books.export", true],
  ["owner", "settings.manage", true],
  ["owner", "account.manage", true],
  ["owner", "self.manage", true],
  ["owner", "mcp.use", true],

  ["admin", "books.read", true],
  ["admin", "books.write", true],
  ["admin", "books.export", true],
  ["admin", "settings.manage", true],
  ["admin", "account.manage", false],
  ["admin", "self.manage", true],
  ["admin", "mcp.use", true],

  ["member", "books.read", true],
  ["member", "books.write", true],
  ["member", "books.export", true],
  ["member", "settings.manage", false],
  ["member", "account.manage", false],
  ["member", "self.manage", true],
  ["member", "mcp.use", false],

  ["accountant", "books.read", true],
  ["accountant", "books.write", false],
  ["accountant", "books.export", true],
  ["accountant", "settings.manage", false],
  ["accountant", "account.manage", false],
  ["accountant", "self.manage", true],
  ["accountant", "mcp.use", true],
];

describe("can", () => {
  it.each(table)("%s %s -> %s", (role, permission, expected) => {
    expect(can(role, permission)).toBe(expected);
  });

  it("denies an unknown role", () => {
    expect(can("guest" as Role, "books.read")).toBe(false);
  });

  it("holds exactly the seven permissions", () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual([
      "account.manage",
      "books.export",
      "books.read",
      "books.write",
      "mcp.use",
      "self.manage",
      "settings.manage",
    ]);
  });
});
