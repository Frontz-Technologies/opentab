import { db } from "@/lib/db";
import { saleActivityCsv } from "../../../sale-activity-csv";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return saleActivityCsv(db, "credit_note", (await params).id);
}
