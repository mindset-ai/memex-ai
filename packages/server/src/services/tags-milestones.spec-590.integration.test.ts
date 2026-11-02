// spec-590 t-8 — the tag service's milestone integration, at the service seam every
// route calls (setTagOnDoc / applyTagString / applyTagStrings / removeTagFromDoc /
// renameTag / deleteTag):
//   - scope history: a Spec gaining or losing a bound tag writes spec_joined /
//     spec_left in the link change's own transaction, attributed (dec-9, std-32), and the
//     same mutate() emits milestone/spec_joined | spec_left beside document/updated
//     (std-8) — including the spec_left of a milestone the Spec is displaced from;
//   - the guards: a bound tag cannot be deleted (archived milestones included) or
//     renamed out of the milestone tag group, whatever the Milestones switch says
//     (dec-12, ac-30);
//   - placement: a joining Spec lands directly after the milestone's last Spec through
//     placeSpecs, after the tag transaction commits, behind afterCommit; a failed
//     placement leaves the join standing and returns the std-53 warning;
//   - concurrency: an apply racing a removal on one Spec records each link change once;
//   - module shape: tags.ts reaches milestones through the three calls only (ac-44).
//
// The concurrency case is deterministic, not a timing race (the t-5 pattern): a side
// connection holds the Spec row FOR UPDATE, both writes are seen queued behind it via
// pg_blocking_pids, then it lets go.
//
// Fixtures follow std-37: a fresh Memex per describe block from the milestone fixtures,
// unique tag values, and the one stub (placeSpecs) restored in `finally`.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, asc, eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { compareBoardOrder } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documentTags, documents, memexes, milestoneEvents, tags } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import { ValidationError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";
import {
  applyTagString,
  applyTagStrings,
  deleteTag,
  getOrCreateTag,
  listDocTags,
  removeTagFromDoc,
  renameTag,
  setTagOnDoc,
} from "./tags.js";
import { archiveMilestone, boundMilestoneFor, createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

// placeSpecs is stubbed only to FORCE a placement failure (std-53's warning path). Every
// other case runs the real function: the stub delegates unless `placement.fail` is set,
// and each case that sets it resets it in `finally` (std-37).
const placement = vi.hoisted(() => ({ fail: false, failOrder: false }));
vi.mock("./board-placement.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./board-placement.js")>();
  return {
    ...real,
    placeSpecs: (...args: Parameters<typeof real.placeSpecs>) =>
      placement.fail ? Promise.reject(new Error("placement stub: forced failure")) : real.placeSpecs(...args),
  };
});
// compareBoardOrder is stubbed only to FORCE the read of the milestone's last Spec to
// fail (the warning's fallback branch); it delegates unless `placement.failOrder` is set.
vi.mock("@memex/shared", async (importOriginal) => {
  const real = await importOriginal<typeof import("@memex/shared")>();
  return {
    ...real,
    compareBoardOrder: (...args: Parameters<typeof real.compareBoardOrder>) => {
      if (placement.failOrder) throw new Error("order stub: forced failure");
      return real.compareBoardOrder(...args);
    },
  };
});

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const __dirname = dirname(fileURLToPath(import.meta.url));

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let valueSeq = 0;

// The independent connection the lock holder and the probe run on (never the pool).
const side = postgres(process.env.DATABASE_URL as string, { max: 2, idle_timeout: 5 });

beforeAll(async () => {
  fx = await seedMilestoneMemex("mstags");
  ctx = { actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "mcp" };
});

afterAll(async () => {
  await side.end({ timeout: 5 }).catch(() => {});
  await cleanupMilestoneFixtures();
});

async function milestone(memex: MilestoneFixtureMemex = fx) {
  const value = `t8-${++valueSeq}`;
  const created = await createMilestone(
    { actorUserId: memex.actor.id, channel: "rest_ui" },
    memex.memexId,
    { title: `Milestone ${value}`, ownerUserId: memex.actor.id, tag: { kind: "new", value } },
  );
  const [tag] = await db.select().from(tags).where(eq(tags.id, created.tag.id));
  return { id: created.id, handle: created.handle, tag };
}

async function scopeEvents(specId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.specId, specId), inArray(milestoneEvents.kind, ["spec_joined", "spec_left"])))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

/** Every bus event for the Memex while `work` runs. */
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

