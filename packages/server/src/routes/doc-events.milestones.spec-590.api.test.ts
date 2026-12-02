import { describe, it, expect, afterEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

// spec-590 t-15 — the milestone lifecycle and scope actions reach the UI's change
// streams. Every milestone_events row is also a bus event (dec-9), and the milestone
// pages update live from the default `?include=mutations` stream (std-8). Those actions
// (ranked / started / archived / spec_joined / spec_left) are writes, so they belong in
// the mutation allow-list; reads (viewed, …) stay out. Tenancy is unchanged: another
// Memex's stream never sees them.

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
import { db } from "../db/connection.js";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-8";
const MEMEX_ID = "00000000-0000-0000-0000-000000000001";
const OTHER_MEMEX_ID = "00000000-0000-0000-0000-000000000099";
const MILESTONE_DOC_ID = "33333333-3333-3333-3333-333333333333";

const MILESTONE_ACTIONS: readonly ChangeAction[] = ["ranked", "started", "archived", "spec_joined", "spec_left"];

function makeApp(memexId: string) {
  const app = makeTestAppWithTenant({ memexId });
  app.route("/api/docs", docEventsRouter);
  return app;
}

/** The doc_change payloads a stream delivers within `timeoutMs`, up to `count`. */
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

const settle = () => new Promise((r) => setTimeout(r, 50));

function emitAll(memexId: string): void {
  // A read first: it must stay filtered, so a delivered read would show up out of order.
  bus.emit({ memexId, docId: MILESTONE_DOC_ID, entity: "milestone", action: "viewed" });
  for (const action of MILESTONE_ACTIONS) {
    bus.emit({ memexId, docId: MILESTONE_DOC_ID, entity: "milestone", action });
  }
}

describe("spec-590: milestone actions on the default (mutations) change streams", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the Memex-wide stream delivers every milestone lifecycle and scope action, and no read", async () => {
    tagAc(AC_8);
    const res = await makeApp(MEMEX_ID).request("/api/docs/events?include=mutations");
    await settle();
    emitAll(MEMEX_ID);
    const changes = await readChanges(res, MILESTONE_ACTIONS.length);
    expect(changes.map((c) => c.action)).toEqual(MILESTONE_ACTIONS);
    expect(changes.every((c) => c.entity === "milestone")).toBe(true);
  });

  it("the milestone's own per-doc stream delivers them too", async () => {
    tagAc(AC_8);
    vi.spyOn(db.query.documents, "findFirst").mockResolvedValue({
      id: MILESTONE_DOC_ID,
      memexId: MEMEX_ID,
      handle: "ms-1",
      docType: "milestone",
    } as unknown as never);
    const res = await makeApp(MEMEX_ID).request(`/api/docs/events/${MILESTONE_DOC_ID}`);
    await settle();
    emitAll(MEMEX_ID);
    const changes = await readChanges(res, MILESTONE_ACTIONS.length);
    expect(changes.map((c) => c.action)).toEqual(MILESTONE_ACTIONS);
  });

  it("another Memex's stream never receives them", async () => {
    tagAc(AC_8);
    const res = await makeApp(OTHER_MEMEX_ID).request("/api/docs/events?include=mutations");
    await settle();
    emitAll(MEMEX_ID);
    expect(await readChanges(res, 1, 500)).toEqual([]);
  });
});
