// spec-648 — the Inbox's server reads, through the full app + middleware stack.
//
//   ac-8  GET /api/:ns/:mx/inbox/count answers { drift, issues, total } for the CALLER:
//         open drift assigned to them + open issues on Specs assigned to them. A member
//         with no assignments gets zeros; a non-member gets 404 (std-4, std-7).
//   ac-6  GET /drift and /drift/count take ?assignee=me (the Inbox's "Assigned to me"
//         default), narrowing to the caller's items; any other assignee value is a 400.
//
// The badge half and the tab half must agree, so each count is compared with the list
// the matching Inbox tab reads.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  // Auth-mode session middleware so per-user Bearer tokens are honoured (as
  // issues-list.integration.test.ts does).
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, issues, orgMemberships } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { createIssue } from "../services/issues.js";
import { assign } from "../services/doc-assignees.js";
import { createStandard, flagDrift } from "../services/standards.js";
import { assignComment } from "../services/comment-mentions.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { upsertUserByEmail } from "../services/users.js";
import { signSessionToken } from "../services/auth-jwt.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-648";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const createdDocIds: string[] = [];
let nsSlug: string;
let devBearer: string;
let otherBearer: string;
let strangerBearer: string;
let mineDriftId: string;

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

beforeAll(async () => {
  const made = await makeTestMemexWithDevAdmin("s648inbox");
  const memexId = made.memexId;
  nsSlug = made.slug;

  const dev = await upsertUserByEmail("dev@memex.ai");
  devBearer = signSessionToken(dev.id);

  // A second member who is assigned nothing, and a signed-in stranger.
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const other = await upsertUserByEmail(`s648-other-${uniq()}@example.test`);
  await db.insert(orgMemberships).values({ userId: other.id, orgId, role: "member" });
  otherBearer = signSessionToken(other.id);
  const stranger = await upsertUserByEmail(`s648-stranger-${uniq()}@example.test`);
  strangerBearer = signSessionToken(stranger.id);

  // Drift: one assigned to dev, one to the other member, one to nobody.
  const std = await createStandard(memexId, { title: "Rules", sections: [{ sectionType: "do", content: "Do X." }] });
  createdDocIds.push(std.id);
  const mine = await flagDrift(memexId, std.sections[0].id, "dev's drift");
  const theirs = await flagDrift(memexId, std.sections[0].id, "other's drift");
  await flagDrift(memexId, std.sections[0].id, "nobody's drift");
  await assignComment(memexId, mine.id, dev.id, { actorUserId: dev.id });
  await assignComment(memexId, theirs.id, other.id, { actorUserId: dev.id });
  mineDriftId = mine.id;

  // Issues: two open on a Spec assigned to dev (plus a resolved one), one open on an
  // unassigned Spec, one open on an assigned but ARCHIVED Spec.
  const assigned = await createDocDraft(memexId, "Assigned spec", "Purpose", "spec");
  createdDocIds.push(assigned.id);
  await updateDocStatus(memexId, assigned.id, "build");
  await assign(memexId, assigned.id, dev.id, dev.id);
  await createIssue({ memexId, docId: assigned.id, title: "Open bug", body: "x", type: "bug" });
  await createIssue({ memexId, docId: assigned.id, title: "Open todo", body: "x", type: "todo" });
  const resolved = await createIssue({ memexId, docId: assigned.id, title: "Resolved", body: "x", type: "bug" });
  await db.update(issues).set({ status: "resolved" }).where(inArray(issues.id, [resolved.id]));

  const unassigned = await createDocDraft(memexId, "Unassigned spec", "Purpose", "spec");
  createdDocIds.push(unassigned.id);
  await createIssue({ memexId, docId: unassigned.id, title: "Not mine", body: "x", type: "bug" });

  const archived = await createDocDraft(memexId, "Archived spec", "Purpose", "spec");
  createdDocIds.push(archived.id);
  await assign(memexId, archived.id, dev.id, dev.id);
  await createIssue({ memexId, docId: archived.id, title: "On an archived spec", body: "x", type: "bug" });
  await db.update(documents).set({ archivedAt: new Date() }).where(inArray(documents.id, [archived.id]));
});