const scopeBus = (events: ChangeEvent[]) =>
  events
    .filter((e) => e.entity === "milestone")
    .map((e) => ({ action: e.action, docId: e.docId, channel: e.channel, actorUserId: e.actorUserId }));

async function boardKeys(memexId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: documents.id, boardKey: documents.boardKey })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "spec")));
  return new Map(rows.map((r) => [r.id, r.boardKey as string]));
}

/** The handles of `specs` in board order. */
async function boardOrder(memexId: string, specs: readonly FixtureSpec[]): Promise<string[]> {
  const rows = await db
    .select({ id: documents.id, handle: documents.handle, boardKey: documents.boardKey })
    .from(documents)
    .where(inArray(documents.id, specs.map((s) => s.id)));
  return rows
    .map((r) => ({ id: r.id, handle: r.handle, boardKey: r.boardKey as string }))
    .sort(compareBoardOrder)
    .map((r) => r.handle);
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected a refusal").not.toBeNull();
  return err as Error;
}

describe("scope history and the bus on every tag write (ac-23, ac-8)", () => {
  it("applying a bound tag writes spec_joined in the same write, attributed, and emits milestone/spec_joined beside document/updated", async () => {
    tagAc(AC(23));
    tagAc(AC(8));
    tagAc(AC(3));
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);

    const events = await busEvents(fx.memexId, () =>
      applyTagString({ actorUserId: fx.actor.id, channel: "mcp" }, fx.memexId, spec.id, `milestone::${ms.tag.value}`),
    );

    const rows = await scopeEvents(spec.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "spec_joined",
      milestoneId: ms.id,
      milestoneHandle: ms.handle,
      specHandle: spec.handle,
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "mcp",
      reason: null,
    });
    expect(events.some((e) => e.entity === "document" && e.action === "updated" && e.docId === spec.id)).toBe(true);
    expect(scopeBus(events)).toEqual([
      { action: "spec_joined", docId: ms.id, channel: "mcp", actorUserId: fx.actor.id },
    ]);
  });

  it("re-applying a tag the Spec already carries is not a join: no row, no milestone event", async () => {
    tagAc(AC(23));
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag);

    const events = await busEvents(fx.memexId, () => setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag));

    expect(await scopeEvents(spec.id)).toHaveLength(1);
    expect(scopeBus(events)).toEqual([]);
  });

  it("a Spec displaced from another milestone writes and emits spec_left on that one, and spec_joined on the new one", async () => {
    tagAc(AC(23));
    tagAc(AC(3));
    const from = await milestone();
    const to = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, from.tag);

    const events = await busEvents(fx.memexId, () =>
      setTagOnDoc({ ...ctx, channel: "rest_ui" }, fx.memexId, spec.id, to.tag, fx.actor.id, {
        reason: "  Belongs with the checkout work  ",
      }),
    );

    // One milestone per Spec: it now carries only the new milestone's tag, so exactly one
    // milestone claims it, and the move records the reason it was given (ac-3).
    const onSpec = (await listDocTags(fx.memexId, spec.id)).map((t) => t.id);
    expect(onSpec).toEqual([to.tag.id]);
    const claimedBy = await boundMilestoneFor(fx.memexId, onSpec);
    expect([...claimedBy.values()].map((m) => m.handle)).toEqual([to.handle]);
    // Both rows come from one transaction, so they share created_at: compare as a set.
    const rows = (await scopeEvents(spec.id)).slice(1);
    expect(rows.map((r) => [r.kind, r.milestoneHandle, r.reason, r.channel]).sort()).toEqual([
      ["spec_joined", to.handle, "Belongs with the checkout work", "rest_ui"],
      ["spec_left", from.handle, "Belongs with the checkout work", "rest_ui"],
    ]);
    expect(scopeBus(events)).toEqual([
      { action: "spec_joined", docId: to.id, channel: "rest_ui", actorUserId: fx.actor.id },
      { action: "spec_left", docId: from.id, channel: "rest_ui", actorUserId: fx.actor.id },
    ]);
  });

  it("removing a bound tag writes spec_left in its own transaction and emits milestone/spec_left; removing it again does nothing", async () => {
    tagAc(AC(23));
    tagAc(AC(8));
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag);

    const events = await busEvents(fx.memexId, () =>
      removeTagFromDoc({ ...ctx, channel: "rest_ui" }, fx.memexId, spec.id, ms.tag.id, { reason: "Out of scope" }),
    );
    const again = await busEvents(fx.memexId, async () => {
      const res = await removeTagFromDoc(ctx, fx.memexId, spec.id, ms.tag.id);
      expect(res.removed).toBe(0);
    });

    const rows = await scopeEvents(spec.id);
    expect(rows.map((r) => [r.kind, r.reason, r.channel, r.actorUserId, r.actorName])).toEqual([
      ["spec_joined", null, "mcp", fx.actor.id, fx.actor.name],
      ["spec_left", "Out of scope", "rest_ui", fx.actor.id, fx.actor.name],
    ]);
    expect(events.some((e) => e.entity === "document" && e.action === "updated" && e.docId === spec.id)).toBe(true);
    expect(scopeBus(events)).toEqual([
      { action: "spec_left", docId: ms.id, channel: "rest_ui", actorUserId: fx.actor.id },
    ]);
    expect(scopeBus(again)).toEqual([]);
  });

  it("a removal across tenants stays a no-op, and an unbound tag writes no history", async () => {
    tagAc(AC(23));
    const other = await seedMilestoneMemex("mstags-other");
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag);

    const res = await removeTagFromDoc(ctx, other.memexId, spec.id, ms.tag.id);
    expect(res.removed).toBe(0);
    expect((await listDocTags(fx.memexId, spec.id)).map((t) => t.id)).toEqual([ms.tag.id]);

    const flat = await getOrCreateTag(ctx, fx.memexId, null, `unbound-${++valueSeq}`);
    const events = await busEvents(fx.memexId, () => setTagOnDoc(ctx, fx.memexId, spec.id, flat));
    expect(await scopeEvents(spec.id)).toHaveLength(1);
    expect(scopeBus(events)).toEqual([]);
  });

  it("a bound tag on a document that is not a Spec is no join: no row, no milestone event", async () => {
    tagAc(AC(23));
    const ms = await milestone();
    const [doc] = await db
      .insert(documents)
      .values({ memexId: fx.memexId, handle: `doc-t8-${++valueSeq}`, title: "Not a Spec", docType: "doc" })
      .returning({ id: documents.id });

    const events = await busEvents(fx.memexId, () => setTagOnDoc(ctx, fx.memexId, doc.id, ms.tag));

    expect(await scopeEvents(doc.id)).toEqual([]);
    expect(scopeBus(events)).toEqual([]);
  });

  it("scope changes are still written while Milestones is switched off (ac-30)", async () => {
    tagAc(AC(30));
    tagAc(AC(23));
    const off = await seedMilestoneMemex("mstags-off");
    const ms = await milestone(off);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const spec = await seedSpec(off.memexId);
    const offCtx: RequestCtx = { actorUserId: off.actor.id, channel: "mcp" };

    await setTagOnDoc(offCtx, off.memexId, spec.id, ms.tag);
    await removeTagFromDoc(offCtx, off.memexId, spec.id, ms.tag.id);

    expect((await scopeEvents(spec.id)).map((r) => r.kind)).toEqual(["spec_joined", "spec_left"]);
  });
});

