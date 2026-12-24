/** What a failed query tells: where, which rule, which part. Never a value. */
export type QueryErrorFields = {
  /** "insert contacts": the verb and table of the statement. */
  operation?: string;
  /** SQLSTATE, or the code of a driver error that has none (`ECONNREFUSED`). */
  code?: string;
  constraint?: string;
  column?: string;
  /** The server's text, kept only for errors that name a table, column or role. */
  reason?: string;
};

/**
 * The error `createDb` throws for a failed query, in place of the driver's.
 * Drizzle's message holds the parameters and the driver's holds the offending
 * value, so neither is kept: there is no `cause`, `query` or `params`.
 */
export class QueryError extends Error implements QueryErrorFields {
  operation?: string;
  code?: string;
  constraint?: string;
  column?: string;
  reason?: string;

  constructor(fields: QueryErrorFields) {
    const summary = [fields.operation, fields.code, fields.constraint]
      .filter(Boolean)
      .join(" ");
    // No colon after "query": the log filter cuts text that has "Failed query:".
    super(summary ? `Failed query (${summary})` : "Failed query");
    // A string and not the class name: a build minifies class names.
    this.name = "QueryError";
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) Object.assign(this, { [key]: value });
    }
  }
}

/** The statement after the `with` list of a CTE, or the text itself. */
function mainStatement(text: string): string {
  if (!/^with\b/i.test(text)) return text;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (
      depth === 0 &&
      /\W/.test(text[i - 1] ?? " ") &&
      /^(insert|update|delete|select)\b/i.test(text.slice(i))
    ) {
      return text.slice(i);
    }
  }
  return text;
}

/** "insert contacts": the verb and table of a statement, which holds `$1`, never a value. */
export function operationOf(sql: string): string | undefined {
  const table = '(?:"?\\w+"?\\.)?"?(\\w+)"?';
  const text = mainStatement(sql.trim());
  const found =
    text.match(new RegExp(`^(insert)\\s+into\\s+${table}`, "i")) ??
    text.match(new RegExp(`^(update)\\s+${table}`, "i")) ??
    text.match(new RegExp(`^(delete)\\s+from\\s+${table}`, "i")) ??
    text.match(new RegExp(`^(select)\\b[\\s\\S]*?\\bfrom\\s+${table}`, "i"));
  return found ? `${found[1].toLowerCase()} ${found[2]}` : undefined;
}
