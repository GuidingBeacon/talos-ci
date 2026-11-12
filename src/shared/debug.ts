export const logLevels = ["debug", "info", "warn", "error"] as const;
export type LogLevel = typeof logLevels[number];
export interface LogEntry { id: string; timestamp: string; level: LogLevel; source: string; message: string; details?: string }
export interface LogSnapshot { entries: LogEntry[]; cursor: string | null; available: number; reset: boolean; persistent: boolean; storageError: boolean; version?: string }

const secrets = new Set<string>();
const sensitiveKey = /(?:token|secret|password|authorization|cookie|api[-_]?key|private[-_]?key|pem|code[-_]?verifier)/i;
export function registerLogSecret(value: string): void {
  if (value.length >= 6 && secrets.size < 2000) secrets.add(value);
}
export function redactLogText(value: string): string {
  let text = value;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join("[redacted]");
    text = text.split(JSON.stringify(secret).slice(1, -1)).join("[redacted]");
  }
  return text.replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "[redacted]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s,"'}]+/gi, "[redacted]")
    .replace(/\b(?:gh[pousr]_[a-zA-Z0-9_]+|github_pat_[a-zA-Z0-9_]+|sk-[a-zA-Z0-9_-]{8,})\b/g, "[redacted]")
    .replace(/\beyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, "[redacted]")
    .replace(/https?:\/\/[^\s<>"')]+/g, (url) => { try { const parsed = new URL(url); parsed.username = ""; parsed.password = ""; parsed.search = ""; parsed.hash = ""; return parsed.toString(); } catch { return "[redacted URL]"; } })
    .replace(/(\/(?:api|auth|events|webhooks)[^\s?#]*)[?#][^\s]*/g, "$1?[redacted]")
    .replace(/((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|password|authorization|cookie|code[-_ ]?verifier)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}"'\\]+)/gi, (_match, prefix: string, value: string) => prefix + (value.startsWith('"') ? '"[redacted]"' : value.startsWith("'") ? "'[redacted]'" : "[redacted]"));
}
export function sanitizeLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  try { return sanitizeValue(value, depth, seen); } catch { return "[unavailable]"; }
}
function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactLogText(value).slice(0, 8000);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value !== "object") return String(value);
  if (depth > 6) return "[truncated]";
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (value instanceof Error) {
    const extra = value as Error & { code?: unknown; status?: unknown; errors?: unknown[] };
    return { name: value.name, message: redactLogText(value.message), stack: redactLogText(value.stack ?? "").slice(0, 8000), ...(extra.code !== undefined ? { code: sanitizeLogValue(extra.code, depth + 1, seen) } : {}), ...(extra.status !== undefined ? { status: extra.status } : {}), ...(value.cause !== undefined ? { cause: sanitizeLogValue(value.cause, depth + 1, seen) } : {}), ...(extra.errors ? { errors: sanitizeLogValue(extra.errors, depth + 1, seen) } : {}) };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeLogValue(item, depth + 1, seen));
  return Object.fromEntries(Object.entries(value).slice(0, 50).map(([key, item]) => {
    if (sensitiveKey.test(key)) { if (typeof item === "string") registerLogSecret(item); return [key, "[redacted]"]; }
    return [key, sanitizeLogValue(item, depth + 1, seen)];
  }));
}
export function logDetails(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  try { return JSON.stringify(sanitizeLogValue(sanitizeLogValue(value)), null, 2).slice(0, 12000); } catch { return "[unavailable]"; }
}
export function redactLogDetails(value: string): string {
  try { return logDetails(JSON.parse(value)) ?? ""; } catch { return redactLogText(value); }
}
