import { createSign } from "node:crypto";
import { githubSetting } from "./configuration.js";

const API = "https://api.github.com";
const VERSION = "2022-11-28";
export type Json = Record<string, unknown>;

async function retryDelay(response: Response, attempt: number): Promise<boolean> {
  const rateLimited = response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0";
  if (response.status !== 429 && response.status < 500 && !rateLimited) return false;
  const retryAfter = Number(response.headers.get("retry-after"));
  const resetAt = Number(response.headers.get("x-ratelimit-reset"));
  const resetDelay = Number.isFinite(resetAt) ? Math.max(0, resetAt * 1000 - Date.now()) : 0;
  const delay = retryAfter > 0 ? retryAfter * 1000 : rateLimited && resetDelay > 0 ? resetDelay : 200 * (2 ** attempt);
  if (delay > 30_000) return false;
  await response.body?.cancel();
  await new Promise((resolve) => setTimeout(resolve, delay));
  return true;
}

export class GitHubError extends Error {
  constructor(message: string, readonly status: number, readonly documentationUrl?: string) {
    super(message);
    this.name = "GitHubError";
  }
}

function appPrivateKey(): string {
  const key = githubSetting("GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n");
  if (!key) throw new Error("GitHub App private key is not configured on the server.");
  return key;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export function createAppJwt(credentials?: { appId: string; privateKey: string }): string {
  const appId = credentials?.appId ?? githubSetting("GITHUB_APP_ID");
  if (!appId) throw new Error("GitHub App ID is not configured on the server.");
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({ iat: now - 60, exp: now + 8 * 60, iss: appId }));
  const unsigned = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(credentials?.privateKey.replace(/\\n/g, "\n") ?? appPrivateKey(), "base64url")}`;
}

async function request<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const retryable = (init.method ?? "GET").toUpperCase() === "GET";
  let response: Response | undefined;
  for (let attempt = 0; attempt < (retryable ? 3 : 1); attempt += 1) {
    try {
      response = await fetch(`${API}${path}`, {
        ...init,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": VERSION,
          "User-Agent": "Talos-CI",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
      });
    } catch (error) {
      if (attempt === (retryable ? 2 : 0)) throw new GitHubError("Could not reach the GitHub API after retrying.", 502);
      await new Promise((resolve) => setTimeout(resolve, 200 * (2 ** attempt)));
      continue;
    }
    if (!retryable || attempt === 2 || !(await retryDelay(response, attempt))) break;
  }
  if (!response) throw new Error("Could not reach the GitHub API.");
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as Json;
    const message = typeof body.message === "string" ? body.message : `GitHub API request failed (${response.status}).`;
    const retryAfter = response.headers.get("retry-after");
    const rateLimitReset = response.headers.get("x-ratelimit-reset");
    const limitMessage = response.status === 403 && (retryAfter || response.headers.get("x-ratelimit-remaining") === "0")
      ? ` GitHub rate limit exhausted${rateLimitReset ? `; reset at ${new Date(Number(rateLimitReset) * 1000).toISOString()}` : ""}.`
      : "";
    throw new GitHubError(`${message}${limitMessage}`, response.status, typeof body.documentation_url === "string" ? body.documentation_url : undefined);
  }
  if (response.status === 204) return undefined as T;
  return await response.json() as T;
}

export async function githubGet<T>(token: string, path: string): Promise<T> {
  return request<T>(token, path);
}

export async function githubPost<T>(token: string, path: string, body: unknown): Promise<T> {
  return request<T>(token, path, { method: "POST", body: JSON.stringify(body) });
}

export async function githubPut<T>(token: string, path: string, body: unknown): Promise<T> {
  return request<T>(token, path, { method: "PUT", body: JSON.stringify(body) });
}

export async function githubPatch<T>(token: string, path: string): Promise<T> {
  return request<T>(token, path, { method: "POST" });
}

export async function githubDelete(token: string, path: string): Promise<void> {
  await request<void>(token, path, { method: "DELETE" });
}

export async function githubText(token: string, path: string): Promise<string> {
  let response: Response | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await fetch(`${API}${path}`, {
        headers: {
          Accept: "application/vnd.github.raw+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": VERSION,
        },
      });
    } catch {
      if (attempt === 2) throw new GitHubError("Could not reach the GitHub API after retrying.", 502);
      await new Promise((resolve) => setTimeout(resolve, 200 * (2 ** attempt)));
      continue;
    }
    if (attempt === 2 || !(await retryDelay(response, attempt))) break;
  }
  if (!response) throw new GitHubError("Could not reach the GitHub API.", 502);
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as Json;
    throw new GitHubError(typeof body.message === "string" ? body.message : `Could not read repository file (${response.status}).`, response.status);
  }
  return response.text();
}

export async function githubPages<T extends Json>(token: string, path: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const separator = path.includes("?") ? "&" : "?";
    const results = await githubGet<T[]>(token, `${path}${separator}per_page=100&page=${page}`);
    all.push(...results);
    if (results.length < 100) break;
  }
  return all;
}

export async function mintInstallationToken(installationId: number): Promise<string> {
  const token = createAppJwt();
  const response = await githubPost<{ token: string }>(token, `/app/installations/${installationId}/access_tokens`, {});
  return response.token;
}

export async function githubCollection<T extends Json>(token: string, path: string, field: string): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const result = await githubGet<Json>(token, `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    if (!Array.isArray(result[field])) throw new GitHubError("GitHub did not return the requested repository access list.", 502);
    const batch = result[field] as T[];
    items.push(...batch);
    if (batch.length < 100) return { items, truncated: false };
  }
  return { items, truncated: true };
}
