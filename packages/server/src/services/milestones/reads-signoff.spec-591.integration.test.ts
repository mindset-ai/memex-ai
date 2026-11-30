// spec-591 t-6 — the Sign off read (getMilestone while the milestone is in Sign off),
// against a real database, with every row made through the real write paths: Start, the
// stage machine, won't do, move, the generic archive, settle-issue, pause, acceptance
// and evidence. Test-event rows for the covering Spec's ACs are the one direct insert, as
// the analytics suites seed them, so "n of N ACs verified" is a real count.
//
// What it pins (s-2, s-3 § Reads and cost):
// - leftovers: every live member not Done, in board order, a paused one with its pause
//   (dec-11, ac-26), a Verify one "Waiting on verify";
// - Out of scope: won't do, moved and archived elsewhere, each with its reason and who;
// - issues: open (and settled at sign-off) on members in Build, Verify or Done only;
//   a Draft or Specify Spec's issues are not listed (ac-1);
// - Mark done's two blocking counts, one line per condition, and the issues as advisory
//   only (dec-6);
// - each milestone AC's evidence: covering Specs with their real AC counts (failing named),
//   "left the milestone", live notes only (soft-deleted ones excluded), the exception
//   (dec-2, dec-7, ac-10); a covering Spec's phase never changes the acceptance;
// - the read's cost: a fixed number of statements whatever the number of ACs (std-39).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_AC_EVIDENCE_SHOWN_MAX } from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../../db/connection.js";
import { acs, memexes, namespaces, testEventLatest } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { archiveDoc, updateDocStatus } from "../documents.js";
import { createIssue } from "../issues.js";
import { pauseSpec } from "../spec-pause.js";
import { removeTagFromDoc } from "../tags.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  editMilestoneAcEvidence,
  settleIssue,
  settleLeftoverSpec,
  setMilestoneAcAcceptance,
  startMilestone,
} from "./index.js";
import { getMilestone, type MilestoneDetail } from "./reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let acPrefix: (specHandle: string) => string;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591rdso");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const [slugs] = await db
    .select({ ns: namespaces.slug, mx: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, fx.memexId));
  acPrefix = (h) => `${slugs.ns}/${slugs.mx}/specs/${h}/acs/`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

