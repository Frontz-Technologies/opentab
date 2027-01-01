/** A person's role in an organisation, as the database holds it. */
export type MemberRole = "owner" | "admin" | "member" | "accountant";
/** `system` is a background job: no member can hold it. */
export type Role = MemberRole | "system";

/**
 * The one place that says which role may do what. Every write checks it
 * through `authorize`; screens use `can` to decide what to show.
 */
export const PERMISSIONS = {
  "books.read": ["owner", "admin", "member", "accountant", "system"],
  "books.write": ["owner", "admin", "member", "system"],
  "books.export": ["owner", "admin", "member", "accountant"],
  "settings.manage": ["owner", "admin"],
  "account.manage": ["owner"],
  "self.manage": ["owner", "admin", "member", "accountant"],
  "mcp.use": ["owner", "admin", "accountant"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly string[]).includes(role);
}
