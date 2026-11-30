// spec-591 t-9 — the sign-off and Done block of the env-gated e2e seeding surface
// (routes/__test__.ts), driven over HTTP against a real test DB.
//
// std-28 cl-5: journeys seed ONLY through this surface, backed by the real services. So
// every case seeds through the HTTP endpoint and then reads the result back from the
// tables the services write (milestones, milestone_acs, milestone_ac_specs,
// milestone_ac_evidence, milestone_events, issues, documents), proving each state was
// really reached through changeMilestoneStage, setMilestoneAcAcceptance,
// editMilestoneAcEvidence, settleIssue, settleLeftoverSpec, the status service, the
// pause service and the issue service rather than around them, and attributed to the
// seeding person on the `rest_ui` channel (std-32).
//
// The three seeds serve s-4's journeys: C ("Sign-off with descoping") opens an In
// progress milestone and moves it itself; D ("story 1 from sign-off, plus reopen") opens
// a milestone in Sign off whose Specs are all Done, ranked below another; and the Done
// tab needs a milestone that is already Done, with its record. Journey C's re-sequenced
// path (s-4, 2026-10-23) is driven end to end through the services here, so the seed is
// proven to reach Mark done.
//
// The env gate itself is pinned in __test__-milestone-signoff-gate.spec-591.regression.test.ts
// (it needs a module reset, so it lives in its own file).
//
// UNTAGGED on purpose: t-9 serves no AC (it is enabling work for journeys C and D, which
// t-14 tags). Fixtures follow std-37: a per-worker, per-run unique user, org and Memex;
// made-up names only (std-31).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DoneRecord } from "@memex/shared";
import { testOnlyRouter } from "./__test__.js";
import { errorHandler } from "../middleware/error-handler.js";
import { db } from "../db/connection.js";
import {
  documents,
  issues,
  milestoneAcEvidence,
  milestoneAcSpecs,
  milestoneAcs,
  milestoneEvents,
  milestones,
  users,
} from "../db/schema.js";
import {
  MILESTONES_DISABLED_CODE,
  changeMilestoneStage,
  getMarkDoneCheck,
  setMilestoneAcAcceptance,
  settleIssue,
  settleLeftoverSpec,
} from "../services/milestones/index.js";

const app = new Hono();
app.onError(errorHandler);
app.route("/api/__test__", testOnlyRouter);

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${crypto.randomUUID().slice(0, 8)}`;
const actorEmail = `s591-t9-actor-${runId}@example.com`;
const ACTOR_NAME = "Robin Fixture";
const createdSlugs: string[] = [];

async function post<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
  const res = await app.request(`/api/__test__${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T };
}

async function postOk<T>(path: string, body: unknown): Promise<T> {
  const res = await post<T>(path, body);
  expect(res.status, `${path} → ${JSON.stringify(res.body)}`).toBe(200);
  return res.body;
}

async function get<T>(path: string): Promise<{ status: number; body: T }> {
  const res = await app.request(`/api/__test__${path}`);
  return { status: res.status, body: (await res.json()) as T };
}

interface Tenant {
  orgId: string;
  memexId: string;
  namespaceSlug: string;
  memexSlug: string;
}

/** A fresh org + Memex with the actor as administrator; Milestones on unless asked otherwise. */
async function seedTenant(label: string, opts: { milestones?: boolean } = {}): Promise<Tenant> {
  const slug = `s591t9-${label}-${runId}`.toLowerCase();
  createdSlugs.push(slug);
  const tenant = await postOk<Tenant>("/seed-org", { ownerEmail: actorEmail, slug });
  if (opts.milestones !== false) {
    await postOk("/set-milestones-enabled", { memexId: tenant.memexId, enabled: true, actorEmail });
  }
  return tenant;
}

// ── Response shapes (what t-14's helpers read) ───────────────────────────────