/** A milestone created through the write path, with `specs` tagged to it (Plan). */
async function newMilestone(label: string, specs: readonly FixtureSpec[]) {
  valueSeq += 1;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Reads ${label} ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-01-15",
    tag: { kind: "new", value: `reads-${label}-${valueSeq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id };
}

/** Three active ACs on `spec`: ac-1 verified, ac-2 failing, ac-3 untested. */
async function seedSpecAcs(spec: FixtureSpec) {
  await runWithMemexId(fx.memexId, async () => {
    await db.insert(acs).values([1, 2, 3].map((seq) => ({
      memexId: fx.memexId,
      briefId: spec.id,
      seq,
      kind: "implementation" as const,
      statement: `fixture criterion ${seq}`,
      status: "active" as const,
    })));
    const at = new Date();
    await db.insert(testEventLatest).values([
      { memexId: fx.memexId, subjectRef: `${acPrefix(spec.handle)}ac-1`, testIdentifier: "t1", latestStatus: "pass", latestRunAt: at, runCount: 1 },
      { memexId: fx.memexId, subjectRef: `${acPrefix(spec.handle)}ac-2`, testIdentifier: "t1", latestStatus: "fail", latestRunAt: at, runCount: 1 },
    ]);
  });
}

async function read(id: string): Promise<MilestoneDetail> {
  const m = await getMilestone(fx.memexId, id);
  expect(m).not.toBeNull();
  return m as MilestoneDetail;
}

// ── one milestone in Sign off, with every kind of row ─────────────────────────

describe("getMilestone in Sign off", () => {
  let ms: { id: string; handle: string; tagId: string };
  const s: Record<string, FixtureSpec> = {};
  let elsewhere: { id: string; handle: string };
  let openBug: { seq: number };
  let verifyTodo: { seq: number };
  let doneBug: { seq: number };
  let draftIssue: { seq: number };
  let settledBug: { seq: number };

  beforeAll(async () => {
    // Board order is by board key, which seedSpec assigns in creation order.
    s.build = await seedSpec(fx.memexId, { status: "build" });
    s.verify = await seedSpec(fx.memexId, { status: "verify" });
    s.paused = await seedSpec(fx.memexId, { status: "build" });
    // spec-664: the not-started member is in Specify (draft is a flag, not a phase).
    s.draft = await seedSpec(fx.memexId, { status: "specify" });
    s.done = await seedSpec(fx.memexId, { status: "build" });
    s.wontDo = await seedSpec(fx.memexId, { status: "build" });
    s.moved = await seedSpec(fx.memexId, { status: "specify" });
    s.archived = await seedSpec(fx.memexId, { status: "build" });
    s.leaver = await seedSpec(fx.memexId, { status: "build" });
    ms = await newMilestone("signoff", Object.values(s));
    elsewhere = await newMilestone("destination", []);
    await startMilestone(ctx, fx.memexId, ms.handle);

    // After Start: the done Spec finishes, and three leave the scope three ways.
    await updateDocStatus(fx.memexId, s.done.id, "verify", { ctx });
    await updateDocStatus(fx.memexId, s.done.id, "done", { ctx });
    await pauseSpec(fx.memexId, s.paused.id, "Waiting for the vendor's API", { actorUserId: fx.actor.id, channel: "rest_ui" });
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    await settleLeftoverSpec(ctx, fx.memexId, ms.handle, s.wontDo.handle, { wontDo: { reason: "Not needed for launch" } });
    await settleLeftoverSpec(ctx, fx.memexId, ms.handle, s.moved.handle, {
      moveTo: { milestone: elsewhere.handle, reason: "Belongs with the next release" },
    });
    await archiveDoc(fx.memexId, s.archived.id, ctx, "Superseded by a rewrite");

    // Issues: on Build, Verify, Done (listed) and Draft (not listed); one settled won't fix.
    const issue = (docId: string, title: string, type: "bug" | "todo") =>
      createIssue({ memexId: fx.memexId, docId, title, body: "fixture", type });
    openBug = await issue(s.build.id, "Export drops the last row", "bug");
    verifyTodo = await issue(s.verify.id, "Tidy the empty state", "todo");
    doneBug = await issue(s.done.id, "Totals round the wrong way", "bug");
    draftIssue = await issue(s.draft.id, "Not started yet", "bug");
    settledBug = await issue(s.build.id, "Old browser layout", "bug");
    await settleIssue(ctx, fx.memexId, ms.handle, { spec: s.build.handle, issue: `issue-${settledBug.seq}` }, {
      wontFix: { reason: "That browser is out of support" },
    });

    // Milestone ACs: ac-1 covered by the done Spec and the leaver, with two notes (one
    // removed); ac-2 accepted with an exception; ac-3 open with no evidence.
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can export a report");
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Totals are correct");
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "It works offline");
    await seedSpecAcs(s.done);
    await editMilestoneAcEvidence(ctx, fx.memexId, ms.handle, 1, {
      covers: [s.done.handle, s.leaver.handle],
      add: "Seen on staging: https://example.test/run/1",
    });
    const removed = await editMilestoneAcEvidence(ctx, fx.memexId, ms.handle, 1, { add: "A note withdrawn later" });
    await editMilestoneAcEvidence(ctx, fx.memexId, ms.handle, 1, { remove: removed.added?.id as string });
    await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 2, {
      kind: "accept",
      exception: "Cents round half-up for now",
      note: "Checked against the ledger",
    });
    // The leaver leaves the milestone after it was linked as covering (dec-7).
    await removeTagFromDoc(ctx, fx.memexId, s.leaver.id, ms.tagId);
  });

  it("lists every live member not Done in board order, a paused one with its pause and a Verify one waiting (ac-1, ac-26)", async () => {
    tagAc(AC(1));
    tagAc(AC(26));
    const m = await read(ms.id);
    expect(m.stage).toBe("sign_off");
    const so = m.signOff!;
    expect(so).not.toBeNull();
    expect(so.leftovers.map((l) => l.handle)).toEqual([s.build.handle, s.verify.handle, s.paused.handle, s.draft.handle]);
    expect(so.leftovers.map((l) => l.phase)).toEqual(["build", "verify", "build", "specify"]);
    const paused = so.leftovers.find((l) => l.handle === s.paused.handle)!;
    expect(paused.paused).toMatchObject({ byName: fx.actor.name, reason: "Waiting for the vendor's API" });
    expect(paused.paused!.text).toMatch(new RegExp(`^paused by ${fx.actor.name}, \\d{1,2} [A-Z][a-z]{2}: Waiting for the vendor's API$`));
    expect(so.leftovers.find((l) => l.handle === s.verify.handle)!.detail).toBe("Waiting on verify");
    expect(so.leftovers.find((l) => l.handle === s.build.handle)!).toMatchObject({ paused: null, detail: null });
    expect(so.nothingLeftText).toBeNull();
  });

  it("lists won't do, moved, removed and archived-elsewhere Specs under Out of scope, with reasons and who", async () => {
    tagAc(AC(1));
    tagAc(AC(35));
    const so = (await read(ms.id)).signOff!;
    const byHandle = new Map(so.outOfScope.map((o) => [o.handle, o]));
    expect(byHandle.get(s.wontDo.handle)).toMatchObject({ kind: "wont_do", reason: "Not needed for launch", text: "Won't do: Not needed for launch" });
    expect(byHandle.get(s.moved.handle)).toMatchObject({
      kind: "moved",
      toMilestone: elsewhere.handle,
      text: `Moved to ${elsewhere.handle}: Belongs with the next release`,
    });
    expect(byHandle.get(s.archived.handle)).toMatchObject({
      kind: "archived",
      by: fx.actor.name,
      text: `Archived by ${fx.actor.name}: Superseded by a rewrite`,
    });
    // dec-15: the leaver's tag was removed after Start by a plain removal, so it is listed
    // as removed, as the Done record will list it.
    expect(byHandle.get(s.leaver.handle)).toMatchObject({ kind: "removed", reason: null, by: fx.actor.name, text: "Removed" });
    expect(so.outOfScope.map((o) => o.kind)).toEqual(["wont_do", "moved", "removed", "archived"]);
    // The scope summary's line counts the same buckets, in the Done record's words.
    expect(so.deliveredText).toMatch(/^Delivered \d+ · 1 won't do · 1 moved · 1 removed · 1 archived elsewhere$/);
  });

  it("lists issues on Specs in Build, Verify or Done only, open and settled, never a Draft Spec's (ac-1)", async () => {
    tagAc(AC(1));
    const so = (await read(ms.id)).signOff!;
    const rows = so.issues.map((i) => `${i.onSpec}/${i.issue}:${i.state}`);
    expect(rows).toEqual(
      expect.arrayContaining([
        `${s.build.handle}/issue-${openBug.seq}:open`,
        `${s.build.handle}/issue-${settledBug.seq}:wont_fix`,
        `${s.verify.handle}/issue-${verifyTodo.seq}:open`,
        `${s.done.handle}/issue-${doneBug.seq}:open`,
      ]),
    );
    expect(rows).toHaveLength(4);
    expect(rows.some((r) => r.includes(`issue-${draftIssue.seq}:`) && r.startsWith(s.draft.handle))).toBe(false);
    const open = so.issues.find((i) => i.issue === `issue-${openBug.seq}` && i.onSpec === s.build.handle)!;
    expect(open).toMatchObject({ title: "Export drops the last row", type: "bug", detail: `on ${s.build.handle} · bug`, stateText: "Open" });
    const todo = so.issues.find((i) => i.onSpec === s.verify.handle)!;
    expect(todo.detail).toBe(`on ${s.verify.handle} · todo`);
    const settled = so.issues.find((i) => i.state === "wont_fix")!;
    expect(settled).toMatchObject({ title: "Old browser layout", stateText: "Won't fix: That browser is out of support" });
  });

  it("counts what holds Mark done, one line per condition, with the open issues advisory only (dec-6)", async () => {
    tagAc(AC(1));
    const so = (await read(ms.id)).signOff!;
    expect(so.markDone).toEqual({
      ready: false,
      specsNotDone: 4,
      acsNotAccepted: 2,
      openIssues: 3,
      blockers: ["4 Specs are not Done", "2 milestone ACs are not accepted"],
    });
    expect(so.callout).toEqual({
      title: "Sign-off is the owner's check that the milestone is really finished.",
      body: "Before Mark done: 4 Specs not Done · 2 milestone ACs to accept.",
      advisory: "Also open: 3 issues. These don't block; you'll be warned at Mark done.",
    });
  });

  it("shows each AC's evidence: covering Specs with their real AC counts, failing named, the leaver, live notes only (ac-10)", async () => {
    tagAc(AC(10));
    const m = await read(ms.id);
    const [ac1, ac2, ac3] = m.acs;
    expect(ac1!.acceptance).toBe("open");
    expect(ac1!.acceptanceLabel).toBe("Open");
    const done = ac1!.coveringSpecs.find((c) => c.handle === s.done.handle)!;
    expect(done).toMatchObject({
      phase: "done",
      member: true,
      verification: { total: 3, verified: 1, failing: 1, untested: 1, failingAcs: ["ac-2"] },
      text: `From Specs: ${s.done.handle} fixture ${s.done.handle} · Done · 1 of 3 ACs verified · 1 failing: ac-2`,
    });
    expect(done.title).toBe(`fixture ${s.done.handle}`);
    const leaver = ac1!.coveringSpecs.find((c) => c.handle === s.leaver.handle)!;
    expect(leaver).toMatchObject({ member: false, verification: null, text: `From Specs: ${s.leaver.handle} fixture ${s.leaver.handle} · left the milestone` });
    // The removed note is gone from the page (dec-7: the row stays in the audit trail).
    expect(ac1!.evidence.map((e) => e.body)).toEqual(["Seen on staging: https://example.test/run/1"]);
    expect(ac1!.evidence[0]!.text).toMatch(
      new RegExp(`^Added by ${fx.actor.name}, \\d{1,2} [A-Z][a-z]{2}: Seen on staging: https://example.test/run/1$`),
    );
    expect(ac1!.evidenceLines).toEqual([...ac1!.coveringSpecs.map((c) => c.text), ac1!.evidence[0]!.text]);

    expect(ac2).toMatchObject({
      acceptance: "accepted_with_exception",
      acceptanceLabel: "Accepted with exception",
      exception: "Cents round half-up for now",
      exceptionText: "Exception: Cents round half-up for now",
      note: "Checked against the ledger",
      acceptedBy: fx.actor.name,
    });
    expect(ac3).toMatchObject({ acceptance: "open", coveringSpecs: [], evidence: [], exceptionText: null });
    expect(ac3!.evidenceLines).toEqual(["No evidence yet. The owner accepts it."]);
  });

  it("never changes an acceptance when a covering Spec's phase or AC state changes (ac-10)", async () => {
    tagAc(AC(10));
    const local = await seedSpec(fx.memexId, { status: "build" });
    const own = await newMilestone("evidence-only", [local]);
    await startMilestone(ctx, fx.memexId, own.handle);
    await addMilestoneAc(ctx, fx.memexId, own.handle, "Reports load fast");
    await editMilestoneAcEvidence(ctx, fx.memexId, own.handle, 1, { covers: [local.handle] });
    await setMilestoneAcAcceptance(ctx, fx.memexId, own.handle, 1, { kind: "accept" });
    const before = (await read(own.id)).acs[0]!;
    expect(before.coveringSpecs[0]).toMatchObject({ phase: "build", text: `From Specs: ${local.handle} fixture ${local.handle} · Build · no ACs` });

    await updateDocStatus(fx.memexId, local.id, "verify", { ctx });
    await seedSpecAcs(local);
    const after = (await read(own.id)).acs[0]!;
    expect(after.coveringSpecs[0]).toMatchObject({ phase: "verify", verification: { total: 3, verified: 1, failing: 1 } });
    expect({ by: after.acceptedBy, at: after.acceptedAt, acceptance: after.acceptance }).toEqual({
      by: before.acceptedBy,
      at: before.acceptedAt,
      acceptance: "accepted",
    });
  });

  it("reads its time from the stage moves", async () => {
    tagAc(AC(1));
    const m = await read(ms.id);
    expect(m.time).toMatchObject({ elapsedDays: 0, activeDays: 0, reopenCount: 0, text: "0 days, 0 active" });
    expect(m.done).toBeNull();
    expect(m.doneAt).toBeNull();
  });
});

