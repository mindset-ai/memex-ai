// spec-599 t-1 — archive and restore a tag in the tag service (dec-1, dec-3, s-2):
//   - ac-3: a tag no milestone holds is archived and restored, with no reason, stamped with
//     who from the request context; a milestone's tag is refused on its own, naming the
//     milestone, with Milestones on or off (spec-590 dec-12);
//   - ac-11: Specs keep an archived tag (listDocTags / listDocTagsForDocs, flagged), can
//     have it removed (a bound one still records spec_left), and can't be given it by name
//     (applyTagString / applyTagStrings) or by row (setTagOnDoc); the live reads leave it
//     out and the Manage-tags read lists it, flagged;
//   - ac-8: deleteTag refuses a carried tag with TAG_CARRIED_BY_SPECS_CODE, still refuses a
//     bound one first, and still deletes an unused unbound one;
//   - ac-20: listMemexTags (the pickers' and board filter's read) is pinned by EXPLAIN to
//     tags_memex_id_live_idx, reading no archived row.
// The reserved-name refusals (ac-12) are tags-reserved-names.spec-599.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  TAG_ARCHIVED_NAME_RESERVED_CODE,
  TAG_CARRIED_BY_SPECS_CODE,
  TAG_MILESTONE_BOUND_CODE,
} from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../db/connection.js";
import { documentTags, memexes, milestoneEvents, tags, type Tag } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { bus, type ChangeEvent } from "./bus.js";
import type { RequestCtx } from "./mutate.js";
import {
  applyTagString,
  applyTagStrings,
  archiveTag,
  deleteTag,
  listDocTags,
  listDocTagsForDocs,
  listMemexTags,
  listMemexTagsWithCounts,
  removeTagFromDoc,
  removeTagString,
  restoreTag,
  setTagOnDoc,
} from "./tags.js";
import { archiveOrRestoreTagWithin } from "./tag-archive.js";
import { createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;
const LIVE_IDX = "tags_memex_id_live_idx";

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;
const next = (label: string) => `${label}-${++seq}`;

beforeAll(async () => {
  fx = await seedMilestoneMemex("tagarch599");
  other = await seedMilestoneMemex("tagarch599o");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function readTag(id: string): Promise<Tag> {
  const [row] = await db.select().from(tags).where(eq(tags.id, id));
  return row;
}

async function archivedTag(label: string, scope = "area"): Promise<Tag> {
  const id = await seedTag(fx.memexId, next(label), scope);
  await archiveTag(ctx, fx.memexId, id);
  return readTag(id);
}

async function boundMilestone(memex: MilestoneFixtureMemex = fx) {
  const value = next("bound");
  const created = await createMilestone(
    { actorUserId: memex.actor.id, channel: "rest_ui" },
    memex.memexId,
    { title: `Milestone ${value}`, ownerUserId: memex.actor.id, tag: { kind: "new", value } },
  );
  return { id: created.id, handle: created.handle, tag: await readTag(created.tag.id) };
}

/** Archive a bound tag the way the milestone's composed archive does (spec-599 t-2). */
async function archiveWithinMilestonePath(memexId: string, tagId: string): Promise<void> {
  await runWithMemexId(memexId, () =>
    db.transaction((tx) =>
      archiveOrRestoreTagWithin(tx, memexId, tagId, { actorUserId: fx.actor.id, actorName: fx.actor.name }, "archive"),
    ),
  );
}

async function refusal(op: Promise<unknown>): Promise<ValidationError> {
  const err = await op.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  return err as ValidationError;
}

async function linkCount(tagId: string): Promise<number> {
  const rows = await db.select().from(documentTags).where(eq(documentTags.tagId, tagId));
  return rows.length;
}

async function busEvents(memexId: string, work: () => Promise<unknown>): Promise<ChangeEvent[]> {
  const seen: ChangeEvent[] = [];
  const off = bus.subscribe({ memexId }, (e) => seen.push(e));
  try {
    await work();
  } finally {
    off();
  }
  return seen;
}

// ── ac-3: archive and restore a tag ──────────────────────────────────────────

describe("ac-3: a tag no milestone holds is archived and restored, with no reason", () => {
  it("archive stamps who from the request context; restore clears all three stamps", async () => {
    tagAc(AC(3));
    const id = await seedTag(fx.memexId, next("plain"), "area");

    const events = await busEvents(fx.memexId, async () => {
      const archived = await archiveTag(ctx, fx.memexId, id);
      expect(archived.changed).toBe(true);
      expect(archived.tag.archivedAt).toBeInstanceOf(Date);
    });
    const row = await readTag(id);
    expect(row).toMatchObject({ archivedByUserId: fx.actor.id, archivedByName: fx.actor.name });
    expect(row.archivedAt).toBeInstanceOf(Date);
    const tagEvent = events.find((e) => e.entity === "tag");
    expect(tagEvent).toMatchObject({ action: "updated", channel: "rest_ui", actorUserId: fx.actor.id });

    const restored = await restoreTag(ctx, fx.memexId, id);
    expect(restored.changed).toBe(true);
    expect(await readTag(id)).toMatchObject({ archivedAt: null, archivedByUserId: null, archivedByName: null });
  });

  it("is idempotent: a second archive keeps the first archiver; restoring a live tag changes nothing", async () => {
    tagAc(AC(3));
    const id = await seedTag(fx.memexId, next("again"), "area");
    await archiveTag(ctx, fx.memexId, id);
    const first = await readTag(id);

    // A no-op writes nothing and emits nothing: no tag event, so no activity row.
    const againEvents = await busEvents(fx.memexId, async () => {
      const again = await archiveTag({ actorUserId: fx.member.id, channel: "mcp" }, fx.memexId, id);
      expect(again.changed).toBe(false);
    });
    expect(againEvents.filter((e) => e.entity === "tag")).toEqual([]);
    expect(await readTag(id)).toEqual(first);

    await restoreTag(ctx, fx.memexId, id);
    const liveEvents = await busEvents(fx.memexId, async () => {
      const live = await restoreTag(ctx, fx.memexId, id);
      expect(live.changed).toBe(false);
      expect(live.tag.archivedAt).toBeNull();
    });
    expect(liveEvents.filter((e) => e.entity === "tag")).toEqual([]);
  });

  it("an actor id naming no user archives unattributed, never failing the write", async () => {
    tagAc(AC(3));
    const id = await seedTag(fx.memexId, next("phantom"), "area");
    await archiveTag({ actorUserId: "00000000-0000-4000-8000-000000000000", channel: "mcp" }, fx.memexId, id);
    const row = await readTag(id);
    expect(row.archivedAt).toBeInstanceOf(Date);
    expect(row.archivedByUserId).toBeNull();
  });

  it("refuses a milestone's tag on its own, archive and restore alike, naming the milestone", async () => {
    tagAc(AC(3));
    const ms = await boundMilestone();
    for (const op of [archiveTag, restoreTag]) {
      const err = await refusal(op(ctx, fx.memexId, ms.tag.id));
      expect(err.code).toBe(TAG_MILESTONE_BOUND_CODE);
      expect(err.message).toContain(ms.handle);
    }
    expect((await readTag(ms.tag.id)).archivedAt).toBeNull();
  });

  it("still refuses a milestone's tag with Milestones switched off (spec-590 dec-12)", async () => {
    tagAc(AC(3));
    const off = await seedMilestoneMemex("tagarch599off");
    const ms = await boundMilestone(off);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const offCtx = { actorUserId: off.actor.id, channel: "rest_ui" as const };
    const err = await refusal(archiveTag(offCtx, off.memexId, ms.tag.id));
    expect(err.code).toBe(TAG_MILESTONE_BOUND_CODE);
  });

  it("a tag in another Memex is not found (std-7)", async () => {
    tagAc(AC(3));
    const foreign = await seedTag(other.memexId, next("foreign"), "area");
    await expect(archiveTag(ctx, fx.memexId, foreign)).rejects.toBeInstanceOf(NotFoundError);
    await expect(restoreTag(ctx, fx.memexId, foreign)).rejects.toBeInstanceOf(NotFoundError);
    expect((await readTag(foreign)).archivedAt).toBeNull();
  });
});

// ── The in-transaction step the milestone's composed archive calls (spec-599 t-2) ──
// Untagged: spec-599 ac-18 is proven by t-2's composed archive. This pins the seam's own
// contract: it never asks the binding guard, and it commits or rolls back with its caller.

describe("archiveOrRestoreTagWithin, inside the caller's transaction", () => {
  it("archives a milestone's tag (the milestone path is the legitimate one) and restores it", async () => {
    const ms = await boundMilestone();
    await archiveWithinMilestonePath(fx.memexId, ms.tag.id);
    expect(await readTag(ms.tag.id)).toMatchObject({ archivedByUserId: fx.actor.id, archivedByName: fx.actor.name });
    const restored = await runWithMemexId(fx.memexId, () =>
      db.transaction((tx) =>
        archiveOrRestoreTagWithin(tx, fx.memexId, ms.tag.id, { actorUserId: null, actorName: null }, "restore"),
      ),
    );
    expect(restored.changed).toBe(true);
    expect((await readTag(ms.tag.id)).archivedAt).toBeNull();
  });

  it("rolls back with its caller", async () => {
    const id = await seedTag(fx.memexId, next("rollback"), "area");
    await expect(
      runWithMemexId(fx.memexId, () =>
        db.transaction(async (tx) => {
          await archiveOrRestoreTagWithin(tx, fx.memexId, id, { actorUserId: null, actorName: null }, "archive");
          throw new Error("the milestone step failed");
        }),
      ),
    ).rejects.toThrow("the milestone step failed");
    expect((await readTag(id)).archivedAt).toBeNull();
  });

  it("a tag outside the Memex is not found", async () => {
    const foreign = await seedTag(other.memexId, next("foreign-tx"), "area");
    await expect(
      runWithMemexId(fx.memexId, () =>
        db.transaction((tx) =>
          archiveOrRestoreTagWithin(tx, fx.memexId, foreign, { actorUserId: null, actorName: null }, "archive"),
        ),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

// ── ac-11: Specs keep an archived tag, can drop it, can't be given it ───────

describe("ac-11: an archived tag on Specs", () => {
  it("stays on the Specs that carry it, flagged, in listDocTags and listDocTagsForDocs", async () => {
    tagAc(AC(11));
    const spec = await seedSpec(fx.memexId);
    const id = await seedTag(fx.memexId, next("kept"), "area");
    await linkTag(fx.memexId, id, [spec.id]);
    await archiveTag(ctx, fx.memexId, id);

    const one = await listDocTags(fx.memexId, spec.id);
    expect(one.map((t) => t.id)).toEqual([id]);
    expect(one[0]!.archivedAt).toBeInstanceOf(Date);
    const many = await listDocTagsForDocs(fx.memexId, [spec.id]);
    expect(many.get(spec.id)?.map((t) => [t.id, t.archivedAt !== null])).toEqual([[id, true]]);
    // A Spec read flags the tag archived; it never says who archived it, by id or name.
    for (const t of [one[0]!, many.get(spec.id)![0]!]) {
      expect(Object.keys(t)).not.toContain("archivedByUserId");
      expect(Object.keys(t)).not.toContain("archivedByName");
    }
  });

  it("no tag read or archive result exposes the archiver's user id; Manage tags gets the name", async () => {
    tagAc(AC(11));
    const id = await seedTag(fx.memexId, next("shape"), "area");
    const archived = await archiveTag(ctx, fx.memexId, id);
    expect(Object.keys(archived.tag)).not.toContain("archivedByUserId");
    expect(archived.tag.archivedByName).toBe(fx.actor.name);

    const managed = (await listMemexTagsWithCounts(fx.memexId, { milestonesVisible: true })).find((t) => t.id === id);
    expect(Object.keys(managed!)).not.toContain("archivedByUserId");
    expect(managed!.archivedByName).toBe(fx.actor.name);

    for (const t of await listMemexTags(fx.memexId)) {
      expect(Object.keys(t)).not.toContain("archivedByUserId");
      expect(Object.keys(t)).not.toContain("archivedByName");
    }
  });

  it("can be removed from a Spec, by id or by name", async () => {
    tagAc(AC(11));
    const [a, b] = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    const tag = await archivedTag("removable");
    await linkTag(fx.memexId, tag.id, [a.id, b.id]);

    expect((await removeTagFromDoc(ctx, fx.memexId, a.id, tag.id)).removed).toBe(1);
    expect(await removeTagString(ctx, fx.memexId, b.id, `area::${tag.value}`)).toMatchObject({ id: tag.id });
    expect(await linkCount(tag.id)).toBe(0);
  });

  it("removing an archived milestone's tag still records the Spec leaving it", async () => {
    tagAc(AC(11));
    const ms = await boundMilestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag);
    await archiveWithinMilestonePath(fx.memexId, ms.tag.id);

    await removeTagFromDoc(ctx, fx.memexId, spec.id, ms.tag.id);
    const rows = await db
      .select({ kind: milestoneEvents.kind })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.specId, spec.id), eq(milestoneEvents.milestoneId, ms.id)));
    expect(rows.map((r) => r.kind).sort()).toEqual(["spec_joined", "spec_left"]);
  });

  it("can't be added by name (applyTagString, applyTagStrings): refused, pointing to restore", async () => {
    tagAc(AC(11));
    const spec = await seedSpec(fx.memexId);
    const tag = await archivedTag("unaddable");
    for (const op of [
      applyTagString(ctx, fx.memexId, spec.id, `area::${tag.value}`),
      applyTagStrings(ctx, fx.memexId, spec.id, [`AREA::${tag.value.toUpperCase()}`]),
    ]) {
      const err = await refusal(op);
      expect(err.code).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
      expect(err.message).toMatch(/restore/i);
    }
    expect(await linkCount(tag.id)).toBe(0);
  });

  it("can't be added by row either (setTagOnDoc), and nothing is written or displaced", async () => {
    tagAc(AC(11));
    const spec = await seedSpec(fx.memexId);
    const live = await seedTag(fx.memexId, next("live-sibling"), "area");
    await linkTag(fx.memexId, live, [spec.id]);
    const tag = await archivedTag("unaddable-row");

    const err = await refusal(setTagOnDoc(ctx, fx.memexId, spec.id, tag));
    expect(err.code).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
    expect(err.message).toContain(`area::${tag.value}`);
    expect(err.message).toMatch(/Restore it/);
    // The same-scope sibling was not displaced: the refusal comes before any write.
    expect((await listDocTags(fx.memexId, spec.id)).map((t) => t.id)).toEqual([live]);
  });

  it("is offered again once restored", async () => {
    tagAc(AC(11));
    const spec = await seedSpec(fx.memexId);
    const tag = await archivedTag("back");
    await restoreTag(ctx, fx.memexId, tag.id);
    const applied = await applyTagString(ctx, fx.memexId, spec.id, `area::${tag.value}`);
    expect(applied.id).toBe(tag.id);
  });

  it("leaves the live catalogue (pickers, board filter), and is listed flagged for Manage tags", async () => {
    tagAc(AC(11));
    const spec = await seedSpec(fx.memexId);
    const tag = await archivedTag("catalogue");
    await linkTag(fx.memexId, tag.id, [spec.id]);
    const live = await seedTag(fx.memexId, next("catalogue-live"), "area");

    const offered = (await listMemexTags(fx.memexId)).map((t) => t.id);
    expect(offered).toContain(live);
    expect(offered).not.toContain(tag.id);

    const managed = await listMemexTagsWithCounts(fx.memexId, { milestonesVisible: true });
    expect(managed.find((t) => t.id === tag.id)).toMatchObject({
      assignedCount: 1,
      archivedByName: fx.actor.name,
      milestone: null,
    });
    expect(managed.find((t) => t.id === tag.id)?.archivedAt).toBeInstanceOf(Date);
    expect(managed.find((t) => t.id === live)).toMatchObject({ archivedAt: null, archivedByName: null });
  });

  it("an archived milestone's tag is listed flagged with its milestone for Manage tags", async () => {
    tagAc(AC(11));
    const ms = await boundMilestone();
    await archiveWithinMilestonePath(fx.memexId, ms.tag.id);
    const managed = await listMemexTagsWithCounts(fx.memexId, { milestonesVisible: true });
    const row = managed.find((t) => t.id === ms.tag.id);
    expect(row?.archivedAt).toBeInstanceOf(Date);
    expect(row?.milestone).toMatchObject({ handle: ms.handle });
    expect((await listMemexTags(fx.memexId)).map((t) => t.id)).not.toContain(ms.tag.id);
  });
});

// ── ac-8: deleteTag ─────────────────────────────────────────────────────────

describe("ac-8: deleteTag deletes only a tag on no document and bound to no milestone", () => {
  it("refuses a tag Specs carry, with its own code, the count and the way forward; nothing is removed", async () => {
    tagAc(AC(8));
    const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    const id = await seedTag(fx.memexId, next("carried"), "area");
    await linkTag(fx.memexId, id, specs.map((s) => s.id));

    const err = await refusal(deleteTag(ctx, fx.memexId, id));
    expect(err.code).toBe(TAG_CARRIED_BY_SPECS_CODE);
    expect(err.code).not.toBe(TAG_MILESTONE_BOUND_CODE);
    expect(err.message).toContain("2 Specs carry it");
    expect(err.message).toMatch(/Archive it instead/);
    expect(await readTag(id)).toBeDefined();
    expect(await linkCount(id)).toBe(2);
  });

  it("refuses an archived tag Specs still carry, too", async () => {
    tagAc(AC(8));
    const spec = await seedSpec(fx.memexId);
    const tag = await archivedTag("carried-archived");
    await linkTag(fx.memexId, tag.id, [spec.id]);
    const err = await refusal(deleteTag(ctx, fx.memexId, tag.id));
    expect(err.code).toBe(TAG_CARRIED_BY_SPECS_CODE);
    expect(err.message).toContain("1 Spec carries it");
  });

  it("still refuses a milestone's tag first, naming the milestone, when Specs carry it too", async () => {
    tagAc(AC(8));
    const ms = await boundMilestone();
    await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
    const err = await refusal(deleteTag(ctx, fx.memexId, ms.tag.id));
    expect(err.code).toBe(TAG_MILESTONE_BOUND_CODE);
    expect(err.message).toContain(ms.handle);
  });

  it("still deletes an unused, unbound tag (a typo), live or archived", async () => {
    tagAc(AC(8));
    const typo = await seedTag(fx.memexId, next("typo"), "area");
    const archived = await archivedTag("typo-archived");
    for (const id of [typo, archived.id]) {
      const deleted = await deleteTag(ctx, fx.memexId, id);
      expect(deleted).toMatchObject({ removed: 1, affectedDocIds: [] });
      expect(await db.select().from(tags).where(eq(tags.id, id))).toHaveLength(0);
    }
  });
});

// ── ac-20: the live reads, pinned by EXPLAIN ────────────────────────────────

interface Captured {
  query: string;
  params: unknown[];
}

// The capture recipe of spec-milestone-line.spec-598 / burnup.spec-592: every statement
// leaves postgres-js as sqlClient.unsafe or inside sqlClient.begin; the RLS seam's
// set_config and a transaction's own begin are plumbing.
async function capture<T>(fn: () => Promise<T>): Promise<{ result: T; statements: Captured[] }> {
  const statements: Captured[] = [];
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  const record = (args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements.push({ query: String(args[0]), params: (args[1] as unknown[]) ?? [] });
  };
  type Unsafe = (...args: unknown[]) => unknown;
  type PgTx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: PgTx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: PgTx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        record(args);
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    record(args);
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

/**
 * EXPLAIN ANALYZE a captured statement with its own parameters, in a transaction that
 * rolls back, with enable_seqscan off: on near-empty test tables every path is equally
 * cheap, so ask which index serves the read (the migration's own pin does the same).
 */
async function explainAnalyze(stmt: Captured): Promise<string> {
  let plan = "";
  await sqlClient
    .begin(async (tx) => {
      await tx.unsafe("SET LOCAL enable_seqscan = off");
      const rows = (await tx.unsafe(
        `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) ${stmt.query}`,
        stmt.params as never[],
      )) as unknown as Array<Record<string, string>>;
      plan = rows.map((r) => Object.values(r)[0]).join("\n");
      throw new Error("rollback");
    })
    .catch((err: Error) => {
      if (err.message !== "rollback") throw err;
    });
  return plan;
}

describe("ac-20: the live tag reads ride the live-tag index and read no archived row", () => {
  it("listMemexTags (the pickers' and the board filter's read): one statement on tags_memex_id_live_idx", async () => {
    tagAc(AC(20));
    const heavy = await seedMilestoneMemex("tagarch599x");
    const heavyCtx = { actorUserId: heavy.actor.id, channel: "rest_ui" as const };
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await seedTag(heavy.memexId, `explain-${i}`, "area"));
    for (const id of ids.slice(3)) await archiveTag(heavyCtx, heavy.memexId, id);

    const { result, statements } = await capture(() => listMemexTags(heavy.memexId));
    expect(result.map((t) => t.id).sort()).toEqual(ids.slice(0, 3).sort());
    const reads = statements.filter((s) => /from "tags"/i.test(s.query));
    expect(reads).toHaveLength(1);
    expect(reads[0]!.query).toMatch(/"archived_at" is null/i);

    const plan = await explainAnalyze(reads[0]!);
    expect(plan, plan).toMatch(new RegExp(`(Index Scan using|Bitmap Index Scan on) ${LIVE_IDX}`));
    expect(plan, plan).not.toMatch(/Seq Scan/);
    expect(plan, plan).not.toMatch(/Rows Removed by Filter/);
    expect(plan, plan).toMatch(/actual rows=3 /);
  });
});