describe("bound-tag guards (ac-30, ac-11)", () => {
  it("deleting a bound tag is refused, naming the milestone, and changes nothing", async () => {
    tagAc(AC(30));
    tagAc(AC(11));
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag);

    const err = await refusal(deleteTag(ctx, fx.memexId, ms.tag.id));
    expect(err.message).toContain(ms.handle);
    expect((await listDocTags(fx.memexId, spec.id)).map((t) => t.id)).toEqual([ms.tag.id]);
  });

  it("an archived milestone still protects its tag", async () => {
    tagAc(AC(30));
    const ms = await milestone();
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Archived in a test");

    const err = await refusal(deleteTag(ctx, fx.memexId, ms.tag.id));
    expect(err.message).toContain(ms.handle);
    const out = await refusal(renameTag(ctx, fx.memexId, ms.tag.id, "release", ms.tag.value));
    expect(out.message).toContain(ms.handle);
  });

  it("the guards hold while Milestones is switched off", async () => {
    tagAc(AC(30));
    const off = await seedMilestoneMemex("mstags-guard-off");
    const ms = await milestone(off);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const offCtx: RequestCtx = { actorUserId: off.actor.id, channel: "rest_ui" };

    expect((await refusal(deleteTag(offCtx, off.memexId, ms.tag.id))).message).toContain(ms.handle);
    expect((await refusal(renameTag(offCtx, off.memexId, ms.tag.id, null, ms.tag.value))).message).toContain(
      ms.handle,
    );
  });

  it("renaming a bound tag out of the group is refused; within the group it is allowed and the milestone keeps its Specs", async () => {
    tagAc(AC(30));
    tagAc(AC(11));
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag);

    const out = await refusal(renameTag(ctx, fx.memexId, ms.tag.id, "release", ms.tag.value));
    expect(out.message).toContain(ms.handle);
    expect(out.message).toContain('"milestone"');

    const renamed = await renameTag(ctx, fx.memexId, ms.tag.id, "Milestone", `${ms.tag.value}-renamed`);
    expect(renamed.id).toBe(ms.tag.id);
    expect((await boundMilestoneFor(fx.memexId, [ms.tag.id])).get(ms.tag.id)?.handle).toBe(ms.handle);
    expect((await listDocTags(fx.memexId, spec.id)).map((t) => t.id)).toEqual([ms.tag.id]);
  });

  it("an unbound tag is deleted and renamed exactly as before", async () => {
    tagAc(AC(30));
    const spec = await seedSpec(fx.memexId);
    const loose = await getOrCreateTag(ctx, fx.memexId, "milestone", `loose-${++valueSeq}`);
    await setTagOnDoc(ctx, fx.memexId, spec.id, loose);

    await renameTag(ctx, fx.memexId, loose.id, "area", loose.value);
    // spec-599 dec-3: a tag a Spec carries is not deleted (archive it instead), so the
    // unbound tag comes off its Spec first; the milestone guard is still not in the way.
    await removeTagFromDoc(ctx, fx.memexId, spec.id, loose.id);
    const res = await deleteTag(ctx, fx.memexId, loose.id);
    expect(res.removed).toBe(1);
  });
});

