import { safeEqual } from "./compare";

/** A cron secret shorter than this is refused: a short bearer token can be guessed over the network. */
export const MIN_CRON_SECRET_LENGTH = 32;

/** True only when CRON_SECRET is long enough and the request carries it, compared in constant time. */
export function cronAuthorised(authorization: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < MIN_CRON_SECRET_LENGTH) return false;
  return safeEqual(authorization ?? "", `Bearer ${secret}`);
}
