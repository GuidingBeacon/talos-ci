import { logDetails, logLevels, registerLogSecret, sanitizeLogValue, redactLogDetails, redactLogText } from "../shared/debug.js";
import type { LogEntry, LogLevel } from "../shared/debug.js";

const storageKey = "talos-browser-diagnostics";
function restoreEntries(): LogEntry[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(value) ? value.slice(-300).filter((entry): entry is LogEntry => entry && typeof entry.id === "string" && typeof entry.timestamp === "string" && logLevels.includes(entry.level) && typeof entry.source === "string" && typeof entry.message === "string").map((entry) => ({ id: entry.id.slice(0, 100), timestamp: entry.timestamp, level: entry.level, source: redactLogText(entry.source).slice(0, 100), message: redactLogText(entry.message).slice(0, 4000), ...(typeof entry.details === "string" ? { details: redactLogDetails(entry.details).slice(0, 12000) } : {}) })) : [];
  } catch { return []; }
}
let entries: LogEntry[] = restoreEntries();
let sequence = 0, installed = false, notifying = false;
const instance = `browser-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const listeners = new Set<() => void>();
export const browserLogSnapshot = () => entries;
export const subscribeBrowserLogs = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function persistEntries(): void {
  try {
    const retained: LogEntry[] = [];
    let size = 0;
    for (const entry of entries.slice(-300).reverse()) {
      const sanitized = { ...entry, message: redactLogText(entry.message), ...(entry.details ? { details: redactLogDetails(entry.details) } : {}) };
      size += new TextEncoder().encode(JSON.stringify(sanitized)).byteLength + 1;
      if (size > 500_000) break;
      retained.unshift(sanitized);
    }
    sessionStorage.setItem(storageKey, JSON.stringify(retained));
  } catch { /* Browser storage can be disabled; live logging still works. */ }
}
export function clearBrowserLogs(): void {
  entries = [];
  try { sessionStorage.removeItem(storageKey); } catch { /* Storage can be disabled. */ }
  for (const listener of listeners) listener();
}
export function browserLog(level: LogLevel, source: string, message: string, details?: unknown): void {
  const detail = logDetails(details);
  entries = [...entries.slice(-999), { id: `${instance}:${++sequence}`, timestamp: new Date().toISOString(), level, source, message: redactLogText(message).slice(0, 4000), ...(detail ? { details: detail } : {}) }];
  persistEntries();
  if (!notifying) { notifying = true; queueMicrotask(() => { notifying = false; for (const listener of listeners) listener(); }); }
}
export function registerRequestSecrets(init?: RequestInit): void {
  for (const [key, value] of new Headers(init?.headers).entries()) if (/token|secret|authorization|cookie/i.test(key)) registerLogSecret(value);
  if (typeof init?.body === "string") try { sanitizeLogValue(JSON.parse(init.body)); } catch { /* Never log raw request bodies. */ }
}
export function installBrowserLogging(): void {
  if (installed) return;
  installed = true;
  for (const method of ["debug", "log", "info", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      const details = typeof args[0] === "string" ? args.slice(1) : args;
      browserLog(method === "log" ? "info" : method, "browser", args[0] instanceof Error ? args[0].message : typeof args[0] === "string" ? args[0] : "Console output", details.length ? details : args[0]);
      original(...args.map((arg) => sanitizeLogValue(arg)));
    };
  }
  window.addEventListener("error", (event) => browserLog("error", "browser", event.message || "Resource failed to load", { error: event.error, resource: event.target instanceof HTMLScriptElement || event.target instanceof HTMLImageElement ? event.target.src : event.target instanceof HTMLLinkElement ? event.target.href : undefined }), true);
  window.addEventListener("unhandledrejection", (event) => browserLog("error", "browser", "Unhandled promise rejection", event.reason));
  browserLog("info", "browser", "Application loaded", { path: window.location.pathname });
}
