import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { GitHubAccess, GitHubConfigurationStatus, Workspace } from "../shared/accounts.js";

process.env.NODE_ENV = "test";
process.env.DATABASE_PATH = ":memory:";
process.env.SESSION_SECRET = "accounts-test-session-key-at-least-thirty-two-characters";
process.env.APP_URL = "http://localhost:5173";
process.env.GITHUB_APP_ID = "74321";
process.env.GITHUB_APP_SLUG = "talos-test-app";
process.env.GITHUB_CLIENT_ID = "test-client-id";
process.env.GITHUB_CLIENT_SECRET = "test-client-secret";
process.env.GITHUB_WEBHOOK_SECRET = "test-webhook-secret";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
process.env.GITHUB_APP_PRIVATE_KEY = privateKey;
const { app } = await import("./index.js");
const { db, encryptSecret, decryptSecret } = await import("./db.js");
const { clearInstallationTokens } = await import("./integrations.js");
const { listWorkspaces } = await import("./workspaces.js");

let server: Server;
let base: string;
const realFetch = globalThis.fetch;
type GitHubCall = { url: URL; init?: RequestInit; authorization: string };
let calls: GitHubCall[] = [];
let override: ((call: GitHubCall) => Response | undefined | Promise<Response | undefined>) | undefined;
const permissions = { actions: "write", contents: "read", checks: "read", metadata: "read", pull_requests: "read" };
const repository = { id: 210, name: "api", full_name: "acme/api", owner: { login: "acme" }, private: true, default_branch: "main", permissions: { pull: true, push: true } };

before(async () => {
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "api.github.com" && url.hostname !== "github.com") return realFetch(input, init);
    const call = { url, init, authorization: new Headers(init?.headers).get("Authorization") ?? "" };
    calls.push(call);
    const result = await override?.(call);
    if (result) return result;
    if (url.pathname === "/app") return Response.json({ id: 74321, slug: "talos-test-app", client_id: "test-client-id" });
    if (url.pathname === "/repos/acme/api/installation") return Response.json({ id: 800, permissions });
    if (url.pathname === "/app/installations/800/access_tokens") return Response.json({ token: "installation-test-token" });
    if (url.pathname === "/repos/acme/api") return Response.json(repository);
    if (url.pathname.endsWith("/actions/workflows")) return Response.json({ workflows: [] });
    if (url.pathname.endsWith("/actions/runs")) return Response.json({ total_count: 1, workflow_runs: [{ id: 31, run_number: 1, name: "CI", status: "completed", conclusion: "success" }] });
    if (url.pathname.endsWith("/pulls")) return Response.json([]);
    throw new Error(`Unexpected GitHub call in account test: ${url.pathname}`);
  };
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
});
after(async () => { globalThis.fetch = realFetch; await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); db.close(); });
beforeEach(() => {
  process.env.NODE_ENV = "test";
  delete process.env.RELAY_SETUP_TOKEN;
  delete process.env.TALOS_SETUP_TOKEN;
  db.exec("DELETE FROM workspaces; DELETE FROM projects; DELETE FROM sessions; DELETE FROM oauth_states; DELETE FROM configuration_states; DELETE FROM github_configuration;");
  calls = []; override = undefined; clearInstallationTokens();
});

function session(login: string, credentials: { expiry?: string; refresh?: string } = {}): { cookie: string; id: string } {
  const id = randomBytes(24).toString("base64url");
  const signature = createHmac("sha256", process.env.SESSION_SECRET!).update(id).digest("base64url");
  db.prepare("INSERT INTO sessions(id, login, token_ciphertext, expires_at, access_token_expires_at, refresh_token_ciphertext) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, login, encryptSecret(`${login}-user-token`), new Date(Date.now() + 3600_000).toISOString(), credentials.expiry ?? null, credentials.refresh ? encryptSecret(credentials.refresh) : null);
  return { cookie: `relay_session=${id}.${signature}`, id };
}
function call(path: string, cookie?: string, init: RequestInit = {}): Promise<Response> {
  return realFetch(`${base}${path}`, { ...init, redirect: "manual", headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers } });
}
async function workspace(cookie: string, name: string): Promise<Workspace> {
  const response = await call("/api/workspaces", cookie, { method: "POST", body: JSON.stringify({ name }) });
  assert.equal(response.status, 201);
  return (await response.json() as { workspace: Workspace }).workspace;
}

