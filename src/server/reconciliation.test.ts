import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

process.env.SESSION_SECRET = "test-only-session-secret-with-more-than-32-characters";
process.env.DATABASE_PATH = ":memory:";
process.env.GITHUB_APP_ID = "test-app-id";
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
process.env.GITHUB_APP_PRIVATE_KEY = privateKey;

const { db } = await import("./db.js");
const { dispatchWorkflow, refreshProject, attachEventStream } = await import("./integrations.js");
const { parseWorkflow } = await import("../shared/workflow.js");

test("a dispatch is sent once and its GitHub-created run is reconciled into storage", async (t) => {
  const originalFetch = globalThis.fetch;
  const unique = randomUUID();
  const projectId = `dispatch-test-${unique}`;
  const fullName = `talos-test-${unique}/repo`;
  const installationId = Math.floor(Math.random() * 1_000_000) + 1_000_000;
  const runId = Math.floor(Math.random() * 1_000_000_000) + 1_000_000;
  let dispatchCount = 0;
  let submittedBody: Record<string, unknown> | undefined;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === `/app/installations/${installationId}/access_tokens`) {
      return Response.json({ token: "short-lived-test-installation-token" });
    }
    if (url.pathname.endsWith("/actions/workflows/7/dispatches") && init?.method === "POST") {
      dispatchCount += 1;
      submittedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/actions/workflows") && init?.method !== "POST") {
      return Response.json({ workflows: [] });
    }
    if (url.pathname.endsWith("/actions/runs") && init?.method !== "POST") {
      return Response.json({ total_count: 1, workflow_runs: [{
        id: runId, run_number: 12, name: "CI", status: "queued", conclusion: null,
        head_branch: "main", head_sha: "1234567890", event: "workflow_dispatch",
        created_at: new Date().toISOString(), html_url: `https://github.com/${fullName}/actions/runs/${runId}`,
      }] });
    }
    if (url.pathname.endsWith("/pulls") && init?.method !== "POST") return Response.json([]);
    throw new Error(`Unexpected mock GitHub request: ${init?.method ?? "GET"} ${url.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    db.prepare("DELETE FROM audit_log WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  });

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO projects (id, owner, name, full_name, installation_id, default_branch, private, permissions_json, added_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, '{}', 'test-user', ?)
  `).run(projectId, fullName.split("/")[0], "repo", fullName, installationId, "main", now);
  const definition = parseWorkflow("name: CI\non:\n  workflow_dispatch:\n    inputs:\n      token:\n        type: string\n        required: true\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps: []", ".github/workflows/ci.yml");
  db.prepare("INSERT INTO workflows (project_id, workflow_id, path, name, definition_json, updated_at) VALUES (?, '7', ?, ?, ?, ?)")
    .run(projectId, definition.path, definition.name, JSON.stringify(definition), now);
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as Parameters<typeof dispatchWorkflow>[0];

  await dispatchWorkflow(project, "7", "main", { token: "do-not-store" }, "test-user");
  assert.equal(dispatchCount, 1);
  assert.deepEqual(submittedBody, { ref: "main", inputs: { token: "do-not-store" } });
  const persisted = db.prepare("SELECT run_json AS run FROM runs WHERE project_id = ? AND run_id = ?").get(projectId, runId) as { run: string } | undefined;
  assert.ok(persisted, "the dispatched run returned by GitHub should be persisted");
  assert.equal((JSON.parse(persisted.run) as { status: string }).status, "queued");
  const audit = db.prepare("SELECT details_json AS details FROM audit_log WHERE project_id = ? ORDER BY id DESC LIMIT 1").get(projectId) as { details: string };
  assert.equal(audit.details.includes("do-not-store"), false, "workflow input values must not be written to the audit log");
});

test("background reconciliation updates browser subscribers and reports synchronization failures", async (t) => {
  const originalFetch = globalThis.fetch;
  const projectId = `auto-sync-${randomUUID()}`;
  const fullName = `auto-sync-${randomUUID()}/repo`;
  const installationId = Math.floor(Math.random() * 1_000_000) + 2_000_000;
  const chunks: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    status() { return this; }, set() { return this; }, flushHeaders() {},
    write(chunk: string) { chunks.push(chunk); return true; },
  });
  let fail = false;
  globalThis.fetch = async (input): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === `/app/installations/${installationId}/access_tokens`) return Response.json({ token: "auto-sync-test-token" });
    if (url.pathname.endsWith("/actions/workflows")) return fail ? Response.json({ message: "Repository access was revoked." }, { status: 403 }) : Response.json({ workflows: [] });
    if (url.pathname.endsWith("/actions/runs")) return Response.json({ total_count: 1, workflow_runs: [{ id: 710, run_number: 1, name: "Build", status: "completed", conclusion: "success" }] });
    if (url.pathname.endsWith("/pulls")) return Response.json([]);
    throw new Error(`Unexpected mock GitHub request: ${url.pathname}`);
  };
  t.after(() => {
    response.emit("close");
    globalThis.fetch = originalFetch;
    db.prepare("DELETE FROM projects WHERE id=?").run(projectId);
  });
  db.prepare("INSERT INTO projects(id, owner, name, full_name, installation_id, default_branch, private, permissions_json, added_by, created_at) VALUES (?, ?, 'repo', ?, ?, 'main', 0, '{}', 'test-user', ?)")
    .run(projectId, fullName.split("/")[0], fullName, installationId, new Date().toISOString());
  const project = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId) as Parameters<typeof refreshProject>[0];
  attachEventStream(response as unknown as Parameters<typeof attachEventStream>[0], [projectId]);
  await refreshProject(project);
  assert.ok(chunks.some((chunk) => chunk.startsWith("event: reconciled\n")), "the scheduled refresh must publish the browser’s subscribed event name");
  assert.equal((db.prepare("SELECT status FROM sync_state WHERE project_id=?").get(projectId) as { status: string }).status, "connected");
  fail = true;
  await assert.rejects(refreshProject(project), /Repository access was revoked/);
  assert.ok(chunks.some((chunk) => chunk.startsWith("event: sync-error\n")), "background failures must also refresh the browser status panel");
  assert.equal((db.prepare("SELECT status FROM sync_state WHERE project_id=?").get(projectId) as { status: string }).status, "error");
  assert.equal((db.prepare("SELECT count(*) AS count FROM runs WHERE project_id=?").get(projectId) as { count: number }).count, 1, "a failed synchronization retains the prior snapshot");
});

