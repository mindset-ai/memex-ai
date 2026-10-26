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
//   - a Spec that carries no milestone's tag writes nothing, an idempotent re-archive or
//     re-restore writes nothing either, and a stray link to another Memex's tag never
//     records on that Memex's milestone;
//   - a Done milestone gets the row while its frozen done_record and done_at stay the
//     same, and an archived milestone gets it too;
//   - won't do (sign-off's route) is the same archive, marked `via: 'wont_do'`;
//   - both emit `milestone/updated` for the milestone, so an open page refetches;
//   - the guards: concurrent archives (or restores) record one row; a ctx with no channel
//     rolls the whole archive back; the archive takes the tag-scope lock, shared, through
//     tag-binding.ts's exported helper (one key with the tag path and createMilestone).
//
// Fixtures follow std-37: unique users, orgs and Memexes per run; fresh milestones and
// Specs per case.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import { documentTags, documents, memexes, milestoneEvents, milestones, namespaces, users } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import { signSessionToken } from "../auth-jwt.js";
import { ensureUserNamespace } from "../user-namespaces.js";
import { createOrgForUser } from "../orgs.js";
import { archiveDoc, createDocDraft, restoreDoc } from "../documents.js";
import { lockTagScopeExclusive } from "./tag-binding.js";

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
let other: Tenant;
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
  const memexIn = async (slug: string): Promise<Tenant> => {
    const [memex] = await db
      .insert(memexes)
      .values({ namespaceId: org.namespace.id, slug, name: slug, milestonesEnabled: true })
      .returning();
    return { ns: org.namespace.slug, slug, memexId: memex.id };
  };
  home = await memexIn("main");
  other = await memexIn("other");
});