describe("join placement after commit (ac-35)", () => {
  it("a joining Spec lands directly after the milestone's last Spec; nothing else gets a new key", async () => {
    tagAc(AC(35));
    const memex = await seedMilestoneMemex("mstags-place");
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "mcp" };
    const ms = await milestone(memex);
    const joiner = await seedSpec(memex.memexId); // top of the board
    const first = await seedSpec(memex.memexId);
    const archivedMember = await seedSpec(memex.memexId);
    const last = await seedSpec(memex.memexId);
    const below = await seedSpec(memex.memexId); // not in the milestone
    await linkTag(memex.memexId, ms.tag.id, [first.id, archivedMember.id, last.id]);
    // Archived Specs keep their keys; a live Spec is the anchor, never an archived one.
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archivedMember.id));
    const before = await boardKeys(memex.memexId);

    const events = await busEvents(memex.memexId, async () => {
      const link = await setTagOnDoc(mctx, memex.memexId, joiner.id, ms.tag);
      expect(link?.placementWarning).toBeNull();
    });

    expect(await boardOrder(memex.memexId, [joiner, first, last, below])).toEqual([
      first.handle,
      last.handle,
      joiner.handle,
      below.handle,
    ]);
    const after = await boardKeys(memex.memexId);
    const changed = [...after].filter(([id, key]) => before.get(id) !== key).map(([id]) => id);
    expect(changed).toEqual([joiner.id]);
    const [placed] = await db
      .select({ by: documents.placedByUserId, channel: documents.placedChannel })
      .from(documents)
      .where(eq(documents.id, joiner.id));
    expect(placed).toEqual({ by: memex.actor.id, channel: "mcp" });
    // Placement is its own write after the tag write: one spec_placement event, after
    // the milestone's spec_joined.
    const kinds = events.map((e) => `${e.entity}/${e.action}`);
    expect(kinds.filter((k) => k === "spec_placement/updated")).toHaveLength(1);
    expect(kinds.indexOf("milestone/spec_joined")).toBeLessThan(kinds.indexOf("spec_placement/updated"));
  });

  it("with no other Specs in the milestone, the joining Spec keeps its place", async () => {
    tagAc(AC(35));
    const ms = await milestone();
    const spec = await seedSpec(fx.memexId);
    const before = await boardKeys(fx.memexId);

    const events = await busEvents(fx.memexId, () => setTagOnDoc(ctx, fx.memexId, spec.id, ms.tag));

    expect(await boardKeys(fx.memexId)).toEqual(before);
    expect(events.some((e) => e.entity === "spec_placement")).toBe(false);
  });

  it("a failed placement leaves the join standing and returns the std-53 warning naming `spec place`", async () => {
    tagAc(AC(35));
    const ms = await milestone();
    const member = await seedSpec(fx.memexId);
    const joiner = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, ms.tag.id, [member.id]);
    const before = await boardKeys(fx.memexId);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    placement.fail = true;
    let applied: Awaited<ReturnType<typeof applyTagStrings>>;
    let logCalls: unknown[][];
    try {
      applied = await applyTagStrings(ctx, fx.memexId, joiner.id, [`milestone::${ms.tag.value}`], fx.actor.id);
    } finally {
      placement.fail = false;
      logCalls = [...logged.mock.calls];
      logged.mockRestore();
    }

    const warning = applied[0].placementWarning ?? "";
    // Outcome first, then the negative retry instruction, then the repair (std-53 cl-3..5).
    expect(warning).toMatch(new RegExp(`^Tagged: ${joiner.handle} joined milestone ${ms.handle}`));
    expect(warning).toMatch(/do not apply the tag again/i);
    expect(warning).toContain('spec(verb: "place", ref: "');
    expect(warning).toMatch(new RegExp(`ref: "[^"]+/specs/${joiner.handle}", after: "[^"]+/specs/${member.handle}"`));
    expect(warning).toContain(`after ${member.handle}`);
    expect(warning.indexOf("Tagged")).toBeLessThan(warning.indexOf("⚠"));
    // The join stands: the link and its history row are there; the board is untouched.
    expect((await listDocTags(fx.memexId, joiner.id)).map((t) => t.id)).toEqual([ms.tag.id]);
    expect((await scopeEvents(joiner.id)).map((r) => r.kind)).toEqual(["spec_joined"]);
    expect(await boardKeys(fx.memexId)).toEqual(before);
    // afterCommit logged the original error object (std-53 cl-8).
    expect(logCalls.some((call) => call.some((a) => a instanceof Error))).toBe(true);
  });
});