describe("a much-annotated milestone AC (std-39 cl-4)", () => {
  it("returns the newest MILESTONE_AC_EVIDENCE_SHOWN_MAX live notes and counts the rest (ac-10)", async () => {
    tagAc(AC(10));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("annotated", [spec]);
    await addMilestoneAc(ctx, fx.memexId, ms.handle, "Reports export cleanly");
    const total = MILESTONE_AC_EVIDENCE_SHOWN_MAX + 2;
    for (let i = 1; i <= total; i++) {
      await editMilestoneAcEvidence(ctx, fx.memexId, ms.handle, 1, { add: `Observation ${i}` });
    }
    const ac = (await read(ms.id)).acs[0]!;
    expect(ac.evidence).toHaveLength(MILESTONE_AC_EVIDENCE_SHOWN_MAX);
    expect(ac.evidenceHidden).toBe(2);
    // The newest, shown oldest first.
    expect(ac.evidence[0]!.body).toBe("Observation 3");
    expect(ac.evidence.at(-1)!.body).toBe(`Observation ${total}`);
    expect(ac.evidenceLines[0]).toBe("2 earlier notes not shown");
    expect(ac.evidenceLines).toHaveLength(MILESTONE_AC_EVIDENCE_SHOWN_MAX + 1);
  });
});

