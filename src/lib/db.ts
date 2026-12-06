import { PrismaClient } from "@prisma/client";

// Singleton to avoid exhausting connections during Next.js hot reload.
const g = globalThis as unknown as { prisma?: PrismaClient };
export const db = g.prisma ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") g.prisma = db;