interface SeededSpec {
  docId: string;
  handle: string;
  title: string;
  phase: string;
  paused: boolean;
}
interface SeededIssue {
  issueId: string;
  handle: string;
  title: string;
  specHandle: string;
}
interface SeededAc {
  id: string;
  seq: number;
  handle: string;
  ref: string;
  statement: string;
  coveredBy: string[];
  evidenceNotes: Array<{ id: string; body: string }>;
}
interface SeededMilestoneHead {
  milestoneId: string;
  handle: string;
  ref: string;
  title: string;
  stage: string;
  tag: { id: string; scope: string; value: string; label: string };
}

interface SignOffScenario {
  milestone: SeededMilestoneHead & { acs: SeededAc[] };
  second: SeededMilestoneHead;
  specs: Record<"done" | "verify" | "build" | "draft" | "paused", SeededSpec>;
  issues: Record<"onDone" | "onVerify" | "onDraft", SeededIssue[]>;
  warnings: string[];
}

interface ReadyScenario {
  milestone: SeededMilestoneHead & { acs: SeededAc[] };
  above: SeededMilestoneHead;
  specs: SeededSpec[];
  warnings: string[];
}

interface DoneScenario {
  milestone: SeededMilestoneHead & { acs: SeededAc[]; doneAt: string };
  specs: Record<"delivered" | "deliveredToo" | "wontDo", SeededSpec>;
  issues: Record<"leftOpen" | "wontFix", SeededIssue>;
  record: DoneRecord;
  warnings: string[];
}

// ── Table reads ──────────────────────────────────────────────────────────────

async function milestoneRow(memexId: string, id: string) {
  const [row] = await db
    .select({ stage: milestones.stage, doneAt: milestones.doneAt, doneRecord: milestones.doneRecord, startedAt: milestones.startedAt })
    .from(milestones)
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, id)));
  return row;
}

/** The milestone's stage moves, oldest first, as `from>to`, with each row's attribution. */
async function stageMoves(memexId: string, id: string) {
  const rows = await db
    .select({ from: milestoneEvents.fromValue, to: milestoneEvents.toValue, channel: milestoneEvents.channel, actorUserId: milestoneEvents.actorUserId })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.memexId, memexId), eq(milestoneEvents.milestoneId, id), eq(milestoneEvents.kind, "stage_changed")))
    .orderBy(asc(milestoneEvents.createdAt));
  return rows.map((r) => ({
    move: `${(r.from as { stage: string }).stage}>${(r.to as { stage: string }).stage}`,
    channel: r.channel,
    actorUserId: r.actorUserId,
  }));
}

/** std-32: every stage move is the seeding person's, on the `rest_ui` channel. */
async function expectStageMoves(memexId: string, id: string, moves: string[]): Promise<void> {
  const rows = await stageMoves(memexId, id);
  expect(rows.map((r) => r.move)).toEqual(moves);
  for (const r of rows) {
    expect(r.channel, r.move).toBe("rest_ui");
    expect(r.actorUserId, r.move).toBe(actorId);
  }
}

async function specRows(memexId: string, ids: string[]) {
  return db
    .select({ id: documents.id, status: documents.status, pausedAt: documents.pausedAt, archivedAt: documents.archivedAt })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), inArray(documents.id, ids)));
}

async function acRows(memexId: string, milestoneId: string) {
  return db
    .select({
      id: milestoneAcs.id,
      seq: milestoneAcs.seq,
      acceptedAt: milestoneAcs.acceptedAt,
      acceptedBy: milestoneAcs.acceptedBy,
      exception: milestoneAcs.exception,
    })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.memexId, memexId), eq(milestoneAcs.milestoneId, milestoneId)))
    .orderBy(asc(milestoneAcs.seq));
}

async function coveringSpecIds(memexId: string, acId: string) {
  const rows = await db
    .select({ specId: milestoneAcSpecs.specId })
    .from(milestoneAcSpecs)
    .where(and(eq(milestoneAcSpecs.memexId, memexId), eq(milestoneAcSpecs.milestoneAcId, acId)));
  return rows.map((r) => r.specId);
}

