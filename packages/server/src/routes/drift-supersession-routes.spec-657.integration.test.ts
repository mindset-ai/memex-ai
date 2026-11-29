// spec-657 dec-3 — the Drift Inbox's Accept and Reject for a criterion rewrite.
//
// POST /api/:ns/:mx/drift/:commentId/accept-supersession and …/reject-supersession
// call the services the MCP verbs call, as the signed-in user (ac-11). Those services
// take the proposal's id and nothing else, and do every check themselves; the route
// adds only the tenancy rule: a proposal in another Memex, or an id that is not one,
// is not found — never "not yours" (std-7).
//
// The session middleware is stubbed so the route runs against one fixed Memex as one
// real user (the journal row's actor is a foreign key).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../middleware/session.js", async () => {
  const { createMiddleware } = await import("hono/factory");
  return {
    sessionMiddleware: createMiddleware(async (_c: unknown, next: () => Promise<void>) => next()),
  };
});

import { db } from "../db/connection.js";
import { acs, docComments, documents, specLifecycleEvents } from "../db/schema.js";
import { createAc } from "../services/acs.js";
import { createDecision } from "../services/decisions.js";
import { createDocDraft } from "../services/documents.js";
import { proposeAcSupersession } from "../services/ac-supersession.js";
import { createStandard, flagDrift } from "../services/standards.js";
import { upsertUserByEmail } from "../services/users.js";
import { makeTestMemex } from "../services/test-helpers.js";
import driftRouter from "./drift.js";
import { makeTestAppWithTenant } from "./route-test-helpers.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let otherMemexId: string;
let user: { id: string; email: string };
const createdDocIds: string[] = [];

async function seedProposal(inMemex = memexId) {
  const doc = await createDocDraft(inMemex, "inbox route fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId: inMemex, briefId: doc.id, kind: "implementation", statement: ORIGINAL });
  const decision = await createDecision(inMemex, doc.id, "Export per line item");
  const { comment } = await proposeAcSupersession(
    { memexId: inMemex, acId: ac.id, decisionId: decision.id, proposedStatement: REPLACEMENT },
    { channel: "mcp" },
  );
  return { acId: ac.id, commentId: comment.id };
}

function post(path: string) {
  const app = makeTestAppWithTenant({ memexId, userId: user.id, userEmail: user.email });
  app.route("/api/drift", driftRouter);
  return app.request(path, { method: "POST" });
}

async function statementOf(acId: string) {
  const [row] = await db.select().from(acs).where(eq(acs.id, acId));
  return row!.statement;
}

beforeAll(async () => {
  memexId = await makeTestMemex("dr657");
  otherMemexId = await makeTestMemex("dr657x");
  const u = await upsertUserByEmail(`dr657-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  user = { id: u.id, email: u.email };
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(inArray(specLifecycleEvents.memexId, [memexId, otherMemexId])).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

describe("spec-657 dec-3 — Accept and Reject routes for a criterion rewrite (ac-11)", () => {
  it("accept rewrites the criterion, as the signed-in user over rest_ui", async () => {
    tagAc(AC(11));
    tagAc(AC(5));
    const f = await seedProposal();
    const res = await post(`/api/drift/${f.commentId}/accept-supersession`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "revised" });
    expect(await statementOf(f.acId)).toBe(REPLACEMENT);

    const [comment] = await db.select().from(docComments).where(eq(docComments.id, f.commentId));
    expect(comment!.resolution).toBe("accepted");
    const [event] = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.acId, f.acId));
    expect(event).toMatchObject({ kind: "ac_statement_revised", channel: "rest_ui", actorUserId: user.id });
  });

  it("reject closes the proposal and leaves the criterion as written", async () => {
    tagAc(AC(11));
    tagAc(AC(5));
    const f = await seedProposal();
    const res = await post(`/api/drift/${f.commentId}/reject-supersession`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resolution: "rejected" });
    expect(await statementOf(f.acId)).toBe(ORIGINAL);
    const [comment] = await db.select().from(docComments).where(eq(docComments.id, f.commentId));
    expect(comment!.resolution).toBe("rejected");
  });

  it("a proposal in another Memex is not found — 404, never 403, and untouched", async () => {
    tagAc(AC(11));
    const f = await seedProposal(otherMemexId);
    for (const verb of ["accept", "reject"]) {
      const res = await post(`/api/drift/${f.commentId}/${verb}-supersession`);
      expect(res.status, verb).toBe(404);
    }
    expect(await statementOf(f.acId)).toBe(ORIGINAL);
    const [comment] = await db.select().from(docComments).where(eq(docComments.id, f.commentId));
    expect(comment!.resolvedAt).toBeNull();
  });

  it("an id that is not a UUID is not found", async () => {
    tagAc(AC(11));
    for (const verb of ["accept", "reject"]) {
      const res = await post(`/api/drift/c-1/${verb}-supersession`);
      expect(res.status, verb).toBe(404);
    }
  });

  it("a Standard's drift comment is refused with 400 — these routes decide criterion rewrites only", async () => {
    tagAc(AC(11));
    const std = await createStandard(memexId, { title: "Rules", sections: [{ sectionType: "do", content: "Do X." }] });
    createdDocIds.push(std.id);
    const drift = await flagDrift(memexId, std.sections[0]!.id, "drifted");
    for (const verb of ["accept", "reject"]) {
      const res = await post(`/api/drift/${drift.id}/${verb}-supersession`);
      expect(res.status, verb).toBe(400);
    }
    const [row] = await db
      .select()
      .from(docComments)
      .where(and(eq(docComments.id, drift.id), eq(docComments.memexId, memexId)));
    expect(row!.resolvedAt).toBeNull();
  });
});
