import { Router } from "express";
import { randomBytes } from "node:crypto";
import { db } from "./db.js";
import { HttpError } from "./errors.js";
import { appOrigin, configurationStatus, githubAppConfigured, githubSetting, requireConfigurationAccess, saveConfiguration, validateConfiguration } from "./configuration.js";
import { createAppJwt, githubGet, type Json } from "./github.js";
import { requireUser } from "./auth.js";
import { clearInstallationTokens } from "./integrations.js";
import { createWorkspace, listWorkspaces, ownedWorkspace, workspaceName } from "./workspaces.js";
import { githubAccess } from "./github-access.js";
import { APP_NAME, APP_TAGLINE } from "../shared/branding.js";

export const accountRoutes = Router();
accountRoutes.get("/api/settings/github", (request, response) => response.json(configurationStatus(request)));

function applyConfiguration(values: Parameters<typeof saveConfiguration>[0]): void {
  const identityChanged = (values.GITHUB_APP_ID && values.GITHUB_APP_ID !== githubSetting("GITHUB_APP_ID")) || (values.GITHUB_CLIENT_ID && values.GITHUB_CLIENT_ID !== githubSetting("GITHUB_CLIENT_ID"));
  saveConfiguration(values);
  clearInstallationTokens();
  db.prepare("DELETE FROM configuration_states").run();
  if (identityChanged) {
    db.prepare("DELETE FROM sessions").run();
    db.prepare("DELETE FROM oauth_states").run();
  }
}

accountRoutes.put("/api/settings/github", async (request, response) => {
  requireConfigurationAccess(request);
  const values = validateConfiguration(request.body);
  const verified = await githubGet<{ id: number; slug: string; client_id: string }>(createAppJwt({ appId: values.GITHUB_APP_ID ?? githubSetting("GITHUB_APP_ID"), privateKey: values.GITHUB_APP_PRIVATE_KEY ?? githubSetting("GITHUB_APP_PRIVATE_KEY") }), "/app");
  if (String(verified.id) !== (values.GITHUB_APP_ID ?? githubSetting("GITHUB_APP_ID")) || verified.slug !== (values.GITHUB_APP_SLUG ?? githubSetting("GITHUB_APP_SLUG"))) throw new HttpError(400, "The App ID, slug, and private key must belong to the same GitHub App.");
  if (verified.client_id !== (values.GITHUB_CLIENT_ID ?? githubSetting("GITHUB_CLIENT_ID"))) throw new HttpError(400, "Use the OAuth client ID from this same GitHub App.");
  applyConfiguration(values);
  response.json(configurationStatus(request));
});

accountRoutes.post("/api/settings/github/manifest", (request, response) => {
  requireConfigurationAccess(request);
  if (githubAppConfigured()) throw new HttpError(409, "A GitHub App is already connected. Update its credentials or manage its installation in Settings.");
  const state = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM configuration_states WHERE expires_at<=?").run(new Date().toISOString());
  db.prepare("INSERT INTO configuration_states(state, expires_at) VALUES (?, ?)").run(state, new Date(Date.now() + 60 * 60_000).toISOString());
  response.cookie("relay_manifest_state", state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/auth/github/manifest", maxAge: 60 * 60_000 });
  const status = configurationStatus(request);
  const name = typeof request.body?.name === "string" && request.body.name.trim() ? request.body.name.trim().slice(0, 60) : APP_NAME;
  response.json({ actionUrl: `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`, manifest: {
    name, url: appOrigin(), description: APP_TAGLINE,
    redirect_url: `${appOrigin()}/auth/github/manifest/callback`, callback_urls: [status.callbackUrl],
    setup_url: `${appOrigin()}/auth/github/installed`, setup_on_update: true, public: true,
    // GitHub validates supplied hook URLs even when active is false. Local setup
    // uses reconciliation, so omit the optional webhook configuration entirely.
    ...(status.webhooksReachable ? { hook_attributes: { url: status.webhookUrl, active: true } } : {}),
    default_permissions: { actions: "write", contents: "read", pull_requests: "read", checks: "read", metadata: "read" },
    default_events: status.webhooksReachable ? ["workflow_run", "workflow_job", "pull_request", "check_run", "check_suite", "push"] : [],
  } });
});

accountRoutes.get("/auth/github/manifest/callback", async (request, response) => {
  const state = typeof request.query.state === "string" ? request.query.state : "";
  const record = state && state === request.cookies?.relay_manifest_state
    ? db.prepare("DELETE FROM configuration_states WHERE state=? AND expires_at>? RETURNING state").get(state, new Date().toISOString()) : undefined;
  response.clearCookie("relay_manifest_state", { path: "/auth/github/manifest" });
  if (!record || typeof request.query.code !== "string" || githubAppConfigured()) { response.redirect(`${appOrigin()}/setup/github?setup=failed`); return; }
  try {
    const exchange = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(request.query.code)}/conversions`, { method: "POST", signal: AbortSignal.timeout(15_000), headers: { Accept: "application/vnd.github+json", "User-Agent": "Talos-CI", "X-GitHub-Api-Version": "2022-11-28" } });
    if (!exchange.ok) throw new Error("Manifest exchange failed");
    const app = await exchange.json() as Json;
    if (githubAppConfigured()) throw new Error("Another administrator has already configured the App");
    if (typeof app.id !== "number" || typeof app.slug !== "string" || typeof app.client_id !== "string" || typeof app.client_secret !== "string" || typeof app.pem !== "string" || (app.webhook_secret != null && typeof app.webhook_secret !== "string")) throw new Error("Incomplete app credentials");
    applyConfiguration(validateConfiguration({ GITHUB_APP_ID: String(app.id), GITHUB_APP_SLUG: app.slug, GITHUB_CLIENT_ID: app.client_id, GITHUB_CLIENT_SECRET: app.client_secret, GITHUB_APP_PRIVATE_KEY: app.pem, ...(typeof app.webhook_secret === "string" ? { GITHUB_WEBHOOK_SECRET: app.webhook_secret } : {}) }));
    response.redirect(`${appOrigin()}/setup/github?setup=connected`);
  } catch { response.redirect(`${appOrigin()}/setup/github?setup=failed`); }
});

accountRoutes.get("/auth/github/installed", (_request, response) => response.redirect(`${appOrigin()}/?installation=updated`));
accountRoutes.get("/api/workspaces", requireUser, (request, response) => response.json(listWorkspaces(request.user!.login)));
accountRoutes.post("/api/workspaces", requireUser, (request, response) => response.status(201).json({ workspace: createWorkspace(request.user!.login, request.body?.name) }));
accountRoutes.patch("/api/workspaces/:workspaceId", requireUser, (request, response) => {
  const workspace = ownedWorkspace(request.user!.login, String(request.params.workspaceId));
  const name = workspaceName(request.body?.name);
  db.prepare("UPDATE workspaces SET name=? WHERE id=? AND owner=?").run(name, workspace.id, request.user!.login);
  response.json({ workspace: { ...workspace, name } });
});
accountRoutes.get("/api/github/repositories", requireUser, async (request, response) => {
  if (!githubAppConfigured()) throw new HttpError(409, "Configure the GitHub App before choosing repositories.", "GITHUB_APP_NOT_CONFIGURED");
  response.json(await githubAccess(request.user!.login, request.user!.accessToken, request.get("X-Workspace-Id")));
});
