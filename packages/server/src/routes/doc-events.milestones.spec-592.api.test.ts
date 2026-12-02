import { describe, it, expect, vi } from "vitest";

// spec-592 t-3 — a milestone's pause and unpause reach the default (`?include=mutations`)
// change stream, so the Paused pill appears and goes on every open page when someone else
// pauses or unpauses (std-8). They are writes, so they belong in the mutation allow-list
// beside the other milestone actions. Untagged: it is plumbing, and the ACs it serves are
// verified by the pause service's own tests.

vi.mock("../middleware/session.js", async () => {
  const { createMiddleware } = await import("hono/factory");
  return {
    sessionMiddleware: createMiddleware(async (_c: unknown, next: () => Promise<void>) => next()),
    publicSessionMiddleware: createMiddleware(async (_c: unknown, next: () => Promise<void>) => next()),
  };
});

import { docEventsRouter } from "./doc-events.js";
import { bus, type ChangeAction } from "../services/bus.js";
import { makeTestAppWithTenant } from "./route-test-helpers.js";

const MEMEX_ID = "00000000-0000-0000-0000-000000000001";
const MILESTONE_DOC_ID = "44444444-4444-4444-4444-444444444444";
const PAUSE_ACTS: readonly ChangeAction[] = ["paused", "unpaused"];

async function readChanges(res: Response, count: number, timeoutMs = 1500): Promise<Array<Record<string, unknown>>> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const out: Array<Record<string, unknown>> = [];
  let buffer = "";
  const read = async () => {
    while (out.length < count) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const lines = part.split("\n");
        const type = lines.find((l) => l.startsWith("event:"))?.slice(6).trim();
        const data = lines.find((l) => l.startsWith("data:"))?.slice(5).trim();
        if (type === "doc_change" && data) out.push(JSON.parse(data) as Record<string, unknown>);
      }
    }
  };
  await Promise.race([read(), new Promise((r) => setTimeout(r, timeoutMs))]);
  reader.cancel().catch(() => {});
  return out;
}

describe("spec-592: milestone pause acts on the default (mutations) change stream", () => {
  it("delivers paused and unpaused, and no read", async () => {
    const app = makeTestAppWithTenant({ memexId: MEMEX_ID });
    app.route("/api/docs", docEventsRouter);
    const res = await app.request("/api/docs/events?include=mutations");
    await new Promise((r) => setTimeout(r, 50));
    bus.emit({ memexId: MEMEX_ID, docId: MILESTONE_DOC_ID, entity: "milestone", action: "viewed" });
    for (const action of PAUSE_ACTS) bus.emit({ memexId: MEMEX_ID, docId: MILESTONE_DOC_ID, entity: "milestone", action });
    const changes = await readChanges(res, PAUSE_ACTS.length);
    expect(changes.map((c) => c.action)).toEqual(PAUSE_ACTS);
  });
});
