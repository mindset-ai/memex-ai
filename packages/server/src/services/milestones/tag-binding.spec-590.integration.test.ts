// spec-590 t-6 — the three functions the tag service calls (boundMilestoneFor,
// recordScopeChange, assertTagChangeAllowed), the switch-off helper, and the lock a
// create takes so binding an existing tag cannot race a concurrent tag apply.
//
// t-8 wires these into services/tags.ts; here they are exercised directly, the way
// setTagOnDoc / removeTagFromDoc / renameTag / deleteTag will call them.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { documents, memexes, milestoneEvents, milestones, tags } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  archiveMilestone,
  assertMilestonesEnabled,
  assertTagChangeAllowed,
  boundMilestoneFor,
  createMilestone,
  milestonesEnabled,
  recordScopeChange,
} from "./index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const __dirname = dirname(fileURLToPath(import.meta.url));

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let valueSeq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("mstag");
  ctx = { actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "mcp" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function bound(value?: string) {
  const v = value ?? `bind-${++valueSeq}`;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Milestone ${v}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: v },
  });
  const [row] = await db.select().from(milestones).where(eq(milestones.documentId, ms.id));
  const [tag] = await db.select().from(tags).where(eq(tags.id, row.tagId));
  return { ms, tag };
}

async function scopeEvents(specId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.specId, specId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected a refusal").not.toBeNull();
  return err as Error;
}

describe("boundMilestoneFor", () => {
  it("maps each bound tag id to its milestone, archived included, and leaves unbound ids out", async () => {
    tagAc(AC(44));
    const a = await bound();
    const b = await bound();
    await archiveMilestone(ctx, fx.memexId, b.ms.handle, "Archived in a test");
    const loose = await seedTag(fx.memexId, `loose-${++valueSeq}`);

    const map = await boundMilestoneFor(fx.memexId, [a.tag.id, b.tag.id, loose]);
    expect(map.get(a.tag.id)).toEqual({
      tagId: a.tag.id,
      milestoneId: a.ms.id,
      handle: a.ms.handle,
      title: a.ms.title,
      archived: false,
      // spec-598 dec-3: the binding carries the stage too.
      stage: "plan",
    });
    expect(map.get(b.tag.id)).toMatchObject({ milestoneId: b.ms.id, archived: true });
    expect(map.has(loose)).toBe(false);
    expect((await boundMilestoneFor(fx.memexId, [])).size).toBe(0);
  });

  it("never reports another Memex's binding", async () => {
    tagAc(AC(44));
    const a = await bound();
    const other = await seedMilestoneMemex("mstago");
    expect((await boundMilestoneFor(other.memexId, [a.tag.id])).size).toBe(0);
  });
});

