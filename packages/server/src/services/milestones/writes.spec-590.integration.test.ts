// spec-590 t-6 — the milestone service's writes: create (binding a new or an existing
// tag), update (title, people, target, references), milestone ACs, Start and its
// write-once original plan, rank and archive. Each write's milestone_events row
// (actor, name, channel), its bus key, and its refusals are asserted here through the
// module's public entry point.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import {
  documents,
  memexes,
  milestoneAcs,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  docSections,
  tags,
} from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  addMilestoneAc,
  archiveMilestone,
  createMilestone,
  editMilestoneAc,
  rankMilestone,
  startMilestone,
  updateMilestone,
} from "./index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("mswr");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;
const freshValue = (label: string) => `${label}-${++valueSeq}`;

async function newMilestone(over: Partial<Parameters<typeof createMilestone>[2]> = {}) {
  return createMilestone(ctx, fx.memexId, {
    title: "Checkout rebuild",
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: freshValue("checkout") },
    ...over,
  });
}

async function eventsOf(milestoneId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

async function rowOf(milestoneId: string) {
  const [row] = await db.select().from(milestones).where(eq(milestones.documentId, milestoneId));
  return row;
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused").not.toBeNull();
  return err as Error;
}

// ── create ──────────────────────────────────────────────────────────────────

describe("create", () => {
  it("mints an ms-N milestone with no sections, binds a new tag in the group, and records `created`", async () => {
    tagAc(AC(2));
    tagAc(AC(29));
    tagAc(AC(8));
    const value = freshValue("launch");
    const ms = await newMilestone({
      title: "Launch",
      assigneeUserIds: [fx.member.id],
      targetDate: "2026-12-01",
      tag: { kind: "new", value },
    });
    expect(ms.handle).toMatch(/^ms-\d+$/);

    const [doc] = await db.select().from(documents).where(eq(documents.id, ms.id));
    expect(doc.docType).toBe("milestone");
    expect(doc.title).toBe("Launch");
    // The need starts empty: no generic "Purpose" section is minted (the chips offer them).
    const sections = await db.select().from(docSections).where(eq(docSections.docId, ms.id));
    expect(sections).toEqual([]);

    const row = await rowOf(ms.id);
    expect(row.memexId).toBe(fx.memexId);
    expect(row.stage).toBe("plan");
    expect(row.ownerUserId).toBe(fx.actor.id);
    expect(row.targetDate).toBe("2026-12-01");
    const [tag] = await db.select().from(tags).where(eq(tags.id, row.tagId));
    expect(tag).toMatchObject({ scope: "milestone", value });

    const assignees = await db.select().from(milestoneAssignees).where(eq(milestoneAssignees.milestoneId, ms.id));
    expect(assignees.map((a) => a.userId)).toEqual([fx.member.id]);

    const events = await eventsOf(ms.id);
    expect(events.map((e) => e.kind)).toEqual(["created"]);
    expect(events[0]).toMatchObject({
      milestoneHandle: ms.handle,
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "rest_ui",
    });
    expect(captured.filter((e) => e.entity === "milestone").map((e) => [e.action, e.docId])).toEqual([
      ["created", ms.id],
    ]);
  });

  it("puts each new milestone at the bottom of the rank", async () => {
    tagAc(AC(28));
    const a = await newMilestone();
    const b = await newMilestone();
    const [ra, rb] = [await rowOf(a.id), await rowOf(b.id)];
    // ASCII keys: JS string order is byte order, as COLLATE "C" compares them.
    expect(ra.rankKey < rb.rankKey).toBe(true);
  });

  it("binds an existing tag already on Specs and records a spec_joined per Spec", async () => {
    tagAc(AC(29));
    tagAc(AC(8));
    const tagId = await seedTag(fx.memexId, freshValue("existing"));
    const [s1, s2] = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    await linkTag(fx.memexId, tagId, [s1.id, s2.id]);

    const ms = await newMilestone({ tag: { kind: "existing", tagId } });
    expect(ms.joinedSpecHandles.slice().sort()).toEqual([s1.handle, s2.handle].sort());
    expect((await rowOf(ms.id)).tagId).toBe(tagId);

    const joined = (await eventsOf(ms.id)).filter((e) => e.kind === "spec_joined");
    expect(joined.map((e) => e.specHandle).sort()).toEqual([s1.handle, s2.handle].sort());
    for (const e of joined) {
      expect(e).toMatchObject({ milestoneHandle: ms.handle, actorUserId: fx.actor.id, channel: "rest_ui" });
      expect([s1.id, s2.id]).toContain(e.specId);
    }
  });

  it("refuses a tag another milestone already holds", async () => {
    tagAc(AC(29));
    const tagId = await seedTag(fx.memexId, freshValue("held"));
    await newMilestone({ tag: { kind: "existing", tagId } });
    const err = await refusal(newMilestone({ tag: { kind: "existing", tagId } }));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/already bound to ms-\d+/);
  });

  it("refuses an existing tag outside the milestone tag group, and one from another Memex", async () => {
    tagAc(AC(29));
    const outside = await seedTag(fx.memexId, freshValue("prio"), "priority");
    expect(await refusal(newMilestone({ tag: { kind: "existing", tagId: outside } }))).toBeInstanceOf(
      ValidationError,
    );
    const other = await seedMilestoneMemex("mswro");
    const foreign = await seedTag(other.memexId, freshValue("foreign"));
    expect(await refusal(newMilestone({ tag: { kind: "existing", tagId: foreign } }))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it("refuses a new value that already exists in the group, case-insensitively", async () => {
    tagAc(AC(29));
    const value = freshValue("dupe");
    await seedTag(fx.memexId, value);
    const err = await refusal(newMilestone({ tag: { kind: "new", value: value.toUpperCase() } }));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/already exists/);
  });

  it("creates the new tag in the Memex's configured group", async () => {
    tagAc(AC(29));
    await db.update(memexes).set({ milestoneTagGroup: "release" }).where(eq(memexes.id, fx.memexId));
    try {
      const ms = await newMilestone();
      const [tag] = await db.select().from(tags).where(eq(tags.id, (await rowOf(ms.id)).tagId));
      expect(tag.scope).toBe("release");
    } finally {
      await db.update(memexes).set({ milestoneTagGroup: "milestone" }).where(eq(memexes.id, fx.memexId));
    }
  });

  it("refuses an owner or assignee outside the Memex's org", async () => {
    tagAc(AC(2));
    expect(await refusal(newMilestone({ ownerUserId: fx.outsider.id }))).toBeInstanceOf(ValidationError);
    expect(await refusal(newMilestone({ assigneeUserIds: [fx.outsider.id] }))).toBeInstanceOf(ValidationError);
  });

  it("is refused with the fixed message when Milestones is off", async () => {
    tagAc(AC(2));
    const off = await seedMilestoneMemex("mswrx", { enabled: false });
    const err = await refusal(
      createMilestone({ actorUserId: off.actor.id, channel: "mcp" }, off.memexId, {
        title: "Hidden",
        ownerUserId: off.actor.id,
        tag: { kind: "new", value: "hidden" },
      }),
    );
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.message).toBe(MILESTONES_DISABLED_MESSAGE);
  });
});

// ── update ──────────────────────────────────────────────────────────────────

describe("update", () => {
  it("changes title, owner, assignees and target, writing one event each with from and to", async () => {
    tagAc(AC(2));
    tagAc(AC(24));
    tagAc(AC(8));
    const ms = await newMilestone({ targetDate: "2026-11-01", assigneeUserIds: [fx.actor.id] });
    captured = [];
    const res = await updateMilestone(ctx, fx.memexId, ms.handle, {
      title: "Checkout rebuild v2",
      ownerUserId: fx.member.id,
      assigneeUserIds: [fx.member.id],
      targetDate: "2026-11-15",
    });
    expect(res.changed.slice().sort()).toEqual(["assignees", "owner", "target", "title"]);

    const [doc] = await db.select().from(documents).where(eq(documents.id, ms.id));
    expect(doc.title).toBe("Checkout rebuild v2");
    const row = await rowOf(ms.id);
    expect(row.ownerUserId).toBe(fx.member.id);
    expect(row.targetDate).toBe("2026-11-15");

    const events = (await eventsOf(ms.id)).filter((e) => e.kind !== "created");
    const byKind = Object.fromEntries(events.map((e) => [e.kind, e]));
    expect(Object.keys(byKind).sort()).toEqual(["assignees_changed", "owner_changed", "target_changed"]);
    expect(byKind.target_changed).toMatchObject({ fromValue: "2026-11-01", toValue: "2026-11-15" });
    expect(byKind.owner_changed.fromValue).toMatchObject({ userId: fx.actor.id, name: fx.actor.name });
    expect(byKind.owner_changed.toValue).toMatchObject({ userId: fx.member.id, name: fx.member.name });
    expect(byKind.assignees_changed.fromValue).toEqual([{ userId: fx.actor.id, name: fx.actor.name }]);
    expect(byKind.assignees_changed.toValue).toEqual([{ userId: fx.member.id, name: fx.member.name }]);
    for (const e of events) {
      expect(e).toMatchObject({ actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" });
    }
    expect(captured.filter((e) => e.entity === "milestone").map((e) => [e.action, e.docId])).toEqual([
      ["updated", ms.id],
    ]);
  });

  it("writes no event for a value that did not change", async () => {
    tagAc(AC(24));
    const ms = await newMilestone({ targetDate: "2026-11-01" });
    await updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: "2026-11-01", ownerUserId: fx.actor.id });
    expect((await eventsOf(ms.id)).map((e) => e.kind)).toEqual(["created"]);
  });

  it("refuses an owner or assignee who is not a member of the Memex's org", async () => {
    tagAc(AC(2));
    const ms = await newMilestone();
    for (const patch of [{ ownerUserId: fx.outsider.id }, { assigneeUserIds: [fx.member.id, fx.outsider.id] }]) {
      const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, patch));
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.message).toMatch(/not a member/);
    }
    expect((await rowOf(ms.id)).ownerUserId).toBe(fx.actor.id);
  });

  it("refuses a stage change, and any field update does not take", async () => {
    tagAc(AC(24));
    const ms = await newMilestone();
    const err = await refusal(
      updateMilestone(ctx, fx.memexId, ms.handle, { stage: "in_progress" } as never),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/stage/i);
    expect(await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { originalPlan: {} } as never))).toBeInstanceOf(
      ValidationError,
    );
    expect(await refusal(updateMilestone(ctx, fx.memexId, ms.handle, {}))).toBeInstanceOf(ValidationError);
    expect((await rowOf(ms.id)).stage).toBe("plan");
  });

  it("can clear the target in Plan, but not once started", async () => {
    tagAc(AC(18));
    const ms = await newMilestone({ targetDate: "2026-11-01" });
    await updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: null });
    expect((await rowOf(ms.id)).targetDate).toBeNull();
    const ev = (await eventsOf(ms.id)).find((e) => e.kind === "target_changed");
    expect(ev).toMatchObject({ fromValue: "2026-11-01", toValue: null });
  });

  it("refuses a malformed target date", async () => {
    tagAc(AC(18));
    const ms = await newMilestone();
    for (const bad of ["2026-13-01", "2026-02-30", "next week", "2026-1-1"]) {
      expect(await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: bad }))).toBeInstanceOf(
        ValidationError,
      );
    }
  });

  it("refuses an archived milestone as archived (spec-599 ac-17)", async () => {
    tagAc(AC(2));
    const ms = await newMilestone();
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Archived in a test");
    expect(await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { title: "x" }))).toMatchObject({ code: "milestone_archived", message: `${ms.handle} is archived. Restore it to change it.` });
  });
});

