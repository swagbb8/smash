import { createHash, randomInt } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

// The daily spin: one spin per visitor per day, every spin wins a real single-use coupon. The odds below are the
// real odds; the wheel only shows the result the server picked. Coupons are profit-guarded at checkout, so no
// item ever sells below the minimum profit, and they need a minimum order so tiny orders are not discounted.
export const SPIN_PRIZES = [
  { percent: 5, weight: 60 },
  { percent: 10, weight: 30 },
  { percent: 15, weight: 10 },
] as const;
export const SPIN_MIN_ORDER_CENTS = 2000;
export const SPIN_VALID_HOURS = 48;
/** More spins than this from one network in a day are refused (cookie-clearing abuse). */
export const SPIN_MAX_PER_NETWORK_PER_DAY = 4;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const spinDay = (now: Date) => now.toISOString().slice(0, 10);

export function pickPrize(roll: number): number {
  // roll is 0..99
  let acc = 0;
  for (const p of SPIN_PRIZES) {
    acc += p.weight;
    if (roll < acc) return p.percent;
  }
  return SPIN_PRIZES[0].percent;
}

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newCode(rand: (n: number) => number) {
  let s = "SPIN-";
  for (let i = 0; i < 7; i++) s += CODE_CHARS[rand(CODE_CHARS.length)];
  return s;
}

export type SpinOutcome =
  | { status: "won" | "already"; percent: number; code: string; expiresAt: Date }
  | { status: "limited" };

/** Today's spin for this visitor. Spinning again the same day returns the same prize. */
export async function spinToday(
  db: PrismaClient,
  visitorId: string,
  clientAddress: string,
  opts: { now?: Date; rand?: (n: number) => number } = {},
): Promise<SpinOutcome> {
  const now = opts.now ?? new Date();
  const rand = opts.rand ?? ((n: number) => randomInt(n));
  const day = spinDay(now);
  const visitorKey = sha(`visitor:${visitorId}`);
  const ipHash = sha(`ip:${clientAddress || "unknown"}`);

  const existing = await db.spinResult.findUnique({ where: { visitorKey_day: { visitorKey, day } } });
  if (existing) {
    const c = await db.coupon.findUnique({ where: { code: existing.couponCode } });
    return { status: "already", percent: existing.percent, code: existing.couponCode, expiresAt: c?.expiresAt ?? now };
  }
  if ((await db.spinResult.count({ where: { ipHash, day } })) >= SPIN_MAX_PER_NETWORK_PER_DAY) return { status: "limited" };

  const percent = pickPrize(rand(100));
  const expiresAt = new Date(now.getTime() + SPIN_VALID_HOURS * 3600_000);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode(rand);
    try {
      await db.$transaction([
        db.coupon.create({ data: { code, type: "PERCENT", value: percent, minSubtotalCents: SPIN_MIN_ORDER_CENTS, expiresAt, maxRedemptions: 1, profitGuard: true } }),
        db.spinResult.create({ data: { visitorKey, ipHash, day, percent, couponCode: code } }),
      ]);
      return { status: "won", percent, code, expiresAt };
    } catch (e) {
      // A code collision retries with a new code; a second spin racing this one returns the first result.
      const again = await db.spinResult.findUnique({ where: { visitorKey_day: { visitorKey, day } } });
      if (again) return { status: "already", percent: again.percent, code: again.couponCode, expiresAt };
      if (attempt === 4) throw e;
    }
  }
  throw new Error("unreachable");
}

/** What this visitor already won today, if anything (for showing the result without spinning). */
export async function todaysSpin(db: PrismaClient, visitorId: string | null, now = new Date()) {
  if (!visitorId) return null;
  const r = await db.spinResult.findUnique({ where: { visitorKey_day: { visitorKey: sha(`visitor:${visitorId}`), day: spinDay(now) } } });
  if (!r) return null;
  const c = await db.coupon.findUnique({ where: { code: r.couponCode } });
  return { percent: r.percent, code: r.couponCode, expiresAt: c?.expiresAt ?? now, used: (c?.redemptions ?? 0) > 0 };
}
