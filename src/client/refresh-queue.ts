/** Serialize reads and merge notifications received during a read into one follow-up. */
export function createRefreshQueue(run: (forceSync: boolean) => Promise<void>) {
  type Waiter = { resolve: () => void; reject: (reason: unknown) => void };
  type Batch = { forceSync: boolean; waiters: Waiter[] };
  let running = false;
  let pending: Batch | null = null;

  const drain = async () => {
    running = true;
    while (pending) {
      const batch = pending;
      pending = null;
      try {
        await run(batch.forceSync);
        for (const waiter of batch.waiters) waiter.resolve();
      } catch (reason) {
        for (const waiter of batch.waiters) waiter.reject(reason);
      }
    }
    running = false;
  };

  const request = (forceSync = false): Promise<void> => new Promise((resolve, reject) => {
    if (!pending) pending = { forceSync: false, waiters: [] };
    pending.forceSync ||= forceSync;
    pending.waiters.push({ resolve, reject });
    if (!running) void drain();
  });
  // A different workspace/repository gets its own queue. Do not run reads queued
  // for the old context after the user has left it.
  const cancelPending = () => {
    const batch = pending;
    pending = null;
    for (const waiter of batch?.waiters ?? []) waiter.resolve();
  };
  return { request, cancelPending };
}
