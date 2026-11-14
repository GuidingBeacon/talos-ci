import "dotenv/config";
import "./instrumentation.js";
import express from "express";
import cookieParser from "cookie-parser";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { db } from "./db.js";
import { HttpError } from "./errors.js";
import { clearSession, createSession, githubOAuthCallback, oauthConfigured, readSessionCookie, requireUser } from "./auth.js";
import { createAppJwt, githubGet, githubPages, GitHubError, type Json } from "./github.js";
import {
  addAudit,
  attachEventStream,
  dispatchWorkflow,
  getProjectToken,
  getRunDetails,
  installReconciliation,
  installationToken,
  performRunAction,
  prepareDispatchPullRequest,
  processWebhook,
  projectFromDb,
  refreshProject,
  type ProjectRow,
} from "./integrations.js";
import { parseRepositoryUrl } from "../shared/repository.js";
import { applicationBuildId, applicationVersion } from "../shared/application.js";
import type { WorkflowDefinition } from "../shared/workflow.js";

import { accountRoutes } from "./account-routes.js";
import { aiRoutes } from "./ai-routes.js";
import { debugRoutes } from "./debug-routes.js";
import { writeLog } from "./logging.js";
import { appOrigin, canConfigureLocally, githubAppConfigured, githubSetting, installUrl, oauthCallbackUrl } from "./configuration.js";
import { accessibleProjects, listWorkspaces, ownedWorkspace, workspaceProjects, linkProject, unlinkProject } from "./workspaces.js";

export const app = express();
const port = Number(process.env.PORT ?? 3001);
const instanceId = randomUUID();
const repositoryAccessCache = new Map<string, { permissions: Json; expiresAt: number }>();

declare global {
  namespace Express {
    interface Request {
      project?: ProjectRow;
      repositoryPermissions?: Json;
    }
  }
}

app.use(cookieParser());
app.use((request, response, next) => {
  const requestId = randomUUID(), started = Date.now();
  response.locals.requestId = requestId;
  response.set("X-Request-Id", requestId);
  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    const status = response.writableFinished ? response.statusCode : 499;
    if (request.path.startsWith("/api/debug") && status < 400) return;
    writeLog(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "http", `${request.method} ${request.path}`, { requestId, status, durationMs: Date.now() - started });
  };
  response.on("finish", record); response.on("close", record);
  next();
});
app.use((request, response, next) => {
  response.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (request.path.startsWith("/api/") || request.path.startsWith("/auth/") || request.path === "/events" || request.path === "/hello") response.set("Cache-Control", "no-store");
  if (process.env.NODE_ENV === "production") {
    response.set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://github.com");
  }
  next();
});
app.use(express.json({
  limit: "1mb",
  verify: (request, _response, buffer) => {
    (request as typeof request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
  },
}));

app.use((request, response, next) => {
  const origin = request.get("Origin");
  if ((request.path.startsWith("/api/") || request.path === "/auth/logout") && !["GET", "HEAD", "OPTIONS"].includes(request.method) && origin && origin !== appOrigin()) {
    response.status(403).json({ error: "Send changes from the Talos application.", code: "ORIGIN_DENIED" }); return;
  }
  next();
});
app.use(accountRoutes);
app.use(aiRoutes);
app.use(debugRoutes);

function consumeOAuthState(value: string | undefined, cookieValue: string | undefined): { code_verifier: string | null } | undefined {
  if (!value || !cookieValue || value !== cookieValue) return undefined;
  return db.prepare("DELETE FROM oauth_states WHERE state=? AND expires_at>? RETURNING code_verifier").get(value, new Date().toISOString()) as { code_verifier: string | null } | undefined;
}

function frontendRedirect(result: string): string {
  const target = new URL("/", appOrigin());
  target.searchParams.set("connection", result);
  return target.toString();
}

function projectForUser(id: string, login: string, workspaceId?: string) {
  const workspace = ownedWorkspace(login, workspaceId);
  return db.prepare("SELECT p.* FROM projects p JOIN workspace_projects wp ON wp.project_id=p.id WHERE p.id=? AND wp.workspace_id=?").get(id, workspace.id) as ReturnType<typeof projectFromDb>;
}

function requireProject(request: express.Request, response: express.Response) {
  const id = request.params.projectId;
  const project = typeof id === "string" && request.user ? projectForUser(id, request.user.login, request.get("X-Workspace-Id")) : undefined;
  if (!project) {
    response.status(404).json({ error: "Project not found or you do not have access to it.", code: "PROJECT_NOT_FOUND" });
    return undefined;
  }
  return project;
}

async function requireProjectAccess(request: express.Request, response: express.Response, next: express.NextFunction): Promise<void> {
  const project = requireProject(request, response);
  if (!project || !request.user) return;
  const key = `${request.user.sessionId}:${project.id}`;
  const cached = repositoryAccessCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    request.project = project;
    request.repositoryPermissions = cached.permissions;
    next();
    return;
  }
  try {
    const repository = await githubGet<Json>(request.user.accessToken, `/repos/${project.full_name}`);
    const permissions = repository.permissions as Json | undefined;
    if (permissions?.pull !== true && permissions?.push !== true && permissions?.admin !== true && permissions?.maintain !== true) {
      response.status(403).json({ error: `Your GitHub account no longer has read access to ${project.full_name}. Restore repository access or remove this project.`, code: "REPOSITORY_ACCESS_REVOKED" });
      return;
    }
    const granted = permissions ?? {};
    repositoryAccessCache.set(key, { permissions: granted, expiresAt: Date.now() + 30_000 });
    request.project = project;
    request.repositoryPermissions = granted;
    next();
  } catch (error) {
    if (error instanceof GitHubError && error.status === 401) {
      clearSession(response, request);
      response.status(401).json({ error: "GitHub authorization has expired or been revoked. Connect GitHub again.", code: "GITHUB_AUTH_REVOKED" });
      return;
    }
    next(error);
  }
}