describe("recordScopeChange", () => {
  it("writes spec_joined for the bound tag that was added, in the caller's transaction, attributed", async () => {
    tagAc(AC(44));
    tagAc(AC(8));
    const { ms, tag } = await bound();
    const spec = await seedSpec(fx.memexId);
    const recorded = await db.transaction(async (tx) => {
      return recordScopeChange(tx, { memexId: fx.memexId, specId: spec.id, joinedTagId: tag.id, ctx });
    });
    expect(recorded.joined).toMatchObject({ milestoneId: ms.id, handle: ms.handle });
    expect(recorded.left).toEqual([]);
    const events = await scopeEvents(spec.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "spec_joined",
      milestoneId: ms.id,
      milestoneHandle: ms.handle,
      specHandle: spec.handle,
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "mcp",
      reason: null,
    });
  });

  it("writes spec_left on every milestone a removed or displaced tag was bound to, with the reason", async () => {
    tagAc(AC(44));
    tagAc(AC(8));
    const from = await bound();
    const to = await bound();
    const spec = await seedSpec(fx.memexId);
    const recorded = await db.transaction((tx) =>
      recordScopeChange(tx, {
        memexId: fx.memexId,
        specId: spec.id,
        joinedTagId: to.tag.id,
        leftTagIds: [from.tag.id],
        ctx,
        reason: "Belongs with checkout",
      }),
    );
    expect(recorded.left.map((m) => m.handle)).toEqual([from.ms.handle]);
    const events = await scopeEvents(spec.id);
    // One transaction: both rows share created_at, so compare without relying on order.
    expect(events.map((e) => [e.kind, e.milestoneHandle, e.reason]).sort()).toEqual([
      ["spec_joined", to.ms.handle, "Belongs with checkout"],
      ["spec_left", from.ms.handle, "Belongs with checkout"],
    ]);
  });

  it("writes nothing for unbound tags or a document that is not a Spec", async () => {
    tagAc(AC(44));
    const loose = await seedTag(fx.memexId, `loose-${++valueSeq}`);
    const spec = await seedSpec(fx.memexId);
    const none = await db.transaction((tx) =>
      recordScopeChange(tx, { memexId: fx.memexId, specId: spec.id, joinedTagId: loose, leftTagIds: [loose], ctx }),
    );
    expect(none).toEqual({ joined: null, left: [] });
    expect(await scopeEvents(spec.id)).toEqual([]);

    const { tag } = await bound();
    const [doc] = await db
      .insert(documents)
      .values({ memexId: fx.memexId, handle: `doc-${9000 + ++valueSeq}`, title: "runbook", docType: "document" })
      .returning({ id: documents.id });
    const skipped = await db.transaction((tx) =>
      recordScopeChange(tx, { memexId: fx.memexId, specId: doc.id, joinedTagId: tag.id, ctx }),
    );
    expect(skipped).toEqual({ joined: null, left: [] });
  });

  it("rolls back with the caller's transaction", async () => {
    tagAc(AC(44));
    const { tag } = await bound();
    const spec = await seedSpec(fx.memexId);
    await db
      .transaction(async (tx) => {
        await recordScopeChange(tx, { memexId: fx.memexId, specId: spec.id, joinedTagId: tag.id, ctx });
        throw new Error("rollback");
      })
      .catch(() => {});
    expect(await scopeEvents(spec.id)).toEqual([]);
  });

  it("records while Milestones is switched off (hides, never unprotects)", async () => {
    tagAc(AC(44));
    const off = await seedMilestoneMemex("mstagoff");
    const offCtx: RequestCtx = { actorUserId: off.actor.id, channel: "rest_ui" };
    const ms = await createMilestone(offCtx, off.memexId, {
      title: "Was on",
      ownerUserId: off.actor.id,
      tag: { kind: "new", value: "was-on" },
    });
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const [row] = await db.select().from(milestones).where(eq(milestones.documentId, ms.id));
    const spec = await seedSpec(off.memexId);
    const rec = await db.transaction((tx) =>
      recordScopeChange(tx, { memexId: off.memexId, specId: spec.id, joinedTagId: row.tagId, ctx: offCtx }),
    );
    expect(rec.joined?.handle).toBe(ms.handle);
    expect((await scopeEvents(spec.id)).map((e) => [e.kind, e.actorName])).toEqual([["spec_joined", off.actor.name]]);
  });
});

describe("assertTagChangeAllowed", () => {
  it("refuses deleting a bound tag, archived milestones included, naming the milestone", async () => {
    tagAc(AC(44));
    const live = await bound();
    const parked = await bound();
    await archiveMilestone(ctx, fx.memexId, parked.ms.handle, "Archived in a test");
    for (const { ms, tag } of [live, parked]) {
      const err = await refusal(assertTagChangeAllowed(tag, { kind: "delete" }));
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.message).toContain(ms.handle);
    }
  });

  it("allows a rename within the group (any case) and refuses one out of it", async () => {
    tagAc(AC(44));
    const { ms, tag } = await bound();
    await expect(assertTagChangeAllowed(tag, { kind: "rename", newScope: "milestone" })).resolves.toBeUndefined();
    await expect(assertTagChangeAllowed(tag, { kind: "rename", newScope: "Milestone" })).resolves.toBeUndefined();
    for (const newScope of ["release", null]) {
      const err = await refusal(assertTagChangeAllowed(tag, { kind: "rename", newScope }));
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.message).toContain(ms.handle);
      expect(err.message).toContain("milestone");
    }
  });

  it("allows anything on an unbound tag", async () => {
    tagAc(AC(44));
    const id = await seedTag(fx.memexId, `free-${++valueSeq}`);
    const [tag] = await db.select().from(tags).where(eq(tags.id, id));
    await expect(assertTagChangeAllowed(tag, { kind: "delete" })).resolves.toBeUndefined();
    await expect(assertTagChangeAllowed(tag, { kind: "rename", newScope: null })).resolves.toBeUndefined();
  });

  it("guards a bound tag while Milestones is switched off", async () => {
    tagAc(AC(44));
    const { tag } = await bound();
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
    try {
      expect(await refusal(assertTagChangeAllowed(tag, { kind: "delete" }))).toBeInstanceOf(ValidationError);
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, fx.memexId));
    }
  });
});

