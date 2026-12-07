/** Exits the process shortly after a fatal configuration error, giving the logger time to flush. */
export function exitSoon(code = 1, delayMs = 200) {
  setTimeout(() => process.exit(code), delayMs).unref?.();
}
