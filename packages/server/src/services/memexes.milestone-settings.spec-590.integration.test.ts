// spec-590 t-10 — the Milestones switch and the milestone tag group (S4; dec-12, dec-13).
//
// Service-level proof of the settings write path in services/memexes.ts:
//   - the dry-run check: "Renames N tags (used on M Specs)" / "Ready", or the clash list,
//     both clash kinds (a name already taken in the new group; a Spec that would carry
//     two tags from it), and the switch-on check listing existing doubles (dec-13);
//   - the apply: refused while any clash remains; otherwise ONE transaction, under the
//     Memex's tag-scope advisory lock held EXCLUSIVE, renames every bound tag into the
//     new group (value and id kept) and writes the memexes row — nothing else (no
//     document_tags, documents, milestones or milestone_events row changes);
//   - all or nothing: a failure injected after the renames rolls them back;
//   - every milestone keeps its Specs; unbound tags in the old group are untouched;
//   - switching off only flips the flag and never unprotects a bound tag;
//   - attribution: every bus key carries the caller's actor and channel (std-32).
// HTTP gating (adminGate) and the REST shapes live in routes/memexes.milestone-settings.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { documentTags, documents, memexes, milestoneEvents, milestones, tags } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import type { RequestCtx } from "./mutate.js";
import { deleteTag } from "./tags.js";
import { ValidationError } from "../types/errors.js";
import { pgError } from "./shared/pg-error.js";
import {
  MilestoneSettingsClashError,
  applyMilestoneSettings,
  checkMilestoneSettings,
} from "./memexes.js";
import { createMilestone, getMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

interface Scenario {
  readonly fx: MilestoneFixtureMemex;
  readonly ctx: RequestCtx;
  readonly specs: { s1: FixtureSpec; s2: FixtureSpec; s3: FixtureSpec; s4: FixtureSpec };
  readonly tagIds: { alpha: string; beta: string; loose: string };
  readonly milestoneIds: { a: string; b: string };
}

/**
 * Two milestones bound to existing tags in the default group, plus an unbound tag in it:
 *   ms A ← milestone::alpha on s1, s2;  ms B ← milestone::beta on s3;
 *   milestone::loose (unbound) on s4.
 */
async function scenario(prefix: string, opts: { enabled?: boolean } = {}): Promise<Scenario> {
  const fx = await seedMilestoneMemex(prefix);
  const ctx: RequestCtx = { actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" };
  const s1 = await seedSpec(fx.memexId);
  const s2 = await seedSpec(fx.memexId);
  const s3 = await seedSpec(fx.memexId);
  const s4 = await seedSpec(fx.memexId);
  const alpha = await seedTag(fx.memexId, "alpha");
  const beta = await seedTag(fx.memexId, "beta");
  const loose = await seedTag(fx.memexId, "loose");
  await linkTag(fx.memexId, alpha, [s1.id, s2.id]);
  await linkTag(fx.memexId, beta, [s3.id]);
  await linkTag(fx.memexId, loose, [s4.id]);
  const a = await createMilestone(ctx, fx.memexId, {
    title: "Alpha",
    ownerUserId: fx.actor.id,
    tag: { kind: "existing", tagId: alpha },
  });
  const b = await createMilestone(ctx, fx.memexId, {
    title: "Beta",
    ownerUserId: fx.actor.id,
    tag: { kind: "existing", tagId: beta },
  });
  if (opts.enabled === false) {
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
  }
  return {
    fx,
    ctx,
    specs: { s1, s2, s3, s4 },
    tagIds: { alpha, beta, loose },
    milestoneIds: { a: a.id, b: b.id },
  };
}

async function tagRow(memexId: string, id: string) {
  const [row] = await runWithMemexId(memexId, async () => db.select().from(tags).where(eq(tags.id, id)));
  return row;
}

async function memexRow(memexId: string) {
  const [row] = await db.select().from(memexes).where(eq(memexes.id, memexId));
  return row;
}

/** Every row of the tables a group change must NOT write, for one Memex, as JSON. */
async function untouchedSnapshot(memexId: string): Promise<string> {
  return runWithMemexId(memexId, async () => {
    const byId = <T extends { id?: string; documentId?: string; docId?: string; tagId?: string }>(rows: T[]) =>
      [...rows].sort((x, y) =>
        `${x.id ?? x.documentId ?? x.docId}${x.tagId ?? ""}` < `${y.id ?? y.documentId ?? y.docId}${y.tagId ?? ""}`
          ? -1
          : 1,
      );
    return JSON.stringify({
      documentTags: byId(await db.select().from(documentTags).where(eq(documentTags.memexId, memexId))),
      documents: byId(await db.select().from(documents).where(eq(documents.memexId, memexId))),
      milestones: byId(await db.select().from(milestones).where(eq(milestones.memexId, memexId))),
      events: byId(await db.select().from(milestoneEvents).where(eq(milestoneEvents.memexId, memexId))),
    });
  });
}

async function memberHandles(memexId: string, milestoneId: string): Promise<string[]> {
  const detail = await getMilestone(memexId, milestoneId);
  if (!detail) throw new Error("milestone not readable");
  return detail.specs.map((s) => s.handle).sort();
}

function capture(memexId: string): { events: ChangeEvent[]; stop: () => void } {
  const events: ChangeEvent[] = [];
  const stop = bus.subscribe({ memexId }, (e) => events.push(e));
  return { events, stop };
}

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("checkMilestoneSettings — the dry run (dec-12, dec-13)", () => {
  it("a clean group change summarises the renames: N bound tags, used on M Specs", async () => {
    tagAc(AC(31));
    tagAc(AC(1));
    const s = await scenario("mscheck");
    const check = await checkMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" });
    expect(check).toMatchObject({
      kind: "group_change",
      ok: true,
      group: "release",
      summary: "Renames 2 tags (used on 3 Specs)",
      renames: { tags: 2, specs: 3 },
      clashes: [],
      clashCount: 0,
    });
  });

  it("singular counts read naturally", async () => {
    tagAc(AC(31));
    const fx = await seedMilestoneMemex("msone");
    const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
    const spec = await seedSpec(fx.memexId);
    const only = await seedTag(fx.memexId, "only");
    await linkTag(fx.memexId, only, [spec.id]);
    await createMilestone(ctx, fx.memexId, { title: "One", ownerUserId: fx.actor.id, tag: { kind: "existing", tagId: only } });
    const check = await checkMilestoneSettings(fx.memexId, { milestoneTagGroup: "release" });
    expect(check.summary).toBe("Renames 1 tag (used on 1 Spec)");
  });

  it("lists a name already taken in the new group (case-insensitive), naming the tags and the Specs", async () => {
    tagAc(AC(31));
    tagAc(AC(11));
    const s = await scenario("msname");
    const elsewhere = await seedSpec(s.fx.memexId);
    const taken = await seedTag(s.fx.memexId, "ALPHA", "Release");
    await linkTag(s.fx.memexId, taken, [elsewhere.id]);

    const check = await checkMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" });
    expect(check.ok).toBe(false);
    expect(check.summary).toBe("Update these first");
    const clash = check.clashes.find((c) => c.kind === "name_taken");
    expect(clash).toBeDefined();
    expect(clash!.tags.map((t) => t.label)).toEqual(["milestone::alpha", "Release::ALPHA"]);
    expect(clash!.tags[0].milestone).toMatch(/^ms-\d+$/);
    expect(clash!.tags[1].milestone).toBeNull();
    expect(clash!.specs.map((x) => x.handle)).toEqual([elsewhere.handle]);
    expect(clash!.specCount).toBe(1);
    expect(clash!.message).toContain('"Release::ALPHA"');
    expect(clash!.message).toContain(clash!.tags[0].milestone!);
  });

  it("lists a Spec that would carry two tags from the new group, naming the Spec and both tags", async () => {
    tagAc(AC(31));
    const s = await scenario("msdouble");
    const other = await seedTag(s.fx.memexId, "gamma", "release");
    await linkTag(s.fx.memexId, other, [s.specs.s3.id]); // s3 already carries milestone::beta (bound)

    const check = await checkMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" });
    expect(check.ok).toBe(false);
    const clash = check.clashes.find((c) => c.kind === "two_tags");
    expect(clash).toBeDefined();
    expect(clash!.specs.map((x) => x.handle)).toEqual([s.specs.s3.handle]);
    expect(clash!.tags.map((t) => t.label).sort()).toEqual(["milestone::beta", "release::gamma"]);
    expect(clash!.message).toContain(s.specs.s3.handle);
    expect(clash!.message).toContain('"release::beta"');
    expect(clash!.message).toContain('"release::gamma"');
  });

  it("counts a double on an archived Spec too, labelled archived, as renameTag's guard does (t-10 review MEDIUM-1)", async () => {
    tagAc(AC(31));
    tagAc(AC(11));
    const s = await scenario("msarchdbl");
    // An archived Spec carrying bound milestone::beta and release::gamma: moving the
    // group to "release" would leave it with two release tags, so two milestones once
    // it is unarchived. renameTag's scope-exclusivity guard counts every document.
    const archived = await seedSpec(s.fx.memexId);
    const gamma = await seedTag(s.fx.memexId, "gamma", "release");
    await linkTag(s.fx.memexId, s.tagIds.beta, [archived.id]);
    await linkTag(s.fx.memexId, gamma, [archived.id]);
    await runWithMemexId(s.fx.memexId, async () =>
      db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archived.id)),
    );

    const check = await checkMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" });
    expect(check.ok).toBe(false);
    expect(check.clashCount).toBe(1);
    const clash = check.clashes[0];
    expect(clash.kind).toBe("two_tags");
    expect(clash.specs).toEqual([
      expect.objectContaining({ id: archived.id, handle: archived.handle, docType: "spec", archived: true }),
    ]);
    expect(clash.message).toContain(`${archived.handle} (archived)`);

    const before = await untouchedSnapshot(s.fx.memexId);
    const err = await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx).catch((e) => e);
    expect(err).toBeInstanceOf(MilestoneSettingsClashError);
    expect(await tagRow(s.fx.memexId, s.tagIds.beta)).toMatchObject({ scope: "milestone" });
    expect(await untouchedSnapshot(s.fx.memexId)).toBe(before);
  });

  it("lists both clash kinds together, with the total count", async () => {
    tagAc(AC(31));
    const s = await scenario("msboth");
    const taken = await seedTag(s.fx.memexId, "alpha", "release");
    const other = await seedTag(s.fx.memexId, "gamma", "release");
    await linkTag(s.fx.memexId, other, [s.specs.s3.id]);
    const check = await checkMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" });
    expect(check.clashes.map((c) => c.kind).sort()).toEqual(["name_taken", "two_tags"]);
    expect(check.clashCount).toBe(2);
    expect(taken).toBeTruthy();
  });

  it("switching on lists every Spec already carrying two tags from the group (dec-13); otherwise Ready", async () => {
    tagAc(AC(33));
    tagAc(AC(1));
    const fx = await seedMilestoneMemex("msswon", { enabled: false });
    const spec = await seedSpec(fx.memexId);
    const one = await seedTag(fx.memexId, "one");
    const two = await seedTag(fx.memexId, "Two", "Milestone"); // case-variant scope: same group
    await linkTag(fx.memexId, one, [spec.id]);
    await linkTag(fx.memexId, two, [spec.id]);

    const check = await checkMilestoneSettings(fx.memexId, { milestonesEnabled: true });
    expect(check).toMatchObject({ kind: "switch_on", ok: false, summary: "Update these first", group: "milestone" });
    expect(check.clashes).toHaveLength(1);
    expect(check.clashes[0].kind).toBe("two_tags");
    expect(check.clashes[0].specs.map((x) => x.handle)).toEqual([spec.handle]);
    expect(check.clashes[0].tags.map((t) => t.label).sort()).toEqual(["Milestone::Two", "milestone::one"]);

    await runWithMemexId(fx.memexId, async () =>
      db.delete(documentTags).where(eq(documentTags.tagId, two)),
    );
    const ready = await checkMilestoneSettings(fx.memexId, { milestonesEnabled: true });
    expect(ready).toMatchObject({ kind: "switch_on", ok: true, summary: "Ready", clashes: [] });
  });

  it("validates the group on the server: non-blank, within the tag scope rules, no separator", async () => {
    tagAc(AC(1));
    const s = await scenario("msvalid");
    // A leading or trailing ':' would fuse with the separator: "release:" + "::x" reads
    // back as scope "release", value ":x" (t-10 review LOW-4).
    for (const bad of ["", "   ", "x".repeat(129), "bad\u0007group", "a::b", "release:", ":release", " release: "]) {
      await expect(checkMilestoneSettings(s.fx.memexId, { milestoneTagGroup: bad })).rejects.toBeInstanceOf(
        ValidationError,
      );
      await expect(
        applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: bad }, s.ctx),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    expect((await memexRow(s.fx.memexId)).milestoneTagGroup).toBe("milestone");
  });
});

