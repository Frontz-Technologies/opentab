function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Paths of JSON Schema properties whose name satisfies `match`. */
export function findKeys(
  schema: unknown,
  match: (key: string) => boolean,
): string[] {
  const result: string[] = [];

  function walk(node: unknown, path: string[]): void {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, [...path, String(i)]));
      return;
    }
    if (!isPlainObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "properties" && isPlainObject(value)) {
        for (const [name, sub] of Object.entries(value)) {
          if (match(name)) result.push([...path, key, name].join("."));
          walk(sub, [...path, key, name]);
        }
      } else {
        walk(value, [...path, key]);
      }
    }
  }

  walk(schema, []);
  return result;
}
