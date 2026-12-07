import { cookies } from "next/headers";
import { RECENT_COOKIE, parseRecent } from "./recent";

/** Read-only: safe during render. Returns [] for a visitor with no recent views. */
export async function readRecentSlugs(): Promise<string[]> {
  return parseRecent((await cookies()).get(RECENT_COOKIE)?.value);
}
