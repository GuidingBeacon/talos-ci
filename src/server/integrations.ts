import { createHmac, timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import type { Response } from "express";
import { db } from "./db.js";
import { HttpError } from "./errors.js";
import { writeLog } from "./logging.js";
import { githubAppConfigured, githubSetting } from "./configuration.js";
import { githubCollection, githubGet, githubPages, githubPost, githubPut, githubText, mintInstallationToken, type Json } from "./github.js";
import { addWorkflowDispatchTrigger, parseWorkflow, type WorkflowDefinition } from "../shared/workflow.js";

export interface ProjectRow {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  installation_id: number;
  default_branch: string;
  private: number;
  permissions_json: string;
  added_by: string;
  synced_at: string | null;
}

const tokens = new Map<number, { value: string; expiresAt: number }>();
export function clearInstallationTokens(): void { tokens.clear(); }
const streams = new Set<{ response: Response; projectIds: Set<string> }>();
const locks = new Set<string>();

function now(): string {
  return new Date().toISOString();
}

function stringField(record: Json | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function activityFromWebhook(eventName: string, body: Json): { action: string; actor: string; target: string; url: string | null; happenedAt: string } {
  const sender = body.sender as Json | undefined;
  const workflow = body.workflow_run as Json | undefined;
  const job = body.workflow_job as Json | undefined;
  const pull = body.pull_request as Json | undefined;
  const check = (body.check_run ?? body.check_suite) as Json | undefined;
  const action = stringField(body, "action");
  const actor = stringField(sender, "login") ?? stringField(workflow?.actor as Json | undefined, "login") ?? "GitHub";
  let description = eventName.replaceAll("_", " ");
  let target = eventName;
  let url: string | null = null;
  let happenedAt = stringField(body, "created_at") ?? now();
  if (eventName === "workflow_run" && workflow) {
    description = `Workflow ${action ?? stringField(workflow, "conclusion") ?? stringField(workflow, "status") ?? "updated"}`;
    target = `Run #${String(workflow.run_number ?? workflow.id ?? "unknown")}`;
    url = stringField(workflow, "html_url") ?? null;
    happenedAt = stringField(workflow, "updated_at") ?? happenedAt;
  } else if (eventName === "workflow_job" && job) {
    description = `Job ${action ?? stringField(job, "conclusion") ?? stringField(job, "status") ?? "updated"}`;
    target = stringField(job, "name")?.slice(0, 120) ?? `Run #${String(job.run_id ?? "unknown")}`;
    url = stringField(job, "html_url") ?? null;
    happenedAt = stringField(job, "completed_at") ?? stringField(job, "started_at") ?? happenedAt;
  } else if (eventName === "pull_request") {
    description = `Pull request ${action ?? "updated"}`;
    target = `PR #${String(pull?.number ?? body.number ?? "unknown")}`;
    url = stringField(pull, "html_url") ?? null;
    happenedAt = stringField(pull, "updated_at") ?? happenedAt;
  } else if (eventName.startsWith("check_") && check) {
    description = `Check ${action ?? stringField(check, "conclusion") ?? stringField(check, "status") ?? "updated"}`;
    target = stringField(check, "name")?.slice(0, 120) ?? `Check #${String(check.id ?? "unknown")}`;
    url = stringField(check, "html_url") ?? null;
    happenedAt = stringField(check, "completed_at") ?? stringField(check, "updated_at") ?? happenedAt;
  } else if (eventName === "push") {
    description = "Commit pushed";
    target = stringField(body, "ref")?.replace(/^refs\/heads\//, "").slice(0, 120) ?? "Branch";
    const after = stringField(body, "after");
    if (after && /^[0-9a-f]{7,40}$/i.test(after)) target += ` · ${after.slice(0, 7)}`;
    url = stringField(body, "compare") ?? null;
  }
  let safeUrl: string | null = null;
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && parsed.hostname === "github.com") safeUrl = parsed.toString();
    } catch {
      safeUrl = null;
    }
  }
  const parsedDate = new Date(happenedAt);
  return {
    action: description.slice(0, 160),
    actor: actor.slice(0, 100),
    target: target.slice(0, 160),
    url: safeUrl,
    happenedAt: Number.isNaN(parsedDate.getTime()) ? now() : parsedDate.toISOString(),
  };
}

