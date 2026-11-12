let workspaceScope = "";
export function setWorkspaceScope(id: string): void { workspaceScope = id; }
export function getWorkspaceScope(): string { return workspaceScope; }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryable = false) { super(message); this.name = "ApiError"; }
}

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init, cache: "no-store",
      headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...(workspaceScope && url.startsWith("/api/") ? { "X-Workspace-Id": workspaceScope } : {}), ...init?.headers },
    });
  } catch (reason) {
    if (init?.signal?.aborted) throw reason;
    throw new ApiError("Could not reach Talos. The server may be restarting. Please try again shortly.", 0, true);
  }
  if (response.status === 204) return undefined as T;
  const value: unknown = await response.json().catch(() => null);
  const payload = value && typeof value === "object" ? value as Record<string, unknown> : null;
  if (response.status === 401) window.location.assign("/");
  if (!response.ok) throw new ApiError(typeof payload?.error === "string" ? payload.error : response.status >= 500 ? "Talos is temporarily unavailable. The server may be restarting. Please try again shortly." : `Request failed (${response.status}).`, response.status, response.status >= 500);
  if (!payload) throw new ApiError("Talos returned an unexpected response. Please try again.", 502, true);
  return value as T;
}
