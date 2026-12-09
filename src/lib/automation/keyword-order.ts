import type { PrismaClient } from "@prisma/client";

/** Keywords never visited come first (in the given order), then the ones visited longest ago. */
export async function oldestFirst(db: PrismaClient, supplier: string, keywords: string[]): Promise<string[]> {
  const cursors = await db.discoveryCursor.findMany({ where: { supplier, keyword: { in: keywords } }, select: { keyword: true, updatedAt: true } });
  const seen = new Map(cursors.map((c) => [c.keyword, c.updatedAt.getTime()]));
  const fresh = keywords.filter((k) => !seen.has(k));
  const visited = keywords.filter((k) => seen.has(k)).sort((a, b) => seen.get(a)! - seen.get(b)!);
  return [...fresh, ...visited];
}
