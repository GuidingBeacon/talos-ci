import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { logDetails, logLevels, redactLogDetails, redactLogText, registerLogSecret, sanitizeLogValue } from "../shared/debug.js";
import type { LogEntry, LogLevel } from "../shared/debug.js";

for (const [key, value] of Object.entries(process.env)) if (value && /token|secret|password|api_?key|private_?key/i.test(key)) registerLogSecret(value);

export class LogStore {
  private entries: LogEntry[] = [];
  private instance = randomUUID();
  private sequence = 0;
  storageError = false;
  private files = new Map<string, { stamp: string; entries: LogEntry[] }>();
  constructor(readonly directory?: string, readonly name = "server", readonly maxBytes = 2_000_000, readonly maxEntries = 2000) {}
  append(level: LogLevel, source: string, message: string, details?: unknown): LogEntry {
    const detail = logDetails(details); // Register nested secrets before sanitizing the message.
    const entry: LogEntry = { id: `${this.instance}:${String(++this.sequence).padStart(12, "0")}`, timestamp: new Date().toISOString(), level, source: redactLogText(source).slice(0, 100), message: redactLogText(message).slice(0, 4000), ...(detail ? { details: detail } : {}) };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.shift();
    if (this.directory) try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      const path = resolve(this.directory, `${this.name}.log`);
      const line = JSON.stringify(entry) + "\n";
      if (existsSync(path) && statSync(path).size + Buffer.byteLength(line) > this.maxBytes) {
        if (existsSync(path + ".1")) unlinkSync(path + ".1");
        renameSync(path, path + ".1");
      }
      appendFileSync(path, line, { mode: 0o600 });
      chmodSync(path, 0o600);
      this.storageError = false;
    } catch { this.storageError = true; }
    return entry;
  }
  read(): LogEntry[] {
    const entries = new Map(this.entries.map((entry) => [entry.id, entry]));
    if (this.directory) for (const name of ["server.log.1", "server.log", "web.log.1", "web.log"]) {
      const path = resolve(this.directory, name);
      try {
        if (!existsSync(path)) continue;
        const stat = statSync(path);
        if (stat.size > Math.max(this.maxBytes * 2, 100_000)) continue;
        const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
        let cached = this.files.get(path);
        if (cached?.stamp !== stamp) {
          const parsed = readFileSync(path, "utf8").split("\n").flatMap((line): LogEntry[] => {
            try {
              const item = JSON.parse(line) as LogEntry;
              if (typeof item.id !== "string" || typeof item.timestamp !== "string" || !Number.isFinite(Date.parse(item.timestamp)) || !logLevels.includes(item.level) || typeof item.source !== "string" || typeof item.message !== "string") return [];
              return [{ id: item.id.slice(0, 100), timestamp: item.timestamp, level: item.level, source: item.source.slice(0, 100), message: item.message.slice(0, 4000), ...(typeof item.details === "string" ? { details: item.details.slice(0, 12000) } : {}) }];
            } catch { return []; } // A process may have stopped during the final write.
          });
          cached = { stamp, entries: parsed }; this.files.set(path, cached);
        }
        for (const entry of cached.entries) entries.set(entry.id, entry);
      } catch { this.storageError = true; }
    }
    return [...entries.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id)).map((entry) => ({ ...entry, message: redactLogText(entry.message), ...(entry.details ? { details: redactLogDetails(entry.details) } : {}) }));
  }
}

const database = process.env.DATABASE_PATH;
export const logDirectory = process.env.LOG_DIRECTORY ? resolve(process.env.LOG_DIRECTORY) : process.env.NODE_ENV === "test" ? undefined : resolve(database && database !== ":memory:" ? dirname(database) : "data", "logs");
export const applicationLogs = new LogStore(logDirectory);
export const writeLog = (level: LogLevel, source: string, message: string, details?: unknown) => applicationLogs.append(level, source, message, details);
let installed = false;
export function installApplicationLogging(): void {
  if (installed) return;
  installed = true;
  for (const method of ["debug", "log", "info", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      const details = typeof args[0] === "string" ? args.slice(1) : args;
      writeLog(method === "log" ? "info" : method, "server", args[0] instanceof Error ? args[0].message : typeof args[0] === "string" ? args[0] : "Console output", details.length ? details : args[0]);
      original(...args.map((arg) => sanitizeLogValue(arg)));
    };
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname.startsWith("/api/debug")) return originalFetch(input, init);
    const started = Date.now();
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    try {
      const response = await originalFetch(input, init);
      writeLog(response.status >= 500 ? "error" : response.status >= 400 ? "warn" : "debug", "outbound", `${method} ${url.origin}${url.pathname}`, { status: response.status, durationMs: Date.now() - started });
      return response;
    } catch (error) {
      writeLog("error", "outbound", `${method} ${url.origin}${url.pathname} failed`, { error, durationMs: Date.now() - started });
      throw error;
    }
  };
  process.on("uncaughtExceptionMonitor", (error, origin) => writeLog("error", "process", "Uncaught exception", { error, origin }));
  process.on("warning", (warning) => writeLog("warn", "process", "Process warning", warning));
}
