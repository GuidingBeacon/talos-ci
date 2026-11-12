import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { LogStore } from "./logging.js";
import { logDetails, redactLogText, registerLogSecret, sanitizeLogValue } from "../shared/debug.js";

test("credentials, OAuth queries, private keys, registered values, and nested error causes are redacted", () => {
  const secret = 'private-key-with-a-"quote-and-backslash\\suffix';
  const details = logDetails({ message: `Echoed ${secret}`, apiKey: secret, nested: { Authorization: "Bearer extra-private-value", password: "password-private-value" }, error: new Error("Outer", { cause: new Error(`Cause ${secret}`) }) })!;
  for (const value of [secret, JSON.stringify(secret).slice(1, -1), "extra-private-value", "password-private-value"]) assert.ok(!details.includes(value));
  assert.match(details, /Outer/);
  assert.match(details, /Cause \[redacted\]/);
  assert.equal(JSON.parse(details).apiKey, "[redacted]");
  assert.doesNotThrow(() => JSON.parse(logDetails({ message: 'apiKey="quoted-private-value"', url: "https://example.com/api?token=private-query", nested: { authorization: "Bearer demo-private-value" } })!));
  const text = redactLogText("Bearer ghp_1234567890abcdef https://user:pass@example.com/auth/github/callback?code=oauth-secret&state=private-state /auth/github/callback?code=oauth-secret -----BEGIN PRIVATE KEY-----\nprivate-key-content\n-----END PRIVATE KEY----- sk-ant-longprivatesecretvalue");
  for (const value of ["ghp_1234567890abcdef", "user:pass", "oauth-secret", "private-state", "private-key-content", "sk-ant-longprivatesecretvalue"]) assert.ok(!text.includes(value));
  const circular: Record<string, unknown> = {}; circular.self = circular;
  assert.match(JSON.stringify(sanitizeLogValue(circular)), /circular/);
  assert.equal(sanitizeLogValue({ get broken() { throw new Error("Getter failed"); } }), "[unavailable]");
});

test("file logs remain redacted on disk, private, readable after restart, and ignore a partial final line", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "talos-logs-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = new LogStore(directory);
  registerLogSecret("persisted-private-provider-key");
  const entry = store.append("error", "server", "Request failed with persisted-private-provider-key", { error: new Error("Root cause"), apiKey: "persisted-private-provider-key" });
  const path = join(directory, "server.log");
  assert.ok(!readFileSync(path, "utf8").includes("persisted-private-provider-key"));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(new LogStore(directory).read()[0]!.id, entry.id);
  appendFileSync(path, '{"id":"incomplete');
  const restored = new LogStore(directory).read();
  assert.equal(restored.length, 1);
  assert.match(restored[0]!.details!, /Root cause/);
});

test("rotation bounds disk history and process memory while server and web logs merge", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "talos-rotation-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = new LogStore(directory, "server", 650, 2);
  for (let i = 0; i < 30; i++) store.append("info", "sync", `Synchronization entry ${i}`);
  const web = new LogStore(directory, "web", 650, 2);
  web.append("error", "proxy", "API connection failed");
  const entries = new LogStore(directory, "server", 650, 2).read();
  assert.ok(entries.length < 10);
  assert.ok(entries.some((entry) => entry.message === "Synchronization entry 29"));
  assert.ok(entries.some((entry) => entry.source === "proxy"));
  assert.ok(!entries.some((entry) => entry.message === "Synchronization entry 0"));
  assert.ok(statSync(join(directory, "server.log")).size <= 650);
  assert.ok(statSync(join(directory, "server.log.1")).size <= 650);
  const memory = new LogStore(undefined, "server", 650, 2);
  for (let i = 0; i < 5; i++) memory.append("info", "test", `Message ${i}`);
  assert.equal(memory.read().length, 2);
});

test("a file-system failure does not crash logging or discard current process logs", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "talos-log-failure-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const blocked = join(directory, "not-a-directory"); writeFileSync(blocked, "blocked");
  const store = new LogStore(blocked);
  store.append("warn", "server", "Still available");
  assert.equal(store.storageError, true);
  assert.equal(store.read()[0]!.message, "Still available");
});

test("console output is captured and uncaught-exception monitoring preserves the process failure", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "talos-process-log-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const script = `import {installApplicationLogging} from './src/server/logging.ts'; installApplicationLogging(); console.info('Console capture works'); throw new Error('Fatal diagnostic test');`;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: process.cwd(), env: { ...process.env, NODE_ENV: "test", LOG_DIRECTORY: directory }, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  const entries = new LogStore(directory).read();
  assert.ok(entries.some((entry) => entry.message === "Console capture works"));
  assert.ok(entries.some((entry) => entry.message === "Uncaught exception" && entry.details?.includes("Fatal diagnostic test")));
});