// ── references ──────────────────────────────────────────────────────────────

describe("references", () => {
  const ok = { kind: "link", label: "Prototype", url: "https://example.test/p", note: "v3" };

  it("stores the replaced list as {kind, label, url, note?}", async () => {
    tagAc(AC(17));
    tagAc(AC(2));
    const ms = await newMilestone();
    const refs = [
      ok,
      { kind: "claude_artifact", label: "Research", url: "http://example.test/r" },
      { kind: "markdown_file", label: "Notes", url: "https://example.test/n.md" },
      { kind: "document", label: "Design notes", url: "https://example.test/b" },
    ];
    await updateMilestone(ctx, fx.memexId, ms.handle, { references: refs });
    expect((await rowOf(ms.id)).references).toEqual(refs);
    await updateMilestone(ctx, fx.memexId, ms.handle, { references: [ok] });
    expect((await rowOf(ms.id)).references).toEqual([ok]);
  });

  it("refuses a URL that is not http(s)", async () => {
    tagAc(AC(17));
    const ms = await newMilestone();
    for (const url of ["javascript:alert(1)", "data:text/html,<b>x</b>", "ftp://example.test/x", "not a url", "//example.test"]) {
      const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { references: [{ ...ok, url }] }));
      expect(err, url).toBeInstanceOf(ValidationError);
    }
    expect((await rowOf(ms.id)).references).toEqual([]);
  });

  it("caps label at 200, note at 1,000 and the list at 50, and refuses unknown kinds and fields", async () => {
    tagAc(AC(17));
    const ms = await newMilestone();
    const accepted = [
      [{ ...ok, label: "l".repeat(200), note: "n".repeat(1000) }],
      Array.from({ length: 50 }, (_, i) => ({ ...ok, label: `ref ${i}` })),
    ];
    for (const refs of accepted) {
      await updateMilestone(ctx, fx.memexId, ms.handle, { references: refs });
    }
    const refused: unknown[] = [
      [{ ...ok, label: "l".repeat(201) }],
      [{ ...ok, note: "n".repeat(1001) }],
      Array.from({ length: 51 }, (_, i) => ({ ...ok, label: `ref ${i}` })),
      [{ ...ok, label: "   " }],
      [{ ...ok, kind: "upload" }],
      [{ ...ok, html: "<b>x</b>" }],
      ["https://example.test"],
      "https://example.test",
    ];
    for (const references of refused) {
      const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { references } as never));
      expect(err, JSON.stringify(references).slice(0, 80)).toBeInstanceOf(ValidationError);
    }
  });

  it("keeps label and note as plain text, byte for byte", async () => {
    tagAc(AC(17));
    const ms = await newMilestone();
    const plain = { ...ok, label: "<script>x</script> **bold**", note: "line one\nline [two](https://x)" };
    await updateMilestone(ctx, fx.memexId, ms.handle, { references: [plain] });
    expect((await rowOf(ms.id)).references).toEqual([plain]);
  });
});

