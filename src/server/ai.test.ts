import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AIConfigurationStatus, AIAssistantAnswer } from "../shared/ai.js";

process.env.NODE_ENV = "test";
process.env.DATABASE_PATH = ":memory:";
process.env.SESSION_SECRET = "ai-test-session-key-at-least-thirty-two-characters";
process.env.APP_URL = "http://localhost:5173";
const { app } = await import("./index.js");
const { db, encryptSecret, decryptSecret } = await import("./db.js");

let server: Server;
let base: string;
let alice: string;
const realFetch = globalThis.fetch;
type ProviderCall = { url: URL; init?: RequestInit; body: Record<string, unknown> };
let providerCalls: ProviderCall[] = [];
let githubCalls: string[] = [];
let providerResponse: (() => Response) | undefined;
let githubAllowed = true;
const settings = { provider: "openai", model: "account-model", apiKey: "test-private-ai-key", enabled: true };

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === "api.github.com") {
      githubCalls.push(url.pathname);
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer alice-user-token");
      return Response.json({ permissions: { pull: githubAllowed } });
    }
    // No outbound traffic: even loopback-compatible providers are mocked.
    providerCalls.push({ url, init, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (providerResponse) return providerResponse();
    if (url.pathname.endsWith("/responses")) return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Observed: CI failed [2]. Inspect the GitHub logs." }] }] });
    if (url.pathname.endsWith("/messages")) return Response.json({ type: "message", content: [{ type: "text", text: "Anthropic answer" }] });
    return Response.json({ choices: [{ message: { content: "Compatible answer" } }] });
  };
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
});
after(async () => { globalThis.fetch = realFetch; await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); db.close(); });
beforeEach(() => {
  db.exec("DELETE FROM ai_configuration; DELETE FROM workspaces; DELETE FROM projects; DELETE FROM sessions;");
  providerCalls = []; githubCalls = []; providerResponse = undefined; githubAllowed = true;
  alice = session("alice");
});

function session(login: string): string {
  const id = randomBytes(24).toString("base64url");
  const signature = createHmac("sha256", process.env.SESSION_SECRET!).update(id).digest("base64url");
  db.prepare("INSERT INTO sessions(id, login, token_ciphertext, expires_at) VALUES (?, ?, ?, ?)").run(id, login, encryptSecret(`${login}-user-token`), new Date(Date.now() + 3600_000).toISOString());
  return `relay_session=${id}.${signature}`;
}
function call(path: string, cookie: string | undefined = alice, init: RequestInit = {}): Promise<Response> {
  return realFetch(`${base}${path}`, { ...init, redirect: "manual", headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers } });
}
function save(body: unknown = settings, cookie = alice) { return call("/api/settings/ai", cookie, { method: "PUT", body: JSON.stringify(body) }); }
function connection(body: unknown = settings) { return call("/api/settings/ai/test", alice, { method: "POST", body: JSON.stringify(body) }); }
function ask(body: unknown = { question: "Why did CI fail?", projectId: "acme/api", runId: 31 }, workspace = "alice-workspace") {
  return call("/api/assistant/answer", alice, { method: "POST", headers: { "X-Workspace-Id": workspace }, body: JSON.stringify(body) });
}
function repository(owner = "alice", id = "acme/api", workspace = "alice-workspace") {
  const now = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO workspaces(id,name,owner,created_at) VALUES (?,?,?,?)").run(workspace, `${owner} workspace`, owner, now);
  db.prepare("INSERT INTO projects(id,owner,name,full_name,installation_id,default_branch,private,permissions_json,added_by,created_at,synced_at) VALUES (?,?,?,?,1,'main',1,'{}',?,?,?)").run(id, id.split("/")[0], id.split("/")[1], id, owner, now, now);
  db.prepare("INSERT INTO workspace_projects(workspace_id,project_id,created_at) VALUES (?,?,?)").run(workspace, id, now);
  db.prepare("INSERT INTO runs(project_id,run_id,run_json,updated_at) VALUES (?,31,?,?)").run(id, JSON.stringify({ id: 31, run_number: 7, name: "CI", status: "completed", conclusion: "failure", head_branch: "main", head_sha: "abc123", event: "push", html_url: "https://untrusted.invalid/run", logs_url: "do-not-send-raw-log-url" }), now);
  db.prepare("INSERT INTO pull_requests(project_id,number,pr_json,checks_json,updated_at) VALUES (?,4,?,?,?)").run(id, JSON.stringify({ number: 4, title: "Fix CI", state: "open", mergeable: false, body: "private-body-excluded" }), JSON.stringify([{ name: "build", status: "completed", conclusion: "failure", output: { text: "private-check-output-excluded" } }]), now);
}

