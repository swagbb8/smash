import type { Instrumentation } from "next";

// Runs once per server instance, before requests are served.
// 1) Refuses to boot with unsafe production configuration.
// 2) Fills Stripe/email settings from the owner's encrypted wizard storage, only where the host set no value.
// 3) Routes uncaught request errors into the error capture hook.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { assertSafeEnv } = await import("./lib/ops/env");
  const { logger } = await import("./lib/ops/logger");
  try {
    const report = assertSafeEnv(process.env);
    for (const w of report.warnings) logger.warn(w.message, { code: w.code, kind: "config" });
  } catch (e) {
    logger.error((e as Error).message, { kind: "config", fatal: true });
    // Next would otherwise keep a listening process that answers every request with 500. Exit so the supervisor
    // (systemd, Docker, Fly) reports a failed start instead of a zombie.
    (await import("./lib/ops/exit")).exitSoon();
    throw e;
  }
  const { applyStoredIntegrations } = await import("./lib/ops/stored-config");
  await applyStoredIntegrations().catch((e) => logger.warn("stored integration config not applied", { reason: (e as Error).message }));
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureError } = await import("./lib/ops/errors");
  await captureError(err, { source: "web", path: request.path.split("?")[0], method: request.method, routePath: context.routePath, routeType: context.routeType });
};
