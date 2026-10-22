// spec-591 t-3 — a milestone AC's evidence: the covering Specs (`covers` replaces the
// set; each new one must carry the milestone's tag) and evidence notes (`add` appends,
// `remove` soft-deletes and is author-only). dec-7, dec-2 (data side), dec-9 (refused
// while Done). Asserted through evidence.ts's one entry point: the rows it writes and
// their std-32 attribution, the echo and diff it returns, the bus key, and every refusal
// written before anything is (std-53).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_DONE_CODE,
  type DoneRecord,
  type MilestoneStage,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneAcEvidence, milestoneAcSpecs, milestoneEvents, milestones } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../../types/errors.js";
import { editMilestoneAcEvidence } from "./evidence.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";
import { seedAcceptanceMilestone, type AcceptanceFixture } from "./__test__/acceptance-fixtures.js";

// Stands in for t-2's stage machine (built in parallel): puts the milestone in `stage`
// with the columns that stage's CHECKs demand, and nothing else. Raw, so it lives in the
// test file (the std-8 static scan skips *.test.ts), not in the shared fixtures.
const PLAN_TARGET = "2026-12-01";
const EMPTY_RECORD: DoneRecord = {
  doneAt: "2026-11-20T10:00:00.000Z",
  originalPlan: { targetDate: PLAN_TARGET, specs: [], acs: [] },
  delivered: [],
  wontDo: [],
  moved: [],
  archivedElsewhere: [],
  issues: { settled: [], open: [] },
  acs: [],
  owner: null,
  assignees: [],
  targetDate: PLAN_TARGET,
  time: { elapsedDays: 0, activeDays: 0, reopenCount: 0 },
};
async function setStage(memexId: string, milestoneId: string, stage: MilestoneStage): Promise<void> {
  const started = stage !== "plan";
  await runWithMemexId(memexId, async () =>
    db
      .update(milestones)
      .set({
        stage,
        startedAt: started ? new Date() : null,
        originalPlan: started ? { targetDate: PLAN_TARGET, specs: [], acs: [] } : null,
        targetDate: PLAN_TARGET,
        doneAt: stage === "done" ? new Date() : null,
        doneRecord: stage === "done" ? EMPTY_RECORD : null,
      })
      .where(eq(milestones.documentId, milestoneId)),
  );
}

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let ownerCtx: RequestCtx;
let memberCtx: RequestCtx;
let memberPageCtx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591evd");
  other = await seedMilestoneMemex("s591evd-other");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "mcp" };
  memberPageCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

/** A second (and third…) member Spec of the milestone. */
async function memberSpec(ms: AcceptanceFixture, status = "done") {
  const spec = await seedSpec(fx.memexId, { status });
  await linkTag(fx.memexId, ms.tagId, [spec.id]);
  return spec;
}

async function links(ms: AcceptanceFixture) {
  return db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.milestoneAcId, ms.acId));
}

async function notes(ms: AcceptanceFixture) {
  return db.select().from(milestoneAcEvidence).where(eq(milestoneAcEvidence.milestoneAcId, ms.acId));
}

const evidenceKeys = () => captured.filter((e) => e.entity === "milestone_ac" && e.action === "updated");

async function refusal(op: Promise<unknown>): Promise<Error & { code?: string }> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused").not.toBeNull();
  return err as Error & { code?: string };
}

