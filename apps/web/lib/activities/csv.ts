// Per-invoice activity CSV serializer. Output is RFC-4180: CRLF endings, header
// row, fields with , " CR or LF quoted, internal " doubled.

export interface CsvActivityRow {
  createdAt: Date;
  actorEmail: string | null;
  type: string;
  payload: Record<string, unknown> | null;
}

const HEADER = "timestamp_iso,actor_email,actor_kind,type,payload_json";

// Spreadsheets (Excel, Numbers, Sheets) run a field starting with = + - @ tab or
// CR as a formula, so prefix an apostrophe.
// actor_email is verbatim DB content, so hostile values can reach this. Other
// parsers show the apostrophe verbatim; safer than code execution.
function csvField(value: string): string {
  let v = value;
  if (v.length > 0 && /^[=+\-@\t\r]/.test(v)) {
    v = "'" + v;
  }
  if (
    v.includes(",") ||
    v.includes('"') ||
    v.includes("\r") ||
    v.includes("\n")
  ) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}

export function activitiesToCsv(rows: CsvActivityRow[]): string {
  const lines = [HEADER];
  for (const row of rows) {
    const timestampIso = row.createdAt.toISOString();
    const actorEmail = row.actorEmail ?? "";
    const actorKind = row.actorEmail === null ? "system" : "user";
    const payloadJson = row.payload === null ? "" : JSON.stringify(row.payload);
    lines.push(
      [
        csvField(timestampIso),
        csvField(actorEmail),
        csvField(actorKind),
        csvField(row.type),
        csvField(payloadJson),
      ].join(","),
    );
  }
  return lines.join("\r\n") + "\r\n";
}
