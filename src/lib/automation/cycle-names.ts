// Job names, kept apart from cycle.ts so modules that cycle.ts imports can use them without an import cycle.
export type JobName = "discover" | "sync" | "reprice" | "fulfil" | "tracking" | "retry" | "watchdog" | "email" | "recalls";
export const JOB_NAMES: JobName[] = ["discover", "sync", "reprice", "fulfil", "tracking", "retry", "watchdog", "email", "recalls"];