describe("applyMilestoneSettings — a group change (dec-12)", () => {
  it("renames every bound tag into the new group, value and id kept, and every milestone keeps its Specs", async () => {
    tagAc(AC(31));
    tagAc(AC(11));
    tagAc(AC(1));
    const s = await scenario("msapply");
    const beforeA = await memberHandles(s.fx.memexId, s.milestoneIds.a);
    const beforeB = await memberHandles(s.fx.memexId, s.milestoneIds.b);
    expect(beforeA).toEqual([s.specs.s1.handle, s.specs.s2.handle].sort());

    const applied = await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: " release " }, s.ctx);
    expect(applied.memex.milestoneTagGroup).toBe("release");
    expect(applied.check.summary).toBe("Renames 2 tags (used on 3 Specs)");

    expect(await tagRow(s.fx.memexId, s.tagIds.alpha)).toMatchObject({ id: s.tagIds.alpha, scope: "release", value: "alpha" });
    expect(await tagRow(s.fx.memexId, s.tagIds.beta)).toMatchObject({ id: s.tagIds.beta, scope: "release", value: "beta" });
    // Unbound tags in the old group are left alone.
    expect(await tagRow(s.fx.memexId, s.tagIds.loose)).toMatchObject({ scope: "milestone", value: "loose" });
    expect((await memexRow(s.fx.memexId)).milestoneTagGroup).toBe("release");

    expect(await memberHandles(s.fx.memexId, s.milestoneIds.a)).toEqual(beforeA);
    expect(await memberHandles(s.fx.memexId, s.milestoneIds.b)).toEqual(beforeB);
  });

  it("writes only tags rows and the memexes row: document_tags, documents, milestones and history unchanged", async () => {
    tagAc(AC(31));
    const s = await scenario("msonly");
    const neighbour = await scenario("msnbr");
    const before = await untouchedSnapshot(s.fx.memexId);
    const neighbourBefore = await untouchedSnapshot(neighbour.fx.memexId);
    const neighbourTag = await tagRow(neighbour.fx.memexId, neighbour.tagIds.alpha);

    await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx);

    expect(await untouchedSnapshot(s.fx.memexId)).toBe(before);
    expect(await untouchedSnapshot(neighbour.fx.memexId)).toBe(neighbourBefore);
    expect(await tagRow(neighbour.fx.memexId, neighbour.tagIds.alpha)).toEqual(neighbourTag);
    expect((await memexRow(neighbour.fx.memexId)).milestoneTagGroup).toBe("milestone");
  });

  it("is refused while any clash remains, and changes nothing", async () => {
    tagAc(AC(31));
    tagAc(AC(11));
    const s = await scenario("msrefuse");
    await seedTag(s.fx.memexId, "beta", "release");
    const before = await untouchedSnapshot(s.fx.memexId);

    const err = await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx).catch((e) => e);
    expect(err).toBeInstanceOf(MilestoneSettingsClashError);
    expect((err as MilestoneSettingsClashError).check.clashes[0].kind).toBe("name_taken");
    expect((err as MilestoneSettingsClashError).message).toBe("Update these first");

    expect(await tagRow(s.fx.memexId, s.tagIds.alpha)).toMatchObject({ scope: "milestone" });
    expect(await tagRow(s.fx.memexId, s.tagIds.beta)).toMatchObject({ scope: "milestone" });
    expect((await memexRow(s.fx.memexId)).milestoneTagGroup).toBe("milestone");
    expect(await untouchedSnapshot(s.fx.memexId)).toBe(before);
  });

  it("is all or nothing: a failure after the renames rolls every rename back", async () => {
    tagAc(AC(31));
    const s = await scenario("msrollback");
    const fn = `t10_fail_${(process.env.VITEST_POOL_ID ?? "0").replace(/\W/g, "")}`;
    await db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'spec-590 t-10 injected failure'; END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${fn} BEFORE UPDATE ON memexes FOR EACH ROW
        WHEN (NEW.id = '${s.fx.memexId}' AND NEW.milestone_tag_group = 'boom')
        EXECUTE FUNCTION ${fn}()`),
    );
    try {
      const err = await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "boom" }, s.ctx).catch((e) => e);
      // drizzle wraps the driver error; the trigger's message rides on it.
      expect(pgError(err)?.message).toMatch(/injected failure/);
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${fn} ON memexes`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`));
    }
    expect(await tagRow(s.fx.memexId, s.tagIds.alpha)).toMatchObject({ scope: "milestone", value: "alpha" });
    expect(await tagRow(s.fx.memexId, s.tagIds.beta)).toMatchObject({ scope: "milestone", value: "beta" });
    expect((await memexRow(s.fx.memexId)).milestoneTagGroup).toBe("milestone");
  });

  it("takes the Memex's tag-scope advisory lock EXCLUSIVE: it waits while a tag apply holds it shared", async () => {
    tagAc(AC(31));
    const s = await scenario("mslock");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    // Stand-in for an in-flight setTagOnDoc: the shared side of the same key.
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`memex-tag-scope:${s.fx.memexId}`}, 0))`,
      );
      held();
      await gate;
    });
    await holding;

    let settled = false;
    const apply = applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx).finally(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false);
    expect((await tagRow(s.fx.memexId, s.tagIds.alpha)).scope).toBe("milestone");

    release();
    await holder;
    await apply;
    expect((await tagRow(s.fx.memexId, s.tagIds.alpha)).scope).toBe("release");
  });

  it("a tag taking a bound tag's new name after the check is reported as a clash, never a raw 23505 (t-10 review MEDIUM-2)", async () => {
    tagAc(AC(31));
    const s = await scenario("msrace");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let inserted!: () => void;
    const inserting = new Promise<void>((r) => (inserted = r));
    // Stand-in for a createTag landing mid-apply: it takes no tag-scope lock, so its
    // uncommitted release::alpha is invisible to the check under the lock, and the
    // group change's UPDATE then waits on it at the CI unique index.
    const holder = runWithMemexId(s.fx.memexId, () =>
      db.transaction(async (tx) => {
        await tx.insert(tags).values({ memexId: s.fx.memexId, scope: "release", value: "alpha" });
        inserted();
        await gate;
      }),
    );
    await inserting;

    let settled = false;
    const apply = applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx)
      .catch((e: unknown) => e)
      .finally(() => {
        settled = true;
      });
    await new Promise((r) => setTimeout(r, 400));
    expect(settled).toBe(false); // blocked on the uncommitted row, past the check

    release();
    await holder;
    const err = await apply;
    expect(err).toBeInstanceOf(MilestoneSettingsClashError);
    const check = (err as MilestoneSettingsClashError).check;
    expect(check.ok).toBe(false);
    expect(check.clashes.map((c) => c.kind)).toEqual(["name_taken"]);
    expect(check.clashes[0].tags.map((t) => t.label)).toEqual(["milestone::alpha", "release::alpha"]);
    expect(await tagRow(s.fx.memexId, s.tagIds.alpha)).toMatchObject({ scope: "milestone" });
    expect(await tagRow(s.fx.memexId, s.tagIds.beta)).toMatchObject({ scope: "milestone" });
    expect((await memexRow(s.fx.memexId)).milestoneTagGroup).toBe("milestone");
  });

  it("attributes every bus key to the caller (std-32): memex, tag catalogue, milestones and their Specs", async () => {
    tagAc(AC(31));
    tagAc(AC(1));
    const s = await scenario("msbus");
    const { events, stop } = capture(s.fx.memexId);
    try {
      await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx);
    } finally {
      stop();
    }
    const keys = events.map((e) => `${e.entity}/${e.action}${e.docId ? `:${e.docId}` : ""}`).sort();
    expect(keys).toEqual(
      [
        "memex/updated",
        "tag/updated",
        `milestone/updated:${s.milestoneIds.a}`,
        `milestone/updated:${s.milestoneIds.b}`,
        `document/updated:${s.specs.s1.id}`,
        `document/updated:${s.specs.s2.id}`,
        `document/updated:${s.specs.s3.id}`,
      ].sort(),
    );
    for (const e of events) {
      expect(e.channel).toBe("rest_ui");
      expect(e.actorUserId).toBe(s.fx.actor.id);
    }
  });

  it("a refused change emits nothing", async () => {
    tagAc(AC(31));
    const s = await scenario("msquiet");
    await seedTag(s.fx.memexId, "alpha", "release");
    const { events, stop } = capture(s.fx.memexId);
    try {
      await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx).catch(() => undefined);
    } finally {
      stop();
    }
    expect(events).toEqual([]);
  });
});