describe("covers", () => {
  it("replaces the set, attributes each link, and echoes the resulting set and the diff", async () => {
    tagAc(AC(4));
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "covers");
    const second = await memberSpec(ms);
    const third = await memberSpec(ms);

    const first = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      covers: [second.handle, ms.member.handle, ms.member.handle],
    });
    expect(first.covers?.specs.map((s) => s.handle)).toEqual(
      [ms.member.handle, second.handle].sort((a, b) => Number(a.slice(5)) - Number(b.slice(5))),
    );
    expect([...(first.covers?.added ?? [])].sort()).toEqual([ms.member.handle, second.handle].sort());
    expect(first.covers?.removed).toEqual([]);
    const rows = await links(ms);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r).toMatchObject({ memexId: fx.memexId, actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" });
      expect(r.addedAt).toBeInstanceOf(Date);
    }

    // A coding agent (another member, over MCP) replaces it: one kept, one dropped, one added.
    const replaced = await editMilestoneAcEvidence(memberCtx, fx.memexId, ms.handle, ms.seq, {
      covers: [ms.member.handle, third.handle],
    });
    expect(replaced.covers?.added).toEqual([third.handle]);
    expect(replaced.covers?.removed).toEqual([second.handle]);
    expect([...(replaced.covers?.specs ?? [])].map((s) => s.handle).sort()).toEqual([ms.member.handle, third.handle].sort());
    expect(replaced.covers?.specs.find((s) => s.handle === third.handle)).toMatchObject({
      id: third.id,
      title: `fixture ${third.handle}`,
      member: true,
    });
    const after = await links(ms);
    // The kept link keeps its original adder and time; the new one is the agent's.
    const kept = after.find((r) => r.specId === ms.member.id);
    expect(kept).toMatchObject({ actorUserId: fx.actor.id, channel: "rest_ui" });
    expect(after.find((r) => r.specId === third.id)).toMatchObject({ actorUserId: fx.member.id, channel: "mcp" });

    // An empty list clears it.
    const cleared = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [] });
    expect(cleared.covers?.specs).toEqual([]);
    expect([...(cleared.covers?.removed ?? [])].sort()).toEqual([ms.member.handle, third.handle].sort());
    expect(await links(ms)).toHaveLength(0);
    expect(evidenceKeys().map((e) => e.docId)).toEqual([ms.milestoneId, ms.milestoneId, ms.milestoneId]);
  });

  it("refuses a Spec that doesn't carry the milestone's tag, naming it, and writes nothing", async () => {
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "covers-member");
    const stranger = await seedSpec(fx.memexId, { status: "done" });
    await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [ms.member.handle] });
    const before = await links(ms);
    const err = await refusal(
      editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [stranger.handle], add: "never lands" }),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.code).toBe(COVERS_NOT_MEMBER_CODE);
    expect(err.message).toContain(stranger.handle);
    expect(err.message).toContain(ms.handle);
    expect(await links(ms)).toEqual(before);
    expect(await notes(ms)).toHaveLength(0);
  });

  it("a Spec that has left the milestone keeps its link when the set is re-sent, and can be dropped", async () => {
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "covers-left");
    const leaver = await memberSpec(ms);
    await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [ms.member.handle, leaver.handle] });
    await db.delete(documentTags).where(and(eq(documentTags.docId, leaver.id), eq(documentTags.tagId, ms.tagId)));

    const resent = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      covers: [ms.member.handle, leaver.handle],
    });
    expect(resent.covers?.added).toEqual([]);
    expect(resent.covers?.removed).toEqual([]);
    expect(resent.covers?.specs.find((s) => s.handle === leaver.handle)?.member).toBe(false);

    const dropped = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [ms.member.handle] });
    expect(dropped.covers?.removed).toEqual([leaver.handle]);
    // Once dropped, it can't come back: it no longer carries the tag.
    const err = await refusal(
      editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [ms.member.handle, leaver.handle] }),
    );
    expect(err.code).toBe(COVERS_NOT_MEMBER_CODE);
  });

  it("another Memex's Spec, an archived Spec and an absent handle are not-found (std-7)", async () => {
    tagAc(AC(13));
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "covers-cross");
    const theirs = await seedSpec(other.memexId, { status: "done" });
    const archived = await memberSpec(ms);
    await db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, archived.id));
    for (const handle of [theirs.handle, archived.handle, "spec-999999"]) {
      const err = await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: [handle] }));
      expect(err, handle).toBeInstanceOf(NotFoundError);
      expect(err.message).toBe(`Spec ${handle} not found`);
    }
    expect(await links(ms)).toHaveLength(0);
  });

  it("refuses a malformed covers list before writing", async () => {
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "covers-shape");
    const bad: unknown[] = [
      "spec-1",
      [42],
      ["ms-1"],
      ["spec-0"],
      Array.from({ length: MILESTONE_AC_COVERS_MAX + 1 }, (_, i) => `spec-${i + 1}`),
    ];
    for (const covers of bad) {
      const err = await refusal(
        editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { covers: covers as string[] }),
      );
      expect(err, JSON.stringify(covers).slice(0, 40)).toBeInstanceOf(ValidationError);
    }
    expect(await links(ms)).toHaveLength(0);
  });
});