afterAll(async () => {
  if (createdDocIds.length) {
    await db.delete(issues).where(inArray(issues.docId, createdDocIds)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
});

function get(path: string, bearer: string): Promise<Response> {
  const headers = new Headers({ Host: "memex.ai", Authorization: `Bearer ${bearer}` });
  return Promise.resolve(app.request(`/api/${nsSlug}/main${path}`, { method: "GET", headers }));
}

describe("spec-648 — GET /inbox/count (ac-8)", () => {
  it("counts only the caller's open drift and the open issues on the caller's Specs", async () => {
    tagAc(AC(8));
    const res = await get("/inbox/count", devBearer);
    expect(res.status).toBe(200);
    // 1 drift assigned to dev; 2 open issues on dev's live Spec (the resolved one, the
    // unassigned Spec's and the archived Spec's are all out).
    expect(await res.json()).toEqual({ drift: 1, issues: 2, total: 3, driftOpen: 3 });
  });

  it("agrees with the lists the Inbox's Assigned-to-me tabs read", async () => {
    tagAc(AC(8));
    const count = (await (await get("/inbox/count", devBearer)).json()) as { drift: number; issues: number };
    const drift = (await (await get("/drift?assignee=me", devBearer)).json()) as { items: unknown[] };
    const mine = (await (await get("/issues-list?scope=mine", devBearer)).json()) as { items: unknown[] };
    expect(count.drift).toBe(drift.items.length);
    expect(count.issues).toBe(mine.items.length);
  });

  it("is zero for a member with nothing assigned (the badge then hides)", async () => {
    tagAc(AC(8));
    const res = await get("/inbox/count", otherBearer);
    expect(res.status).toBe(200);
    // The other member holds one drift item, and no Spec.
    expect(await res.json()).toEqual({ drift: 1, issues: 0, total: 1, driftOpen: 3 });
  });

  // spec-669 dec-8 (ac-27): the Everyone view's count and the quiet badge read the
  // Memex's open total, which is the same for every member whatever is assigned to them.
  it("also reports every open drift item in the Memex, the same for every member", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-669/acs/ac-27");
    const forDev = (await (await get("/inbox/count", devBearer)).json()) as { driftOpen: number };
    const forOther = (await (await get("/inbox/count", otherBearer)).json()) as { driftOpen: number };
    expect(forDev.driftOpen).toBe(3);
    expect(forOther.driftOpen).toBe(3);
    const everyone = (await (await get("/drift/count", devBearer)).json()) as { count: number };
    expect(forDev.driftOpen).toBe(everyone.count);
  });

  it("404s a signed-in non-member (std-7)", async () => {
    tagAc(AC(8));
    const res = await get("/inbox/count", strangerBearer);
    expect(res.status).toBe(404);
  });
});

describe("spec-648 — ?assignee=me on the drift reads (ac-6)", () => {
  it("narrows the drift list and its count to the caller's items", async () => {
    tagAc(AC(6));
    const list = (await (await get("/drift?assignee=me", devBearer)).json()) as {
      items: Array<{ commentId: string }>;
      total: number;
    };
    expect(list.items.map((i) => i.commentId)).toEqual([mineDriftId]);
    expect(list.total).toBe(1);
    const count = (await (await get("/drift/count?assignee=me", devBearer)).json()) as { count: number };
    expect(count.count).toBe(1);
    // Without the filter, everyone's items come back (Everyone).
    const all = (await (await get("/drift", devBearer)).json()) as { items: unknown[] };
    expect(all.items).toHaveLength(3);
  });

  it("refuses an assignee value other than me rather than widening silently", async () => {
    tagAc(AC(6));
    const res = await get("/drift?assignee=someone", devBearer);
    expect(res.status).toBe(400);
    const countRes = await get("/drift/count?assignee=someone", devBearer);
    expect(countRes.status).toBe(400);
  });
});