function safeError(error: unknown): { status: number; message: string; code?: string } {
  if (error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") return { status: 400, message: "Send a valid JSON request body.", code: "INVALID_JSON" };
  if (error instanceof GitHubError) {
    const status = error.status === 401 ? 401 : error.status === 403 ? 403 : error.status === 404 ? 404 : 502;
    return {
      status,
      message: error.message,
      code: error.status === 403 ? "GITHUB_PERMISSION_OR_RATE_LIMIT" : error.status === 404 ? "GITHUB_RESOURCE_NOT_FOUND" : "GITHUB_API_ERROR",
    };
  }
  if (error instanceof HttpError) return { status: error.status, message: error.message, code: error.code };
  if (error instanceof Error) {
    return { status: 500, message: "An unexpected server error occurred." };
  }
  return { status: 500, message: "An unexpected server error occurred." };
}

app.get("/auth/status", (request, response) => {
  const sessionId = readSessionCookie(request.cookies?.relay_session);
  const session = sessionId
    ? db.prepare("SELECT login FROM sessions WHERE id = ? AND expires_at > ?").get(sessionId, new Date().toISOString()) as { login: string } | undefined
    : undefined;
  response.json({
    connected: Boolean(session),
    login: session?.login ?? null,
    oauthConfigured: oauthConfigured(),
    appConfigured: githubAppConfigured(),
    installUrl: installUrl(),
    canConfigureLocally: canConfigureLocally(request),
  });
});

app.get("/healthz", (_request, response) => response.json({ status: "ok", service: "talos" }));
app.get(["/hello", "/api/version"], (_request, response) => response.set("Cache-Control", "no-store").json({ version: applicationVersion, timezone: "PST", buildId: applicationBuildId, instanceId }));

app.get("/auth/github", (request, response, next) => {
  if (!oauthConfigured()) {
    response.redirect(canConfigureLocally(request) ? `${appOrigin()}/setup/github?setup=required` : frontendRedirect("unavailable"));
    return;
  }
  try {
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    db.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").run(new Date().toISOString());
    db.prepare("INSERT INTO oauth_states (state, expires_at, code_verifier) VALUES (?, ?, ?)").run(state, new Date(Date.now() + 10 * 60_000).toISOString(), verifier);
    response.cookie("relay_oauth_state", state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 10 * 60_000,
    });
    const parameters = new URLSearchParams({ client_id: githubSetting("GITHUB_CLIENT_ID"), state, redirect_uri: oauthCallbackUrl(), code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", scope: "offline_access" });
    response.redirect(`https://github.com/login/oauth/authorize?${parameters.toString()}`);
  } catch (error) {
    next(error);
  }
});

app.get("/auth/github/callback", async (request, response) => {
  const state = typeof request.query.state === "string" ? request.query.state : undefined;
  const authorization = consumeOAuthState(state, request.cookies?.relay_oauth_state);
  if (!authorization) {
    response.redirect(frontendRedirect("expired"));
    return;
  }
  response.clearCookie("relay_oauth_state", { path: "/" });
  if (typeof request.query.code !== "string") {
    response.redirect(frontendRedirect("cancelled"));
    return;
  }
  try {
    const { login, token, ...credentials } = await githubOAuthCallback(request.query.code, authorization.code_verifier ?? undefined);
    await createSession(login, token, response, credentials);
    response.redirect(frontendRedirect("connected"));
  } catch {
    response.redirect(frontendRedirect("failed"));
  }
});

app.post("/auth/logout", (request, response) => {
  clearSession(response, request);
  response.status(204).end();
});

app.get("/api/bootstrap", requireUser, (request, response) => {
  const workspaces = listWorkspaces(request.user!.login);
  const requested = typeof request.query.workspace === "string" ? request.query.workspace : request.get("X-Workspace-Id");
  const workspace = workspaces.find((item) => item.id === requested) ?? workspaces[0] ?? null;
  const projects = (workspace ? workspaceProjects(request.user!.login, workspace.id) : []).map((project) => ({
    id: project.id, owner: project.owner, name: project.name, fullName: project.full_name,
    defaultBranch: project.default_branch, private: Boolean(project.private), permissions: JSON.parse(project.permissions_json) as Json,
    syncedAt: project.synced_at, sync: db.prepare("SELECT status, message, updated_at AS updatedAt FROM sync_state WHERE project_id=?").get(project.id),
  }));
  response.json({ user: request.user!.login, workspaces, workspace, projects });
});

app.post("/api/projects", requireUser, async (request, response, next) => {
  try {
    if (!githubAppConfigured()) {
      response.status(503).json({
        error: "Connect a GitHub App before adding a repository. The clone URL identifies the repository but does not grant access.",
        code: "GITHUB_APP_NOT_CONFIGURED",
        required: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_SLUG"],
      });
      return;
    }
    if (typeof request.body?.url !== "string") {
      response.status(400).json({ error: "Provide a repository clone URL.", code: "INVALID_REPOSITORY_URL" });
      return;
    }
    let repository: ReturnType<typeof parseRepositoryUrl>;
    try {
      repository = parseRepositoryUrl(request.body.url);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : "Repository URL is invalid.", code: "INVALID_REPOSITORY_URL" });
      return;
    }
    const workspace = ownedWorkspace(request.user!.login, request.get("X-Workspace-Id"));
    const userRepository = await githubGet<Json>(request.user!.accessToken, `/repos/${repository.fullName}`);
    const userPermissions = userRepository.permissions as Json | undefined;
    if (!["pull", "push", "admin", "maintain"].some((key) => userPermissions?.[key] === true)) throw new HttpError(403, "Your GitHub account does not have access to this repository.", "REPOSITORY_ACCESS_DENIED");
    let access: { id: number; permissions?: Json };
    try {
      access = await githubGet<{ id: number; permissions?: Json }>(createAppJwt(), `/repos/${repository.fullName}/installation`);
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404 && githubSetting("GITHUB_APP_SLUG")) {
        response.status(403).json({
          error: `No GitHub App installation was found for ${repository.fullName}. Install the App on this repository, then retry. The clone URL does not grant access.`,
          code: "APP_NOT_INSTALLED",
          installUrl: installUrl(),
          repository: { ...repository, private: userRepository.private === true },
        });
        return;
      }
      throw error;
    }
    const token = await installationToken(access.id);
    const metadata = await githubGet<Json>(token, `/repos/${repository.fullName}`);
    const fullName = typeof metadata.full_name === "string" ? metadata.full_name : repository.fullName;
    const id = fullName.toLowerCase();
    const permissions = access.permissions ?? {};
    const added = db.prepare(`
      INSERT INTO projects (id, owner, name, full_name, installation_id, default_branch, private, permissions_json, added_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET installation_id=excluded.installation_id, default_branch=excluded.default_branch,
      full_name=excluded.full_name, private=excluded.private, permissions_json=excluded.permissions_json
    `).run(
      id,
      repository.owner,
      repository.name,
      fullName,
      access.id,
      typeof metadata.default_branch === "string" ? metadata.default_branch : "main",
      metadata.private === true ? 1 : 0,
      JSON.stringify(permissions),
      request.user!.login,
      new Date().toISOString(),
    );
    linkProject(request.user!.login, workspace.id, id);
    const project = projectFromDb(id);
    if (!project) throw new Error("Project record could not be created.");
    addAudit(id, request.user!.login, "project.add", repository.fullName, { repository: repository.fullName });
    let syncWarning: string | undefined;
    try {
      await refreshProject(project, "project-added");
    } catch (error) {
      syncWarning = error instanceof Error ? error.message : "Initial synchronization failed.";
    }
    response.status(added.changes ? 201 : 200).json({
      project: { id, fullName: repository.fullName, defaultBranch: project.default_branch, private: Boolean(project.private) },
      syncWarning,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/projects/:projectId", requireUser, requireProjectAccess, (request, response) => {
  const project = requireProject(request, response);
  if (!project) return;
  const sync = db.prepare("SELECT status, message, updated_at AS updatedAt FROM sync_state WHERE project_id = ?").get(project.id);
  response.json({
    id: project.id,
    fullName: project.full_name,
    defaultBranch: project.default_branch,
    private: Boolean(project.private),
    permissions: JSON.parse(project.permissions_json) as Json,
    syncedAt: project.synced_at,
    sync,
  });
});

app.post("/api/projects/:projectId/sync", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  try {
    await refreshProject(project, "manual-sync");
    response.status(202).json({ status: "connected", syncedAt: new Date().toISOString() });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/projects/:projectId", requireUser, (request, response) => {
  const project = requireProject(request, response);
  if (!project) return;
  addAudit(project.id, request.user!.login, "project.remove", project.full_name);
  const workspace = ownedWorkspace(request.user!.login, request.get("X-Workspace-Id"));
  unlinkProject(request.user!.login, workspace.id, project.id);
  response.status(204).end();
});

app.get("/api/projects/:projectId/workflows", requireUser, requireProjectAccess, (request, response) => {
  const project = requireProject(request, response);
  if (!project) return;
  const workflows = db.prepare("SELECT definition_json AS definition FROM workflows WHERE project_id = ? ORDER BY name").all(project.id) as { definition: string }[];
  response.json(workflows.map((row) => JSON.parse(row.definition) as WorkflowDefinition));
});

app.get("/api/projects/:projectId/runs", requireUser, requireProjectAccess, (request, response) => {
  const project = requireProject(request, response);
  if (!project) return;
  const query = typeof request.query.q === "string" ? request.query.q.trim().toLowerCase() : "";
  const status = typeof request.query.status === "string" ? request.query.status : "";
  const branch = typeof request.query.branch === "string" ? request.query.branch.toLowerCase() : "";
  const range = typeof request.query.range === "string" ? request.query.range : "";
  const rangeDuration: Record<string, number> = { "24h": 24 * 60 * 60_000, "7d": 7 * 24 * 60 * 60_000, "30d": 30 * 24 * 60 * 60_000 };
  const cutoff = rangeDuration[range] ? Date.now() - rangeDuration[range] : undefined;
  const runs = db.prepare("SELECT run_json AS run FROM runs WHERE project_id = ? ORDER BY json_extract(run_json, '$.run_number') DESC LIMIT 500").all(project.id) as { run: string }[];
  const visible = runs.map(({ run }) => JSON.parse(run) as Json).filter((run) => {
    const pullRequests = Array.isArray(run.pull_requests) ? run.pull_requests.map((pull) => (pull as Json).number).join(" ") : "";
    const text = [run.name, run.head_branch, run.head_sha, run.event, pullRequests, run.actor && (run.actor as Json).login].join(" ").toLowerCase();
    return (!query || text.includes(query))
      && (!status || run.status === status || run.conclusion === status)
      && (!branch || String(run.head_branch ?? "").toLowerCase().includes(branch))
      && (cutoff === undefined || new Date(String(run.created_at ?? 0)).getTime() >= cutoff);
  });
  response.json(visible);
});

app.get("/api/projects/:projectId/runs/:runId", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  const runId = Number(request.params.runId);
  if (!Number.isSafeInteger(runId) || runId < 1) {
    response.status(400).json({ error: "Run ID must be a positive integer." });
    return;
  }
  try {
    response.json(await getRunDetails(project, runId));
  } catch (error) {
    next(error);
  }
});

app.get("/api/projects/:projectId/branches", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  try {
    const token = await getProjectToken(project);
    const branches = await githubPages<Json>(token, `/repos/${project.full_name}/branches`);
    response.json(branches.map((branch) => branch.name).filter((name): name is string => typeof name === "string"));
  } catch (error) {
    next(error);
  }
});