describe("evidence notes", () => {
  it("add appends a trimmed note attributed to its author, at any stage before Done", async () => {
    tagAc(AC(4));
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "add");
    const added = [];
    for (const stage of ["plan", "in_progress", "sign_off"] as const) {
      await setStage(fx.memexId, ms.milestoneId, stage);
      const r = await editMilestoneAcEvidence(memberCtx, fx.memexId, ms.handle, ms.seq, {
        add: `  Seen in ${stage}: https://example.test/run/1  `,
      });
      expect(r.added).toMatchObject({ body: `Seen in ${stage}: https://example.test/run/1`, by: fx.member.name });
      expect(r.added?.at).toBeInstanceOf(Date);
      added.push(r.added?.id);
    }
    const rows = await notes(ms);
    expect(rows.map((r) => r.id).sort()).toEqual([...added].sort());
    for (const r of rows) {
      expect(r).toMatchObject({ actorUserId: fx.member.id, actorName: fx.member.name, channel: "mcp", removedAt: null });
    }
    // A note is no milestone history row (dec-8 has no kind for it): the row is its own record.
    const kinds = (await db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, ms.milestoneId))).map(
      (e) => e.kind,
    );
    expect(kinds).toEqual(["created"]);
  });

  it("refuses a blank, over-cap or non-text note", async () => {
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "add-invalid");
    for (const add of ["   ", "x".repeat(MILESTONE_AC_EVIDENCE_MAX + 1), "nul\u0000", 7]) {
      const err = await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { add: add as string }));
      expect(err).toBeInstanceOf(ValidationError);
    }
    const ok = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      add: "y".repeat(MILESTONE_AC_EVIDENCE_MAX),
    });
    expect(ok.added?.body).toHaveLength(MILESTONE_AC_EVIDENCE_MAX);
    expect(await notes(ms)).toHaveLength(1);
  });

  it("remove is refused for anyone but the author, and allowed for the author as a soft delete", async () => {
    tagAc(AC(34));
    const ms = await seedAcceptanceMilestone(fx, "remove");
    const { added } = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { add: "Load test passed" });
    const id = added?.id as string;

    const err = await refusal(editMilestoneAcEvidence(memberPageCtx, fx.memexId, ms.handle, ms.seq, { remove: id }));
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.code).toBe(EVIDENCE_NOT_AUTHOR_CODE);
    expect((await notes(ms))[0].removedAt).toBeNull();

    const removed = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { remove: id });
    expect(removed.removed).toEqual({ id });
    const [row] = await notes(ms);
    expect(row.id).toBe(id);
    expect(row.body).toBe("Load test passed");
    expect(row.removedAt).toBeInstanceOf(Date);
    expect(row).toMatchObject({ removedByUserId: fx.actor.id, removedByName: fx.actor.name });

    // Removing it again is a not-found: it is gone from the page and the record.
    expect(await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { remove: id }))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it("covers and add work over MCP; remove is people-only, refused over an agent channel before anything is written", async () => {
    tagAc(AC(30));
    tagAc(AC(34));
    const ms = await seedAcceptanceMilestone(fx, "agent");
    const agent: RequestCtx = { actorUserId: fx.actor.id, channel: "mcp" };
    const r = await editMilestoneAcEvidence(agent, fx.memexId, ms.handle, ms.seq, {
      covers: [ms.member.handle],
      add: "CI run 412 green: https://example.test/ci/412",
    });
    expect(r.covers?.added).toEqual([ms.member.handle]);
    expect(r.added?.by).toBe(fx.actor.name);
    expect((await links(ms))[0]).toMatchObject({ channel: "mcp", actorUserId: fx.actor.id });
    expect((await notes(ms))[0]).toMatchObject({ channel: "mcp", actorUserId: fx.actor.id });
    const inApp = await editMilestoneAcEvidence({ actorUserId: fx.actor.id, channel: "in_app_agent" }, fx.memexId, ms.handle, ms.seq, {
      add: "From the in-app agent",
    });
    expect(inApp.added).not.toBeNull();

    // Even the note's own author can't remove it over an agent channel; and a refused
    // remove takes nothing else in the same edit with it.
    for (const channel of ["mcp", "in_app_agent"] as const) {
      const err = await refusal(
        editMilestoneAcEvidence({ actorUserId: fx.actor.id, channel }, fx.memexId, ms.handle, ms.seq, {
          remove: r.added?.id as string,
          add: "never lands",
        }),
      );
      expect(err, channel).toBeInstanceOf(ValidationError);
      expect(err.message).toMatch(/person, on the milestone page/);
    }
    const rows = await notes(ms);
    expect(rows).toHaveLength(2);
    expect(rows.every((n) => n.removedAt === null)).toBe(true);
  });

  it("remove names a note on this AC only: another AC's or another Memex's note is not-found", async () => {
    tagAc(AC(34));
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "remove-scope");
    const elsewhere = await seedAcceptanceMilestone(fx, "remove-scope-2");
    const { added } = await editMilestoneAcEvidence(ownerCtx, fx.memexId, elsewhere.handle, elsewhere.seq, { add: "Theirs" });
    const err = await refusal(
      editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { remove: added?.id as string }),
    );
    expect(err).toBeInstanceOf(NotFoundError);
    const theirMs = await seedAcceptanceMilestone(other, "remove-other");
    const theirNote = await editMilestoneAcEvidence(
      { actorUserId: other.actor.id, channel: "rest_ui" },
      other.memexId,
      theirMs.handle,
      theirMs.seq,
      { add: "Other tenant" },
    );
    expect(
      await refusal(
        editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { remove: theirNote.added?.id as string }),
      ),
    ).toBeInstanceOf(NotFoundError);
    for (const bad of ["not-a-uuid", 5]) {
      expect(
        await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { remove: bad as string })),
      ).toBeInstanceOf(ValidationError);
    }
  });
});