describe("getMilestone in Sign off with nothing left", () => {
  it("says every Spec is Done and every AC accepted, and Mark done is ready", async () => {
    tagAc(AC(1));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("ready", [spec]);
    await startMilestone(ctx, fx.memexId, ms.handle);
    await updateDocStatus(fx.memexId, spec.id, "verify", { ctx });
    await updateDocStatus(fx.memexId, spec.id, "done", { ctx });
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    const so = (await read(ms.id)).signOff!;
    expect(so.leftovers).toEqual([]);
    expect(so.nothingLeftText).toBe("All Specs are Done.");
    expect(so.markDone).toEqual({ ready: true, specsNotDone: 0, acsNotAccepted: 0, openIssues: 0, blockers: [] });
    expect(so.callout).toEqual({
      title: "Ready.",
      body: "Every Spec is Done and every milestone AC is accepted.",
      advisory: null,
    });
  });
});

describe("Plan and In progress carry no sign-off view", () => {
  it("leaves signOff, done, doneAt and time null before Sign off", async () => {
    tagAc(AC(1));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("early", [spec]);
    const plan = await read(ms.id);
    expect({ signOff: plan.signOff, done: plan.done, doneAt: plan.doneAt, time: plan.time }).toEqual({
      signOff: null,
      done: null,
      doneAt: null,
      time: null,
    });
    await startMilestone(ctx, fx.memexId, ms.handle);
    const progress = await read(ms.id);
    expect(progress.signOff).toBeNull();
    expect(progress.time).toBeNull();
  });
});

