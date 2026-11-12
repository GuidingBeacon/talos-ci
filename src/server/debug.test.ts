import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import type { Server } from "node:http";
import type { LogSnapshot } from "../shared/debug.js";

process.env.NODE_ENV = "test";
process.env.DATABASE_PATH = ":memory:";
process.env.SESSION_SECRET = "debug-tests-session-key-at-least-thirty-two-characters";
process.env.APP_URL = "http://localhost:5173";
process.env.TALOS_SETUP_TOKEN = "debug-admin-token-with-at-least-24-characters";
const { app } = await import("./index.js");
const { writeLog, applicationLogs } = await import("./logging.js");
const { db, encryptSecret } = await import("./db.js");
let server: Server, base: string;
before(async () => { server = app.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); assert.ok(address && typeof address !== "string"); base = `http://127.0.0.1:${address.port}`; });
after(async () => { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); db.close(); });
const headers = { "X-Talos-Setup-Token": process.env.TALOS_SETUP_TOKEN! };

test("local diagnostics work before GitHub login; hosted and network users need administrator access", async () => {
  writeLog("info", "test", "Protected diagnostic marker");
  const local = await fetch(`${base}/api/debug/logs`);
  assert.equal(local.status, 200);
  assert.equal(local.headers.get("cache-control"), "no-store");
  assert.ok((await local.json() as LogSnapshot).entries.some((entry) => entry.message === "Protected diagnostic marker"));
  const network = { "X-Talos-Client-Address": "203.0.113.10" };
  assert.equal((await fetch(`${base}/api/debug/logs`, { headers: network })).status, 403);
  process.env.NODE_ENV = "production";
  try {
    assert.equal((await fetch(`${base}/api/debug/logs`)).status, 403);
    assert.equal((await fetch(`${base}/api/debug/logs`, { headers: { ...headers, Origin: "https://untrusted.invalid" } })).status, 403);
    assert.equal((await fetch(`${base}/api/debug/logs`, { headers })).status, 200);
    const access = await (await fetch(`${base}/api/debug/access`)).json();
    assert.deepEqual(access, { localAccess: false });
  } finally { process.env.NODE_ENV = "test"; }
});

test("log cursors return only new entries, validate bounds, and handle expired history", async () => {
  const first = writeLog("info", "test", "Cursor start");
  const second = writeLog("warn", "test", "Cursor next");
  const snapshot = await (await fetch(`${base}/api/debug/logs?after=${encodeURIComponent(first.id)}&limit=1`)).json() as LogSnapshot;
  assert.equal(snapshot.entries.length, 1);
  assert.equal(snapshot.entries[0]!.id, second.id);
  assert.equal(snapshot.cursor, second.id);
  for (const query of ["limit=0", "limit=5001", "limit=invalid", `after=${"a".repeat(101)}`]) assert.equal((await fetch(`${base}/api/debug/logs?${query}`)).status, 400);
  const expired = await (await fetch(`${base}/api/debug/logs?after=expired-cursor&limit=1`)).json() as LogSnapshot;
  assert.equal(expired.reset, true);
  assert.equal(expired.entries.length, 1);
});

test("request records carry timing and request IDs without query strings or request bodies", async () => {
  const response = await fetch(`${base}/auth/status?code=one-time-private-code&api_key=private-query-key`);
  assert.equal(response.status, 200);
  const requestId = response.headers.get("X-Request-Id");
  assert.ok(requestId);
  const entry = applicationLogs.read().find((item) => item.source === "http" && item.details?.includes(requestId));
  assert.ok(entry);
  assert.equal(entry.message, "GET /auth/status");
  assert.match(entry.details!, /durationMs/);
  const serialized = JSON.stringify(applicationLogs.read());
  assert.ok(!serialized.includes("one-time-private-code"));
  assert.ok(!serialized.includes("private-query-key"));
  assert.ok(!serialized.includes(process.env.TALOS_SETUP_TOKEN!));
});

test("unexpected server errors expose their redacted root cause to the debug viewer while normal API responses stay generic", async () => {
  const expiry = new Date(Date.now() + 3600_000).toISOString();
  db.prepare("INSERT INTO sessions(id,login,token_ciphertext,expires_at) VALUES ('debug-user-session','debug-user',?,?)").run(encryptSecret("debug-user-private-github-token"), expiry);
  db.prepare("INSERT INTO workspaces(id,name,owner,created_at) VALUES ('debug-workspace','Debug workspace','debug-user',?)").run(expiry);
  db.prepare("INSERT INTO projects(id,owner,name,full_name,installation_id,default_branch,private,permissions_json,added_by,created_at) VALUES ('debug/api','debug','api','debug/api',1,'main',1,'broken','debug-user',?)").run(expiry);
  db.prepare("INSERT INTO workspace_projects(workspace_id,project_id,created_at) VALUES ('debug-workspace','debug/api',?)").run(expiry);
  const signature = createHmac("sha256", process.env.SESSION_SECRET!).update("debug-user-session").digest("base64url");
  const response = await fetch(`${base}/api/bootstrap`, { headers: { Cookie: `relay_session=debug-user-session.${signature}` } });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "An unexpected server error occurred." });
  const snapshot = await (await fetch(`${base}/api/debug/logs`)).json() as LogSnapshot;
  const error = snapshot.entries.find((entry) => entry.message === "Request failed" && entry.details?.includes(response.headers.get("X-Request-Id")!));
  assert.ok(error);
  assert.match(error.details!, /SyntaxError|JSON/);
  assert.ok(!JSON.stringify(snapshot).includes("debug-user-private-github-token"));
});
