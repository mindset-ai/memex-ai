// spec-583 t-10 (ac-30) — the cross-Spec accept's role check, driven through the MCP
// tool rather than the service.
//
// The service test passes the accepting user in the RequestCtx by hand. This one goes
// through executeServerTool, so it also proves the wiring: the authenticated user
// reaches the check as `actorUserId`. A check reading the wrong field would see no
// user at all and refuse everyone, and the service test could not notice.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, docMembers, memexes, namespaces, orgMemberships, users } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { getUserByEmail } from "../services/users.js";
import { createDocDraft } from "../services/documents.js";
import { createAc } from "../services/acs.js";
import { executeServerTool } from "../agent/tools.js";

const AC_30 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-30";
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let slug: string;
let devUserId: string;
let ownerId: string;

const run = (tool: string, input: Record<string, unknown>) => executeServerTool(memexId, tool, input, devUserId);

beforeAll(async () => {
  const seeded = await makeTestMemexWithDevAdmin("xam");
  memexId = seeded.memexId;
  slug = seeded.slug;
  devUserId = (await getUserByEmail("dev@memex.ai"))!.id;
  const [owner] = await db
    .insert(users)
    .values({ email: `y-owner-${Date.now()}@memex.ai`, name: "Owner of Y" } as typeof users.$inferInsert)
    .returning();
  ownerId = owner!.id;
  // Y's owner is a current member: a holder who has left the org does not count.
  const [ns] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  await db.insert(orgMemberships).values({ userId: ownerId, orgId: ns!.orgId!, role: "member" });
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(users).where(eq(users.id, ownerId)).catch(() => {});
});

describe("spec-583 t-10 — ac_supersession accept across Specs, through MCP (ac-30)", () => {
  it("refuses the caller until they hold a role on Y, then applies", async () => {
    tagAc(AC_30);
    const x = await createDocDraft(memexId, "causing Spec X", "purpose", "spec");
    const y = await createDocDraft(memexId, "criterion Spec Y", "purpose", "spec", undefined, undefined, ownerId);
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
    const xRef = `${slug}/main/specs/${x.handle}`;
    const yRef = `${slug}/main/specs/${y.handle}`;
    await run("decision", { verb: "create", ref: xRef, title: "Per line item, everywhere" });
    await run("decision", { verb: "resolve", ref: `${xRef}/decisions/dec-1`, resolution: "Per line item." });

    const proposed = await run("ac_supersession", {
      verb: "propose",
      ref: `${yRef}/acs/ac-${ac.seq}`,
      decision_ref: `${xRef}/decisions/dec-1`,
      proposed_statement: REPLACEMENT,
    });
    const commentRef = /ref: (\S+\/comments\/c-\d+)/.exec(proposed)![1]!;

    // The dev user is a Memex admin, but Y HAS an owner, so the admin fallback does
    // not apply: a role on Y is what counts.
    await expect(run("ac_supersession", { verb: "accept", ref: commentRef })).rejects.toThrow(/Owner of Y/);
    const [still] = await db.select().from(acs).where(eq(acs.id, ac.id));
    expect(still!.statement).toBe(ORIGINAL);

    await db.insert(docMembers).values({ memexId, docId: y.id, userId: devUserId, role: "editor" });
    await run("ac_supersession", { verb: "accept", ref: commentRef });
    const [after] = await db.select().from(acs).where(eq(acs.id, ac.id));
    expect(after!.statement).toBe(REPLACEMENT);
  });

  it("lists the revised criterion on Y as 'revised by' X's decision (ac-29)", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-583/acs/ac-29");
    const x = await createDocDraft(memexId, "causing Spec X2", "purpose", "spec");
    const y = await createDocDraft(memexId, "criterion Spec Y2", "purpose", "spec", undefined, undefined, devUserId);
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
    const xRef = `${slug}/main/specs/${x.handle}`;
    const yRef = `${slug}/main/specs/${y.handle}`;
    await run("decision", { verb: "create", ref: xRef, title: "Per line item" });
    await run("decision", { verb: "resolve", ref: `${xRef}/decisions/dec-1`, resolution: "Yes." });
    const proposed = await run("ac_supersession", {
      verb: "propose", ref: `${yRef}/acs/ac-${ac.seq}`, decision_ref: `${xRef}/decisions/dec-1`, proposed_statement: REPLACEMENT,
    });
    await run("ac_supersession", { verb: "accept", ref: /ref: (\S+\/comments\/c-\d+)/.exec(proposed)![1]! });

    const listed = await run("list", { of: "acs", ref: yRef });
    expect(listed).toContain(`revised by ${x.handle}/dec-1`);
  });
});
