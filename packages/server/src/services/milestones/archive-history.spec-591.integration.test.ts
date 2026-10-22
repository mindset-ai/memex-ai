// spec-591 t-5 (dec-8; ac-19, ac-31) — archiving or restoring a member Spec, by any
// route, writes the milestone's history.
//
// What this file proves, through the full Hono app against a real Postgres (the Spec
// page and the Specs list both archive and restore through POST /docs/:id/archive and
// /restore; sign-off's won't do calls archiveDoc with `via: 'wont_do'`):
//   - archive writes `spec_archived` (spec id and handle, the reason, who and how, and
//     to_value.via 'archive') for the milestone whose bound tag the Spec carries, and
//     restore writes `spec_restored`, each in the archive's own transaction;
//   - both still write with Milestones switched off ("hide, never unprotect", spec-590),
//     so a milestone switched back on has no gap;
//   - a Spec that carries no milestone's tag writes nothing, and an idempotent re-archive
//     or re-restore writes nothing either;
//   - a Done milestone gets the row while its frozen done_record and done_at stay the same;
//   - won't do (sign-off's route) is the same archive, marked `via: 'wont_do'`.
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; fresh milestones and
// Specs per case.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../../db/connection.js";
import { app } from "../../app.js";
import { documentTags, memexes, milestoneEvents, milestones, namespaces, users } from "../../db/schema.js";
import { signSessionToken } from "../auth-jwt.js";
import { ensureUserNamespace } from "../user-namespaces.js";
import { createOrgForUser } from "../orgs.js";
import { archiveDoc, createDocDraft } from "../documents.js";

const AC19 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-19";
const AC31 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-31";
const ACTOR_NAME = "Archive History Owner";
const run = crypto.randomUUID().slice(0, 8);

interface Person {
  id: string;
  bearer: string;
}
interface Tenant {
  ns: string;
  slug: string;
  memexId: string;
}

let owner: Person;
let home: Tenant;
let seq = 0;
const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({ email: `s591-archist-${run}@example.com`, name: ACTOR_NAME, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  owner = { id: user.id, bearer: signSessionToken(user.id) };
  const org = await createOrgForUser({ slug: `s591ah-${run}`, name: "Archive History Co", userId: owner.id });
  createdNamespaces.push(org.namespace.id);
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: org.namespace.id, slug: "main", name: "main", milestonesEnabled: true })
    .returning();
  home = { ns: org.namespace.slug, slug: "main", memexId: memex.id };
});

