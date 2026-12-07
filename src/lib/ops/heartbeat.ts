import type { PrismaClient } from "@prisma/client";
import { db } from "../db";

export async function beat(name: string, meta: Record<string, unknown> = {}, client: PrismaClient = db, now = new Date()) {
  await client.opsHeartbeat.upsert({ where: { name }, create: { name, beatAt: now, meta: meta as object }, update: { beatAt: now, meta: meta as object } });
}

export async function heartbeatAgeMs(name: string, client: PrismaClient = db, now = new Date()): Promise<number | null> {
  const row = await client.opsHeartbeat.findUnique({ where: { name } });
  return row ? now.getTime() - row.beatAt.getTime() : null;
}
