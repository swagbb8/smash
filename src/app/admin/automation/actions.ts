"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";
import { JOB_NAMES, type JobName } from "@/lib/automation/cycle";
import { acknowledgeAlert, newOwnerId, retryDeadJob, setPaused } from "@/lib/automation/jobs";
import { runManagedJob } from "@/lib/automation/scheduler";
import { setControls } from "@/lib/runtime";

const jobOf = (fd: FormData): JobName => {
  const j = String(fd.get("job") ?? "");
  if (!(JOB_NAMES as string[]).includes(j)) throw new Error("unknown job");
  return j as JobName;
};
const audit = (action: string, detail: object) => db.auditLog.create({ data: { actor: "owner", action, detail } });

export async function runJobNowAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  await audit("automation.run", { job });
  await runManagedJob(job, { owner: newOwnerId("admin"), trigger: "manual", force: true, discoverBudgetMs: 120_000, syncBudgetMs: 120_000 });
  revalidatePath("/admin/automation");
}
export async function pauseJobAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  const paused = fd.get("paused") === "1";
  await setPaused(db, job, paused);
  await audit(paused ? "automation.pause" : "automation.resume", { job });
  revalidatePath("/admin/automation");
}
export async function retryDeadJobAction(fd: FormData) {
  await requireAdmin();
  const job = jobOf(fd);
  await retryDeadJob(db, job);
  await audit("automation.retry-dead", { job });
  revalidatePath("/admin/automation");
}
export async function ackAlertAction(fd: FormData) {
  await requireAdmin();
  await acknowledgeAlert(db, String(fd.get("id") ?? ""));
  revalidatePath("/admin/automation");
}
/** Kill switch: the same emergency shutdown flag as Settings; stops every job except the read-only watchdog. */
export async function killSwitchAction(fd: FormData) {
  await requireAdmin();
  const on = fd.get("on") === "1";
  await setControls({ emergencyShutdown: on });
  await audit("controls.killswitch", { emergencyShutdown: on });
  revalidatePath("/admin/automation");
}