describe("refusals", () => {
  it("every evidence edit is refused while Done, with MILESTONE_DONE_CODE, and nothing is written", async () => {
    tagAc(AC(34));
    tagAc(AC(30));
    const ms = await seedAcceptanceMilestone(fx, "done");
    const { added } = await editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      add: "Before Done",
      covers: [ms.member.handle],
    });
    await setStage(fx.memexId, ms.milestoneId, "done");
    const edits = [{ covers: [] }, { add: "After Done" }, { remove: added?.id as string }];
    for (const edit of edits) {
      const err = await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, edit));
      expect(err, JSON.stringify(edit)).toBeInstanceOf(ConflictError);
      expect(err.code).toBe(MILESTONE_DONE_CODE);
    }
    expect(await links(ms)).toHaveLength(1);
    const rows = await notes(ms);
    expect(rows).toHaveLength(1);
    expect(rows[0].removedAt).toBeNull();
  });

  it("an empty edit, an unknown key, an absent milestone or AC, and an unattributed caller are refused", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "shape");
    expect(await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, {}))).toBeInstanceOf(
      ValidationError,
    );
    expect(
      await refusal(
        editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, ms.seq, { accept: true } as unknown as { add: string }),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      await refusal(editMilestoneAcEvidence(ownerCtx, other.memexId, ms.handle, ms.seq, { add: "cross" })),
    ).toBeInstanceOf(NotFoundError);
    expect(await refusal(editMilestoneAcEvidence(ownerCtx, fx.memexId, ms.handle, 999, { add: "no ac" }))).toBeInstanceOf(
      NotFoundError,
    );
    expect(
      await refusal(editMilestoneAcEvidence({ channel: "server" }, fx.memexId, ms.handle, ms.seq, { add: "nobody" })),
    ).toBeInstanceOf(ValidationError);
    expect(await notes(ms)).toHaveLength(0);
    expect(evidenceKeys()).toHaveLength(0);
  });
});
