import { Queue, QueueEvents } from "bullmq";
import { getRedisConnection } from "../lib/jobs/queues";
import { QUEUE } from "../lib/jobs/types";

async function main() {
  const connection = getRedisConnection();
  const queue = new Queue(QUEUE.BACKUP, { connection });
  const events = new QueueEvents(QUEUE.BACKUP, { connection });
  try {
    await events.waitUntilReady();
    const job = await queue.add(
      "on-demand",
      {},
      { removeOnComplete: 100, removeOnFail: 100 },
    );
    const result = await job.waitUntilFinished(events, 60 * 60 * 1000);
    process.stdout.write(`Backup completed: ${result.key}\n`);
  } finally {
    await events.close();
    await queue.close();
    connection.disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Backup failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
});