app.get("/api/projects/:projectId/environments", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  try {
    const token = await getProjectToken(project);
    const result = await githubGet<{ environments: Json[] }>(token, `/repos/${project.full_name}/environments?per_page=100`);
    response.json((result.environments ?? []).map((environment) => environment.name).filter((name): name is string => typeof name === "string"));
  } catch (error) {
    next(error);
  }
});

app.get("/api/projects/:projectId/pulls", requireUser, requireProjectAccess, (request, response) => {
  const project = requireProject(request, response);
  if (!project) return;
  const pulls = db.prepare("SELECT pr_json AS pr, checks_json AS checks FROM pull_requests WHERE project_id = ? ORDER BY number DESC").all(project.id) as { pr: string; checks: string }[];
  response.json(pulls.map(({ pr, checks }) => ({ ...JSON.parse(pr) as Json, checks: JSON.parse(checks) as Json[] })));
});

app.get("/api/projects/:projectId/activity", requireUser, requireProjectAccess, (request, response) => {
  const project = requireProject(request, response);
  if (!project) return;
  const audit = db.prepare("SELECT actor, action, target, details_json AS details, created_at AS createdAt FROM audit_log WHERE project_id = ? ORDER BY id DESC LIMIT 50").all(project.id) as { actor: string; action: string; target: string; details: string; createdAt: string }[];
  const recentRuns = db.prepare("SELECT run_json AS run FROM runs WHERE project_id = ? ORDER BY updated_at DESC LIMIT 15").all(project.id) as { run: string }[];
  const repositoryEvents = db.prepare("SELECT actor, action, target, url, happened_at AS createdAt FROM repository_activity WHERE project_id = ? ORDER BY happened_at DESC LIMIT 50").all(project.id) as { actor: string; action: string; target: string; url: string | null; createdAt: string }[];
  const events = recentRuns.map(({ run }) => {
    const item = JSON.parse(run) as Json;
    return {
      actor: typeof (item.actor as Json | undefined)?.login === "string" ? (item.actor as Json).login : "GitHub",
      action: `${String(item.name ?? "Workflow")} ${String(item.conclusion ?? item.status ?? "updated")}`,
      target: `Run #${String(item.run_number ?? item.id)}`,
      createdAt: item.updated_at ?? item.created_at,
      source: "GitHub Actions",
      url: item.html_url,
    };
  });
  response.json([
    ...events,
    ...repositoryEvents.map((entry) => ({ ...entry, source: "GitHub" })),
    ...audit.map((entry) => ({ ...entry, details: JSON.parse(entry.details) as Json, source: "Platform" })),
  ].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 50));
});

