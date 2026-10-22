// spec-591 t-9 — the sign-off and Done block of the env-gated e2e seeding surface
// (routes/__test__.ts), driven over HTTP against a real test DB.
//
// std-28 cl-5: journeys seed ONLY through this surface, backed by the real services. So
// every case seeds through the HTTP endpoint and then reads the result back from the
// tables the services write (milestones, milestone_acs, milestone_ac_specs,
// milestone_ac_evidence, milestone_events, issues, documents), proving each state was
// really reached through changeMilestoneStage, setMilestoneAcAcceptance,
// editMilestoneAcEvidence, settleIssue, settleLeftoverSpec, the status service, the
// pause service and the issue service rather than around them.
//
// The three seeds serve s-4's journeys: C ("Sign-off with descoping") opens an In
// progress milestone and moves it itself; D ("story 1 from sign-off, plus reopen") opens
// a milestone in Sign off whose Specs are all Done; and the Done tab needs a milestone
// that is already Done, with its record.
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
  setMilestoneAcAcceptance,
  settleIssue,
  settleLeftoverSpec,
} from "../services/milestones/index.js";

const app = new Hono();
app.onError(errorHandler);
app.route("/api/__test__", testOnlyRouter);

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${crypto.randomUUID().slice(0, 8)}`;
const actorEmail = `s591-t9-actor-${runId}@example.com`;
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
  issues: Record<"onDone" | "onVerify" | "onDraft", SeededIssue>;
  warnings: string[];
}

interface ReadyScenario {
  milestone: SeededMilestoneHead & { acs: SeededAc[] };
  specs: SeededSpec[];
  warnings: string[];
}

interface DoneScenario {
  milestone: SeededMilestoneHead & { acs: SeededAc[]; doneAt: string };
  specs: Record<"delivered" | "deliveredToo" | "wontDo", SeededSpec>;
  issues: Record<"leftOpen" | "wontFix", SeededIssue>;
  record: {
    delivered: Array<{ handle: string }>;
    wontDo: Array<{ handle: string; reason: string }>;
    issues: { settled: Array<{ issue: string; action: string }>; open: Array<{ issue: string; onSpec: string }> };
    acs: Array<{ seq: number; exception: string | null }>;
  };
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

async function stageMoves(memexId: string, id: string) {
  const rows = await db
    .select({ from: milestoneEvents.fromValue, to: milestoneEvents.toValue, channel: milestoneEvents.channel, actorUserId: milestoneEvents.actorUserId })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.memexId, memexId), eq(milestoneEvents.milestoneId, id), eq(milestoneEvents.kind, "stage_changed")))
    .orderBy(asc(milestoneEvents.createdAt));
  return rows.map((r) => `${(r.from as { stage: string }).stage}>${(r.to as { stage: string }).stage}`);
}

async function specRows(memexId: string, ids: string[]) {
  return db
    .select({ id: documents.id, status: documents.status, pausedAt: documents.pausedAt, archivedAt: documents.archivedAt })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), inArray(documents.id, ids)));
}

async function acRows(memexId: string, milestoneId: string) {
  return db
    .select({ id: milestoneAcs.id, seq: milestoneAcs.seq, acceptedAt: milestoneAcs.acceptedAt, exception: milestoneAcs.exception })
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
  await postOk("/user-name", { email: actorEmail, name: "Robin Fixture" });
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
    expect(await stageMoves(t.memexId, s.milestone.milestoneId)).toEqual([]);

    // The Specs, in the phases the journey settles, and one paused (beside its phase).
    const roles = ["done", "verify", "build", "draft", "paused"] as const;
    const rows = await specRows(t.memexId, roles.map((r) => s.specs[r].docId));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(s.specs.done.docId)?.status).toBe("done");
    expect(byId.get(s.specs.verify.docId)?.status).toBe("verify");
    expect(byId.get(s.specs.build.docId)?.status).toBe("build");
    expect(byId.get(s.specs.draft.docId)?.status).toBe("draft");
    expect(byId.get(s.specs.paused.docId)?.status).toBe(s.specs.paused.phase);
    expect(byId.get(s.specs.paused.docId)?.pausedAt).not.toBeNull();
    for (const role of roles.filter((r) => r !== "paused")) {
      expect(byId.get(s.specs[role].docId)?.pausedAt, role).toBeNull();
      expect(s.specs[role].phase).toBe(role);
    }
    expect(s.specs.paused.paused).toBe(true);
    expect(rows.every((r) => r.archivedAt === null)).toBe(true);

    // Every Spec carries the milestone's tag (the read the board uses).
    const read = await app.request(`/api/__test__/milestone?memexId=${t.memexId}&handle=${s.milestone.handle}`);
    const body = (await read.json()) as { milestone: { specs: Array<{ handle: string }> } };
    expect(body.milestone.specs.map((x) => x.handle).sort()).toEqual(roles.map((r) => s.specs[r].handle).sort());

    // Open issues on the Done, the Verify and the Draft Spec.
    const expectedOn = { onDone: "done", onVerify: "verify", onDraft: "draft" } as const;
    for (const [key, role] of Object.entries(expectedOn) as Array<[keyof typeof expectedOn, (typeof roles)[number]]>) {
      const issue = s.issues[key];
      expect(issue.handle).toMatch(/^issue-[1-9][0-9]*$/);
      expect(issue.specHandle).toBe(s.specs[role].handle);
      const row = await issueRow(t.memexId, issue.issueId);
      expect(row.status).toBe("open");
      expect(row.docId).toBe(s.specs[role].docId);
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

    // The second milestone, in Plan, with no Specs, ranked after the first.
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
    expect(await stageMoves(t.memexId, s.milestone.milestoneId)).toEqual(["in_progress>sign_off"]);

    // The journey's acts are open from this state: the Build Spec moves to the second
    // milestone, and the Done Spec's issue becomes a new Spec there.
    const ctx = { actorUserId: actorId, channel: "rest_ui" as const };
    const moved = await settleLeftoverSpec(ctx, t.memexId, s.milestone.handle, s.specs.build.handle, {
      moveTo: { milestone: s.second.handle, reason: "Offline work waits for the follow-on" },
    });
    expect(moved.movedTo).toBe(s.second.handle);
    const converted = await settleIssue(
      ctx,
      t.memexId,
      s.milestone.handle,
      { spec: s.issues.onDone.specHandle, issue: s.issues.onDone.handle },
      { spec: { title: "Export keeps every row", milestone: s.second.handle } },
    );
    expect(converted.outcome).toBe("spec");
    expect(converted.warnings ?? []).toEqual([]);
  });

  it("seeds twice into one Memex without colliding (unique tag values per call, std-37)", async () => {
    const t = await seedTenant("scenario-twice");
    const a = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail });
    const b = await postOk<SignOffScenario>("/seed-milestone-signoff-scenario", { memexId: t.memexId, actorEmail });
    const labels = [a.milestone.tag.label, a.second.tag.label, b.milestone.tag.label, b.second.tag.label];
    expect(new Set(labels).size).toBe(4);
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
  it("seeds a Sign off milestone whose Specs are all Done, with two unaccepted ACs: one covered, one with a note", async () => {
    const t = await seedTenant("ready");
    const s = await postOk<ReadyScenario>("/seed-milestone-ready-for-done", { memexId: t.memexId, actorEmail });

    expect(s.milestone.stage).toBe("sign_off");
    expect((await milestoneRow(t.memexId, s.milestone.milestoneId)).stage).toBe("sign_off");
    expect(await stageMoves(t.memexId, s.milestone.milestoneId)).toEqual(["in_progress>sign_off"]);

    expect(s.specs.length).toBe(2);
    const rows = await specRows(t.memexId, s.specs.map((x) => x.docId));
    expect(rows.map((r) => r.status)).toEqual(["done", "done"]);

    const [ac1, ac2] = s.milestone.acs;
    expect([ac1.handle, ac2.handle]).toEqual(["ac-1", "ac-2"]);
    expect(await coveringSpecIds(t.memexId, ac1.id)).toEqual([s.specs[0].docId]);
    expect(ac1.coveredBy).toEqual([s.specs[0].handle]);
    expect(await evidenceNotes(t.memexId, ac2.id)).toHaveLength(1);
    expect((await acRows(t.memexId, s.milestone.milestoneId)).every((a) => a.acceptedAt === null)).toBe(true);

    // Ready but for acceptance: the Mark done check names only the two ACs.
    const check = await app.request(`/api/__test__/milestone-mark-done-check?memexId=${t.memexId}&handle=${s.milestone.handle}`);
    expect(check.status).toBe(200);
    const body = (await check.json()) as {
      check: { ready: boolean; specsNotDone: unknown[]; acsNotAccepted: Array<{ seq: number }>; warnings: { openIssues: unknown[]; noAcs: boolean } };
    };
    expect(body.check.ready).toBe(false);
    expect(body.check.specsNotDone).toEqual([]);
    expect(body.check.acsNotAccepted.map((a) => a.seq)).toEqual([1, 2]);
    expect(body.check.warnings).toEqual({ openIssues: [], noAcs: false });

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
    expect(await stageMoves(t.memexId, s.milestone.milestoneId)).toEqual(["in_progress>sign_off", "sign_off>done"]);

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

    // ACs: both accepted, ac-2 with an exception.
    const acs = await acRows(t.memexId, s.milestone.milestoneId);
    expect(acs.every((a) => a.acceptedAt !== null)).toBe(true);
    expect(acs.map((a) => a.exception === null)).toEqual([true, false]);

    // The record, as Mark done froze it, and as the response returns it.
    const record = m.doneRecord as unknown as DoneScenario["record"];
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
