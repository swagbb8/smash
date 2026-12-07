// Netlify Scheduled Function: copy to netlify/functions/automation-tick.ts. Set SITE_URL and CRON_SECRET in the site env.
// Scheduled functions stop after about 30 s, so this only fires the trigger; the endpoint itself runs on the site's function.
import type { Config } from "@netlify/functions";

export default async () => {
  const res = await fetch(`${process.env.SITE_URL}/api/cron?mode=due`, { method: "POST", headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, signal: AbortSignal.timeout(25_000) }).catch(() => null);
  console.log("automation tick", res?.status ?? "no response");
};
export const config: Config = { schedule: "*/5 * * * *" };
