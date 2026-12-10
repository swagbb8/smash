import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { savedSlugs } from "./saved";

export const PICKS_MAX = 60;
export const PICKS_PER_DAY = 20;
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function code(): string {
  const b = randomBytes(8);
  return Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join("");
}

export type SharePicks = { status: "ok"; code: string; count: number } | { status: "empty" } | { status: "limited" };

/**
 * Makes a share link for this visitor's smashes: a snapshot of up to 60 product slugs.
 * Sharing the same list again reuses the last link.
 */
export async function sharePicks(db: PrismaClient, visitorId: string, now = new Date()): Promise<SharePicks> {
  const slugs = (await savedSlugs(db, visitorId)).slice(0, PICKS_MAX);
  if (slugs.length === 0) return { status: "empty" };
  const last = await db.pickList.findFirst({ where: { visitorId }, orderBy: { createdAt: "desc" } });
  if (last && last.slugs.length === slugs.length && last.slugs.every((s, i) => s === slugs[i])) return { status: "ok", code: last.code, count: slugs.length };
  const today = await db.pickList.count({ where: { visitorId, createdAt: { gte: new Date(now.getTime() - 86_400_000) } } });
  if (today >= PICKS_PER_DAY) return { status: "limited" };
  for (let i = 0; i < 4; i++) {
    try {
      const row = await db.pickList.create({ data: { code: code(), slugs, visitorId } });
      return { status: "ok", code: row.code, count: slugs.length };
    } catch (e) {
      if (!(e instanceof Error) || !/Unique constraint/i.test(e.message)) throw e;
    }
  }
  throw new Error("could not make a share code");
}

export async function readPicks(db: PrismaClient, c: string): Promise<{ slugs: string[]; createdAt: Date } | null> {
  if (!/^[a-z0-9]{6,16}$/.test(c)) return null;
  const row = await db.pickList.findUnique({ where: { code: c }, select: { slugs: true, createdAt: true } });
  return row;
}
