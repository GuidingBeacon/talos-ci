import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";

process.env.SESSION_SECRET = "test-only-session-secret-with-more-than-32-characters";
process.env.DATABASE_PATH = ":memory:";
process.env.GITHUB_WEBHOOK_SECRET = "webhook-secret-for-tests";

const { processWebhook } = await import("./integrations.js");

test("webhook signature verification rejects tampered bodies and deduplicates deliveries", async () => {
  const body = Buffer.from(JSON.stringify({ action: "completed" }));
  const deliveryId = randomUUID();
  const signature = `sha256=${createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET!).update(body).digest("hex")}`;

  await assert.rejects(processWebhook({ deliveryId: randomUUID(), eventName: "workflow_run", signature: "sha256=invalid", rawBody: body }), /Invalid webhook signature/);
  assert.equal(await processWebhook({ deliveryId, eventName: "workflow_run", signature, rawBody: body }), "accepted");
  assert.equal(await processWebhook({ deliveryId, eventName: "workflow_run", signature, rawBody: body }), "duplicate");
});