describe("join placement: what counts as the milestone's last Spec (ac-35)", () => {
  it("Done Specs are skipped: the joining Spec lands after the last not-Done Spec", async () => {
    tagAc(AC(35));
    const memex = await seedMilestoneMemex("mstags-done");
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "mcp" };
    const ms = await milestone(memex);
    const joiner = await seedSpec(memex.memexId);
    const open = await seedSpec(memex.memexId);
    const below = await seedSpec(memex.memexId);
    const doneLow = await seedSpec(memex.memexId, { status: "done", doneAt: new Date() });
    await linkTag(memex.memexId, ms.tag.id, [open.id, doneLow.id]);

    const link = await setTagOnDoc(mctx, memex.memexId, joiner.id, ms.tag);

    expect(link?.placementWarning).toBeNull();
    expect(await boardOrder(memex.memexId, [joiner, open, below])).toEqual([open.handle, joiner.handle, below.handle]);
  });

  it("with only Done Specs in the milestone, the joining Spec keeps its place", async () => {
    tagAc(AC(35));
    const memex = await seedMilestoneMemex("mstags-onlydone");
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "mcp" };
    const ms = await milestone(memex);
    const joiner = await seedSpec(memex.memexId);
    const done = await seedSpec(memex.memexId, { status: "done", doneAt: new Date() });
    await linkTag(memex.memexId, ms.tag.id, [done.id]);
    const before = await boardKeys(memex.memexId);

    const link = await setTagOnDoc(mctx, memex.memexId, joiner.id, ms.tag);

    expect(link?.placementWarning).toBeNull();
    expect(await boardKeys(memex.memexId)).toEqual(before);
  });

  // spec-599: archiving a milestone archives its tag, so a Spec can no longer join it at all:
  // the apply is refused (the archived-tag refusal), records nothing and places nothing.
  it("joining an archived milestone is refused, recording and placing nothing", async () => {
    tagAc(AC(35));
    const memex = await seedMilestoneMemex("mstags-archived");
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "mcp" };
    const ms = await milestone(memex);
    const joiner = await seedSpec(memex.memexId);
    const member = await seedSpec(memex.memexId);
    await linkTag(memex.memexId, ms.tag.id, [member.id]);
    await archiveMilestone(mctx, memex.memexId, ms.handle, "Archived in a test");
    const before = await boardKeys(memex.memexId);

    const events = await busEvents(memex.memexId, async () => {
      await expect(setTagOnDoc(mctx, memex.memexId, joiner.id, ms.tag)).rejects.toThrow(/is archived, so it can't be added to a Spec/);
    });

    expect(await scopeEvents(joiner.id)).toEqual([]);
    expect(await boardKeys(memex.memexId)).toEqual(before);
    expect(events.some((e) => e.entity === "spec_placement")).toBe(false);
  });

  it("when the last-Spec read fails, the join stands and the warning still names a callable repair", async () => {
    tagAc(AC(35));
    const memex = await seedMilestoneMemex("mstags-readfail");
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "mcp" };
    const ms = await milestone(memex);
    const joiner = await seedSpec(memex.memexId);
    const a = await seedSpec(memex.memexId);
    const b = await seedSpec(memex.memexId);
    await linkTag(memex.memexId, ms.tag.id, [a.id, b.id]);
    const before = await boardKeys(memex.memexId);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    placement.failOrder = true;
    let link: Awaited<ReturnType<typeof setTagOnDoc>>;
    try {
      link = await setTagOnDoc(mctx, memex.memexId, joiner.id, ms.tag);
    } finally {
      placement.failOrder = false;
      logged.mockRestore();
    }

    const warning = link?.placementWarning ?? "";
    expect(warning).toMatch(new RegExp(`^Tagged: ${joiner.handle} joined milestone ${ms.handle}, but it could not be placed after ${ms.handle}'s last Spec`));
    expect(warning).toMatch(/do not apply the tag again/i);
    expect(warning).toMatch(new RegExp(`spec\\(verb: "place", ref: "[^"<]+/specs/${joiner.handle}", after: `));
    expect((await scopeEvents(joiner.id)).map((r) => r.kind)).toEqual(["spec_joined"]);
    expect(await boardKeys(memex.memexId)).toEqual(before);
  });
});

