// spec-608 t-4 review (ac-17) — the archive race. A milestone write locks the milestones
// row; archiveMilestone locks the same row and writes only documents.archived_at. A write
// queued behind an archive resumes with the locked row re-checked but any joined documents
// row from its old snapshot, so the archive must be read in a FRESH statement after the
// lock (need-edits.ts, and write-context.ts's lockMilestone for every milestone write).
//
// Deterministic: a raw transaction holds the milestones row lock (as archiveMilestone
// does), the write under test is started and seen waiting on that lock in
// pg_stat_activity, and only then is the archive written and committed.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVED_CODE } from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../../db/connection.js";
import { docSections, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { updateSection } from "../sections.js";
import { addMilestoneSection, createMilestone, startMilestone, updateMilestone } from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC_17 = "mindset-prod/memex-building-itself/specs/spec-608/acs/ac-17";

let fx: MilestoneFixtureMemex;
let person: RequestCtx;
let n = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608needrace");
  person = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function startedWithSection() {
  n += 1;
  const ms = await createMilestone(person, fx.memexId, {
    title: `Race ${n}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `race-${n}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
  await startMilestone(person, fx.memexId, ms.handle);
  const section = await runWithMemexId(fx.memexId, async () =>
    addMilestoneSection(person, fx.memexId, ms.handle, { sectionType: "custom", title: "Who", content: "Before." }),
  );
  return { ms, section };
}

/** Wait until some backend is blocked on a lock (the write under test, queued behind ours). */
async function untilWaitingOnLock(): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const rows = await sqlClient`
      SELECT 1 FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the write under test never queued on the milestone's lock");
}

/**
 * Hold the milestones row lock as archiveMilestone does, start `write`, wait for it to
 * queue, then archive (documents.archived_at only) and commit. Returns the write's outcome.
 */
async function archiveWhileQueued(milestoneId: string, write: () => Promise<unknown>): Promise<unknown> {
  let pending: Promise<unknown> = Promise.resolve();
  await sqlClient.begin(async (tx) => {
    await tx`SELECT 1 FROM milestones WHERE document_id = ${milestoneId} FOR NO KEY UPDATE`;
    pending = write().then(
      () => null,
      (e: unknown) => e,
    );
    await untilWaitingOnLock();
    await tx`UPDATE documents SET archived_at = now() WHERE id = ${milestoneId}`;
  });
  return pending;
}

describe("spec-608 ac-17: an archive that commits while a write waits on the milestone's lock wins", () => {
  it("a section write queued behind the archive is refused as archived, and writes nothing", async () => {
    tagAc(AC_17);
    const { ms, section } = await startedWithSection();
    const before = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "need_edited")));

    const outcome = await archiveWhileQueued(ms.id, () => updateSection(fx.memexId, section.id, "After.", {}, person));

    expect(outcome).toMatchObject({ code: MILESTONE_ARCHIVED_CODE, message: `${ms.handle} is archived. Restore it to change it.` });
    const [row] = await db.select().from(docSections).where(eq(docSections.id, section.id));
    expect(row.content).toBe("Before.");
    const after = await db
      .select({ c: sql<number>`count(*)::int` })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "need_edited")));
    expect(after[0].c).toBe(before[0].c);
  });

  // spec-599 ac-17: refused as archived (not as not-found), still never written.
  it("any milestone write through lockMilestone queued behind the archive is refused as archived", async () => {
    tagAc(AC_17);
    const { ms } = await startedWithSection();
    const outcome = await archiveWhileQueued(ms.id, () =>
      updateMilestone(person, fx.memexId, ms.handle, { title: "Renamed after archive" }),
    );
    expect(outcome).toMatchObject({ code: MILESTONE_ARCHIVED_CODE, message: `${ms.handle} is archived. Restore it to change it.` });
    const [doc] = await sqlClient`SELECT title FROM documents WHERE id = ${ms.id}`;
    expect(doc.title).toBe(`Race ${n}`);
  });
});