describe("applyMilestoneSettings — the switch", () => {
  it("switching on is refused while doubles exist, and flips the flag once they are fixed", async () => {
    tagAc(AC(33));
    tagAc(AC(1));
    const fx = await seedMilestoneMemex("msonapply", { enabled: false });
    const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
    const spec = await seedSpec(fx.memexId);
    const one = await seedTag(fx.memexId, "one");
    const two = await seedTag(fx.memexId, "two");
    await linkTag(fx.memexId, one, [spec.id]);
    await linkTag(fx.memexId, two, [spec.id]);

    const err = await applyMilestoneSettings(fx.memexId, { milestonesEnabled: true }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(MilestoneSettingsClashError);
    expect((err as MilestoneSettingsClashError).check.kind).toBe("switch_on");
    expect((await memexRow(fx.memexId)).milestonesEnabled).toBe(false);

    await runWithMemexId(fx.memexId, async () => db.delete(documentTags).where(eq(documentTags.tagId, two)));
    const { events, stop } = capture(fx.memexId);
    let applied;
    try {
      applied = await applyMilestoneSettings(fx.memexId, { milestonesEnabled: true }, ctx);
    } finally {
      stop();
    }
    expect(applied.memex.milestonesEnabled).toBe(true);
    expect(applied.check).toMatchObject({ kind: "switch_on", ok: true, summary: "Ready" });
    expect(events.map((e) => `${e.entity}/${e.action}`)).toEqual(["memex/updated"]);
    expect(events[0]).toMatchObject({ channel: "rest_ui", actorUserId: fx.actor.id });
  });

  it("switching off only flips the flag: data kept, a bound tag still protected", async () => {
    tagAc(AC(1));
    tagAc(AC(11));
    const s = await scenario("msoff");
    const before = await untouchedSnapshot(s.fx.memexId);
    const applied = await applyMilestoneSettings(s.fx.memexId, { milestonesEnabled: false }, s.ctx);
    expect(applied.memex.milestonesEnabled).toBe(false);
    expect(applied.check).toMatchObject({ kind: "switch_off", ok: true, summary: "Ready" });
    expect(await untouchedSnapshot(s.fx.memexId)).toBe(before);
    expect(await tagRow(s.fx.memexId, s.tagIds.alpha)).toMatchObject({ scope: "milestone" });

    // Hidden, never unprotected (Spec § Switched off): the bound tag still cannot go.
    await expect(deleteTag(s.ctx, s.fx.memexId, s.tagIds.alpha)).rejects.toThrow(/cannot be deleted/);

    // And switching back on restores them intact.
    await applyMilestoneSettings(s.fx.memexId, { milestonesEnabled: true }, s.ctx);
    expect(await memberHandles(s.fx.memexId, s.milestoneIds.a)).toEqual(
      [s.specs.s1.handle, s.specs.s2.handle].sort(),
    );
  });

  it("a group change while switched off still moves the bound tags", async () => {
    tagAc(AC(11));
    const s = await scenario("msoffgroup", { enabled: false });
    await applyMilestoneSettings(s.fx.memexId, { milestoneTagGroup: "release" }, s.ctx);
    expect(await tagRow(s.fx.memexId, s.tagIds.alpha)).toMatchObject({ scope: "release" });
    expect((await memexRow(s.fx.memexId)).milestonesEnabled).toBe(false);
  });
});