test("open pull request snapshots remove merged entries, preserve other repositories, and survive failed refreshes", async (t) => {
  const originalFetch = globalThis.fetch;
  const projectId = `pull-sync-${randomUUID()}`, otherId = `other-pull-sync-${randomUUID()}`;
  const fullName = `pull-sync-${randomUUID()}/repo`;
  const installationId = Math.floor(Math.random() * 1_000_000) + 3_000_000;
  let phase: "initial" | "merged" | "failed" | "empty" = "initial";
  const pull = (number: number, title: string) => ({ number, state: "open", title, head: { sha: `head-${number}` } });
  globalThis.fetch = async (input): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === `/app/installations/${installationId}/access_tokens`) return Response.json({ token: "pull-sync-test-token" });
    if (url.pathname.endsWith("/actions/workflows")) return Response.json({ workflows: [] });
    if (url.pathname.endsWith("/actions/runs")) return Response.json({ total_count: 0, workflow_runs: [] });
    if (url.pathname.endsWith("/pulls")) {
      assert.equal(url.searchParams.get("state"), "open");
      return Response.json(phase === "initial" ? [pull(1, "To be merged"), pull(2, "Still open")]
        : phase === "merged" ? [pull(2, "Updated open PR")] : phase === "failed" ? [pull(3, "New open PR")] : []);
    }
    if (url.pathname.endsWith("/check-runs")) return phase === "failed"
      ? Response.json({ message: "Could not read PR checks." }, { status: 403 })
      : Response.json({ check_runs: [{ name: "Build", conclusion: "success" }] });
    throw new Error(`Unexpected mock GitHub request: ${url.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    db.prepare("DELETE FROM projects WHERE id IN (?, ?)").run(projectId, otherId);
  });
  const create = db.prepare("INSERT INTO projects(id, owner, name, full_name, installation_id, default_branch, private, permissions_json, added_by, created_at) VALUES (?, 'test', 'repo', ?, ?, 'main', 0, '{}', 'test-user', ?)");
  create.run(projectId, fullName, installationId, new Date().toISOString());
  create.run(otherId, `${fullName}-other`, installationId + 1, new Date().toISOString());
  db.prepare("INSERT INTO pull_requests(project_id, number, pr_json, checks_json, updated_at) VALUES (?, 1, ?, '[]', ?)").run(otherId, JSON.stringify(pull(1, "Another repository")), new Date().toISOString());
  const project = db.prepare("SELECT * FROM projects WHERE id=?").get(projectId) as Parameters<typeof refreshProject>[0];
  const cached = () => db.prepare("SELECT number, pr_json, checks_json FROM pull_requests WHERE project_id=? ORDER BY number").all(projectId) as { number: number; pr_json: string; checks_json: string }[];
  await refreshProject(project);
  assert.deepEqual(cached().map((item) => item.number), [1, 2]);
  phase = "merged";
  await refreshProject(project);
  assert.deepEqual(cached().map((item) => item.number), [2], "a PR no longer returned as open must be removed");
  assert.equal(JSON.parse(cached()[0]!.pr_json).title, "Updated open PR");
  assert.equal(JSON.parse(cached()[0]!.checks_json)[0].conclusion, "success");
  const beforeFailure = cached();
  phase = "failed";
  await assert.rejects(refreshProject(project), /Could not read PR checks/);
  assert.deepEqual(cached(), beforeFailure, "failed check retrieval must not delete or partially replace the previous snapshot");
  phase = "empty";
  await refreshProject(project);
  assert.deepEqual(cached(), [], "a successful empty response clears the last closed or merged PR");
  assert.equal((db.prepare("SELECT count(*) AS count FROM pull_requests WHERE project_id=?").get(otherId) as { count: number }).count, 1);
});