app.post("/api/projects/:projectId/workflows/:workflowId/dispatch", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  const { ref, inputs } = request.body ?? {};
  if (typeof ref !== "string" || !ref.trim() || typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) {
    response.status(400).json({ error: "Choose a branch or ref and provide workflow input values." });
    return;
  }
  if (Object.values(inputs as Json).some((value) => typeof value !== "string" && typeof value !== "boolean")) {
    response.status(400).json({ error: "Workflow input values must be text or booleans." });
    return;
  }
  const workflowId = request.params.workflowId;
  if (typeof workflowId !== "string") {
    response.status(400).json({ error: "Workflow ID must be a single value." });
    return;
  }
  try {
    await assertUserCanWrite(request.repositoryPermissions);
    await dispatchWorkflow(project, workflowId, ref, inputs as Record<string, string | boolean>, request.user!.login);
    response.status(202).json({ status: "dispatched", message: "GitHub accepted the workflow dispatch. Reconciliation will attach its run as soon as GitHub publishes it." });
  } catch (error) {
    next(error);
  }
});

app.post("/api/projects/:projectId/workflows/:workflowId/prepare-dispatch-pr", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  const workflowId = request.params.workflowId;
  if (typeof workflowId !== "string") {
    response.status(400).json({ error: "Workflow ID must be a single value." });
    return;
  }
  try {
    await assertUserCanWrite(request.repositoryPermissions);
    response.status(201).json(await prepareDispatchPullRequest(project, workflowId, request.user!.login));
  } catch (error) {
    next(error);
  }
});