async function evidenceNotes(memexId: string, acId: string) {
  return db
    .select({ id: milestoneAcEvidence.id, body: milestoneAcEvidence.body, actorUserId: milestoneAcEvidence.actorUserId, removedAt: milestoneAcEvidence.removedAt })
    .from(milestoneAcEvidence)
    .where(and(eq(milestoneAcEvidence.memexId, memexId), eq(milestoneAcEvidence.milestoneAcId, acId)));
}

async function issueRow(memexId: string, id: string) {
  const [row] = await db
    .select({ status: issues.status, docId: issues.docId, resolutionReason: issues.resolutionReason })
    .from(issues)
    .where(and(eq(issues.memexId, memexId), eq(issues.id, id)));
  return row;
}

let actorId: string;

beforeAll(async () => {
  actorId = (await postOk<{ userId: string }>("/ensure-user", { email: actorEmail })).userId;
  await postOk("/user-name", { email: actorEmail, name: ACTOR_NAME });
});

afterAll(async () => {
  await post("/cleanup", { namespaceSlugs: createdSlugs }).catch(() => {});
  await db.delete(users).where(eq(users.email, actorEmail)).catch(() => {});
});

// ── Journey C: an In progress milestone with every leftover kind ─────────────

describe("spec-591 t-9: POST /seed-milestone-signoff-scenario", () => {
  it("seeds an In progress milestone with Specs in every phase, a paused Spec, issues, a covered AC and an AC with a note, plus a second milestone in Plan", async () => {
    const t = await seedTenant("scenario");
    const s = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail });

    // The milestone: In progress (started), every Spec a member.
    expect(s.milestone.stage).toBe("in_progress");
    expect(s.milestone.ref).toBe(`${t.namespaceSlug}/${t.memexSlug}/milestones/${s.milestone.handle}`);
    const m = await milestoneRow(t.memexId, s.milestone.milestoneId);
    expect(m.stage).toBe("in_progress");
    expect(m.startedAt).not.toBeNull();
    await expectStageMoves(t.memexId, s.milestone.milestoneId, []);

    // The Specs, in the phases the journey settles, and one paused in Specify.
    const roles = ["done", "verify", "build", "draft", "paused"] as const;
    const rows = await specRows(t.memexId, roles.map((r) => s.specs[r].docId));
    const byId = new Map(rows.map((r) => [r.id, r]));
    // spec-664: the `draft` role is the Spec left where it started — Specify (draft is a
    // flag, not a phase).
    const phaseOfRole = { done: "done", verify: "verify", build: "build", draft: "specify" } as const;
    for (const role of ["done", "verify", "build", "draft"] as const) {
      expect(byId.get(s.specs[role].docId)?.status, role).toBe(phaseOfRole[role]);
      expect(byId.get(s.specs[role].docId)?.pausedAt, role).toBeNull();
      expect(s.specs[role].phase).toBe(phaseOfRole[role]);
    }
    expect(byId.get(s.specs.paused.docId)?.status).toBe("specify");
    expect(byId.get(s.specs.paused.docId)?.pausedAt).not.toBeNull();
    expect(s.specs.paused).toMatchObject({ phase: "specify", paused: true });
    expect(rows.every((r) => r.archivedAt === null)).toBe(true);

    // Every Spec carries the milestone's tag (the read the board uses).
    const read = await get<{ milestone: { specs: Array<{ handle: string }> } }>(
      `/milestone?memexId=${t.memexId}&handle=${s.milestone.handle}`,
    );
    expect(read.body.milestone.specs.map((x) => x.handle).sort()).toEqual(roles.map((r) => s.specs[r].handle).sort());

    // Open issues: two on the Done Spec, two on the Verify Spec, one on the Draft Spec.
    const expectedOn = { onDone: ["done", 2], onVerify: ["verify", 2], onDraft: ["draft", 1] } as const;
    for (const [key, [role, count]] of Object.entries(expectedOn) as Array<[keyof typeof expectedOn, readonly [(typeof roles)[number], number]]>) {
      expect(s.issues[key], key).toHaveLength(count);
      for (const issue of s.issues[key]) {
        expect(issue.handle).toMatch(/^issue-[1-9][0-9]*$/);
        expect(issue.specHandle).toBe(s.specs[role].handle);
        const row = await issueRow(t.memexId, issue.issueId);
        expect(row.status).toBe("open");
        expect(row.docId).toBe(s.specs[role].docId);
      }
    }

    // Two ACs: ac-1 covered by the Done Spec, ac-2 with one evidence note by the actor.
    expect(s.milestone.acs.map((a) => a.handle)).toEqual(["ac-1", "ac-2"]);
    const [ac1, ac2] = s.milestone.acs;
    expect(ac1.coveredBy).toEqual([s.specs.done.handle]);
    expect(await coveringSpecIds(t.memexId, ac1.id)).toEqual([s.specs.done.docId]);
    expect(await evidenceNotes(t.memexId, ac1.id)).toEqual([]);
    expect(await coveringSpecIds(t.memexId, ac2.id)).toEqual([]);
    const notes = await evidenceNotes(t.memexId, ac2.id);
    expect(notes).toHaveLength(1);
    expect(notes[0].actorUserId).toBe(actorId);
    expect(notes[0].removedAt).toBeNull();
    expect(ac2.evidenceNotes).toEqual([{ id: notes[0].id, body: notes[0].body }]);
    // Nothing is accepted: the journey does that.
    expect((await acRows(t.memexId, s.milestone.milestoneId)).every((a) => a.acceptedAt === null)).toBe(true);

    // The second milestone, in Plan, with no Specs.
    expect(s.second.stage).toBe("plan");
    expect(s.second.handle).not.toBe(s.milestone.handle);
    expect((await milestoneRow(t.memexId, s.second.milestoneId)).stage).toBe("plan");
    expect(s.warnings).toEqual([]);
  });

  it("can seed the same milestone already in Sign off, through the stage machine", async () => {
    const t = await seedTenant("scenario-so");
    const s = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", {
      memexId: t.memexId,
      actorEmail,
      stage: "sign_off",
    });
    expect(s.milestone.stage).toBe("sign_off");
    expect((await milestoneRow(t.memexId, s.milestone.milestoneId)).stage).toBe("sign_off");
    await expectStageMoves(t.memexId, s.milestone.milestoneId, ["in_progress>sign_off"]);
  });

  it("reaches Mark done along s-4's re-sequenced journey C, with exactly one Done-Spec issue left open", async () => {
    const t = await seedTenant("journey-c");
    const s = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail });
    const ctx = { actorUserId: actorId, channel: "rest_ui" as const };
    const { memexId } = t;
    const ms = s.milestone.handle;
    const issueRef = (i: SeededIssue) => ({ spec: i.specHandle, issue: i.handle });

    // 1. Move to Sign off.
    await changeMilestoneStage(ctx, memexId, ms, "sign_off");
    // 2. Won't do on the Draft Spec.
    await settleLeftoverSpec(ctx, memexId, ms, s.specs.draft.handle, { wontDo: { reason: "Import waits for the new file store" } });
    // 3. Move the Build Spec to the second milestone.
    const movedBuild = await settleLeftoverSpec(ctx, memexId, ms, s.specs.build.handle, {
      moveTo: { milestone: s.second.handle, reason: "Offline work waits for the follow-on" },
    });
    expect(movedBuild.movedTo).toBe(s.second.handle);
    // 4. Won't fix one of the Verify Spec's issues.
    const wontFix = await settleIssue(ctx, memexId, ms, issueRef(s.issues.onVerify[0]), {
      wontFix: { reason: "Archived people are hidden by design" },
    });
    expect(wontFix.outcome).toBe("wont_fix");
    // 5. Convert the other to a task (the Spec stays in Verify), then move the Verify Spec.
    const task = await settleIssue(ctx, memexId, ms, issueRef(s.issues.onVerify[1]), { task: {} });
    expect(task.outcome).toBe("task");
    expect(task.onSpec.phase).toBe("verify");
    await settleLeftoverSpec(ctx, memexId, ms, s.specs.verify.handle, {
      moveTo: { milestone: s.second.handle, reason: "The filter fix lands with the follow-on" },
    });
    // 6. Won't do on the paused Spec.
    await settleLeftoverSpec(ctx, memexId, ms, s.specs.paused.handle, { wontDo: { reason: "The digest is dropped for now" } });
    // 7. Convert one Done-Spec issue to a new Spec in the second milestone.
    const converted = await settleIssue(ctx, memexId, ms, issueRef(s.issues.onDone[0]), {
      spec: { title: "Export keeps every row", milestone: s.second.handle },
    });
    expect(converted.outcome).toBe("spec");
    expect(converted.warnings ?? []).toEqual([]);
    // 8. Accept ac-1, and ac-2 with an exception.
    await setMilestoneAcAcceptance(ctx, memexId, ms, 1, { kind: "accept" });
    await setMilestoneAcAcceptance(ctx, memexId, ms, 2, { kind: "accept", exception: "Owner search waits for the follow-on" });

    // 9. The confirm step: ready, and warns about exactly the Done Spec's other issue.
    const left = s.issues.onDone[1];
    const check = await getMarkDoneCheck(memexId, ms);
    expect(check.ready).toBe(true);
    expect(check.warnings.openIssues.map((i) => ({ issue: i.issue, onSpec: i.onSpec }))).toEqual([
      { issue: left.handle, onSpec: left.specHandle },
    ]);
    const done = await changeMilestoneStage(ctx, memexId, ms, "done");
    expect(done.to).toBe("done");

    // 10. The record: the descopes, the exception and "Left open".
    const record = done.doneRecord as DoneRecord;
    expect(record.issues.open).toEqual([{ issue: left.handle, onSpec: left.specHandle }]);
    expect(record.wontDo.map((d) => d.handle).sort()).toEqual([s.specs.draft.handle, s.specs.paused.handle].sort());
    expect(record.moved.map((d) => d.handle).sort()).toEqual([s.specs.build.handle, s.specs.verify.handle].sort());
    expect(record.delivered.map((d) => d.handle)).toEqual([s.specs.done.handle]);
    expect(record.acs.map((a) => a.exception === null)).toEqual([true, false]);
    await expectStageMoves(memexId, s.milestone.milestoneId, ["in_progress>sign_off", "sign_off>done"]);
  });

  it("seeds twice into one Memex without colliding: unique tag values and titles per call (std-37)", async () => {
    const t = await seedTenant("scenario-twice");
    const a = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail });
    const b = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail });
    const labels = [a.milestone.tag.label, a.second.tag.label, b.milestone.tag.label, b.second.tag.label];
    expect(new Set(labels).size).toBe(4);
    expect(a.milestone.title).not.toBe(b.milestone.title);
    expect(a.second.title).not.toBe(b.second.title);
    expect(a.specs.done.title).not.toBe(b.specs.done.title);
  });

  it("refuses, writing nothing, while Milestones are off", async () => {
    const t = await seedTenant("scenario-off", { milestones: false });
    const countDocs = async () =>
      (
        await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.memexId, t.memexId), inArray(documents.docType, ["spec", "milestone"])))
      ).length;
    const before = await countDocs();
    for (const path of ["/seed-milestone-signoff-scenario", "/seed-milestone-ready-for-done", "/seed-done-milestone"]) {
      const res = await post<{ error: string; code: string }>(path, { memexId: t.memexId, actorEmail });
      expect(res.status, path).toBe(404);
      expect(res.body.code, path).toBe(MILESTONES_DISABLED_CODE);
    }
    // The switch is checked before the first write: no Spec and no milestone was created.
    expect(await countDocs()).toBe(before);
  });

  it("refuses a stage it does not seed, and an unknown seeding user", async () => {
    const t = await seedTenant("scenario-bad");
    expect((await post("/seed-milestone-signoff-scenario", { memexId: t.memexId, stage: "done" })).status).toBe(400);
    expect((await post("/seed-milestone-signoff-scenario", { memexId: "not-a-uuid" })).status).toBe(400);
    expect(
      (await post("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail: `nobody-${runId}@example.com` })).status,
    ).toBe(404);
  });
});

