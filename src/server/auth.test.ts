import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import { once } from "node:events";

process.env.SESSION_SECRET = "test-only-session-secret-with-more-than-32-characters";
process.env.DATABASE_PATH = ":memory:";

const { requireUser } = await import("./auth.js");
const { db, encryptSecret } = await import("./db.js");

test("authorization middleware rejects unsigned and tampered session cookies", async (t) => {
  const app = express();
  app.use(cookieParser());
  app.get("/private", requireUser, (request, response) => response.json({ login: request.user?.login }));
  const server = app.listen(0);
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const anonymous = await fetch(`${baseUrl}/private`);
  assert.equal(anonymous.status, 401);

  const id = randomBytes(32).toString("base64url");
  const signature = createHmac("sha256", process.env.SESSION_SECRET!).update(id).digest("base64url");
  const tampered = await fetch(`${baseUrl}/private`, { headers: { Cookie: `relay_session=${id}.${signature}tampered` } });
  assert.equal(tampered.status, 401);

  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  db.prepare("INSERT INTO sessions (id, login, token_ciphertext, expires_at) VALUES (?, ?, ?, ?)").run(id, "test-user", encryptSecret("oauth-token-never-returned"), expiresAt);
  t.after(() => { db.prepare("DELETE FROM sessions WHERE id = ?").run(id); });
  const authorized = await fetch(`${baseUrl}/private`, { headers: { Cookie: `relay_session=${id}.${signature}` } });
  assert.equal(authorized.status, 200);
  assert.deepEqual(await authorized.json(), { login: "test-user" });
});
