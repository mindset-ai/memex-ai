// spec-665: test-event results now land asynchronously — the route queues them and the
// drain worker applies them. A suite that posts events and then asserts on what they
// derive (the AC summary, first-verified, auto-resolve, the milestone email, the ladder)
// runs the real worker for its duration and polls [per std-37], exactly as a deployed
// memex-ingest would apply them.
//
//   runIngestWorkerDuringSuite();
//   …
//   await vi.waitFor(async () => expect(await readVerdict()).toBe("pass"), DRAINED);

import { afterAll, beforeAll } from "vitest";
import { startIngestWorker, type IngestWorkerHandle } from "../test-event-drain.js";

/** vi.waitFor options generous enough for a loaded CI worker. */
export const DRAINED = { timeout: 15_000, interval: 50 } as const;

export function runIngestWorkerDuringSuite(): void {
  let worker: IngestWorkerHandle | null = null;
  beforeAll(() => {
    worker = startIngestWorker({ idleMs: 10, backlogLogMs: 3_600_000 });
  });
  afterAll(async () => {
    await worker?.stop();
  });
}
