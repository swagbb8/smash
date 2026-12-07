// Child process for the "worker killed mid-job" test: takes a job lease, reports it, then hangs until killed.
import { PrismaClient } from "@prisma/client";
import { runLeased } from "../../automation/jobs";

const db = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
const job = process.argv[2] ?? "sigkill-test";
void runLeased(db, job, `child:${process.pid}`, async ({ runId }) => {
  process.stdout.write(`STARTED ${runId}\n`);
  await new Promise(() => {}); // never finishes: the parent kills this process with SIGKILL
});
