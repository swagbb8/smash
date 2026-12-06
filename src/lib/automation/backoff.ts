/** Exponential backoff: base * 2^(attempt-1), capped. attempt is 1 for the first failure. */
export function retryDelayMs(attempt: number, baseMs: number, capMs: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(capMs, baseMs * 2 ** (n - 1));
}