test("application version is public, stable for this process, uncached, and contains no account or credential data", async () => {
  const first = await call("/hello");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const version = await first.json() as { version: string; timezone: string; buildId: string; instanceId: string };
  assert.match(version.version, /^\d{2}\.\d{2}\.\d{4}-\d{2}-\d{2}$/);
  assert.equal(version.timezone, "PST");
  assert.equal(version.buildId, "development");
  assert.match(version.instanceId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(version).sort(), ["buildId", "instanceId", "timezone", "version"]);
  assert.deepEqual(await (await call("/hello")).json(), version);
  assert.deepEqual(await (await call("/api/version")).json(), version, "older open clients can still use the compatibility alias");
  assert.equal((await call("/hello/")).headers.get("cache-control"), "no-store");
  assert.equal(calls.length, 0, "version checks never contact GitHub");
  assert.equal((await call("/api/bootstrap")).status, 401, "workspace data remains private");
});

test("unconfigured login guides local administrators to setup and hosted visitors to administrator help", async () => {
  const secret = process.env.GITHUB_CLIENT_SECRET;
  delete process.env.GITHUB_CLIENT_SECRET;
  try {
    const status = await (await call("/auth/status")).json() as { connected: boolean; oauthConfigured: boolean; canConfigureLocally: boolean };
    assert.equal(status.connected, false);
    assert.equal(status.oauthConfigured, false);
    assert.equal(status.canConfigureLocally, true);
    const login = await call("/auth/github");
    assert.equal(login.status, 302);
    assert.equal(login.headers.get("location"), "http://localhost:5173/setup/github?setup=required");
    const networkHeaders = { "X-Talos-Client-Address": "192.168.1.12" };
    const networkStatus = await (await call("/auth/status", undefined, { headers: networkHeaders })).json() as { canConfigureLocally: boolean };
    assert.equal(networkStatus.canConfigureLocally, false);
    const networkLogin = await call("/auth/github", undefined, { headers: networkHeaders });
    assert.equal(networkLogin.headers.get("location"), "http://localhost:5173/?connection=unavailable");
    process.env.NODE_ENV = "production";
    const hostedStatus = await (await call("/auth/status")).json() as { canConfigureLocally: boolean };
    assert.equal(hostedStatus.canConfigureLocally, false);
    const hostedLogin = await call("/auth/github");
    assert.equal(hostedLogin.headers.get("location"), "http://localhost:5173/?connection=unavailable");
    assert.equal((db.prepare("SELECT count(*) AS count FROM oauth_states").get() as { count: number }).count, 0);
    assert.equal(calls.length, 0);
  } finally { process.env.NODE_ENV = "test"; if (secret === undefined) delete process.env.GITHUB_CLIENT_SECRET; else process.env.GITHUB_CLIENT_SECRET = secret; }
});