test("AI settings require a signed-in account and reject cross-origin mutations", async () => {
  assert.equal((await call("/api/settings/ai", "")).status, 401);
  assert.equal((await call("/api/settings/ai", "", { method: "PUT", body: JSON.stringify(settings) })).status, 401);
  assert.equal((await call("/api/settings/ai/test", "", { method: "POST", body: JSON.stringify(settings) })).status, 401);
  assert.equal((await call("/api/assistant/answer", "", { method: "POST", body: "{}" })).status, 401);
  assert.equal((await call("/api/settings/ai", alice, { method: "PUT", headers: { Origin: "https://untrusted.invalid" }, body: JSON.stringify(settings) })).status, 403);
  assert.equal(providerCalls.length, 0);
  assert.equal((await (await call("/api/settings/ai")).json() as AIConfigurationStatus).configured, false);
});

test("credentials are encrypted, never returned, and scoped to the account", async () => {
  const saved = await save();
  assert.equal(saved.status, 200);
  const status = await saved.json() as AIConfigurationStatus;
  assert.equal(status.provider, "openai");
  assert.equal(status.apiKeyConfigured, true);
  assert.equal(JSON.stringify(status).includes(settings.apiKey), false);
  const row = db.prepare("SELECT api_key_ciphertext FROM ai_configuration WHERE owner='alice'").get() as { api_key_ciphertext: string };
  assert.ok(!row.api_key_ciphertext.includes(settings.apiKey));
  assert.equal(decryptSecret(row.api_key_ciphertext), settings.apiKey);
  const bob = session("bob");
  assert.equal((await (await call("/api/settings/ai", bob)).json() as AIConfigurationStatus).configured, false);
  await save({ ...settings, apiKey: "bob-private-key" }, bob);
  await call("/api/settings/ai", bob, { method: "DELETE" });
  assert.equal((await (await call("/api/settings/ai")).json() as AIConfigurationStatus).configured, true);
  await call("/api/settings/ai", alice, { method: "DELETE" });
  assert.equal((await (await call("/api/settings/ai")).json() as AIConfigurationStatus).configured, false);
  assert.equal(providerCalls.length, 0, "saving and removal never contact a provider");
});

test("blank API keys preserve credentials only for the same provider and endpoint", async () => {
  await save();
  assert.equal((await save({ ...settings, model: "other-model", apiKey: "", enabled: false })).status, 200);
  await connection({ ...settings, apiKey: "" });
  assert.equal(new Headers(providerCalls[0]!.init?.headers).get("Authorization"), `Bearer ${settings.apiKey}`);
  assert.equal((await save({ ...settings, provider: "anthropic", apiKey: "" })).status, 400);
  await save({ ...settings, provider: "openai-compatible", baseUrl: "https://custom.example/v1", apiKey: "custom-key" });
  await connection({ ...settings, provider: "openai-compatible", baseUrl: "https://other.example/v1", apiKey: "" });
  assert.equal(new Headers(providerCalls.at(-1)!.init?.headers).has("Authorization"), false, "saved keys never follow an endpoint change");
});

test("provider settings validate models, credentials, protocols, and local endpoints", async () => {
  for (const body of [null, [], {}, { ...settings, provider: "unknown" }, { ...settings, model: "" }, { ...settings, model: "a\tb" }, { ...settings, model: "a".repeat(201) }, { ...settings, enabled: "yes" }, { ...settings, apiKey: "key\r\nheader" }, { ...settings, apiKey: "" }]) {
    assert.equal((await save(body)).status, 400);
  }
  for (const baseUrl of ["not-a-url", "ftp://provider.example/v1", "http://provider.example/v1", "https://key:secret@provider.example/v1", "https://provider.example/v1?key=secret", "https://provider.example/v1#fragment"]) {
    assert.equal((await save({ ...settings, provider: "openai-compatible", baseUrl })).status, 400);
  }
  for (const baseUrl of ["http://localhost:11434/v1/", "http://127.0.0.1:11434/v1", "http://[::1]:11434/v1", "https://provider.example/v1"]) {
    const result = await save({ ...settings, provider: "openai-compatible", baseUrl, apiKey: "" });
    assert.equal(result.status, 200);
    assert.equal((await result.json() as AIConfigurationStatus).apiKeyConfigured, false);
  }
  const result = await save({ ...settings, baseUrl: "https://untrusted.invalid/v1" });
  assert.equal((await result.json() as AIConfigurationStatus).baseUrl, "https://api.openai.com/v1", "cloud provider origins are fixed");
});

test("connection tests use unsaved values and each provider's request format", async () => {
  for (const provider of ["openai", "anthropic", "openai-compatible"]) {
    const result = await connection({ ...settings, provider, baseUrl: "http://localhost:11434/v1", model: "unsaved-model", apiKey: provider === "openai-compatible" ? "" : settings.apiKey });
    assert.equal(result.status, 200);
    const latest = providerCalls.at(-1)!;
    assert.equal(latest.body.model, "unsaved-model");
    assert.equal(latest.init?.redirect, "error");
    assert.ok(latest.init?.signal);
    if (provider === "openai") {
      assert.equal(latest.url.href, "https://api.openai.com/v1/responses");
      assert.equal(latest.body.store, false);
      assert.equal(latest.body.max_output_tokens, 256);
    } else if (provider === "anthropic") {
      assert.equal(latest.url.href, "https://api.anthropic.com/v1/messages");
      assert.equal(new Headers(latest.init?.headers).get("anthropic-version"), "2026-10-21");
      assert.equal(latest.body.max_tokens, 256);
    } else {
      assert.equal(latest.url.href, "http://localhost:11434/v1/chat/completions");
      assert.equal(new Headers(latest.init?.headers).has("Authorization"), false);
      assert.equal(latest.body.stream, false);
    }
  }
  assert.equal((await (await call("/api/settings/ai")).json() as AIConfigurationStatus).configured, false);
});

