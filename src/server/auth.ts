import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { db, decryptSecret, encryptSecret } from "./db.js";
import { HttpError } from "./errors.js";
import { githubGet } from "./github.js";
import { githubSetting, oauthCallbackUrl } from "./configuration.js";

interface SessionRecord {
  id: string;
  login: string;
  token_ciphertext: string;
  expires_at: string;
  refresh_token_ciphertext: string | null;
  access_token_expires_at: string | null;
}
interface TokenResult { access_token: string; refresh_token?: string; expires_in?: number }
export interface OAuthCredentials { refreshToken?: string; expiresIn?: number }
const refreshes = new Map<string, Promise<SessionRecord>>();

declare global {
  namespace Express {
    interface Request { user?: { sessionId: string; login: string; accessToken: string } }
  }
}

function signature(id: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters.");
  return createHmac("sha256", secret).update(id).digest("base64url");
}

function setSessionCookie(response: Response, id: string): void {
  response.cookie("relay_session", `${id}.${signature(id)}`, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 7 * 24 * 60 * 60 * 1000 });
}

export function readSessionCookie(value?: string): string | undefined {
  if (!value) return undefined;
  const parts = value.split(".");
  if (parts.length !== 2) return undefined;
  const [id, supplied] = parts;
  if (!id || !supplied) return undefined;
  const expected = Buffer.from(signature(id));
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? id : undefined;
}

function tokenExpiry(seconds?: number): string | null {
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null;
}

export async function createSession(login: string, accessToken: string, response: Response, credentials: OAuthCredentials = {}): Promise<void> {
  const id = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO sessions (id, login, token_ciphertext, expires_at, refresh_token_ciphertext, access_token_expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, login, encryptSecret(accessToken), expiresAt, credentials.refreshToken ? encryptSecret(credentials.refreshToken) : null, tokenExpiry(credentials.expiresIn));
  setSessionCookie(response, id);
}

export function clearSession(response: Response, request: Request): void {
  const id = readSessionCookie(request.cookies?.relay_session);
  if (id) db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  response.clearCookie("relay_session", { path: "/" });
}

async function exchangeToken(fields: Record<string, string>, refreshing = false): Promise<TokenResult> {
  if (!oauthConfigured()) throw new HttpError(503, "Configure the GitHub App in Talos settings before signing in.", "GITHUB_OAUTH_NOT_CONFIGURED");
  let response: globalThis.Response;
  try {
    response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "Talos-CI" },
      body: JSON.stringify({ client_id: githubSetting("GITHUB_CLIENT_ID"), client_secret: githubSetting("GITHUB_CLIENT_SECRET"), ...fields }),
    });
  } catch { throw new HttpError(502, "Could not reach GitHub authorization. Try again shortly.", "GITHUB_OAUTH_UNAVAILABLE"); }
  const result = await response.json().catch(() => ({})) as Partial<TokenResult>;
  if (!response.ok || typeof result.access_token !== "string" || !result.access_token) {
    throw new HttpError(refreshing && response.status < 500 ? 401 : 502, refreshing ? "Your GitHub authorization expired. Sign in again." : "GitHub sign-in could not be completed. Check the App credentials and try again.", "GITHUB_OAUTH_EXCHANGE_FAILED");
  }
  return result as TokenResult;
}

async function refreshedSession(id: string): Promise<SessionRecord> {
  const existing = refreshes.get(id);
  if (existing) return existing;
  const pending = (async () => {
    const session = db.prepare("SELECT * FROM sessions WHERE id=? AND expires_at>?").get(id, new Date().toISOString()) as SessionRecord | undefined;
    if (!session) throw new HttpError(401, "Your session expired. Sign in again.");
    if (session.access_token_expires_at && new Date(session.access_token_expires_at).getTime() > Date.now() + 60_000) return session;
    if (!session.refresh_token_ciphertext) throw new HttpError(401, "Your GitHub authorization expired. Sign in again.");
    const result = await exchangeToken({ grant_type: "refresh_token", refresh_token: decryptSecret(session.refresh_token_ciphertext) }, true);
    session.token_ciphertext = encryptSecret(result.access_token);
    session.refresh_token_ciphertext = result.refresh_token ? encryptSecret(result.refresh_token) : session.refresh_token_ciphertext;
    session.access_token_expires_at = tokenExpiry(result.expires_in);
    db.prepare("UPDATE sessions SET token_ciphertext=?, refresh_token_ciphertext=?, access_token_expires_at=? WHERE id=?")
      .run(session.token_ciphertext, session.refresh_token_ciphertext, session.access_token_expires_at, id);
    return session;
  })();
  refreshes.set(id, pending);
  try { return await pending; } finally { refreshes.delete(id); }
}

export async function requireUser(request: Request, response: Response, next: NextFunction): Promise<void> {
  const id = readSessionCookie(request.cookies?.relay_session);
  if (!id) { response.status(401).json({ error: "Connect a GitHub account to continue.", code: "AUTH_REQUIRED" }); return; }
  let session = db.prepare("SELECT * FROM sessions WHERE id=? AND expires_at>?").get(id, new Date().toISOString()) as SessionRecord | undefined;
  if (!session) {
    response.clearCookie("relay_session", { path: "/" });
    response.status(401).json({ error: "Your GitHub session expired. Connect again to continue.", code: "SESSION_EXPIRED" }); return;
  }
  try {
    if (session.access_token_expires_at && new Date(session.access_token_expires_at).getTime() <= Date.now() + 60_000) session = await refreshedSession(id);
    request.user = { sessionId: id, login: session.login, accessToken: decryptSecret(session.token_ciphertext) };
    next();
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      clearSession(response, request);
      response.status(401).json({ error: error.message, code: "GITHUB_AUTH_REVOKED" });
    } else next(error);
  }
}

export async function githubOAuthCallback(code: string, verifier?: string): Promise<{ login: string; token: string } & OAuthCredentials> {
  const result = await exchangeToken({ code, redirect_uri: oauthCallbackUrl(), ...(verifier ? { code_verifier: verifier } : {}) });
  const user = await githubGet<{ login: string }>(result.access_token, "/user");
  if (typeof user.login !== "string" || !user.login) throw new HttpError(502, "GitHub did not return an account identity.");
  return { login: user.login, token: result.access_token, refreshToken: result.refresh_token, expiresIn: result.expires_in };
}

export function oauthConfigured(): boolean {
  return Boolean(githubSetting("GITHUB_CLIENT_ID") && githubSetting("GITHUB_CLIENT_SECRET"));
}