test("account login precedes organization workspace setup and first repository access", async () => {
  const appKeys = ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY"] as const;
  const saved = appKeys.map((key) => [key, process.env[key]] as const);
  appKeys.forEach((key) => { delete process.env[key]; });
  try {
    assert.equal((await call("/api/workspaces", undefined, { method: "POST", body: JSON.stringify({ name: "Acme" }) })).status, 401);
    assert.equal((await call("/api/github/repositories")).status, 401);
    assert.equal((await call("/api/projects", undefined, { method: "POST", body: JSON.stringify({ url: "https://github.com/acme/api.git" }) })).status, 401);
    override = ({ url }) => {
      if (url.pathname === "/login/oauth/access_token") return Response.json({ access_token: "morgan-user-token" });
      if (url.pathname === "/user") return Response.json({ login: "morgan" });
    };
    const login = await call("/auth/github");
    assert.equal(login.status, 302, "account sign-in requires OAuth credentials, not repository App credentials");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    const callback = await call(`/auth/github/callback?state=${state}&code=valid`, `relay_oauth_state=${state}`);
    assert.match(callback.headers.get("location")!, /connection=connected/);
    const cookie = callback.headers.getSetCookie().find((value) => value.startsWith("relay_session="))!.split(";")[0]!;
    const status = await (await call("/auth/status", cookie)).json() as { connected: boolean; appConfigured: boolean };
    assert.equal(status.connected, true);
    assert.equal(status.appConfigured, false);
    const first = await (await call("/api/bootstrap", cookie)).json() as { workspace: Workspace | null; projects: unknown[] };
    assert.equal(first.workspace, null);
    assert.deepEqual(first.projects, []);
    const organization = await workspace(cookie, "Acme engineering");
    assert.equal(organization.owner, "morgan");
    assert.equal((await call("/api/projects", cookie, { method: "POST", headers: { "X-Workspace-Id": organization.id }, body: JSON.stringify({ url: "https://github.com/acme/api.git" }) })).status, 503);
    saved.forEach(([key, value]) => { process.env[key] = value; });
    const withoutWorkspace = session("new-user");
    const before = calls.length;
    assert.equal((await call("/api/projects", withoutWorkspace.cookie, { method: "POST", body: JSON.stringify({ url: "https://github.com/acme/api.git" }) })).status, 409);
    assert.equal(calls.length, before, "a workspace is required before requesting repository access from GitHub");
    const connected = await call("/api/projects", cookie, { method: "POST", headers: { "X-Workspace-Id": organization.id }, body: JSON.stringify({ url: "https://github.com/acme/api.git" }) });
    assert.equal(connected.status, 201);
    const ready = await (await call("/api/bootstrap", cookie)).json() as { workspace: Workspace; projects: { fullName: string }[] };
    assert.equal(ready.workspace.id, organization.id);
    assert.deepEqual(ready.projects.map((project) => project.fullName), ["acme/api"]);
  } finally { saved.forEach(([key, value]) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; }); }
});

test("OAuth binds state to the browser, uses PKCE, stores encrypted tokens, and rejects replay", async () => {
  let exchange: Record<string, unknown> | undefined;
  override = ({ url, init }) => {
    if (url.pathname === "/login/oauth/access_token") { exchange = JSON.parse(String(init?.body)); return Response.json({ access_token: "github-access-token", refresh_token: "github-refresh-token", expires_in: 28800 }); }
    if (url.pathname === "/user") return Response.json({ login: "morgan" });
  };
  const start = await call("/auth/github");
  assert.equal(start.status, 302);
  const authorization = new URL(start.headers.get("location")!);
  const state = authorization.searchParams.get("state")!;
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorization.searchParams.get("redirect_uri"), "http://localhost:5173/auth/github/callback");
  assert.match(start.headers.get("set-cookie")!, /HttpOnly/);
  const wrong = await call(`/auth/github/callback?state=${state}&code=valid`, "relay_oauth_state=another-browser");
  assert.match(wrong.headers.get("location")!, /connection=expired/);
  assert.equal(calls.length, 0);
  const callback = await call(`/auth/github/callback?state=${state}&code=valid`, `relay_oauth_state=${state}`);
  assert.match(callback.headers.get("location")!, /connection=connected/);
  assert.equal(exchange?.client_secret, "test-client-secret");
  assert.equal(createHash("sha256").update(String(exchange?.code_verifier)).digest("base64url"), authorization.searchParams.get("code_challenge"));
  const saved = db.prepare("SELECT token_ciphertext, refresh_token_ciphertext, access_token_expires_at FROM sessions").get() as { token_ciphertext: string; refresh_token_ciphertext: string; access_token_expires_at: string };
  assert.equal(decryptSecret(saved.token_ciphertext), "github-access-token");
  assert.equal(decryptSecret(saved.refresh_token_ciphertext), "github-refresh-token");
  assert.equal(saved.token_ciphertext.includes("github-access-token"), false);
  assert.ok(new Date(saved.access_token_expires_at).getTime() > Date.now());
  assert.match(callback.headers.get("set-cookie")!, /relay_session=.*HttpOnly/);
  const replay = await call(`/auth/github/callback?state=${state}&code=valid`, `relay_oauth_state=${state}`);
  assert.match(replay.headers.get("location")!, /connection=expired/);
  assert.equal(calls.filter(({ url }) => url.pathname === "/login/oauth/access_token").length, 1);
});