// ── Journey D: a milestone in Sign off that is ready but for acceptance ──────

describe("spec-591 t-9: POST /seed-milestone-ready-for-done", () => {
  it("seeds a Sign off milestone whose Specs are all Done, with two unaccepted ACs (one covered, one with a note), ranked directly below another live milestone", async () => {
    const t = await seedTenant("ready");
    const s = await postOk<ReadyScenario>("/seed-milestone-ready-for-done", { memexId: t.memexId, actorEmail });

    expect(s.milestone.stage).toBe("sign_off");
    expect((await milestoneRow(t.memexId, s.milestone.milestoneId)).stage).toBe("sign_off");
    await expectStageMoves(t.memexId, s.milestone.milestoneId, ["in_progress>sign_off"]);

    expect(s.specs.length).toBe(2);
    const rows = await specRows(t.memexId, s.specs.map((x) => x.docId));
    expect(rows.map((r) => r.status)).toEqual(["done", "done"]);

    const [ac1, ac2] = s.milestone.acs;
    expect([ac1.handle, ac2.handle]).toEqual(["ac-1", "ac-2"]);
    expect(await coveringSpecIds(t.memexId, ac1.id)).toEqual([s.specs[0].docId]);
    expect(ac1.coveredBy).toEqual([s.specs[0].handle]);
    expect(await evidenceNotes(t.memexId, ac2.id)).toHaveLength(1);
    expect((await acRows(t.memexId, s.milestone.milestoneId)).every((a) => a.acceptedAt === null)).toBe(true);

    // Another live milestone sits directly above it, so "its old rank" is not first place.
    expect(s.above.stage).toBe("in_progress");
    const ranked = await get<{ milestones: Array<{ handle: string; position: number }> }>(`/milestones?memexId=${t.memexId}`);
    const position = (handle: string) => ranked.body.milestones.find((x) => x.handle === handle)?.position;
    expect(position(s.milestone.handle)).toBe((position(s.above.handle) as number) + 1);
    expect(position(s.milestone.handle)).toBeGreaterThan(1);

    // Ready but for acceptance: the Mark done check names only the two ACs.
    const check = await get<{
      check: { ready: boolean; specsNotDone: unknown[]; acsNotAccepted: Array<{ seq: number }>; warnings: { openIssues: unknown[]; noAcs: boolean } };
    }>(`/milestone-mark-done-check?memexId=${t.memexId}&handle=${s.milestone.handle}`);
    expect(check.status).toBe(200);
    expect(check.body.check.ready).toBe(false);
    expect(check.body.check.specsNotDone).toEqual([]);
    expect(check.body.check.acsNotAccepted.map((a) => a.seq)).toEqual([1, 2]);
    expect(check.body.check.warnings).toEqual({ openIssues: [], noAcs: false });
    expect(s.warnings).toEqual([]);

    // Accepting both ACs is all Mark done waits on.
    const ctx = { actorUserId: actorId, channel: "rest_ui" as const };
    await setMilestoneAcAcceptance(ctx, t.memexId, s.milestone.handle, 1, { kind: "accept" });
    await setMilestoneAcAcceptance(ctx, t.memexId, s.milestone.handle, 2, { kind: "accept", note: "Seen in the pilot" });
    const done = await changeMilestoneStage(ctx, t.memexId, s.milestone.handle, "done");
    expect(done.to).toBe("done");
  });

  it("can seed it In progress instead, so the journey moves it to Sign off", async () => {
    const t = await seedTenant("ready-ip");
    const s = await postOk<ReadyScenario>("/seed-milestone-ready-for-done", { memexId: t.memexId, actorEmail, stage: "in_progress" });
    expect((await milestoneRow(t.memexId, s.milestone.milestoneId)).stage).toBe("in_progress");
    await expectStageMoves(t.memexId, s.milestone.milestoneId, []);
  });
});

