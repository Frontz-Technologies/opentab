// Per-invoice activity CSV serializer. Output is RFC-4180: CRLF endings, header
// row, fields with , " CR or LF quoted, internal " doubled.

export interface CsvActivityRow {
  createdAt: Date;
  actorEmail: string | null;
  type: string;
  payload: Record<string, unknown> | null;
}

import { csvCell as csvField } from "@/lib/csv-cell";

const HEADER = "timestamp_iso,actor_email,actor_kind,type,payload_json";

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
