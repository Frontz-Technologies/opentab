import { db } from "@/lib/db";
import { pingRedis } from "@/lib/jobs/queues";
import { sql } from "drizzle-orm";

export const dynamic = "force-dynamic";

async function checkDb(): Promise<"ok" | "fail"> {
  try {
    await db.execute(sql`SELECT 1`);
    return "ok";
  } catch {
    return "fail";
  }
}

async function checkRedis(): Promise<"ok" | "fail"> {
  try {
    const pong = await pingRedis();
    return pong === "PONG" ? "ok" : "fail";
  } catch {
    return "fail";
  }
}

// Both checks run at once, so a Redis outage that waits for its 3 s deadline
// does not add to the DB check.
export async function GET(): Promise<Response> {
  const [dbResult, redisResult] = await Promise.all([checkDb(), checkRedis()]);
  const checks = { db: dbResult, redis: redisResult };

  const allOk = checks.db === "ok" && checks.redis === "ok";
  return Response.json(
    { status: allOk ? "ok" : "fail", ...checks },
    { status: allOk ? 200 : 503 },
  );
}