// ── The Done tab: a milestone already Done, with its record ──────────────────

describe("spec-591 t-9: POST /seed-done-milestone", () => {
  it("seeds a Done milestone through Mark done, with a frozen record of delivered, won't do, settled and left-open issues, and an exception", async () => {
    const t = await seedTenant("done");
    const s = await postOk<DoneScenario>("/seed-done-milestone", { memexId: t.memexId, actorEmail });

    const m = await milestoneRow(t.memexId, s.milestone.milestoneId);
    expect(m.stage).toBe("done");
    expect(m.doneAt).not.toBeNull();
    expect(m.doneRecord).not.toBeNull();
    expect(s.milestone.stage).toBe("done");
    expect(new Date(s.milestone.doneAt).getTime()).toBe(m.doneAt!.getTime());
    await expectStageMoves(t.memexId, s.milestone.milestoneId, ["in_progress>sign_off", "sign_off>done"]);

    // Specs: two delivered, one won't do (archived by the leftover service, with its reason).
    const rows = await specRows(t.memexId, [s.specs.delivered.docId, s.specs.deliveredToo.docId, s.specs.wontDo.docId]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(s.specs.delivered.docId)?.status).toBe("done");
    expect(byId.get(s.specs.deliveredToo.docId)?.status).toBe("done");
    expect(byId.get(s.specs.wontDo.docId)?.archivedAt).not.toBeNull();

    // Issues: one won't fix (settled, with its reason), one left open.
    const wontFix = await issueRow(t.memexId, s.issues.wontFix.issueId);
    expect(wontFix.status).toBe("wont_fix");
    expect(wontFix.resolutionReason).toBeTruthy();
    expect((await issueRow(t.memexId, s.issues.leftOpen.issueId)).status).toBe("open");

    // ACs: both accepted by the seeding person (std-32 display snapshot), ac-2 with an exception.
    const acs = await acRows(t.memexId, s.milestone.milestoneId);
    expect(acs.every((a) => a.acceptedAt !== null)).toBe(true);
    expect(acs.map((a) => a.acceptedBy)).toEqual([ACTOR_NAME, ACTOR_NAME]);
    expect(acs.map((a) => a.exception === null)).toEqual([true, false]);

    // The record, as Mark done froze it, and as the response returns it.
    const record = m.doneRecord as DoneRecord;
    expect(record.delivered.map((d) => d.handle).sort()).toEqual([s.specs.delivered.handle, s.specs.deliveredToo.handle].sort());
    expect(record.wontDo.map((d) => d.handle)).toEqual([s.specs.wontDo.handle]);
    expect(record.wontDo[0].reason).toBeTruthy();
    expect(record.issues.settled).toEqual([expect.objectContaining({ issue: s.issues.wontFix.handle, action: "wont_fix" })]);
    expect(record.issues.open).toEqual([{ issue: s.issues.leftOpen.handle, onSpec: s.issues.leftOpen.specHandle }]);
    expect(record.acs.map((a) => a.exception === null)).toEqual([true, false]);
    expect(s.record).toEqual(record);
    expect(s.warnings).toEqual([]);
  });
});

// ── The confirm read's refusals ──────────────────────────────────────────────

describe("spec-591 t-9: GET /milestone-mark-done-check", () => {
  it("is 404 for an unknown ms-N, 404 with the switch's code while Milestones are off, and 400 for a malformed memexId", async () => {
    const on = await seedTenant("check-on");
    const unknown = await get<{ error: string }>(`/milestone-mark-done-check?memexId=${on.memexId}&handle=ms-999`);
    expect(unknown.status).toBe(404);

    const off = await seedTenant("check-off", { milestones: false });
    const switchedOff = await get<{ error: string; code: string }>(`/milestone-mark-done-check?memexId=${off.memexId}&handle=ms-1`);
    expect(switchedOff.status).toBe(404);
    expect(switchedOff.body.code).toBe(MILESTONES_DISABLED_CODE);

    const malformed = await get<{ error: string }>(`/milestone-mark-done-check?memexId=not-a-uuid&handle=ms-1`);
    expect(malformed.status).toBe(400);
  });
});
