import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { api, ApiError, setAuthRedirectEnabled, setWorkspaceScope } from "./api.js";

const realFetch = globalThis.fetch;
let calls: { url: string; init?: RequestInit }[] = [];
let response: () => Response;
beforeEach(() => {
  calls = []; setWorkspaceScope(""); setAuthRedirectEnabled(true);
  response = () => Response.json({ connected: true });
  globalThis.fetch = async (input, init) => { calls.push({ url: String(input), init }); return response(); };
});
after(() => { globalThis.fetch = realFetch; });

test("empty proxy 500 and HTML gateway errors become recoverable availability errors", async () => {
  for (const status of [500, 502, 503, 504]) {
    response = () => new Response(status === 500 ? "" : "<html>private proxy details</html>", { status });
    await assert.rejects(api("/auth/status"), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, status);
      assert.equal(error.retryable, true);
      assert.match(error.message, /temporarily unavailable/);
      assert.doesNotMatch(error.message, /private proxy details|Request failed/);
      return true;
    });
  }
});

test("structured API errors retain their actionable message and distinguish input errors from server failures", async () => {
  for (const [status, retryable] of [[400, false], [403, false], [429, false], [503, true]] as const) {
    response = () => Response.json({ error: "Restore repository access and try again." }, { status });
    await assert.rejects(api("/api/bootstrap"), (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.message, "Restore repository access and try again.");
      assert.equal(error.retryable, retryable);
      return true;
    });
  }
});

test("network failures are actionable without automatically replaying a write", async () => {
  response = () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(api("/api/projects/demo/sync", { method: "POST" }), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 0);
    assert.equal(error.retryable, true);
    assert.match(error.message, /Could not reach Talos/);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.init?.method, "POST");
});

test("installation errors preserve the code and repository context needed to guide access recovery", async () => {
  const payload = { error: "Install the App for this repository.", code: "APP_NOT_INSTALLED", installUrl: "https://github.com/apps/talos/installations/new", repository: { fullName: "sooperset/mcp-atlassian", private: false } };
  response = () => Response.json(payload, { status: 403 });
  await assert.rejects(api("/api/projects", { method: "POST", body: JSON.stringify({ url: "https://github.com/sooperset/mcp-atlassian.git" }) }), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "APP_NOT_INSTALLED");
    assert.deepEqual(error.details, payload);
    assert.equal(error.retryable, false);
    return true;
  });
  assert.equal(calls.length, 1, "access failures require user action before retrying");
});

test("malformed successful responses cannot masquerade as a valid account bootstrap", async () => {
  for (const value of ["<html>wrong server</html>", "null", "7"]) {
    response = () => new Response(value, { status: 200 });
    await assert.rejects(api("/api/bootstrap"), (error: unknown) => error instanceof ApiError && error.retryable && /unexpected response/.test(error.message));
  }
});

test("valid object/list responses, 204 replies, no-store, and workspace headers keep working", async () => {
  setWorkspaceScope("my-workspace");
  assert.deepEqual(await api("/api/bootstrap"), { connected: true });
  assert.equal(new Headers(calls[0]!.init?.headers).get("X-Workspace-Id"), "my-workspace");
  assert.equal(calls[0]!.init?.cache, "no-store");
  response = () => Response.json([]);
  assert.deepEqual(await api("/api/projects/demo/pulls"), []);
  response = () => new Response(null, { status: 204 });
  assert.equal(await api("/api/projects/demo", { method: "DELETE" }), undefined);
});

test("caller cancellation stays cancelled rather than becoming a retryable connection failure", async () => {
  const controller = new AbortController();
  controller.abort();
  const abort = new DOMException("Cancelled", "AbortError");
  response = () => { throw abort; };
  await assert.rejects(api("/api/bootstrap", { signal: controller.signal }), (error: unknown) => error === abort);
  assert.equal(calls.length, 1);
});

test("late unauthorized reads cannot bypass a controlled logout transition; normal unauthorized requests still redirect", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const redirected: string[] = [];
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { assign: (path: string) => redirected.push(path) } } });
  try {
    response = () => Response.json({ error: "Sign in required." }, { status: 401 });
    setAuthRedirectEnabled(false);
    await assert.rejects(api("/api/projects/demo/runs"), (error: unknown) => error instanceof ApiError && error.status === 401);
    assert.deepEqual(redirected, []);
    setAuthRedirectEnabled(true);
    await assert.rejects(api("/api/projects/demo/runs"), ApiError);
    assert.deepEqual(redirected, ["/"]);
  } finally {
    setAuthRedirectEnabled(true);
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor); else Reflect.deleteProperty(globalThis, "window");
  }
});