describe("the switch-off helper", () => {
  it("resolves milestones_enabled and refuses with the one fixed message", async () => {
    tagAc(AC(2));
    expect(MILESTONES_DISABLED_MESSAGE).toBe(
      "Milestones is not enabled for this Memex. An org admin can turn it on in Memex settings.",
    );
    const off = await seedMilestoneMemex("msswoff", { enabled: false });
    expect(await milestonesEnabled(fx.memexId)).toBe(true);
    expect(await milestonesEnabled(off.memexId)).toBe(false);
    await expect(assertMilestonesEnabled(fx.memexId)).resolves.toBeUndefined();
    const err = await refusal(assertMilestonesEnabled(off.memexId));
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.message).toBe(MILESTONES_DISABLED_MESSAGE);
    // An unknown Memex reads as off, never as an error that reveals anything.
    expect(await milestonesEnabled("00000000-0000-0000-0000-000000000000")).toBe(false);
  });
});

describe("create vs a concurrent tag apply (the per-Memex tag-scope lock)", () => {
  it("uses the same advisory key as services/tags.ts", () => {
    tagAc(AC(29));
    const tagsSrc = readFileSync(resolve(__dirname, "../tags.ts"), "utf8");
    const mine = readFileSync(resolve(__dirname, "tag-binding.ts"), "utf8");
    expect(tagsSrc).toContain("`memex-tag-scope:${memexId}`");
    expect(mine).toContain("`memex-tag-scope:${memexId}`");
  });

  it("waits for an in-flight apply to commit, then records the Spec it linked", async () => {
    tagAc(AC(29));
    const tagId = await seedTag(fx.memexId, `race-${++valueSeq}`);
    const spec = await seedSpec(fx.memexId);
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let applyLocked: () => void = () => {};
    const locked = new Promise<void>((r) => (applyLocked = r));

    // Stand-in for setTagOnDoc mid-transaction: the shared tag-scope lock is held and
    // the link is written but not yet committed.
    const apply = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`memex-tag-scope:${fx.memexId}`}, 0))`,
      );
      await tx.execute(
        sql`INSERT INTO document_tags (memex_id, document_id, tag_id) VALUES (${fx.memexId}, ${spec.id}, ${tagId})`,
      );
      applyLocked();
      await held;
    });
    await locked;
    let createDone = false;
    const create = createMilestone(ctx, fx.memexId, {
      title: "Raced",
      ownerUserId: fx.actor.id,
      tag: { kind: "existing", tagId },
    }).then((r) => {
      createDone = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(createDone).toBe(false);
    release();
    await apply;
    const ms = await create;
    expect(ms.joinedSpecHandles).toEqual([spec.handle]);
    expect((await scopeEvents(spec.id)).map((e) => e.kind)).toEqual(["spec_joined"]);
  });
});

describe("review follow-ups", () => {
  it("assertTagChangeAllowed reads through the caller's transaction when given one", async () => {
    tagAc(AC(44));
    const id = await seedTag(fx.memexId, `in-tx-${++valueSeq}`);
    const [tag] = await db.select().from(tags).where(eq(tags.id, id));
    class Rollback extends Error {}
    await db
      .transaction(async (tx) => {
        // A binding that exists only inside this uncommitted transaction.
        const [doc] = await tx
          .insert(documents)
          .values({ memexId: fx.memexId, handle: `ms-${9000 + ++valueSeq}`, title: "in tx", docType: "milestone" })
          .returning({ id: documents.id });
        await tx.insert(milestones).values({ documentId: doc.id, memexId: fx.memexId, tagId: id, rankKey: "V" });
        await expect(assertTagChangeAllowed(tag, { kind: "delete" }, tx)).rejects.toBeInstanceOf(ValidationError);
        throw new Rollback();
      })
      .catch((e: unknown) => {
        if (!(e instanceof Rollback)) throw e;
      });
    await expect(assertTagChangeAllowed(tag, { kind: "delete" })).resolves.toBeUndefined();
  });

  it("tag-binding.ts writes in exactly one place: recordScopeChange's history insert", () => {
    tagAc(AC(44));
    const src = readFileSync(resolve(__dirname, "tag-binding.ts"), "utf8");
    const writes = src.match(/\.(insert|update|delete)\(/g) ?? [];
    expect(writes).toEqual([".insert("]);
    expect(src).toContain("await tx.insert(milestoneEvents).values(rows);");
  });
});