export function publish(projectId: string, reason: string): void {
  const message = `event: ${reason}\ndata: ${JSON.stringify({ projectId, at: now() })}\n\n`;
  for (const stream of streams) {
    if (stream.projectIds.has(projectId)) stream.response.write(message);
  }
}

export function attachEventStream(response: Response, projectIds: string[]): void {
  response.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();
  const stream = { response, projectIds: new Set(projectIds) };
  streams.add(stream);
  response.write(`event: connected\ndata: ${JSON.stringify({ at: now() })}\n\n`);
  const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), 25_000);
  response.on("close", () => {
    clearInterval(heartbeat);
    streams.delete(stream);
  });
}

export function projectFromDb(id: string): ProjectRow | undefined {
  return db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

export async function installationToken(installationId: number): Promise<string> {
  const cached = tokens.get(installationId);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const token = await mintInstallationToken(installationId);
  tokens.set(installationId, { value: token, expiresAt: Date.now() + 50 * 60_000 });
  return token;
}

export async function syncProject(project: ProjectRow, reason = "sync"): Promise<void> {
  if (locks.has(project.id)) return;
  locks.add(project.id);
  const started = Date.now();
  writeLog("info", "sync", "Repository synchronization started", { repository: project.full_name, reason });
  db.prepare("INSERT INTO sync_state (project_id, status, message, updated_at) VALUES (?, 'syncing', NULL, ?) ON CONFLICT(project_id) DO UPDATE SET status='syncing', message=NULL, updated_at=excluded.updated_at").run(project.id, now());
  try {
    const token = await installationToken(project.installation_id);
    const workflowResponse = await githubGet<{ workflows: Json[] }>(token, `/repos/${project.full_name}/actions/workflows?per_page=100`);
    const workflowUpsert = db.prepare("INSERT INTO workflows (project_id, workflow_id, path, name, definition_json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, workflow_id) DO UPDATE SET path=excluded.path, name=excluded.name, definition_json=excluded.definition_json, updated_at=excluded.updated_at");
    for (const workflow of workflowResponse.workflows ?? []) {
      if (typeof workflow.id !== "number" || typeof workflow.path !== "string") continue;
      const source = await githubText(token, `/repos/${project.full_name}/contents/${workflow.path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(project.default_branch)}`);
      const definition = parseWorkflow(source, workflow.path);
      definition.id = String(workflow.id);
      workflowUpsert.run(project.id, String(workflow.id), workflow.path, definition.name, JSON.stringify(definition), now());
    }

    const { items: runs } = await githubCollection<Json>(token, `/repos/${project.full_name}/actions/runs`, "workflow_runs");
    const saveRun = db.prepare("INSERT INTO runs (project_id, run_id, run_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, run_id) DO UPDATE SET run_json=excluded.run_json, updated_at=excluded.updated_at");
    for (const run of runs.slice(0, 40)) {
      if (typeof run.id === "number") saveRun.run(project.id, run.id, JSON.stringify(run), now());
    }

    const pulls = await githubPages<Json>(token, `/repos/${project.full_name}/pulls?state=open`);
    const pullSnapshots: { number: number; pull: string; checks: string }[] = [];
    for (const pull of pulls.slice(0, 50)) {
      if (typeof pull.number !== "number") continue;
      const sha = (pull.head as Json | undefined)?.sha;
      let checks: unknown[] = [];
      if (typeof sha === "string") {
        const checkResponse = await githubGet<{ check_runs: Json[] }>(token, `/repos/${project.full_name}/commits/${sha}/check-runs?per_page=100`);
        checks = checkResponse.check_runs ?? [];
      }
      pullSnapshots.push({ number: pull.number, pull: JSON.stringify(pull), checks: JSON.stringify(checks) });
    }
    // The open-PR list is a snapshot: merged/closed PRs disappear from GitHub's
    // response. Fetch every retained PR's checks before replacing the cache.
    db.transaction(() => {
      db.prepare("DELETE FROM pull_requests WHERE project_id = ?").run(project.id);
      const savePull = db.prepare("INSERT INTO pull_requests (project_id, number, pr_json, checks_json, updated_at) VALUES (?, ?, ?, ?, ?)");
      const syncedAt = now();
      for (const snapshot of pullSnapshots) savePull.run(project.id, snapshot.number, snapshot.pull, snapshot.checks, syncedAt);
      db.prepare("UPDATE projects SET synced_at = ? WHERE id = ?").run(syncedAt, project.id);
      db.prepare("INSERT INTO sync_state (project_id, status, message, updated_at) VALUES (?, 'connected', NULL, ?) ON CONFLICT(project_id) DO UPDATE SET status='connected', message=NULL, updated_at=excluded.updated_at").run(project.id, syncedAt);
    })();
    writeLog("info", "sync", "Repository synchronization completed", { repository: project.full_name, reason, workflows: workflowResponse.workflows?.length ?? 0, runs: Math.min(runs.length, 40), openPullRequests: pullSnapshots.length, durationMs: Date.now() - started });
    publish(project.id, reason);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Synchronization failed unexpectedly.";
    writeLog("error", "sync", "Repository synchronization failed", { repository: project.full_name, reason, error, durationMs: Date.now() - started });
    db.prepare("INSERT INTO sync_state (project_id, status, message, updated_at) VALUES (?, 'error', ?, ?) ON CONFLICT(project_id) DO UPDATE SET status='error', message=excluded.message, updated_at=excluded.updated_at").run(project.id, message, now());
    publish(project.id, "sync-error");
    throw error;
  } finally {
    locks.delete(project.id);
  }
}

export async function refreshProject(project: ProjectRow, reason = "reconciled"): Promise<void> {
  await syncProject(project, reason);
}

export async function getProjectToken(project: ProjectRow): Promise<string> {
  return installationToken(project.installation_id);
}

export function listProjects(): ProjectRow[] {
  return db.prepare("SELECT * FROM projects ORDER BY full_name").all() as ProjectRow[];
}

export function addAudit(projectId: string | null, actor: string, action: string, target: string, details: Json = {}): void {
  db.prepare("INSERT INTO audit_log (project_id, actor, action, target, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(projectId, actor, action, target, JSON.stringify(details), now());
}

export async function processWebhook(input: {
  deliveryId: string;
  eventName: string;
  signature: string;
  rawBody: Buffer;
}): Promise<"duplicate" | "accepted"> {
  const secret = githubSetting("GITHUB_WEBHOOK_SECRET");
  if (!secret) throw new HttpError(503, "GITHUB_WEBHOOK_SECRET is not configured.", "WEBHOOK_NOT_CONFIGURED");
  const expected = `sha256=${createHmac("sha256", secret).update(input.rawBody).digest("hex")}`;
  const actualBytes = Buffer.from(input.signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) {
    throw new HttpError(401, "Invalid webhook signature.", "INVALID_WEBHOOK_SIGNATURE");
  }
  const insert = db.prepare("INSERT OR IGNORE INTO webhook_deliveries (delivery_id, event_name, received_at) VALUES (?, ?, ?)");
  const result = insert.run(input.deliveryId, input.eventName, now());
  if (result.changes === 0) return "duplicate";
  const body = JSON.parse(input.rawBody.toString("utf8")) as Json;
  const repository = body.repository as Json | undefined;
  const fullName = repository?.full_name;
  if (typeof fullName === "string") {
    const project = db.prepare("SELECT * FROM projects WHERE lower(full_name) = lower(?)").get(fullName) as ProjectRow | undefined;
    if (project) {
      const event = activityFromWebhook(input.eventName, body);
      db.prepare("INSERT OR IGNORE INTO repository_activity (delivery_id, project_id, event_name, action, actor, target, url, happened_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(input.deliveryId, project.id, input.eventName, event.action, event.actor, event.target, event.url, event.happenedAt);
      void refreshProject(project, "reconciled").catch((error: unknown) => {
        console.error("Webhook reconciliation failed", { project: project.full_name, message: error instanceof Error ? error.message : "Unknown error" });
      });
    }
  }
  return "accepted";
}

export function createWebhookDeliveryId(): string {
  return randomUUID();
}

export async function getRunDetails(project: ProjectRow, runId: number): Promise<Json> {
  const token = await getProjectToken(project);
  const [run, jobs] = await Promise.all([
    githubGet<Json>(token, `/repos/${project.full_name}/actions/runs/${runId}`),
    githubGet<{ jobs: Json[] }>(token, `/repos/${project.full_name}/actions/runs/${runId}/jobs?per_page=100`),
  ]);
  const actualAttemptCount = typeof run.run_attempt === "number" ? run.run_attempt : 1;
  const firstAttempt = Math.max(1, actualAttemptCount - 9);
  const attempts = await Promise.all(Array.from({ length: actualAttemptCount - firstAttempt + 1 }, async (_, index) => {
    const attempt = firstAttempt + index;
    if (attempt === actualAttemptCount) return { attempt, status: run.status, conclusion: run.conclusion };
    const previous = await githubGet<Json>(token, `/repos/${project.full_name}/actions/runs/${runId}/attempts/${attempt}`);
    return { attempt, status: previous.status, conclusion: previous.conclusion };
  }));
  return { run, jobs: jobs.jobs ?? [], attempts, attemptsTruncated: actualAttemptCount > 10 };
}

export async function dispatchWorkflow(
  project: ProjectRow,
  workflowId: string,
  ref: string,
  inputs: Record<string, string | boolean>,
  login: string,
): Promise<void> {
  const row = db.prepare("SELECT definition_json FROM workflows WHERE project_id = ? AND workflow_id = ?").get(project.id, workflowId) as { definition_json: string } | undefined;
  if (!row) throw new HttpError(409, "Workflow is not synchronized yet. Refresh the project and try again.", "WORKFLOW_NOT_SYNCED");
  const definition = JSON.parse(row.definition_json) as WorkflowDefinition;
  if (!definition.dispatchable) throw new HttpError(409, "This workflow does not declare workflow_dispatch and cannot be launched manually.", "WORKFLOW_NOT_DISPATCHABLE");
  const declaredNames = new Set(definition.inputs.map((field) => field.name));
  const unknownInput = Object.keys(inputs).find((key) => !declaredNames.has(key));
  if (unknownInput) throw new HttpError(400, `"${unknownInput}" is not a declared workflow_dispatch input.`, "UNKNOWN_WORKFLOW_INPUT");
  for (const field of definition.inputs) {
    const value = inputs[field.name];
    if (field.required && (value === undefined || value === "")) throw new HttpError(400, `The "${field.name}" input is required.`, "REQUIRED_WORKFLOW_INPUT");
    if (value !== undefined && field.type === "boolean" && typeof value !== "boolean") {
      throw new HttpError(400, `The "${field.name}" input must be true or false.`, "INVALID_WORKFLOW_INPUT");
    }
    if (value !== undefined && field.type !== "boolean" && typeof value !== "string") {
      throw new HttpError(400, `The "${field.name}" input must be text.`, "INVALID_WORKFLOW_INPUT");
    }
    if (field.type === "choice" && value !== undefined && !field.options?.includes(String(value))) {
      throw new HttpError(400, `Choose a valid option for "${field.name}".`, "INVALID_WORKFLOW_INPUT");
    }
  }
  const token = await getProjectToken(project);
  await githubPost(token, `/repos/${project.full_name}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`, { ref, inputs });
  addAudit(project.id, login, "workflow.dispatch", definition.name, { ref, inputNames: Object.keys(inputs) });
  await refreshProject(project, "dispatch");
}

export async function prepareDispatchPullRequest(project: ProjectRow, workflowId: string, login: string): Promise<{ number: number; url: string; branch: string }> {
  const row = db.prepare("SELECT definition_json AS definition, path FROM workflows WHERE project_id = ? AND workflow_id = ?")
    .get(project.id, workflowId) as { definition: string; path: string } | undefined;
  if (!row) throw new HttpError(409, "Workflow is not synchronized yet. Refresh the project and try again.", "WORKFLOW_NOT_SYNCED");
  const definition = JSON.parse(row.definition) as WorkflowDefinition;
  if (definition.dispatchable) throw new HttpError(409, "This workflow already supports manual dispatch.", "WORKFLOW_ALREADY_DISPATCHABLE");
  const token = await getProjectToken(project);
  const encodedPath = row.path.split("/").map(encodeURIComponent).join("/");
  const source = await githubText(token, `/repos/${project.full_name}/contents/${encodedPath}?ref=${encodeURIComponent(project.default_branch)}`);
  let updated: string;
  try {
    updated = addWorkflowDispatchTrigger(source);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "Workflow YAML could not be updated.", "INVALID_WORKFLOW_YAML");
  }
  const file = await githubGet<{ sha: string }>(token, `/repos/${project.full_name}/contents/${encodedPath}?ref=${encodeURIComponent(project.default_branch)}`);
  const ref = await githubGet<Json>(token, `/repos/${project.full_name}/git/ref/heads/${encodeURIComponent(project.default_branch)}`);
  const object = ref.object as Json | undefined;
  if (typeof object?.sha !== "string" || typeof file.sha !== "string") throw new HttpError(502, "GitHub did not return the base branch and workflow file revisions needed to prepare a review.", "GITHUB_REVISION_UNAVAILABLE");
  const branch = `talos/add-workflow-dispatch-${workflowId}-${randomUUID().slice(0, 8)}`;
  await githubPost(token, `/repos/${project.full_name}/git/refs`, { ref: `refs/heads/${branch}`, sha: object.sha });
  await githubPut(token, `/repos/${project.full_name}/contents/${encodedPath}`, {
    message: `Add manual dispatch to ${definition.name}`,
    content: Buffer.from(updated, "utf8").toString("base64"),
    sha: file.sha,
    branch,
  });
  const pull = await githubPost<Json>(token, `/repos/${project.full_name}/pulls`, {
    title: `Add manual dispatch to ${definition.name}`,
    head: branch,
    base: project.default_branch,
    body: `## Summary\n- Add the \`workflow_dispatch\` trigger to \`${row.path}\`.\n- Preserve the existing trigger declarations and workflow jobs.\n\nThis reviewable change lets an authorized user launch the workflow through Talos or GitHub Actions.`,
  });
  if (typeof pull.number !== "number" || typeof pull.html_url !== "string") {
    throw new HttpError(502, "GitHub created the branch but did not return the pull request details. Check the repository branches and open a PR manually if needed.", "PULL_REQUEST_RESPONSE_UNAVAILABLE");
  }
  addAudit(project.id, login, "workflow.prepare-dispatch-pr", definition.name, { branch, pullRequest: pull.number, path: row.path });
  return { number: pull.number, url: pull.html_url, branch };
}

export async function performRunAction(project: ProjectRow, runId: number, action: "cancel" | "rerun" | "rerun-failed", login: string): Promise<void> {
  const token = await getProjectToken(project);
  const suffix = action === "cancel" ? "cancel" : action === "rerun-failed" ? "rerun-failed-jobs" : "rerun";
  await githubPost(token, `/repos/${project.full_name}/actions/runs/${runId}/${suffix}`, {});
  addAudit(project.id, login, `run.${action}`, String(runId));
  await refreshProject(project, action);
}

export async function removeProject(project: ProjectRow): Promise<void> {
  db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
  tokens.delete(project.installation_id);
}

export function installReconciliation(): void {
  const poll = async (): Promise<void> => {
    if (!githubAppConfigured()) return;
    for (const project of listProjects()) {
      try {
        await refreshProject(project);
      } catch (error) {
        console.error("Scheduled reconciliation failed", { project: project.full_name, message: error instanceof Error ? error.message : "Unknown error" });
      }
    }
  };
  const timer = setInterval(() => void poll(), 60_000);
  timer.unref();
}
