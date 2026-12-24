import { z } from "zod";
import type { Registry } from "@/lib/capabilities/core/registry";
import { findKeys } from "./json-schema-keys";

const NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;
const SECRET_KEY_PATTERN =
  /(password|passphrase|secret|api_?key|token|subscription_?key)/i;
const ORG_KEY_PATTERN = /^(org|organi[sz]ation)(_?id)?$/i;
const READ_OPERATIONS = new Set(["search", "get"]);
const ID_REQUIRED_OPERATIONS = new Set(["get", "update", "delete"]);
const CORE_OPERATIONS = new Set([
  "search",
  "get",
  "create",
  "update",
  "delete",
]);

function idIsNotUuid(schema: unknown): boolean {
  const id = (schema as { properties?: { id?: { format?: string } } } | null)
    ?.properties?.id;
  return !!id && id.format !== "uuid";
}

function hasKey(schema: unknown, key: string): boolean {
  const properties = (schema as { properties?: object } | null)?.properties;
  return !!properties && Object.hasOwn(properties, key);
}

/**
 * Writes on agent or MCP that cannot show a diff yet, so no proposal can run
 * them. The list only shrinks: add `facts` to a capability and remove it here.
 */
export const FACTS_LATER: readonly string[] = [
  "set_expense_category_active",
  "update_invoice_numbering",
  "update_user_preferences",
  "update_profile",
  "update_company_settings",
  "read_mailbox_now",
  "reread_mailbox_folder",
  "set_mailbox_enabled",
];

/** One line per broken registry rule; an empty list means the contract holds. */
export function contractViolations(
  registry: Pick<Registry, "entities" | "capabilities">,
): string[] {
  const violations: string[] = [];
  const entityNames = new Set(registry.entities.map((e) => e.name));
  const singletons = new Set(
    registry.entities.filter((e) => e.singleton).map((e) => e.name),
  );
  const coreCounts = new Map<string, number>();
  const actActions = new Set<string>();

  for (const c of registry.capabilities) {
    const { name, entity, operation, action, target, effect, risk } = c;
    const bad = (msg: string) => violations.push(`${name}: ${msg}`);

    if (!NAME_PATTERN.test(name)) bad("name is not snake_case verb_noun");
    if (!entityNames.has(entity)) bad(`entity "${entity}" is not registered`);

    if (operation === "act") {
      if (!action) bad("act requires action");
      if (!target) bad("act requires target");
      const key = `${entity}/${action}`;
      if (actActions.has(key)) bad(`duplicate act action "${action}"`);
      actActions.add(key);
    } else {
      if (action !== undefined || target !== undefined) {
        bad("only act may set action or target");
      }
      if (CORE_OPERATIONS.has(operation)) {
        const key = `${entity}/${operation}`;
        if (coreCounts.has(key))
          bad(`more than one ${operation} for ${entity}`);
        coreCounts.set(key, 1);
      }
    }

    if (operation !== "act") {
      const expected = READ_OPERATIONS.has(operation) ? "read" : "write";
      if (effect !== expected)
        bad(`${operation} must have effect "${expected}"`);
    }
    if (c.db === "none" && effect !== "read") {
      bad('db "none" is for reads only');
    }
    if (c.prepare && c.db === "none") {
      bad('prepare is not for db "none": it has no transaction already');
    }
    if ((effect === "read") !== (risk === "R0")) {
      bad('effect "read" if and only if risk "R0"');
    }

    if (c.secretInput && c.surfaces.some((s) => s !== "web")) {
      bad("secretInput is web only");
    }
    if (c.secretOutput && c.surfaces.some((s) => s !== "web")) {
      bad("secretOutput is web only");
    }

    try {
      const input = z.toJSONSchema(c.input, { io: "input" });
      const needsId =
        !singletons.has(entity) &&
        (ID_REQUIRED_OPERATIONS.has(operation) ||
          (operation === "act" && target === "record"));
      if (needsId && !hasKey(input, "id"))
        bad('input is missing top-level "id"');
      if (operation === "act" && target === "entity" && hasKey(input, "id")) {
        bad('act with target "entity" must not have top-level "id"');
      }
      if (idIsNotUuid(input) && !c.auditId) {
        bad("id is not a uuid: set auditId");
      }
      const secretKeys = findKeys(input, (k) => SECRET_KEY_PATTERN.test(k));
      if (secretKeys.length > 0 && !c.secretInput) {
        bad(`input holds a secret (${secretKeys.join(", ")}): set secretInput`);
      }
      const orgKeys = findKeys(input, (k) => ORG_KEY_PATTERN.test(k));
      if (orgKeys.length > 0) {
        bad(
          `input must not contain an organisation id (${orgKeys.join(", ")})`,
        );
      }
    } catch {
      bad("input is not JSON-representable");
    }

    const outside = c.surfaces.some((s) => s === "agent" || s === "mcp");
    if (effect === "write" && outside) {
      if (!c.facts && !FACTS_LATER.includes(name)) {
        bad("a write on agent or mcp needs facts for the diff");
      }
      if (c.dryRun === false) bad("a write on agent or mcp needs a dry run");
    }
    if (operation === "delete" && risk !== "R2" && risk !== "R3") {
      bad("delete must be R2 or R3");
    }

    if (risk === "R3" && c.surfaces.some((s) => s === "agent" || s === "mcp")) {
      bad("R3 must not be offered on agent or mcp");
    }

    try {
      const output = z.toJSONSchema(c.output);
      if (operation === "create" && !hasKey(output, "id")) {
        bad('output is missing top-level "id"');
      }
      if (operation === "create" && idIsNotUuid(output) && !c.auditId) {
        bad("id is not a uuid: set auditId");
      }
      const secretOut = findKeys(output, (k) => SECRET_KEY_PATTERN.test(k));
      if (secretOut.length > 0 && !c.secretOutput) {
        bad(
          `output holds a secret (${secretOut.join(", ")}): set secretOutput`,
        );
      }
    } catch {
      bad("output is not JSON-representable");
    }
  }
  return violations;
}
