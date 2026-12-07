import { Prisma } from "@prisma/client";

/** True when a write failed because a unique constraint was violated (Prisma code P2002). */
export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}