// ── milestone ACs ───────────────────────────────────────────────────────────

describe("milestone ACs", () => {
  it("adds ACs with a per-milestone seq, in milestone_acs, attributed, never in acs", async () => {
    tagAc(AC(26));
    tagAc(AC(2));
    const a = await newMilestone();
    const b = await newMilestone();
    const a1 = await addMilestoneAc(ctx, fx.memexId, a.handle, "Customers can pay with a saved card");
    const a2 = await addMilestoneAc(ctx, fx.memexId, a.handle, "Refunds land within a day");
    const b1 = await addMilestoneAc(ctx, fx.memexId, b.handle, "Another milestone's first AC");
    expect([a1.handle, a2.handle, b1.handle]).toEqual(["ac-1", "ac-2", "ac-1"]);
    expect(a1).toMatchObject({ milestoneId: a.id, memexId: fx.memexId, status: "active" });
    expect(a1).toMatchObject({ actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" });

    const [{ n }] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM acs WHERE brief_id = ${a.id}`,
    )) as unknown as Array<{ n: number }>;
    expect(n).toBe(0);
    expect(captured.filter((e) => e.entity === "milestone_ac").map((e) => [e.action, e.docId])).toEqual([
      ["created", a.id],
      ["created", a.id],
      ["created", b.id],
    ]);
  });

  it("edits an AC's statement by its seq", async () => {
    tagAc(AC(26));
    const ms = await newMilestone();
    const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Draft statement");
    captured = [];
    const edited = await editMilestoneAc(
      { actorUserId: fx.member.id, channel: "mcp" },
      fx.memexId,
      ms.handle,
      ac.seq,
      "Final statement",
    );
    expect(edited).toMatchObject({ id: ac.id, seq: ac.seq, statement: "Final statement", channel: "mcp" });
    expect(edited.actorUserId).toBe(fx.member.id);
    expect(captured.filter((e) => e.entity === "milestone_ac").map((e) => e.action)).toEqual(["updated"]);
  });

  it("refuses a blank statement and an unknown AC", async () => {
    tagAc(AC(26));
    const ms = await newMilestone();
    expect(await refusal(addMilestoneAc(ctx, fx.memexId, ms.handle, "   "))).toBeInstanceOf(ValidationError);
    expect(await refusal(editMilestoneAc(ctx, fx.memexId, ms.handle, 99, "x"))).toBeInstanceOf(NotFoundError);
  });
});

// ── start ───────────────────────────────────────────────────────────────────

describe("start", () => {
  async function withMembers(specCount: number, target: string | null) {
    const tagValue = freshValue("start");
    const ms = await newMilestone({ tag: { kind: "new", value: tagValue }, targetDate: target });
    const tagId = (await rowOf(ms.id)).tagId;
    const specs = [];
    for (let i = 0; i < specCount; i++) specs.push(await seedSpec(fx.memexId));
    await linkTag(fx.memexId, tagId, specs.map((s) => s.id));
    return { ms, tagId, specs };
  }

  it("names each missing condition, Spec first then target", async () => {
    tagAc(AC(18));
    tagAc(AC(6));
    const { ms } = await withMembers(0, null);
    const both = await refusal(startMilestone(ctx, fx.memexId, ms.handle));
    expect(both).toBeInstanceOf(ValidationError);
    const lines = both.message.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toEqual(["- Add at least one Spec", "- Set a target date"]);
    expect(both.message).not.toMatch(/and\/or/);

    const noTarget = await withMembers(1, null);
    expect((await refusal(startMilestone(ctx, fx.memexId, noTarget.ms.handle))).message).not.toMatch(/Spec/);
    const noSpec = await withMembers(0, "2026-12-01");
    const msg = (await refusal(startMilestone(ctx, fx.memexId, noSpec.ms.handle))).message;
    expect(msg).toMatch(/Add at least one Spec/);
    expect(msg).not.toMatch(/target/);
    expect((await rowOf(ms.id)).stage).toBe("plan");
  });

  it("allows a target on a milestone with no Specs", async () => {
    tagAc(AC(18));
    const { ms } = await withMembers(0, "2026-12-01");
    expect((await rowOf(ms.id)).targetDate).toBe("2026-12-01");
  });

  it("does not count a Spec already Done as the one Spec it needs", async () => {
    tagAc(AC(6));
    const { ms, tagId } = await withMembers(0, "2026-12-01");
    const done = await seedSpec(fx.memexId, { status: "done", doneAt: new Date("2026-01-01T00:00:00Z") });
    await linkTag(fx.memexId, tagId, [done.id]);
    expect((await refusal(startMilestone(ctx, fx.memexId, ms.handle))).message).toMatch(/Add at least one Spec/);
  });

  it("writes stage, started_at and the original plan in one write, with a `started` event", async () => {
    tagAc(AC(24));
    tagAc(AC(12));
    tagAc(AC(6));
    tagAc(AC(8));
    const { ms, tagId, specs } = await withMembers(2, "2026-12-01");
    const done = await seedSpec(fx.memexId, { status: "done", doneAt: new Date("2026-01-01T00:00:00Z") });
    const archived = await seedSpec(fx.memexId);
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archived.id));
    await linkTag(fx.memexId, tagId, [done.id, archived.id]);
    const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Payments succeed");
    captured = [];

    const res = await startMilestone(ctx, fx.memexId, ms.handle);
    const row = await rowOf(ms.id);
    expect(row.stage).toBe("in_progress");
    expect(row.startedAt).toEqual(res.startedAt);
    expect(row.originalPlan).toEqual(res.originalPlan);
    expect(row.originalPlan?.targetDate).toBe("2026-12-01");
    expect(row.originalPlan?.specs.map((s) => s.handle).sort()).toEqual(specs.map((s) => s.handle).sort());
    expect(row.originalPlan?.specs.map((s) => s.id).sort()).toEqual(specs.map((s) => s.id).sort());
    expect(row.originalPlan?.acs).toEqual([{ id: ac.id, statement: "Payments succeed" }]);

    const started = (await eventsOf(ms.id)).filter((e) => e.kind === "started");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      fromValue: { stage: "plan" },
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "rest_ui",
    });
    expect(started[0].toValue).toMatchObject({ stage: "in_progress", specs: 2, acs: 1, targetDate: "2026-12-01" });
    expect(captured.filter((e) => e.entity === "milestone").map((e) => [e.action, e.docId])).toEqual([
      ["started", ms.id],
    ]);
  });

  it("never rewrites the original plan: a second Start is refused and later writes leave it as recorded", async () => {
    tagAc(AC(24));
    tagAc(AC(12));
    const { ms, tagId } = await withMembers(1, "2026-12-01");
    await startMilestone(ctx, fx.memexId, ms.handle);
    const recorded = await rowOf(ms.id);

    expect(await refusal(startMilestone(ctx, fx.memexId, ms.handle))).toBeInstanceOf(ValidationError);
    const extra = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, tagId, [extra.id]);
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Added after Start");
    await updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: "2027-01-15", title: "Renamed" });
    await rankMilestone(ctx, fx.memexId, ms.handle, { top: true });

    const after = await rowOf(ms.id);
    expect(after.originalPlan).toEqual(recorded.originalPlan);
    expect(after.startedAt).toEqual(recorded.startedAt);
    expect(after.targetDate).toBe("2027-01-15");
  });

  it("once started, the target can change but an update that clears it is refused", async () => {
    tagAc(AC(18));
    const { ms } = await withMembers(1, "2026-12-01");
    await startMilestone(ctx, fx.memexId, ms.handle);
    await updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: "2026-12-20" });
    const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: null }));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/cannot be cleared/);
    expect((await rowOf(ms.id)).targetDate).toBe("2026-12-20");
  });

  it("the CHECK backs the target rule if the service is bypassed", async () => {
    tagAc(AC(18));
    const { ms } = await withMembers(1, "2026-12-01");
    await startMilestone(ctx, fx.memexId, ms.handle);
    const err = await refusal(
      db.update(milestones).set({ targetDate: null }).where(eq(milestones.documentId, ms.id)),
    );
    const pg = (err as { cause?: { constraint_name?: string } }).cause ?? (err as { constraint_name?: string });
    expect(pg.constraint_name).toBe("milestones_target_date_once_started");
  });
});

// ── rank ────────────────────────────────────────────────────────────────────

describe("rank", () => {
  async function rankedHandles(): Promise<string[]> {
    const rows = (await db.execute(sql`
      SELECT d.handle FROM milestones m JOIN documents d ON d.id = m.document_id
       WHERE m.memex_id = ${fx.memexId}::uuid AND d.archived_at IS NULL
       ORDER BY m.rank_key COLLATE "C", m.document_id`)) as unknown as Array<{ handle: string }>;
    return rows.map((r) => r.handle);
  }

  it("moves a milestone to the top, or before or after another, writing exactly one milestones row", async () => {
    tagAc(AC(28));
    tagAc(AC(24));
    const before = await rankedHandles();
    const [a, b, c] = [await newMilestone(), await newMilestone(), await newMilestone()];
    const base = [...before, a.handle, b.handle, c.handle];
    expect(await rankedHandles()).toEqual(base);

    const snapshot = async () =>
      new Map(
        (await db.select().from(milestones).where(eq(milestones.memexId, fx.memexId))).map((r) => [
          r.documentId,
          JSON.stringify(r),
        ]),
      );
    const s0 = await snapshot();
    await rankMilestone(ctx, fx.memexId, c.handle, { top: true });
    const s1 = await snapshot();
    expect([...s1].filter(([id, v]) => s0.get(id) !== v).map(([id]) => id)).toEqual([c.id]);
    expect(await rankedHandles()).toEqual([c.handle, ...before, a.handle, b.handle]);

    await rankMilestone(ctx, fx.memexId, a.handle, { after: b.handle });
    const s2 = await snapshot();
    expect([...s2].filter(([id, v]) => s1.get(id) !== v).map(([id]) => id)).toEqual([a.id]);
    expect(await rankedHandles()).toEqual([c.handle, ...before, b.handle, a.handle]);

    await rankMilestone(ctx, fx.memexId, b.handle, { before: c.handle });
    expect(await rankedHandles()).toEqual([b.handle, c.handle, ...before, a.handle]);
  });

  it("records rank_changed with from and to positions, and emits milestone/ranked", async () => {
    tagAc(AC(24));
    tagAc(AC(8));
    const ms = await newMilestone();
    const order = await rankedHandles();
    const from = order.indexOf(ms.handle) + 1;
    captured = [];
    const res = await rankMilestone(ctx, fx.memexId, ms.handle, { top: true });
    expect(res).toMatchObject({ from, to: 1 });
    const ev = (await eventsOf(ms.id)).filter((e) => e.kind === "rank_changed");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      fromValue: { position: from },
      toValue: { position: 1 },
      actorUserId: fx.actor.id,
      channel: "rest_ui",
    });
    expect(captured.filter((e) => e.entity === "milestone").map((e) => [e.action, e.docId])).toEqual([
      ["ranked", ms.id],
    ]);
  });

  it("never touches a Spec's board key", async () => {
    tagAc(AC(28));
    const tagValue = freshValue("rank-specs");
    const ms = await newMilestone({ tag: { kind: "new", value: tagValue } });
    const spec = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, (await rowOf(ms.id)).tagId, [spec.id]);
    const keyOf = async () =>
      (await db.select({ k: documents.boardKey }).from(documents).where(eq(documents.id, spec.id)))[0].k;
    const k0 = await keyOf();
    await rankMilestone(ctx, fx.memexId, ms.handle, { top: true });
    expect(await keyOf()).toBe(k0);
  });

  it("refuses a malformed target, ranking against itself, and an unknown anchor", async () => {
    tagAc(AC(28));
    const ms = await newMilestone();
    for (const where of [{}, { top: true, after: "ms-1" }, { top: false }, { after: "" }]) {
      expect(await refusal(rankMilestone(ctx, fx.memexId, ms.handle, where as never))).toBeInstanceOf(
        ValidationError,
      );
    }
    expect(await refusal(rankMilestone(ctx, fx.memexId, ms.handle, { after: ms.handle }))).toBeInstanceOf(
      ValidationError,
    );
    expect(await refusal(rankMilestone(ctx, fx.memexId, ms.handle, { after: "ms-99999" }))).toBeInstanceOf(
      NotFoundError,
    );
  });
});

// ── archive ─────────────────────────────────────────────────────────────────

describe("archive", () => {
  it("sets archived_at with the actor and an `archived` event; no hard delete", async () => {
    tagAc(AC(8));
    tagAc(AC(24));
    const ms = await newMilestone();
    captured = [];
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Folded into the payments milestone");
    const [doc] = await db.select().from(documents).where(eq(documents.id, ms.id));
    expect(doc.archivedAt).not.toBeNull();
    expect(doc.archivedByUserId).toBe(fx.actor.id);
    expect(doc.archiveReason).toBe("Folded into the payments milestone");
    expect(await rowOf(ms.id)).toBeDefined();
    const ev = (await eventsOf(ms.id)).filter((e) => e.kind === "archived");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({
      reason: "Folded into the payments milestone",
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "rest_ui",
    });
    expect(captured.filter((e) => e.entity === "milestone").map((e) => [e.action, e.docId])).toEqual([
      ["archived", ms.id],
    ]);
    expect(await refusal(archiveMilestone(ctx, fx.memexId, ms.handle, "Archived in a test"))).toMatchObject({ code: "milestone_archived", message: `${ms.handle} is archived. Restore it to change it.` });
  });
});

// ── tenancy ─────────────────────────────────────────────────────────────────

describe("tenancy", () => {
  it("a handle from another Memex is not found, and its milestone is untouched", async () => {
    tagAc(AC(2));
    const other = await seedMilestoneMemex("mswrt");
    const theirs = await createMilestone(
      { actorUserId: other.actor.id, channel: "rest_ui" },
      other.memexId,
      { title: "Theirs", ownerUserId: other.actor.id, tag: { kind: "new", value: "theirs" } },
    );
    // A Memex with no milestones at all: the other Memex's ms-1 is not found here.
    const empty = await seedMilestoneMemex("mswre");
    const emptyCtx: RequestCtx = { actorUserId: empty.actor.id, channel: "rest_ui" };
    const writes = [
      () => updateMilestone(emptyCtx, empty.memexId, theirs.handle, { title: "Mine" }),
      () => addMilestoneAc(emptyCtx, empty.memexId, theirs.handle, "Mine"),
      () => rankMilestone(emptyCtx, empty.memexId, theirs.handle, { top: true }),
      () => startMilestone(emptyCtx, empty.memexId, theirs.handle),
      () => archiveMilestone(emptyCtx, empty.memexId, theirs.handle, "Archived in a test"),
    ];
    for (const write of writes) {
      expect(await refusal(write())).toBeInstanceOf(NotFoundError);
    }
    const [doc] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.id, theirs.id), eq(documents.memexId, other.memexId)));
    expect(doc.title).toBe("Theirs");
  });
});

// AC rows stay tied to their milestone's Memex.
describe("milestone_acs tenancy", () => {
  it("an AC row carries its milestone's memex_id", async () => {
    tagAc(AC(26));
    const ms = await newMilestone();
    const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Tenant check");
    const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ac.id));
    expect(row.memexId).toBe(fx.memexId);
  });
});

// ── review follow-ups ───────────────────────────────────────────────────────

describe("review follow-ups", () => {
  it("a new tag emits tag/created alongside milestone/created; an existing tag does not", async () => {
    tagAc(AC(29));
    captured = [];
    const fresh = await newMilestone();
    expect(captured.map((e) => `${e.entity}/${e.action}`).sort()).toEqual(["milestone/created", "tag/created"]);
    expect(captured.find((e) => e.entity === "milestone")?.docId).toBe(fresh.id);

    const tagId = await seedTag(fx.memexId, freshValue("quiet"));
    captured = [];
    await newMilestone({ tag: { kind: "existing", tagId } });
    expect(captured.map((e) => `${e.entity}/${e.action}`)).toEqual(["milestone/created"]);
  });

  it("the created bus payload carries a count of joined Specs, the result the handles", async () => {
    tagAc(AC(29));
    const tagId = await seedTag(fx.memexId, freshValue("count"));
    const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    await linkTag(fx.memexId, tagId, specs.map((s) => s.id));
    captured = [];
    const ms = await newMilestone({ tag: { kind: "existing", tagId } });
    expect(ms.joinedSpecHandles).toHaveLength(2);
    const payload = captured.find((e) => e.entity === "milestone")?.payload ?? {};
    expect(payload.joinedSpecCount).toBe(2);
    expect(payload).not.toHaveProperty("joinedSpecHandles");
  });

  it("refuses a URL carrying control characters or whitespace, and stores the normalised href", async () => {
    tagAc(AC(17));
    const ms = await newMilestone();
    const base = { kind: "link", label: "Link" };
    for (const url of [
      "https://example.test/a\u0000b",
      "https://example.test/a\tb",
      "https://x.com/a) [c](javascript:alert(1)",
      "https://example.test/a b",
    ]) {
      const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { references: [{ ...base, url }] }));
      expect(err, JSON.stringify(url)).toBeInstanceOf(ValidationError);
    }
    await updateMilestone(ctx, fx.memexId, ms.handle, {
      references: [{ ...base, url: "HTTPS://EXAMPLE.test/p?q=1" }],
    });
    expect((await rowOf(ms.id)).references).toEqual([{ ...base, url: "https://example.test/p?q=1" }]);
  });

  it("bounds the target year to 1970–9999", async () => {
    tagAc(AC(18));
    const ms = await newMilestone();
    for (const bad of ["0000-01-01", "1969-12-31"]) {
      expect(await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: bad }))).toBeInstanceOf(
        ValidationError,
      );
    }
    await updateMilestone(ctx, fx.memexId, ms.handle, { targetDate: "9999-12-31" });
    expect((await rowOf(ms.id)).targetDate).toBe("9999-12-31");
  });

  it("replacing assignees keeps the ones who stay, with their added_at and order", async () => {
    tagAc(AC(24));
    const ms = await newMilestone({ assigneeUserIds: [fx.actor.id, fx.member.id] });
    const before = await db
      .select()
      .from(milestoneAssignees)
      .where(and(eq(milestoneAssignees.milestoneId, ms.id), eq(milestoneAssignees.userId, fx.member.id)));
    await updateMilestone(ctx, fx.memexId, ms.handle, { assigneeUserIds: [fx.member.id] });
    const after = await db.select().from(milestoneAssignees).where(eq(milestoneAssignees.milestoneId, ms.id));
    expect(after.map((a) => a.userId)).toEqual([fx.member.id]);
    expect(after[0].addedAt).toEqual(before[0].addedAt);
    const ev = (await eventsOf(ms.id)).find((e) => e.kind === "assignees_changed");
    expect(ev?.toValue).toEqual([{ userId: fx.member.id, name: fx.member.name }]);
  });

  it("a rank that does not move the milestone writes nothing and records no rank_changed", async () => {
    tagAc(AC(28));
    const ms = await newMilestone();
    await rankMilestone(ctx, fx.memexId, ms.handle, { top: true });
    const key = (await rowOf(ms.id)).rankKey;
    const eventsBefore = (await eventsOf(ms.id)).length;
    captured = [];
    const res = await rankMilestone(ctx, fx.memexId, ms.handle, { top: true });
    expect(res).toMatchObject({ from: 1, to: 1, rankKey: key });
    expect((await rowOf(ms.id)).rankKey).toBe(key);
    expect((await eventsOf(ms.id)).length).toBe(eventsBefore);
    expect(captured.filter((e) => e.entity === "milestone")).toEqual([]);
  });

  it("Start waits for an in-flight tag apply, and its plan includes the Spec it linked", async () => {
    tagAc(AC(24));
    tagAc(AC(6));
    const ms = await newMilestone({ targetDate: "2026-12-01" });
    const tagId = (await rowOf(ms.id)).tagId;
    const first = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, tagId, [first.id]);
    const racing = await seedSpec(fx.memexId);
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let locked: () => void = () => {};
    const isLocked = new Promise<void>((r) => (locked = r));
    const apply = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`memex-tag-scope:${fx.memexId}`}, 0))`,
      );
      await tx.execute(
        sql`INSERT INTO document_tags (memex_id, document_id, tag_id) VALUES (${fx.memexId}, ${racing.id}, ${tagId})`,
      );
      locked();
      await held;
    });
    await isLocked;
    let done = false;
    const start = startMilestone(ctx, fx.memexId, ms.handle).then((r) => {
      done = true;
      return r;
    });
    // Start must be queued on the advisory lock, not merely slow: wait until Postgres
    // shows an ungranted advisory lock request, and fail if none ever appears.
    let waiting = 0;
    for (let i = 0; i < 50 && waiting === 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const [row] = (await db.execute(
        sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
      )) as unknown as Array<{ n: number }>;
      waiting = row.n;
    }
    expect(waiting).toBeGreaterThan(0);
    expect(done).toBe(false);
    release();
    await apply;
    const res = await start;
    expect(res.originalPlan.specs.map((s) => s.id).sort()).toEqual([first.id, racing.id].sort());
  });
});