app.post("/api/projects/:projectId/runs/:runId/:action", requireUser, requireProjectAccess, async (request, response, next) => {
  const project = requireProject(request, response);
  if (!project) return;
  const action = request.params.action;
  if (action !== "cancel" && action !== "rerun" && action !== "rerun-failed") {
    response.status(404).json({ error: "Unsupported workflow run action." });
    return;
  }
  try {
    await assertUserCanWrite(request.repositoryPermissions);
    const runId = Number(request.params.runId);
    if (!Number.isSafeInteger(runId) || runId < 1) {
      response.status(400).json({ error: "Run ID must be a positive integer." });
      return;
    }
    await performRunAction(project, runId, action, request.user!.login);
    response.status(202).json({ status: "accepted" });
  } catch (error) {
    next(error);
  }
});

function assertUserCanWrite(permissions: Json | undefined): void {
  if (permissions?.push !== true && permissions?.admin !== true && permissions?.maintain !== true) {
    throw new HttpError(403, "Your GitHub account does not have write access to this repository. Ask a repository administrator for write permission; no action was sent.", "GITHUB_WRITE_ACCESS_REQUIRED");
  }
}

app.get("/events", requireUser, async (request, response, next) => {
  try {
    const projects = accessibleProjects(request.user!.login);
    const accessible: string[] = [];
    for (const project of projects) {
      try {
        const repository = await githubGet<Json>(request.user!.accessToken, `/repos/${project.full_name}`);
        const permissions = repository.permissions as Json | undefined;
        if (permissions?.pull === true || permissions?.push === true || permissions?.admin === true || permissions?.maintain === true) accessible.push(project.id);
      } catch (error) {
        if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) continue;
        throw error;
      }
    }
    attachEventStream(response, accessible);
  } catch (error) {
    next(error);
  }
});

