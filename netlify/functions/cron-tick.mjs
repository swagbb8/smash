// Netlify Scheduled Function: calls the app's own /api/cron endpoint for the short jobs.
// Scheduled functions have a 30 second limit (docs.netlify.com/build/functions/scheduled-functions), so this only
// FIRES the request and does not wait for the job to finish. The job itself runs inside the app's function.
//
// IMPORTANT LIMITS (see docs/deploy/COST_PLAN.md): the discovery job reads whole supplier catalogues and can run for
// many minutes. A serverless function is not a good place for it. Use the always-on worker (Docker/systemd/Fly/Railway)
// for `discover` and `sync` at catalogue scale; this function is the zero-server option for small catalogues.
//
// Needs CRON_SECRET (>= 32 chars) and URL (set by Netlify automatically) in the site's environment variables.
export default async () => {
  const base = process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret || secret.length < 32) {
    console.error(JSON.stringify({ level: "error", msg: "cron-tick not configured: URL or CRON_SECRET missing/short" }));
    return new Response("not configured", { status: 500 });
  }
  const modes = ["fulfil", "retry"]; // every run; the rest are picked by time below
  const minute = new Date().getUTCMinutes();
  if (minute % 30 < 5) modes.push("tracking");
  if (minute < 5) modes.push("sync");
  for (const mode of modes) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000); // fire and move on: do not hold this function open
    fetch(`${base}/api/cron?mode=${mode}`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, signal: ctrl.signal })
      .then((r) => console.log(JSON.stringify({ level: "info", msg: "cron fired", mode, status: r.status })))
      .catch((e) => console.log(JSON.stringify({ level: "info", msg: "cron request sent (no response waited)", mode, note: e.name })))
      .finally(() => clearTimeout(t));
  }
  await new Promise((r) => setTimeout(r, 9000));
  return new Response("ok");
};

export const config = { schedule: "*/5 * * * *" };
