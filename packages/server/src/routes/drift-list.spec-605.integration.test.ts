// spec-605 — GET /api/drift, as a reader who is not a member and as one who is.
//
//   ac-27  a member sees who each item is assigned to (null when nobody is); a caller
//          who cannot write the Memex (a signed-in reader of a public one) gets the
//          rows without the field, as the activity and QA-report reads withhold PII
//   ac-10  a cursor the inbox did not issue is refused with a 400 and its code, never
//          answered with the first page
//
// The session middleware is stubbed so the route runs against one fixed Memex with the
// access level each case states.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../middleware/session.js", async () => {
  const { createMiddleware } = await import("hono/factory");
  return {
    sessionMiddleware: createMiddleware(async (_c: unknown, next: () => Promise<void>) => next()),
  };
});

import { db } from "../db/connection.js";
import { documents, orgMemberships } from "../db/schema.js";
import { createStandard, flagDrift } from "../services/standards.js";
import { assignComment } from "../services/comment-mentions.js";
import { INVALID_DRIFT_CURSOR_CODE } from "../services/drift-inbox.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { upsertUserByEmail } from "../services/users.js";
import { makeTestMemex } from "../services/test-helpers.js";
import driftRouter from "./drift.js";
import { makeTestAppWithTenant } from "./route-test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const acRef = (n: number) => `${SPEC}/acs/ac-${n}`;

const createdDocIds: string[] = [];
let memexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("drift-605-rest");
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const member = await upsertUserByEmail(`drift-605-rest-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`);
  await db.insert(orgMemberships).values({ userId: member.id, orgId, role: "member" });
  const std = await createStandard(memexId, { title: "Rules", sections: [{ sectionType: "do", content: "Do X." }] });
  createdDocIds.push(std.id);
  const assigned = await flagDrift(memexId, std.sections[0].id, "assigned one");
  await flagDrift(memexId, std.sections[0].id, "unassigned one");
  await assignComment(memexId, assigned.id, member.id, { actorUserId: member.id });
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

function appAs(accessLevel: "read" | "write") {
  const app = makeTestAppWithTenant({ memexId, accessLevel });
  app.route("/api/drift", driftRouter);
  return app;
}

type Row = { content: string; assignee?: { email: string | null } | null };

describe("GET /api/drift by access level (spec-605)", () => {
  it("a member sees each item's assignee; a reader who cannot write gets the rows without it", async () => {
    tagAc(acRef(27));
    const asMember = (await (await appAs("write").request("/api/drift")).json()) as { items: Row[] };
    expect(asMember.items).toHaveLength(2);
    const byContent = new Map(asMember.items.map((r) => [r.content, r]));
    expect(byContent.get("assigned one")?.assignee?.email).toMatch(/@example\.test$/);
    expect(byContent.get("unassigned one")?.assignee).toBeNull();

    const res = await appAs("read").request("/api/drift");
    expect(res.status).toBe(200);
    const raw = await res.text();
    const asReader = JSON.parse(raw) as { items: Row[] };
    expect(asReader.items).toHaveLength(2);
    for (const row of asReader.items) expect(Object.keys(row)).not.toContain("assignee");
    expect(raw).not.toContain("@example.test");
  });

  it("refuses a cursor it did not issue with a 400 and its code", async () => {
    tagAc(acRef(10));
    const res = await appAs("write").request("/api/drift?cursor=cut-sho");
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code?: string; error?: string };
    expect(body.code).toBe(INVALID_DRIFT_CURSOR_CODE);
  });
});