// ── cost ──────────────────────────────────────────────────────────────────────

// Counts what reaches Postgres, at the driver, as reads.spec-590 does: statements inside
// a db.transaction or the RLS seam's per-query micro-transaction run as txSql.unsafe; the
// seam's own set_config and postgres-js's `begin` are plumbing and not counted. `checkouts`
// is pool connections taken.
async function countStatements<T>(fn: () => Promise<T>) {
  let statements = 0;
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  let checkouts = 0;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) => {
    checkouts++;
    return originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements++;
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    });
  }) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) {
      statements++;
      checkouts++;
    }
    return originalUnsafe(...args);
  }) as never);
  try {
    const result = await fn();
    return { result, statements, checkouts };
  } finally {
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

describe("the Sign off read's cost (std-39)", () => {
  /**
   * A milestone in `stage` with `acCount` ACs, every one covered by the same `specCount`
   * Specs, each Spec with three criteria (one verified, one failing, one untested).
   */
  async function coveredMilestone(stage: "plan" | "sign_off", acCount: number, specCount: number) {
    const specs: FixtureSpec[] = [];
    for (let i = 0; i < specCount; i++) {
      const spec = await seedSpec(fx.memexId, { status: i % 2 === 0 ? "build" : "verify" });
      await seedSpecAcs(spec);
      specs.push(spec);
    }
    const ms = await newMilestone(`cost-${stage}-${acCount}-${specCount}`, specs);
    if (stage === "sign_off") {
      await startMilestone(ctx, fx.memexId, ms.handle);
      await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    }
    const handles = specs.map((x) => x.handle);
    for (let seq = 1; seq <= acCount; seq++) {
      await addMilestoneAc(ctx, fx.memexId, ms.handle, `Outcome number ${seq}`);
      await editMilestoneAcEvidence(ctx, fx.memexId, ms.handle, seq, { covers: handles, add: `Note ${seq}` });
    }
    await createIssue({ memexId: fx.memexId, docId: specs[0]!.id, title: "An open bug", body: "fixture", type: "bug" });
    return ms;
  }

  it("runs a fixed number of statements whatever the number of ACs: none per AC (ac-1, ac-10)", async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    const one = await coveredMilestone("sign_off", 1, 2);
    const eight = await coveredMilestone("sign_off", 8, 2);
    const small = await countStatements(() => getMilestone(fx.memexId, one.id));
    const big = await countStatements(() => getMilestone(fx.memexId, eight.id));
    expect(small.result!.acs).toHaveLength(1);
    expect(big.result!.acs).toHaveLength(8);
    expect(big.result!.acs.every((ac) => ac.coveringSpecs.length === 2)).toBe(true);
    expect(big.statements).toBe(small.statements);
    expect(big.checkouts).toBe(1);
  });

  it("runs a fixed number of statements whatever the number of covering Specs: none per Spec (ac-1, ac-10)", async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    const two = await coveredMilestone("sign_off", 2, 2);
    const ten = await coveredMilestone("sign_off", 2, 10);
    const small = await countStatements(() => getMilestone(fx.memexId, two.id));
    const big = await countStatements(() => getMilestone(fx.memexId, ten.id));
    const covering = big.result!.acs[0]!.coveringSpecs;
    expect(covering).toHaveLength(10);
    // Every covering Spec's real counts, failing named, from the one batched read.
    expect(covering.every((c) => c.verification?.total === 3 && c.verification.failingAcs.join() === "ac-2")).toBe(true);
    expect(big.statements).toBe(small.statements);
    // Spec-590's six, the four of the batched verification, and the sign-off reads, on ONE
    // pooled connection (no leftover is paused, so nothing runs after the transaction).
    expect(big.checkouts).toBe(1);
    expect(big.statements).toBeLessThanOrEqual(16);
  });

  it("reads a Plan milestone with covering links in a fixed bound, on one connection (ac-10)", async () => {
    tagAc(AC(10));
    const two = await coveredMilestone("plan", 2, 2);
    const ten = await coveredMilestone("plan", 3, 10);
    const small = await countStatements(() => getMilestone(fx.memexId, two.id));
    const big = await countStatements(() => getMilestone(fx.memexId, ten.id));
    expect(big.result!.acs[0]!.coveringSpecs).toHaveLength(10);
    expect(big.statements).toBe(small.statements);
    // Spec-590's six plus the batched verification's four.
    expect(big.statements).toBeLessThanOrEqual(10);
    expect(big.checkouts).toBe(1);
  });
});