test("provider errors do not expose echoed credentials or sign the user out", async () => {
  for (const [status, expected] of [[401, 400], [403, 400], [429, 429], [500, 502]]) {
    providerResponse = () => Response.json({ error: `Rejected key ${settings.apiKey}` }, { status });
    const result = await connection();
    assert.equal(result.status, expected);
    assert.equal((await result.text()).includes(settings.apiKey), false);
    assert.equal(result.headers.has("set-cookie"), false);
  }
  providerResponse = () => { throw new Error(`Network failure ${settings.apiKey}`); };
  const result = await connection();
  assert.equal(result.status, 502);
  assert.equal((await result.text()).includes(settings.apiKey), false);
  assert.equal((await call("/api/settings/ai")).status, 200);
});

test("connection tests reject malformed success responses", async () => {
  for (const payload of [null, {}, [], { status: "failed", output: [] }, { error: { message: "bad" }, output: [] }]) {
    providerResponse = () => Response.json(payload);
    assert.equal((await connection()).status, 502);
  }
  providerResponse = () => new Response("not JSON", { headers: { "Content-Type": "application/json" } });
  assert.equal((await connection()).status, 502);
});

test("the assistant uses authorized cached summaries, canonical sources, and no credentials or raw logs", async () => {
  await save(); repository(); repository("bob", "secret/api", "bob-workspace");
  const result = await ask();
  assert.equal(result.status, 200);
  const answer = await result.json() as AIAssistantAnswer;
  assert.match(answer.answer, /CI failed/);
  assert.equal(answer.provider, "openai");
  assert.equal(answer.model, settings.model);
  assert.ok(answer.sources.some((source) => source.url === "https://github.com/acme/api/actions/runs/31"));
  assert.deepEqual(githubCalls, ["/repos/acme/api"]);
  const { body } = providerCalls[0]!;
  assert.match(String(body.instructions), /untrusted evidence/);
  assert.equal(body.max_output_tokens, 2048);
  const serialized = JSON.stringify(body);
  for (const excluded of [settings.apiKey, "alice-user-token", "secret/api", "do-not-send-raw-log-url", "private-body-excluded", "private-check-output-excluded", "untrusted.invalid"]) assert.ok(!serialized.includes(excluded), excluded);
  assert.match(serialized, /failure/);
  assert.match(serialized, /Raw logs/);
  assert.match(serialized, /selectedRunId/);
});

test("disabled or missing providers do not send assistant requests", async () => {
  assert.equal((await ask()).status, 409);
  await save({ ...settings, enabled: false }); repository();
  assert.equal((await ask()).status, 409);
  assert.equal(providerCalls.length, 0);
  assert.equal(githubCalls.length, 0);
});

test("foreign workspace, repository, run, and revoked access cannot reach the provider", async () => {
  await save(); repository(); repository("bob", "secret/api", "bob-workspace");
  assert.equal((await ask(undefined, "bob-workspace")).status, 404);
  assert.equal((await ask({ question: "Read it", projectId: "secret/api" })).status, 404);
  assert.equal((await ask({ question: "Read it", projectId: "acme/api", runId: 999 })).status, 404);
  assert.equal(githubCalls.length, 0);
  githubAllowed = false;
  assert.equal((await ask()).status, 403);
  assert.equal(providerCalls.length, 0);
});

test("questions and run selections are validated before provider calls", async () => {
  await save(); repository();
  for (const body of [{ question: "" }, { question: 5 }, { question: "a".repeat(4001) }, { question: "Hello", projectId: 3 }, { question: "Hello", runId: -1 }, { question: "Hello", runId: "31" }]) {
    assert.equal((await ask(body)).status, 400);
  }
  assert.equal(providerCalls.length, 0);
  assert.equal(githubCalls.length, 0);
});

test("answers from every provider are parsed as text and redact an echoed key", async () => {
  repository();
  for (const provider of ["anthropic", "openai-compatible"]) {
    await save({ ...settings, provider, baseUrl: "https://compatible.example/v1" });
    const result = await ask();
    assert.equal(result.status, 200);
    assert.match((await result.json() as AIAssistantAnswer).answer, /answer/);
  }
  await save();
  providerResponse = () => Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: `Do not expose ${settings.apiKey}` }] }] });
  assert.equal((await (await ask()).json() as AIAssistantAnswer).answer, "Do not expose [redacted]");
  providerResponse = () => Response.json({ status: "completed", output: [] });
  assert.equal((await ask()).status, 502);
});
