let workspaceScope = "";
export function setWorkspaceScope(id: string): void { workspaceScope = id; }
export function getWorkspaceScope(): string { return workspaceScope; }

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init, cache: "no-store",
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...(workspaceScope && url.startsWith("/api/") ? { "X-Workspace-Id": workspaceScope } : {}), ...init?.headers },
  });
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.status === 401) window.location.assign("/");
  if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : `Request failed (${response.status}).`);
  return payload as T;
}