afterAll(async () => {
  await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaces)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai" });
  headers.set("Authorization", `Bearer ${owner.bearer}`);
  return Promise.resolve(
    app.request(`/api/${home.ns}/${home.slug}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

async function setSwitch(on: boolean): Promise<void> {
  await db.update(memexes).set({ milestonesEnabled: on }).where(eq(memexes.id, home.memexId));
}

/** A milestone (made through its REST route) and a Spec carrying its bound tag. */
async function memberSpec(): Promise<{ ms: { id: string; handle: string; tagId: string }; spec: { id: string; handle: string } }> {
  seq += 1;
  const res = await call("POST", "/milestones", {
    title: `Archive history ${seq}`,
    ownerUserId: owner.id,
    tag: { kind: "new", value: `archist-${run}-${seq}` },
  });
  expect(res.status).toBe(201);
  const created = (await res.json()) as { id: string; handle: string };
  const [row] = await db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, created.id));
  const spec = await createDocDraft(home.memexId, `Member ${seq}`, "Archive history fixture.", "spec");
  await db.insert(documentTags).values({ memexId: home.memexId, docId: spec.id, tagId: row.tagId });
  return { ms: { ...created, tagId: row.tagId }, spec: { id: spec.id, handle: spec.handle } };
}

async function archiveHistory(milestoneId: string) {
  const rows = await db
    .select({
      kind: milestoneEvents.kind,
      specId: milestoneEvents.specId,
      specHandle: milestoneEvents.specHandle,
      reason: milestoneEvents.reason,
      toValue: milestoneEvents.toValue,
      actorUserId: milestoneEvents.actorUserId,
      actorName: milestoneEvents.actorName,
      channel: milestoneEvents.channel,
    })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  return rows.filter((r) => r.kind === "spec_archived" || r.kind === "spec_restored");
}

describe("archive and restore of a member Spec write milestone history (dec-8)", () => {
  for (const on of [true, false]) {
    it(`by the REST route, with Milestones switched ${on ? "on" : "off"}: spec_archived then spec_restored, attributed`, async () => {
      tagAc(AC19);
      tagAc(AC31);
      const { ms, spec } = await memberSpec();
      await setSwitch(on);
      try {
        const archived = await call("POST", `/docs/${spec.id}/archive`, { reason: "  Folded into another Spec  " });
        expect(archived.status).toBe(200);
        const restored = await call("POST", `/docs/${spec.id}/restore`);
        expect(restored.status).toBe(200);
      } finally {
        await setSwitch(true);
      }

      const attribution = { actorUserId: owner.id, actorName: ACTOR_NAME, channel: "rest_ui" };
      expect(await archiveHistory(ms.id)).toEqual([
        {
          kind: "spec_archived",
          specId: spec.id,
          specHandle: spec.handle,
          reason: "Folded into another Spec",
          toValue: { via: "archive" },
          ...attribution,
        },
        { kind: "spec_restored", specId: spec.id, specHandle: spec.handle, reason: null, toValue: null, ...attribution },
      ]);
    });
  }

  it("an archive with no reason records none; re-archiving and re-restoring write nothing more", async () => {
    tagAc(AC19);
    const { ms, spec } = await memberSpec();
    expect((await call("POST", `/docs/${spec.id}/archive`, {})).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/archive`, { reason: "again" })).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/restore`)).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/restore`)).status).toBe(200);
    expect((await archiveHistory(ms.id)).map((r) => [r.kind, r.reason])).toEqual([
      ["spec_archived", null],
      ["spec_restored", null],
    ]);
  });

  it("a Spec that carries no milestone's tag writes nothing", async () => {
    tagAc(AC19);
    const { ms } = await memberSpec();
    const loner = await createDocDraft(home.memexId, `Loner ${run}`, "Not a member.", "spec");
    const before = await db.select({ id: milestoneEvents.id }).from(milestoneEvents).where(eq(milestoneEvents.memexId, home.memexId));
    expect((await call("POST", `/docs/${loner.id}/archive`, { reason: "Not needed" })).status).toBe(200);
    expect((await call("POST", `/docs/${loner.id}/restore`)).status).toBe(200);
    const after = await db.select({ id: milestoneEvents.id }).from(milestoneEvents).where(eq(milestoneEvents.memexId, home.memexId));
    expect(after.length).toBe(before.length);
    expect(await archiveHistory(ms.id)).toEqual([]);
  });

  it("a Done milestone gets the rows while its frozen done_record and done_at stay the same (dec-10)", async () => {
    tagAc(AC19);
    tagAc(AC31);
    const { ms, spec } = await memberSpec();
    const doneAt = new Date("2026-10-01T12:00:00.000Z");
    const record: DoneRecord = {
      doneAt: doneAt.toISOString(),
      originalPlan: { targetDate: "2026-10-01", specs: [{ id: spec.id, handle: spec.handle }], acs: [] },
      delivered: [],
      wontDo: [],
      moved: [],
      archivedElsewhere: [],
      issues: { settled: [], open: [] },
      acs: [],
      owner: ACTOR_NAME,
      assignees: [],
      targetDate: "2026-10-01",
      time: { elapsedDays: 10, activeDays: 10, reopenCount: 0 },
    };
    await db
      .update(milestones)
      .set({ stage: "done", doneAt, doneRecord: record })
      .where(eq(milestones.documentId, ms.id));
    const frozen = async () =>
      (await db.select({ doneAt: milestones.doneAt, doneRecord: milestones.doneRecord, stage: milestones.stage })
        .from(milestones)
        .where(eq(milestones.documentId, ms.id)))[0];
    const before = await frozen();

    expect((await call("POST", `/docs/${spec.id}/archive`, { reason: "Dropped after Done" })).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/restore`)).status).toBe(200);

    expect((await archiveHistory(ms.id)).map((r) => [r.kind, r.reason, r.actorName])).toEqual([
      ["spec_archived", "Dropped after Done", ACTOR_NAME],
      ["spec_restored", null, ACTOR_NAME],
    ]);
    expect(await frozen()).toEqual(before);
  });

  it("won't do (sign-off's route) is the same archive, marked via 'wont_do'", async () => {
    tagAc(AC19);
    tagAc(AC31);
    const { ms, spec } = await memberSpec();
    await archiveDoc(home.memexId, spec.id, { actorUserId: owner.id, channel: "rest_ui" }, "Out of scope", { via: "wont_do" });
    expect(await archiveHistory(ms.id)).toEqual([
      {
        kind: "spec_archived",
        specId: spec.id,
        specHandle: spec.handle,
        reason: "Out of scope",
        toValue: { via: "wont_do" },
        actorUserId: owner.id,
        actorName: ACTOR_NAME,
        channel: "rest_ui",
      },
    ]);
  });
});