afterAll(async () => {
  await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaces)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

function call(method: string, path: string, body?: unknown, t: Tenant = home): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai" });
  headers.set("Authorization", `Bearer ${owner.bearer}`);
  return Promise.resolve(
    app.request(`/api/${t.ns}/${t.slug}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

const ctx = () => ({ actorUserId: owner.id, channel: "rest_ui" as const });

async function setSwitch(on: boolean): Promise<void> {
  await db.update(memexes).set({ milestonesEnabled: on }).where(eq(memexes.id, home.memexId));
}

/** A milestone of `t`, made through its REST route. */
async function milestoneIn(t: Tenant): Promise<{ id: string; handle: string; tagId: string }> {
  seq += 1;
  const res = await call(
    "POST",
    "/milestones",
    { title: `Archive history ${seq}`, ownerUserId: owner.id, tag: { kind: "new", value: `archist-${run}-${seq}` } },
    t,
  );
  expect(res.status).toBe(201);
  const created = (await res.json()) as { id: string; handle: string };
  const [row] = await db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, created.id));
  return { ...created, tagId: row.tagId };
}

/** A milestone of home and a Spec carrying its bound tag. */
async function memberSpec(): Promise<{ ms: { id: string; handle: string; tagId: string }; spec: { id: string; handle: string } }> {
  const ms = await milestoneIn(home);
  const spec = await createDocDraft(home.memexId, `Member ${seq}`, "Archive history fixture.", "spec");
  await db.insert(documentTags).values({ memexId: home.memexId, docId: spec.id, tagId: ms.tagId });
  return { ms, spec: { id: spec.id, handle: spec.handle } };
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

async function archivedAtOf(specId: string): Promise<Date | null> {
  const [row] = await db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, specId));
  return row.archivedAt;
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

  it("a stray link to another Memex's bound tag never records on that Memex's milestone", async () => {
    tagAc(AC19);
    const theirs = await milestoneIn(other);
    const spec = await createDocDraft(home.memexId, `Stray ${run}`, "Linked across Memexes.", "spec");
    // A row no service writes (document_tags' FKs are single-column, so the database
    // allows it): only the binding read's own memex predicates keep it out.
    await db.insert(documentTags).values({ memexId: home.memexId, docId: spec.id, tagId: theirs.tagId });
    expect((await call("POST", `/docs/${spec.id}/archive`, { reason: "Stray" })).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/restore`)).status).toBe(200);
    expect(await archiveHistory(theirs.id)).toEqual([]);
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
      doneBeforeStart: [],
      wontDo: [],
      moved: [],
      removed: [],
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

  it("an archived milestone gets the rows too (its record still reads through the tag)", async () => {
    tagAc(AC19);
    const { ms, spec } = await memberSpec();
    expect((await call("POST", `/milestones/${ms.handle}/archive`, { reason: "Folded in" })).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/archive`, { reason: "After the milestone" })).status).toBe(200);
    expect((await call("POST", `/docs/${spec.id}/restore`)).status).toBe(200);
    expect((await archiveHistory(ms.id)).map((r) => [r.kind, r.reason])).toEqual([
      ["spec_archived", "After the milestone"],
      ["spec_restored", null],
    ]);
  });

  it("won't do (sign-off's route) is the same archive, marked via 'wont_do'", async () => {
    tagAc(AC19);
    tagAc(AC31);
    const { ms, spec } = await memberSpec();
    await archiveDoc(home.memexId, spec.id, ctx(), "Out of scope", { via: "wont_do" });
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

describe("the live signal: an open milestone page refetches", () => {
  it("archive and restore each emit milestone/updated for the member Spec's milestone", async () => {
    tagAc(AC19);
    const { ms, spec } = await memberSpec();
    const seen: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId: home.memexId }, (e) => seen.push(e));
    const milestoneFrames = () =>
      seen.filter((e) => e.entity === "milestone" && e.action === "updated" && e.docId === ms.id).length;
    try {
      expect((await call("POST", `/docs/${spec.id}/archive`, { reason: "Live" })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(milestoneFrames()).toBe(1);
      expect((await call("POST", `/docs/${spec.id}/restore`)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 50));
      expect(milestoneFrames()).toBe(2);
    } finally {
      off();
    }
  });
});

describe("the guards", () => {
  it("two concurrent archives record one spec_archived and both resolve; so do two restores", async () => {
    tagAc(AC19);
    const { ms, spec } = await memberSpec();
    const archived = await Promise.all([
      archiveDoc(home.memexId, spec.id, ctx(), "First"),
      archiveDoc(home.memexId, spec.id, ctx(), "Second"),
    ]);
    expect(archived.every((d) => d.archivedAt !== null)).toBe(true);
    const restored = await Promise.all([restoreDoc(home.memexId, spec.id, ctx()), restoreDoc(home.memexId, spec.id, ctx())]);
    expect(restored.every((d) => d.archivedAt === null)).toBe(true);
    expect((await archiveHistory(ms.id)).map((r) => r.kind)).toEqual(["spec_archived", "spec_restored"]);
  });

  it("a ctx with no channel rolls the whole archive back: the Spec stays live and no row is written (std-32)", async () => {
    tagAc(AC19);
    tagAc(AC31);
    const { ms, spec } = await memberSpec();
    await expect(archiveDoc(home.memexId, spec.id, { actorUserId: owner.id }, "Unattributed")).rejects.toThrow(/channel/);
    expect(await archivedAtOf(spec.id)).toBeNull();
    expect(await archiveHistory(ms.id)).toEqual([]);
  });

  it("takes the tag-scope lock and reads the binding only through tag-binding.ts's exported helpers", () => {
    tagAc(AC19);
    const mine = readFileSync(resolve(__dirname, "archive-history.ts"), "utf8");
    // One reader and one lock key: the helpers are imported, nothing is copied here.
    expect(mine).toMatch(/import \{[^}]*\bbindingsOfSpec\b[^}]*\blockTagScopeShared\b[^}]*\} from "\.\/tag-binding\.js"/);
    expect(mine).toContain("await lockTagScopeShared(tx, record.memexId)");
    expect(mine).not.toContain("memex-tag-scope");
    expect(mine).not.toMatch(/pg_advisory/);
    expect(mine).not.toMatch(/from\(documentTags\)|from\(milestones\)/);
    // The exported helper is the shared mode of the one key services/tags.ts also uses.
    const binding = readFileSync(resolve(__dirname, "tag-binding.ts"), "utf8");
    expect(binding).toMatch(/export async function lockTagScopeShared[\s\S]*?pg_advisory_xact_lock_shared\(\$\{tagScopeLockKey\(memexId\)\}\)/);
    const key = "`memex-tag-scope:${memexId}`";
    expect(binding).toContain(key);
    expect(readFileSync(resolve(__dirname, "../tags.ts"), "utf8")).toContain(key);
  });

  it("waits for a createMilestone in flight (the tag-scope lock held exclusive), then records", async () => {
    tagAc(AC19);
    const { ms, spec } = await memberSpec();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let lockTaken: () => void = () => {};
    const locked = new Promise<void>((r) => (lockTaken = r));
    // Stand-in for createMilestone mid-transaction: the tag-scope lock held EXCLUSIVE.
    const create = db.transaction(async (tx) => {
      await lockTagScopeExclusive(tx, home.memexId);
      lockTaken();
      await held;
    });
    await locked;
    let archiveDone = false;
    const archive = archiveDoc(home.memexId, spec.id, ctx(), "Raced").then((d) => {
      archiveDone = true;
      return d;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(archiveDone).toBe(false);
    release();
    await create;
    await archive;
    expect((await archiveHistory(ms.id)).map((r) => [r.kind, r.reason])).toEqual([["spec_archived", "Raced"]]);
  });
});
