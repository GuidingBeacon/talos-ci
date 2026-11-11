import { createPrivateKey, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { db, decryptSecret, encryptSecret } from "./db.js";
import { HttpError } from "./errors.js";
import type { GitHubConfigurationStatus } from "../shared/accounts.js";

export const githubKeys = ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET"] as const;
export type GitHubKey = typeof githubKeys[number];

export function githubSetting(key: GitHubKey): string {
  const row = db.prepare("SELECT ciphertext FROM github_configuration WHERE key = ?").get(key) as { ciphertext: string } | undefined;
  return row ? decryptSecret(row.ciphertext) : process.env[key] ?? "";
}

export function githubAppConfigured(): boolean {
  return Boolean(githubSetting("GITHUB_APP_ID") && githubSetting("GITHUB_APP_SLUG") && githubSetting("GITHUB_APP_PRIVATE_KEY"));
}

export function appOrigin(): string {
  return new URL(process.env.APP_URL ?? "http://localhost:5173").origin;
}

export function oauthCallbackUrl(): string {
  return process.env.GITHUB_CALLBACK_URL ?? `${appOrigin()}/auth/github/callback`;
}

export function installUrl(): string | null {
  const slug = githubSetting("GITHUB_APP_SLUG");
  return slug ? `https://github.com/apps/${encodeURIComponent(slug)}/installations/new` : null;
}

export function canConfigureLocally(request: Request): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const remote = request.socket.remoteAddress;
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote ?? "")) return false;
  const browserAddresses = [request.get("X-Talos-Client-Address"), request.get("X-Relay-Client-Address")];
  if (browserAddresses.some((address) => address && !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address))) return false;
  const host = request.hostname.toLowerCase();
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) return false;
  const origin = request.get("Origin");
  return !origin || origin === appOrigin();
}

export function requireConfigurationAccess(request: Request): void {
  const origin = request.get("Origin");
  if (origin && origin !== appOrigin()) throw new HttpError(403, "Open GitHub configuration from the Talos application.", "CONFIGURATION_ORIGIN_DENIED");
  if (canConfigureLocally(request)) return;
  const expected = process.env.TALOS_SETUP_TOKEN || process.env.RELAY_SETUP_TOKEN;
  const supplied = request.get("X-Talos-Setup-Token") || request.get("X-Relay-Setup-Token");
  const expectedBytes = Buffer.from(expected ?? "");
  const suppliedBytes = Buffer.from(supplied ?? "");
  if (!expected || expected.length < 24 || !supplied || expectedBytes.length !== suppliedBytes.length || !timingSafeEqual(expectedBytes, suppliedBytes)) {
    throw new HttpError(403, "App configuration requires this server’s administrator setup token. Ask the Talos administrator for access.", "CONFIGURATION_ACCESS_REQUIRED");
  }
}

export function configurationStatus(request: Request): GitHubConfigurationStatus {
  const origin = new URL(appOrigin());
  return {
    oauthConfigured: Boolean(githubSetting("GITHUB_CLIENT_ID") && githubSetting("GITHUB_CLIENT_SECRET")),
    appConfigured: githubAppConfigured(),
    appId: githubSetting("GITHUB_APP_ID"), appSlug: githubSetting("GITHUB_APP_SLUG"), clientId: githubSetting("GITHUB_CLIENT_ID"),
    clientSecretConfigured: Boolean(githubSetting("GITHUB_CLIENT_SECRET")),
    privateKeyConfigured: Boolean(githubSetting("GITHUB_APP_PRIVATE_KEY")),
    webhookSecretConfigured: Boolean(githubSetting("GITHUB_WEBHOOK_SECRET")),
    canConfigureLocally: canConfigureLocally(request),
    callbackUrl: oauthCallbackUrl(), webhookUrl: `${origin.origin}/webhooks/github`,
    webhooksReachable: origin.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname),
    installUrl: installUrl(),
  };
}

export function validateConfiguration(input: unknown): Partial<Record<GitHubKey, string>> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Provide GitHub App configuration.");
  const values: Partial<Record<GitHubKey, string>> = {};
  for (const key of githubKeys) {
    const value = (input as Record<string, unknown>)[key];
    if (value === undefined || value === "") continue; // Blank secret fields preserve the stored value.
    if (typeof value !== "string" || value.length > 25_000) throw new HttpError(400, `The ${key} field is invalid.`);
    values[key] = value.trim();
  }
  const effective = (key: GitHubKey) => values[key] ?? githubSetting(key);
  if (!/^\d+$/.test(effective("GITHUB_APP_ID"))) throw new HttpError(400, "Enter the numeric GitHub App ID.");
  if (!/^[a-zA-Z0-9-]+$/.test(effective("GITHUB_APP_SLUG"))) throw new HttpError(400, "Enter the GitHub App slug from its settings page.");
  if (!effective("GITHUB_CLIENT_ID") || !effective("GITHUB_CLIENT_SECRET")) throw new HttpError(400, "The GitHub OAuth client ID and client secret are required.");
  try {
    const key = createPrivateKey(effective("GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n"));
    if (key.asymmetricKeyType !== "rsa") throw new Error("RSA required");
  } catch { throw new HttpError(400, "Provide a valid RSA private key generated for this GitHub App."); }
  return values;
}

export function saveConfiguration(values: Partial<Record<GitHubKey, string>>): void {
  db.transaction(() => {
    const save = db.prepare("INSERT INTO github_configuration(key, ciphertext, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET ciphertext=excluded.ciphertext, updated_at=excluded.updated_at");
    for (const key of githubKeys) if (values[key]) save.run(key, encryptSecret(values[key]!), new Date().toISOString());
  })();
}
