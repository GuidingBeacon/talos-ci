import test from "node:test";
import assert from "node:assert/strict";
import { createRefreshQueue } from "./refresh-queue.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("a burst of synchronization events runs one read at a time and one follow-up captures changes during the first read", async () => {
  const first = deferred(), next = deferred();
  let reads = 0, active = 0, maximum = 0;
  const queue = createRefreshQueue(async () => { active++; maximum = Math.max(maximum, active); reads++; await (reads === 1 ? first.promise : next.promise); active--; });
  const initial = queue.request();
  const updates = Array.from({ length: 20 }, () => queue.request());
  assert.equal(reads, 1);
  first.resolve(); await initial;
  assert.equal(reads, 2);
  next.resolve(); await Promise.all(updates);
  assert.equal(reads, 2);
  assert.equal(maximum, 1);
});

test("a queued manual sync is retained when it is merged with background reads and resolves after its own batch", async () => {
  const first = deferred(), next = deferred();
  const forced: boolean[] = [];
  const queue = createRefreshQueue(async (forceSync) => { forced.push(forceSync); await (forced.length === 1 ? first.promise : next.promise); });
  const initial = queue.request();
  const background = queue.request();
  let manualFinished = false;
  const manual = queue.request(true).then(() => { manualFinished = true; });
  first.resolve(); await initial;
  assert.deepEqual(forced, [false, true]);
  assert.equal(manualFinished, false);
  next.resolve(); await Promise.all([background, manual]);
  assert.equal(manualFinished, true);
});

test("leaving a repository cancels queued reads without starting them, and effect replay can request a fresh read", async () => {
  const first = deferred(); let reads = 0;
  const queue = createRefreshQueue(async () => { reads++; await first.promise; });
  const initial = queue.request();
  const stale = queue.request(true);
  queue.cancelPending(); await stale;
  first.resolve(); await initial;
  assert.equal(reads, 1);
  await queue.request();
  assert.equal(reads, 2);
});

test("a failed read rejects its callers and does not strand the next refresh", async () => {
  const failed = deferred(); let reads = 0;
  const error = new Error("Temporarily offline");
  const queue = createRefreshQueue(async () => { reads++; if (reads === 1) { await failed.promise; throw error; } });
  const initial = assert.rejects(queue.request(), (reason) => reason === error);
  const next = queue.request();
  failed.resolve(); await Promise.all([initial, next]);
  assert.equal(reads, 2);
});
