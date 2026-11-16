// spec-591 t-6 — the Sign off and Done reads under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// getMilestone (with its sign-off reads, the two new tables, the covering Specs'
// verification and the pause lookup) and getMilestoneList run under the named Memex's
// tenant context THEMSELVES, whatever context the caller holds, and that another
// Memex's milestone is simply not there (std-7).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { acs, memexes, namespaces, testEventLatest } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { updateDocStatus } from "../documents.js";
import { createIssue } from "../issues.js";
import { pauseSpec } from "../spec-pause.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  editMilestoneAcEvidence,
  setMilestoneAcAcceptance,
  startMilestone,
} from "./index.js";
import { getMilestone, getMilestoneList } from "./reads.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;
let signOff: { id: string; handle: string };
let done: { id: string; handle: string };
let leftover: { id: string; handle: string };
let finished: { id: string; handle: string };

/** Fixture setup on the document and issue services, which run under the caller's tenant context. */
const inA = <T>(fn: () => Promise<T>) => runWithMemexId(a.memexId, fn);
const finish = async (id: string) => {
  await inA(() => updateDocStatus(a.memexId, id, "verify", { ctx: ctxA }));
  await inA(() => updateDocStatus(a.memexId, id, "done", { ctx: ctxA }));
};

async function milestoneWith(label: string, specIds: string[]) {
  const ms = await createMilestone(ctxA, a.memexId, {
    title: `RLS reads ${label}`,
    ownerUserId: a.actor.id,
    targetDate: "2027-02-01",
    tag: { kind: "new", value: `rls-reads-${label}` },
  });
  await linkTag(a.memexId, ms.tag.id, specIds);
  await startMilestone(ctxA, a.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle };
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s591rdrlsa");
  b = await seedMilestoneMemex("s591rdrlsb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };

  leftover = await seedSpec(a.memexId, { status: "build" });
  finished = await seedSpec(a.memexId, { status: "build" });
  signOff = await milestoneWith("signoff", [leftover.id, finished.id]);
  await finish(finished.id);
  // The covering Spec's own criteria and a passing emission, so its AC state is real.
  const [slugs] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, a.memexId));
  await inA(async () => {
    await db.insert(acs).values([1, 2].map((seq) => ({
      memexId: a.memexId,
      briefId: finished.id,
      seq,
      kind: "implementation" as const,
      statement: `rls criterion ${seq}`,
      status: "active" as const,
    })));
    await db.insert(testEventLatest).values({
      memexId: a.memexId,
      subjectRef: `${slugs.ns}/${slugs.mx}/specs/${finished.handle}/acs/ac-1`,
      testIdentifier: "t1",
      latestStatus: "pass",
      latestRunAt: new Date(),
      runCount: 1,
    });
  });
  await pauseSpec(a.memexId, leftover.id, "Waiting on a vendor", { actorUserId: a.actor.id, channel: "rest_ui" });
  await inA(() => createIssue({ memexId: a.memexId, docId: leftover.id, title: "Open bug", body: "x", type: "bug" }));
  await addMilestoneAc(ctxA, a.memexId, signOff.handle, "Customers can pay");
  await editMilestoneAcEvidence(ctxA, a.memexId, signOff.handle, 1, { covers: [finished.handle], add: "Seen on staging" });
  await changeMilestoneStage(ctxA, a.memexId, signOff.handle, "sign_off");

  const only = await seedSpec(a.memexId, { status: "build" });
  done = await milestoneWith("done", [only.id]);
  await finish(only.id);
  await changeMilestoneStage(ctxA, a.memexId, done.handle, "sign_off");
  await addMilestoneAc(ctxA, a.memexId, done.handle, "It is fast");
  await setMilestoneAcAcceptance(ctxA, a.memexId, done.handle, 1, { kind: "accept" });
  await changeMilestoneStage(ctxA, a.memexId, done.handle, "done");
  // Raised after Mark done: "Since Done" reads it under the Memex's context.
  await inA(() => createIssue({ memexId: a.memexId, docId: only.id, title: "Raised later", body: "x", type: "bug" }));
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("the sign-off and Done reads under memex_app", () => {
  it("reads the Sign off view under its own tenant context, from another tenant's context too (ac-1, ac-10, ac-26)", async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    tagAc(AC(26));
    const m = await runWithMemexId(b.memexId, () => getMilestone(a.memexId, signOff.id));
    expect(m).not.toBeNull();
    const so = m!.signOff!;
    expect(so.leftovers.map((l) => l.handle)).toEqual([leftover.handle]);
    expect(so.leftovers[0]!.paused).toMatchObject({ reason: "Waiting on a vendor", byName: a.actor.name });
    expect(so.issues.map((i) => i.state)).toEqual(["open"]);
    expect(so.markDone).toMatchObject({ specsNotDone: 1, acsNotAccepted: 1, openIssues: 1 });
    const [covering] = m!.acs[0]!.coveringSpecs;
    expect([covering!.handle, covering!.member]).toEqual([finished.handle, true]);
    // Real counts: a read that saw no rows (no tenant context) would report 0 of 0.
    expect(covering!.verification).toMatchObject({ total: 2, verified: 1, failing: 0, untested: 1 });
    expect(m!.acs[0]!.evidence.map((e) => e.body)).toEqual(["Seen on staging"]);
  });

  it("reads the Done record and the stage listings under the Memex's context (ac-6, ac-25)", async () => {
    tagAc(AC(6));
    tagAc(AC(25));
    const m = await runWithMemexId(b.memexId, () => getMilestone(a.memexId, done.id));
    expect(m!.done!.record.acs.map((x) => x.seq)).toEqual([1]);
    expect(m!.done!.sinceDone.raised.map((r) => r.title)).toEqual(["Raised later"]);
    expect(m!.done!.sinceDone.total).toBe(1);
    const list = await runWithMemexId(b.memexId, () => getMilestoneList(a.memexId, { stage: "done" }));
    expect(list.items.map((i) => i.handle)).toEqual([done.handle]);
    expect(list.items[0]!.done).toMatchObject({ planned: 1, delivered: 1 });
    expect((await getMilestoneList(a.memexId)).doneCount).toBe(1);
  });

  it("does not find another Memex's milestone, and lists none of it (std-7)", async () => {
    tagAc(AC(25));
    expect(await getMilestone(b.memexId, signOff.id)).toBeNull();
    expect(await getMilestone(b.memexId, done.id)).toBeNull();
    const list = await getMilestoneList(b.memexId, { stage: "done" });
    expect(list).toEqual({ stage: "done", items: [], doneCount: 0, archivedCount: 0 });
  });
});