// ── An apply racing a removal on one Spec ──────────────────────────────────────

interface HeldLock {
  pid: number;
  release: () => Promise<void>;
}

async function holdSpecRow(specId: string): Promise<HeldLock> {
  const conn = await side.reserve();
  await conn`BEGIN`;
  await conn`SELECT id FROM documents WHERE id = ${specId}::uuid FOR UPDATE`;
  const [{ pid }] = await conn<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return {
    pid,
    release: async () => {
      try {
        await conn`COMMIT`;
      } finally {
        conn.release();
      }
    },
  };
}

async function waitForBlocked(holderPid: number, n: number, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rows = await side<{ pid: number; blockers: number[] }[]>`
      SELECT pid, pg_blocking_pids(pid) AS blockers
        FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
    `;
    // Transitively: a second row-lock waiter queues behind the first, not the holder.
    const behind = new Set<number>([holderPid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of rows) {
        if (!behind.has(r.pid) && r.blockers.some((b) => behind.has(b))) {
          behind.add(r.pid);
          grew = true;
        }
      }
    }
    if (behind.size - 1 >= n) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitForBlocked: fewer than ${n} backends blocked behind ${holderPid} after ${timeoutMs}ms`);
}

describe("an apply racing a removal on one Spec (ac-23)", () => {
  it("the two queue on the Spec row; each link change is recorded exactly once", async () => {
    tagAc(AC(23));
    const from = await milestone();
    const to = await milestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(ctx, fx.memexId, spec.id, from.tag);

    const holder = await holdSpecRow(spec.id);
    let apply: Promise<unknown> = Promise.resolve();
    let removal: Promise<unknown> = Promise.resolve();
    try {
      apply = setTagOnDoc(ctx, fx.memexId, spec.id, to.tag);
      removal = removeTagFromDoc(ctx, fx.memexId, spec.id, from.tag.id);
      apply.catch(() => {});
      removal.catch(() => {});
      await waitForBlocked(holder.pid, 2);
    } finally {
      await holder.release();
    }
    await Promise.all([apply, removal]);

    // Both wanted to drop the old link; only the one that deleted it recorded spec_left.
    const rows = (await scopeEvents(spec.id)).slice(1);
    expect(rows.filter((r) => r.kind === "spec_left" && r.milestoneId === from.id)).toHaveLength(1);
    expect(rows.filter((r) => r.kind === "spec_joined" && r.milestoneId === to.id)).toHaveLength(1);
    expect(rows).toHaveLength(2);
    const links = await db
      .select({ tagId: documentTags.tagId })
      .from(documentTags)
      .where(eq(documentTags.docId, spec.id));
    expect(links.map((l) => l.tagId)).toEqual([to.tag.id]);
  });
});

describe("deleteTag vs a milestone bound mid-delete (ac-30)", () => {
  it("the RESTRICT backstop surfaces as the refusal naming the milestone, never a raw 23503", async () => {
    tagAc(AC(30));
    const memex = await seedMilestoneMemex("mstags-restrict");
    const tagId = await seedTag(memex.memexId, `restrict-${++valueSeq}`);
    const handle = "ms-901";
    // A milestone binds the tag in a transaction the guard cannot see (uncommitted), so
    // deleteTag's guard passes and its DELETE queues on the FK's KEY SHARE lock.
    const conn = await side.reserve();
    let del: Promise<unknown> = Promise.resolve();
    try {
      await conn`BEGIN`;
      const [doc] = await conn<{ id: string }[]>`
        INSERT INTO documents (memex_id, handle, title, doc_type)
        VALUES (${memex.memexId}::uuid, ${handle}, 'Bound mid-delete', 'milestone')
        RETURNING id`;
      await conn`
        INSERT INTO milestones (document_id, memex_id, tag_id, rank_key)
        VALUES (${doc.id}::uuid, ${memex.memexId}::uuid, ${tagId}::uuid, 'V')`;
      const [{ pid }] = await conn<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      del = deleteTag(ctx, memex.memexId, tagId);
      del.catch(() => {});
      await waitForBlocked(pid, 1);
      await conn`COMMIT`;
    } catch (err) {
      await conn`ROLLBACK`.catch(() => {});
      throw err;
    } finally {
      conn.release();
    }

    const err = await refusal(del);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toContain(handle);
    expect(await db.select({ id: tags.id }).from(tags).where(eq(tags.id, tagId))).toHaveLength(1);
  });
});

describe("module shape (ac-44)", () => {
  it("tags.ts reaches milestones only through boundMilestoneFor, recordScopeChange and assertTagChangeAllowed", () => {
    tagAc(AC(44));
    const src = readFileSync(resolve(__dirname, "tags.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    const milestoneImports = [...src.matchAll(/import\s*(type\s*)?\{([^}]*)\}\s*from\s*"(\.\/milestones\/[^"]+)"/g)];
    expect(milestoneImports.map((m) => m[3])).toEqual(["./milestones/tag-binding.js"]);
    const values = milestoneImports
      .filter((m) => !m[1])
      .flatMap((m) => m[2].split(","))
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("type "));
    expect(values.sort()).toEqual(["assertTagChangeAllowed", "boundMilestoneFor", "recordScopeChange"]);
    // Nothing else from the milestone module, and no milestone table, is touched here.
    expect(src).not.toMatch(/from\s*"\.\/milestones\/index\.js"/);
    expect(src).not.toMatch(/\b(milestones|milestoneEvents|milestoneAcs|milestoneAssignees)\b\s*[,}]/);
    expect(src).not.toMatch(/\bmilestone_(events|acs|assignees)\b|\bFROM\s+milestones\b/i);

    // The schema is imported by name only: no namespace or default import, no alias, and
    // no table beyond the three tag tables (types are free). A milestone table cannot be
    // reached under another name.
    const schemaPaths = [...src.matchAll(/from\s*"([^"]*schema[^"]*)"/g)].map((m) => m[1]);
    expect(new Set(schemaPaths)).toEqual(new Set(["../db/schema.js"]));
    expect(src).not.toMatch(/import\(\s*"[^"]*schema/);
    const clauses = [...src.matchAll(/import\s+([^;]*?)\s+from\s*"\.\.\/db\/schema\.js"/g)].map((m) => m[1].trim());
    for (const clause of clauses) expect(clause).toMatch(/^(type\s+)?\{[^}]*\}$/);
    const named = clauses.flatMap((clause) => {
      const typeOnly = clause.startsWith("type");
      return clause
        .replace(/^type\s+/, "")
        .replace(/[{}]/g, "")
        .split(",")
        .map((n) => n.trim())
        .filter(Boolean)
        .map((n) => (typeOnly || n.startsWith("type ") ? `type ${n.replace(/^type\s+/, "")}` : n));
    });
    expect(named.filter((n) => /\sas\s/.test(n))).toEqual([]);
    expect(named.filter((n) => !n.startsWith("type ")).sort()).toEqual(["documentTags", "documents", "tags"]);
  });
});
