// Structured JSON logging: one JSON object per line on stdout (debug/info) or stderr (warn/error).
// Log shippers (Docker, journald, Netlify function logs) can parse it without a regex.
// Secrets are redacted by key name and by value pattern before anything is written.

export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY = /(secret|password|passwd|token|authorization|api[-_]?key|cookie|credential|private[-_]?key|signature|^key$|databaseurl|connectionstring)/i;
const SECRET_VALUE = /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|\bwhsec_[A-Za-z0-9]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|postgres(?:ql)?:\/\/[^\s"']*:[^\s"'@]*@/g;

export function redactString(s: string): string {
  return s.replace(SECRET_VALUE, "[redacted]");
}

export function redact(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === "string") return redactString(value);
  if (typeof value !== "object") return value;
  if (depth > 6) return "[truncated]";
  if (value instanceof Error) return { name: value.name, message: redactString(value.message), stack: value.stack ? redactString(value.stack) : undefined };
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
  return out;
}

export type Sink = (level: Level, line: string) => void;
const defaultSink: Sink = (level, line) => {
  (level === "warn" || level === "error" ? process.stderr : process.stdout).write(line + "\n");
};
let sink: Sink = defaultSink;
/** For tests. Pass nothing to restore stdout/stderr. */
export function setLogSink(next?: Sink) { sink = next ?? defaultSink; }

function threshold(): number {
  const l = (process.env.LOG_LEVEL ?? "info").toLowerCase() as Level;
  return ORDER[l] ?? ORDER.info;
}

export function log(level: Level, msg: string, fields: Record<string, unknown> = {}) {
  if (ORDER[level] < threshold()) return;
  const entry = { ts: new Date().toISOString(), level, service: process.env.SERVICE_NAME ?? "smash", msg: redactString(msg), ...(redact(fields) as object) };
  let line: string;
  try { line = JSON.stringify(entry); } catch { line = JSON.stringify({ ts: entry.ts, level, service: entry.service, msg: entry.msg, note: "fields not serialisable" }); }
  sink(level, line);
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export function createLogger(base: Record<string, unknown> = {}): Logger {
  const w = (level: Level) => (msg: string, fields?: Record<string, unknown>) => log(level, msg, { ...base, ...fields });
  return { debug: w("debug"), info: w("info"), warn: w("warn"), error: w("error"), child: (f) => createLogger({ ...base, ...f }) };
}

export const logger = createLogger();