app.post("/webhooks/github", async (request, response, next) => {
  const rawBody = (request as typeof request & { rawBody?: Buffer }).rawBody;
  const deliveryId = request.header("x-github-delivery");
  const eventName = request.header("x-github-event");
  const signature = request.header("x-hub-signature-256");
  if (!rawBody || !deliveryId || !eventName || !signature) {
    response.status(400).json({ error: "Webhook requires a raw body and GitHub delivery/signature headers." });
    return;
  }
  try {
    const status = await processWebhook({ deliveryId, eventName, signature, rawBody });
    response.status(status === "duplicate" ? 202 : 202).json({ status });
  } catch (error) {
    next(error);
  }
});

app.use("/api", (_request, response) => response.status(404).json({ error: "API route not found." }));

if (process.env.NODE_ENV === "production") {
  const webPath = resolve(process.cwd(), "dist");
  app.get(["/debug", "/debug/", "/debug.html"], (_request, response) => { response.set("Cache-Control", "no-store"); response.sendFile(resolve(webPath, "debug.html")); });
  app.use(express.static(webPath, { index: false, maxAge: "1h" }));
  app.get(/.*/, (_request, response) => { response.set("Cache-Control", "no-store"); response.sendFile(resolve(webPath, "index.html")); });
}

app.use((error: unknown, request: express.Request, response: express.Response, _next: express.NextFunction) => {
  const result = safeError(error);
  if (error instanceof GitHubError && error.status === 401 && request.user) clearSession(response, request);
  if (result.status >= 500) console.error("Request failed", { requestId: response.locals.requestId, method: request.method, path: request.path, error, code: result.code });
  response.status(result.status).json({ error: result.message, ...(result.code ? { code: result.code } : {}) });
});

if (process.env.NODE_ENV !== "test") app.listen(port, () => {
  console.log(`Talos server listening on http://localhost:${port}`);
  installReconciliation();
});