test("concurrent requests refresh an expiring token once; revoked refresh tokens clear the session", async () => {
  override = async ({ url, init }) => {
    if (url.pathname !== "/login/oauth/access_token") return;
    const fields = JSON.parse(String(init?.body)) as Record<string, string>;
    assert.equal(fields.grant_type, "refresh_token");
    assert.equal(fields.refresh_token, "old-refresh-token");
    await new Promise((resolve) => setTimeout(resolve, 30));
    return Response.json({ access_token: "fresh-access-token", refresh_token: "fresh-refresh-token", expires_in: 28800 });
  };
  const account = session("morgan", { expiry: new Date(Date.now() - 1000).toISOString(), refresh: "old-refresh-token" });
  const results = await Promise.all(Array.from({ length: 4 }, () => call("/api/bootstrap", account.cookie)));
  results.forEach((response) => assert.equal(response.status, 200));
  assert.equal(calls.length, 1);
  const row = db.prepare("SELECT token_ciphertext, refresh_token_ciphertext FROM sessions WHERE id=?").get(account.id) as { token_ciphertext: string; refresh_token_ciphertext: string };
  assert.equal(decryptSecret(row.token_ciphertext), "fresh-access-token");
  assert.equal(decryptSecret(row.refresh_token_ciphertext), "fresh-refresh-token");
  override = ({ url }) => url.pathname === "/login/oauth/access_token" ? Response.json({ error: "bad_refresh_token" }, { status: 400 }) : undefined;
  db.prepare("UPDATE sessions SET access_token_expires_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), account.id);
  const revoked = await call("/api/bootstrap", account.cookie);
  assert.equal(revoked.status, 401);
  assert.match(revoked.headers.get("set-cookie")!, /relay_session=;/);
  assert.equal(db.prepare("SELECT id FROM sessions WHERE id=?").get(account.id), undefined);
});

test("workspaces validate names, persist the chosen scope, and prevent access or renaming by another account", async () => {
  const alice = session("alice"), bob = session("bob");
  assert.equal((await call("/api/workspaces", undefined)).status, 401);
  assert.equal((await call("/api/workspaces", alice.cookie, { method: "POST", body: JSON.stringify({ name: "  " }) })).status, 400);
  const first = await workspace(alice.cookie, " Product engineering ");
  assert.equal(first.name, "Product engineering");
  const second = await workspace(alice.cookie, "Mobile");
  const renamed = await call(`/api/workspaces/${first.id}`, alice.cookie, { method: "PATCH", body: JSON.stringify({ name: "Platform" }) });
  assert.equal((await renamed.json() as { workspace: Workspace }).workspace.name, "Platform");
  assert.equal((await call(`/api/workspaces/${first.id}`, bob.cookie, { method: "PATCH", body: JSON.stringify({ name: "Stolen" }) })).status, 404);
  const bootstrap = await call(`/api/bootstrap?workspace=${second.id}`, alice.cookie);
  const payload = await bootstrap.json() as { workspace: Workspace; workspaces: Workspace[] };
  assert.equal(payload.workspace.id, second.id);
  assert.equal(payload.workspaces.length, 2);
  const other = await call("/api/github/repositories", bob.cookie, { headers: { "X-Workspace-Id": first.id } });
  assert.equal(other.status, 404);
  assert.equal(calls.length, 0, "unauthorized workspace scope must fail before querying GitHub");
  assert.equal(bootstrap.headers.get("cache-control"), "no-store");
  assert.equal((await call("/api/workspaces", alice.cookie, { method: "POST", headers: { Origin: "https://untrusted.example" }, body: JSON.stringify({ name: "Cross site" }) })).status, 403);
});

test("a missing App installation returns access-recovery context without connecting or synchronizing the repository", async () => {
  const alice = session("alice");
  const target = await workspace(alice.cookie, "Needs access");
  for (const isPrivate of [true, false]) {
    calls = [];
    override = ({ url }) => url.pathname === "/repos/acme/api/installation" ? Response.json({ message: "Not Found" }, { status: 404 }) : url.pathname === "/repos/acme/api" ? Response.json({ ...repository, private: isPrivate }) : undefined;
    const response = await call("/api/projects", alice.cookie, { method: "POST", headers: { "X-Workspace-Id": target.id }, body: JSON.stringify({ url: "https://github.com/acme/api.git" }) });
    assert.equal(response.status, 403);
    const error = await response.json() as { code: string; installUrl: string; repository: unknown };
    assert.equal(error.code, "APP_NOT_INSTALLED");
    assert.equal(error.installUrl, "https://github.com/apps/talos-test-app/installations/new");
    assert.deepEqual(error.repository, { owner: "acme", name: "api", fullName: "acme/api", private: isPrivate });
    assert.deepEqual(calls.map(({ url }) => url.pathname), ["/repos/acme/api", "/repos/acme/api/installation"]);
    assert.equal((db.prepare("SELECT count(*) AS count FROM projects").get() as { count: number }).count, 0);
    assert.equal((db.prepare("SELECT count(*) AS count FROM workspace_projects").get() as { count: number }).count, 0);
  }
});

test("two users can connect the same permitted repository; removing one workspace link preserves the others", async () => {
  const alice = session("alice"), bob = session("bob");
  const first = await workspace(alice.cookie, "First"), second = await workspace(alice.cookie, "Second"), third = await workspace(bob.cookie, "Bob");
  for (const [cookie, target] of [[alice.cookie, second], [bob.cookie, third]] as const) {
    const response = await call("/api/projects", cookie, { method: "POST", headers: { "X-Workspace-Id": target.id }, body: JSON.stringify({ url: "https://github.com/acme/api.git" }) });
    assert.equal(response.status, 201);
    assert.equal((await response.json() as { syncWarning?: string }).syncWarning, undefined);
  }
  assert.equal((db.prepare("SELECT count(*) AS count FROM projects").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT count(*) AS count FROM workspace_projects").get() as { count: number }).count, 2);
  assert.equal((db.prepare("SELECT count(*) AS count FROM workspace_projects WHERE workspace_id=?").get(first.id) as { count: number }).count, 0, "connecting to a later workspace must not also attach to the first one");
  const installation = calls.find(({ url }) => url.pathname.endsWith("/installation"))!;
  assert.equal(installation.authorization.replace("Bearer ", "").split(".").length, 3, "installation lookup uses an App JWT");
  const data = await call("/api/projects/acme%2Fapi/runs", bob.cookie, { headers: { "X-Workspace-Id": third.id } });
  assert.equal((await data.json() as unknown[]).length, 1);
  override = ({ url, authorization }) => url.pathname === "/repos/acme/api" && authorization === "Bearer alice-user-token" ? Response.json({ message: "Not Found" }, { status: 404 }) : undefined;
  const beforeRemoval = calls.length;
  assert.equal((await call("/api/projects/acme%2Fapi", alice.cookie, { method: "DELETE", headers: { "X-Workspace-Id": second.id } })).status, 204);
  assert.equal(calls.length, beforeRemoval, "disconnect remains possible after GitHub access is revoked");
  assert.ok(db.prepare("SELECT id FROM projects WHERE id='acme/api'").get());
  assert.equal((await call("/api/projects/acme%2Fapi/runs", alice.cookie, { headers: { "X-Workspace-Id": second.id } })).status, 404);
  assert.equal((await call("/api/projects/acme%2Fapi", bob.cookie, { method: "DELETE", headers: { "X-Workspace-Id": third.id } })).status, 204);
  assert.equal(db.prepare("SELECT id FROM projects WHERE id='acme/api'").get(), undefined);
});

test("repository selection lists only this App’s user-visible repositories and the current workspace’s connections", async () => {
  const alice = session("alice"), bob = session("bob");
  const own = await workspace(alice.cookie, "Alice"), other = await workspace(bob.cookie, "Bob");
  await call("/api/projects", alice.cookie, { method: "POST", headers: { "X-Workspace-Id": own.id }, body: JSON.stringify({ url: "https://github.com/acme/api.git" }) });
  override = ({ url, authorization }) => {
    assert.equal(authorization === "Bearer alice-user-token" || authorization === "Bearer bob-user-token", true);
    if (url.pathname === "/user/installations") return Response.json({ total_count: 3, installations: [
      { id: 800, app_id: 74321, account: { login: "acme", type: "Organization" }, repository_selection: "selected", permissions },
      { id: 801, app_id: 74321, account: { login: "alice", type: "User" }, suspended_at: new Date().toISOString() },
      { id: 999, app_id: 12345, account: { login: "someone-else" } },
    ] });
    if (url.pathname === "/user/installations/800/repositories") return Response.json({ total_count: 1, repositories: [repository] });
  };
  for (const [cookie, target, connected] of [[alice.cookie, own, true], [bob.cookie, other, false]] as const) {
    const response = await call("/api/github/repositories", cookie, { headers: { "X-Workspace-Id": target.id } });
    assert.equal(response.status, 200);
    const access = await response.json() as GitHubAccess;
    assert.equal(access.repositories.length, 1);
    assert.equal(access.repositories[0]!.connected, connected);
    assert.equal(access.repositories[0]!.private, true);
    assert.equal(access.installations.length, 2);
    assert.equal(access.installations[0]!.manageUrl, "https://github.com/organizations/acme/settings/installations/800");
    assert.equal(access.truncated, false);
    assert.equal(JSON.stringify(access).includes("user-token"), false);
  }
  assert.equal(calls.some(({ url }) => /installations\/(801|999)\/repositories/.test(url.pathname)), false);
});

test("GitHub configuration is encrypted, never returns secrets, preserves blank secrets, and protects hosted changes", async () => {
  const response = await call("/api/settings/github", undefined, { method: "PUT", body: JSON.stringify({ GITHUB_APP_ID: "74321", GITHUB_APP_SLUG: "talos-test-app", GITHUB_CLIENT_ID: "test-client-id", GITHUB_CLIENT_SECRET: "saved-new-secret", GITHUB_APP_PRIVATE_KEY: privateKey }) });
  assert.equal(response.status, 200);
  const status = await response.json() as GitHubConfigurationStatus;
  assert.equal(status.appConfigured, true);
  assert.equal(status.clientSecretConfigured, true);
  assert.equal(JSON.stringify(status).includes("saved-new-secret"), false);
  assert.equal(JSON.stringify(status).includes("BEGIN PRIVATE KEY"), false);
  const ciphertext = (db.prepare("SELECT ciphertext FROM github_configuration WHERE key='GITHUB_CLIENT_SECRET'").get() as { ciphertext: string }).ciphertext;
  assert.equal(ciphertext.includes("saved-new-secret"), false);
  assert.equal(decryptSecret(ciphertext), "saved-new-secret");
  assert.equal((await call("/api/settings/github", undefined, { method: "PUT", body: JSON.stringify({ GITHUB_CLIENT_SECRET: "", GITHUB_APP_PRIVATE_KEY: "" }) })).status, 200);
  assert.equal((db.prepare("SELECT ciphertext FROM github_configuration WHERE key='GITHUB_CLIENT_SECRET'").get() as { ciphertext: string }).ciphertext, ciphertext);
  const mismatchedClient = await call("/api/settings/github", undefined, { method: "PUT", body: JSON.stringify({ GITHUB_CLIENT_ID: "different-app-client-id" }) });
  assert.equal(mismatchedClient.status, 400);
  process.env.NODE_ENV = "production";
  process.env.RELAY_SETUP_TOKEN = "administrator-token-at-least-24-characters";
  const denied = await call("/api/settings/github", undefined, { method: "PUT", body: "{}" });
  assert.equal(denied.status, 403);
  const invalidUnicode = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Talos-Setup-Token": "é".repeat(process.env.RELAY_SETUP_TOKEN.length) }, body: "{}" });
  assert.equal(invalidUnicode.status, 403);
  const saved = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Talos-Setup-Token": process.env.RELAY_SETUP_TOKEN }, body: "{}" });
  assert.equal(saved.status, 200);
  const legacyHeader = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Relay-Setup-Token": process.env.RELAY_SETUP_TOKEN }, body: "{}" });
  assert.equal(legacyHeader.status, 200, "existing administrator configuration must continue working after the rebrand");
  process.env.TALOS_SETUP_TOKEN = "talos-administrator-token-at-least-24-characters";
  const brandedToken = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Talos-Setup-Token": process.env.TALOS_SETUP_TOKEN }, body: "{}" });
  assert.equal(brandedToken.status, 200);
  const supersededToken = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Relay-Setup-Token": process.env.RELAY_SETUP_TOKEN }, body: "{}" });
  assert.equal(supersededToken.status, 403, "the current Talos setup token takes precedence over the legacy token");
  const foreign = await call("/api/settings/github", undefined, { method: "PUT", headers: { Origin: "https://untrusted.example", "X-Talos-Setup-Token": process.env.RELAY_SETUP_TOKEN }, body: "{}" });
  assert.equal(foreign.status, 403);
  process.env.NODE_ENV = "test";
  const networkClient = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Talos-Client-Address": "192.168.1.12" }, body: "{}" });
  assert.equal(networkClient.status, 403, "proxied network clients must not receive local configuration privileges");
  const legacyProxy = await call("/api/settings/github", undefined, { method: "PUT", headers: { "X-Talos-Client-Address": "127.0.0.1", "X-Relay-Client-Address": "192.168.1.12" }, body: "{}" });
  assert.equal(legacyProxy.status, 403, "legacy proxy restrictions cannot be bypassed by sending the new header");
});

test("sign-out removes the local session without refreshing or contacting GitHub", async () => {
  const user = session("morgan", { expiry: new Date(Date.now() - 1000).toISOString(), refresh: "revoked-refresh-token" });
  assert.equal((await call("/auth/logout", user.cookie, { method: "POST" })).status, 204);
  assert.equal(db.prepare("SELECT id FROM sessions WHERE id=?").get(user.id), undefined);
  assert.equal((await call("/auth/logout", user.cookie, { method: "POST" })).status, 204);
  assert.equal(calls.length, 0);
});

test("the guided App manifest callback is browser-bound and consumes its state once", async () => {
  db.prepare("DELETE FROM github_configuration").run();
  const old = process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_ID;
  try {
    const start = await call("/api/settings/github/manifest", undefined, { method: "POST", body: JSON.stringify({ name: "My Talos" }) });
    assert.equal(start.status, 200);
    const data = await start.json() as { actionUrl: string; manifest: { name: string; callback_urls: string[]; hook_attributes?: { active: boolean }; default_events: string[] } };
    const state = new URL(data.actionUrl).searchParams.get("state")!;
    assert.equal(data.manifest.name, "My Talos");
    assert.equal("hook_attributes" in data.manifest, false, "even inactive localhost webhook URLs are rejected by GitHub");
    assert.deepEqual(data.manifest.default_events, []);
    assert.deepEqual(data.manifest.callback_urls, ["http://localhost:5173/auth/github/callback"]);
    override = ({ url }) => url.pathname === "/app-manifests/one-time-code/conversions" ? Response.json({ id: 74321, slug: "talos-test-app", client_id: "manifest-client-id", client_secret: "manifest-secret", pem: privateKey, webhook_secret: "manifest-webhook" }) : undefined;
    const wrong = await call(`/auth/github/manifest/callback?state=${state}&code=one-time-code`, "relay_manifest_state=other-browser");
    assert.match(wrong.headers.get("location")!, /setup=failed/);
    assert.equal(calls.length, 0);
    const success = await call(`/auth/github/manifest/callback?state=${state}&code=one-time-code`, `relay_manifest_state=${state}`);
    assert.equal(success.headers.get("location"), "http://localhost:5173/setup/github?setup=connected");
    const replay = await call(`/auth/github/manifest/callback?state=${state}&code=one-time-code`, `relay_manifest_state=${state}`);
    assert.match(replay.headers.get("location")!, /setup=failed/);
    assert.equal(calls.length, 1);
    const status = await (await call("/api/settings/github")).json() as GitHubConfigurationStatus;
    assert.equal(status.clientId, "manifest-client-id");
    assert.equal(JSON.stringify(status).includes("manifest-secret"), false);
  } finally { process.env.GITHUB_APP_ID = old; }
});

test("manifest setup includes webhook configuration only for public HTTPS origins", async () => {
  const oldId = process.env.GITHUB_APP_ID, oldOrigin = process.env.APP_URL;
  delete process.env.GITHUB_APP_ID;
  try {
    for (const origin of ["http://localhost:5173", "https://localhost:5173", "https://127.0.0.1:5173", "https://[::1]:5173", "http://talos.example.com", "https://talos.example.com"]) {
      process.env.APP_URL = origin;
      const response = await call("/api/settings/github/manifest", undefined, { method: "POST", body: "{}" });
      assert.equal(response.status, 200);
      const { manifest } = await response.json() as { manifest: { hook_attributes?: { url: string; active: boolean }; default_events: string[]; callback_urls: string[] } };
      if (origin === "https://talos.example.com") {
        assert.deepEqual(manifest.hook_attributes, { url: `${origin}/webhooks/github`, active: true });
        assert.deepEqual(manifest.default_events, ["workflow_run", "workflow_job", "pull_request", "check_run", "check_suite", "push"]);
      } else {
        assert.equal("hook_attributes" in manifest, false, origin);
        assert.deepEqual(manifest.default_events, [], origin);
      }
      assert.deepEqual(manifest.callback_urls, [`${origin}/auth/github/callback`], "browser redirects remain available without a public webhook URL");
    }
  } finally { process.env.GITHUB_APP_ID = oldId; process.env.APP_URL = oldOrigin; }
});

test("manifest conversion can finish without a webhook secret", async () => {
  const oldId = process.env.GITHUB_APP_ID, oldSecret = process.env.GITHUB_WEBHOOK_SECRET;
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_WEBHOOK_SECRET;
  try {
    for (const webhookSecret of [undefined, null]) {
      db.prepare("DELETE FROM github_configuration").run();
      const start = await call("/api/settings/github/manifest", undefined, { method: "POST", body: "{}" });
      assert.equal(start.status, 200);
      const { actionUrl } = await start.json() as { actionUrl: string };
      const state = new URL(actionUrl).searchParams.get("state")!;
      override = ({ url }) => url.pathname === "/app-manifests/no-hook/conversions" ? Response.json({ id: 74321, slug: "talos-test-app", client_id: "manifest-client-id", client_secret: "manifest-secret", pem: privateKey, webhook_secret: webhookSecret }) : undefined;
      const callback = await call(`/auth/github/manifest/callback?state=${state}&code=no-hook`, `relay_manifest_state=${state}`);
      assert.equal(callback.headers.get("location"), "http://localhost:5173/setup/github?setup=connected");
      const status = await (await call("/api/settings/github")).json() as GitHubConfigurationStatus;
      assert.equal(status.appConfigured, true);
      assert.equal(status.oauthConfigured, true);
      assert.equal(status.webhookSecretConfigured, false);
      assert.equal(db.prepare("SELECT key FROM github_configuration WHERE key='GITHUB_WEBHOOK_SECRET'").get(), undefined);
    }
  } finally { process.env.GITHUB_APP_ID = oldId; process.env.GITHUB_WEBHOOK_SECRET = oldSecret; }
});

test("legacy repository connections migrate to their existing owner without moving snapshots", () => {
  db.prepare("INSERT INTO projects(id, owner, name, full_name, installation_id, default_branch, private, permissions_json, added_by, created_at) VALUES ('legacy/api', 'legacy', 'api', 'legacy/api', 800, 'main', 1, '{}', 'alice', ?)").run(new Date().toISOString());
  assert.equal(listWorkspaces("bob").length, 0);
  const migrated = listWorkspaces("alice");
  assert.equal(migrated.length, 1);
  assert.equal((db.prepare("SELECT workspace_id FROM workspace_projects WHERE project_id='legacy/api'").get() as { workspace_id: string }).workspace_id, migrated[0]!.id);
  assert.equal(listWorkspaces("alice").length, 1);
  assert.ok(db.prepare("SELECT id FROM projects WHERE id='legacy/api'").get());
});
