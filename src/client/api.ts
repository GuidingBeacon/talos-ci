import { browserLog, registerRequestSecrets } from "./browser-logging.js";

let workspaceScope = "";
let authRedirectEnabled = true;
export function setWorkspaceScope(id: string): void { workspaceScope = id; }
export function getWorkspaceScope(): string { return workspaceScope; }
export function setAuthRedirectEnabled(enabled: boolean): void { authRedirectEnabled = enabled; }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryable = false, readonly details: Readonly<Record<string, unknown>> | null = null) { super(message); this.name = "ApiError"; }
  get code(): string | undefined { return typeof this.details?.code === "string" ? this.details.code : undefined; }
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  registerRequestSecrets(init);
  const started = Date.now();
  const method = init?.method ?? "GET";
  const path = url.split("?")[0]!;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init, cache: "no-store",
      headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...(workspaceScope && url.startsWith("/api/") ? { "X-Workspace-Id": workspaceScope } : {}), ...init?.headers },
    });
  } catch (reason) {
    if (init?.signal?.aborted) throw reason;
    browserLog("error", "client-api", `${method} ${path} failed`, { status: 0, durationMs: Date.now() - started });
    throw new ApiError("Could not reach Talos. The server may be restarting. Please try again shortly.", 0, true);
  }
  browserLog(response.status >= 500 ? "error" : response.status >= 400 ? "warn" : "debug", "client-api", `${method} ${path}`, { status: response.status, durationMs: Date.now() - started, requestId: response.headers.get("X-Request-Id") });
  if (response.status === 204) return undefined as T;
  const value: unknown = await response.json().catch(() => null);
  const payload = value && typeof value === "object" ? value as Record<string, unknown> : null;
  if (response.status === 401 && authRedirectEnabled) window.location.assign("/");
  if (!response.ok) throw new ApiError(typeof payload?.error === "string" ? payload.error : response.status >= 500 ? "Talos is temporarily unavailable. The server may be restarting. Please try again shortly." : `Request failed (${response.status}).`, response.status, response.status >= 500, payload);
  if (!payload) throw new ApiError("Talos returned an unexpected response. Please try again.", 502, true);
  return value as T;
}
