// spec-591 t-9 — sign-off and Done seed helpers for the e2e journeys (journey C: sign-off
// with descoping; journey D: story 1 from sign-off, plus reopen; the Done tab).
//
// Thin HTTP clients of the env-gated /api/__test__ surface (std-28 cl-5), in the same
// shape as milestones.ts. Every write lands on a service on the server (the stage
// machine, acceptance, evidence, the leftover and issue settles, the status, pause and
// issue services), so a seeded state is validated, attributed, recorded in the
// milestone's history and emitted on the bus exactly as a real one is. No SQL here.
//
// Every seed needs Milestones switched on first (setMilestonesEnabled in milestones.ts);
// while they are off it is refused and writes nothing. Tag values and every seeded title
// (milestones and Specs) carry a per-call suffix, so a journey may seed more than once
// into one Memex without ambiguous locators (std-37): locate by the returned `title` or
// `handle`, never by the bare words. Seeded content is made up (std-31). Each response
// carries `warnings`: assert it is empty.

import type { DoneRecord, MilestoneStage } from "@memex/shared";

const API_URL =
  process.env.E2E_API_URL ??
  `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}/api/__test__${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`__test__ ${method} ${path} failed (${res.status}): ${text}`);
  }
  return (await res.json()) as T;
}

// ── Shapes ──────────────────────────────────────────────────────────────────

export interface SignOffSeedSpec {
  docId: string;
  /** `spec-N`. */
  handle: string;
  title: string;
  phase: "draft" | "specify" | "build" | "verify" | "done";
  paused: boolean;
}

export interface SignOffSeedIssue {
  issueId: string;
  /** `issue-N` on its Spec. */
  handle: string;
  title: string;
  specHandle: string;
}

export interface SignOffSeedAc {
  id: string;
  seq: number;
  /** `ac-N`. */
  handle: string;
  /** Canonical ref, `<ns>/<mx>/milestones/ms-N/acs/ac-N`. */
  ref: string;
  statement: string;
  /** Covering Spec handles. */
  coveredBy: string[];
  /** Evidence notes, each by the seeding user. */
  evidenceNotes: Array<{ id: string; body: string }>;
}

export interface SignOffSeedMilestoneHead {
  milestoneId: string;
  /** `ms-N`. The page is `tenantPath(ns, mx, "/milestones/ms-N")`. */
  handle: string;
  /** Canonical ref, `<ns>/<mx>/milestones/ms-N`. */
  ref: string;
  title: string;
  stage: MilestoneStage;
  tag: { id: string; scope: string; value: string; label: string };
}

export interface SignOffSeedMilestone extends SignOffSeedMilestoneHead {
  acs: SignOffSeedAc[];
}

interface SeedOptions {
  memexId: string;
  /** Who the writes are attributed to; default dev@memex.ai. */
  actorEmail?: string;
}

// ── Journey C ───────────────────────────────────────────────────────────────

export interface SignOffScenario {
  /** "Beacon beta <suffix>": In progress (or Sign off), every Spec below a member. */
  milestone: SignOffSeedMilestone;
  /** "Meadow follow-on <suffix>": in Plan, no Specs and no ACs, to move Specs into. */
  second: SignOffSeedMilestoneHead;
  /** One Spec per role; `paused` is in Specify, paused with a reason. */
  specs: Record<"done" | "verify" | "build" | "draft" | "paused", SignOffSeedSpec>;
  /** Open issues: two on the Done Spec, two on the Verify Spec, one on the Draft Spec. */
  issues: Record<"onDone" | "onVerify" | "onDraft", SignOffSeedIssue[]>;
  warnings: string[];
}

/**
 * Journey C: a milestone with Specs in Done, Verify, Build and Draft plus one paused in
 * Specify, open issues (two on the Done Spec, two on the Verify Spec, one on the Draft
 * Spec), ac-1 covered by the Done Spec and ac-2 with an evidence note (neither accepted),
 * and a second milestone in Plan. s-4's re-sequenced journey settles every leftover and
 * reaches Mark done with one Done-Spec issue still open (the server's integration test
 * drives that path). `stage` defaults to "in_progress" (the journey moves it to Sign
 * off); "sign_off" seeds it there.
 */
export async function seedSignOffScenario(
  opts: SeedOptions & { stage?: "in_progress" | "sign_off" },
): Promise<SignOffScenario> {
  return call<SignOffScenario>("POST", "/seed-milestone-signoff-scenario", opts);
}

// ── Journey D ───────────────────────────────────────────────────────────────

export interface ReadyForDoneScenario {
  /** "Orchard pilot <suffix>": Sign off (or In progress), both Specs Done. */
  milestone: SignOffSeedMilestone;
  /** "Juniper rollout <suffix>": In progress, ranked directly above `milestone`. */
  above: SignOffSeedMilestoneHead;
  /** Both Done; `specs[0]` covers ac-1. */
  specs: SignOffSeedSpec[];
  warnings: string[];
}

/**
 * Journey D: a milestone whose two Specs are Done, with ac-1 covered by the first and ac-2
 * carrying an evidence note, neither accepted: accepting both is all Mark done waits on.
 * Another live milestone (`above`) is ranked directly above it, so after a reopen "back at
 * its old rank" means second place, observably.
 * `stage` defaults to "sign_off"; "in_progress" seeds it one step earlier.
 */
export async function seedReadyForDoneMilestone(
  opts: SeedOptions & { stage?: "in_progress" | "sign_off" },
): Promise<ReadyForDoneScenario> {
  return call<ReadyForDoneScenario>("POST", "/seed-milestone-ready-for-done", opts);
}

// ── The Done tab ────────────────────────────────────────────────────────────

export interface DoneMilestoneScenario {
  /** "Compass launch <suffix>": Done, with `doneAt` (ISO) as Mark done set it. */
  milestone: SignOffSeedMilestone & { doneAt: string };
  /** `wontDo` was archived at sign-off with a reason. */
  specs: Record<"delivered" | "deliveredToo" | "wontDo", SignOffSeedSpec>;
  /** `wontFix` was settled won't fix with a reason; `leftOpen` is still open. */
  issues: Record<"leftOpen" | "wontFix", SignOffSeedIssue>;
  /** The frozen record, exactly as Mark done wrote it. */
  record: DoneRecord;
  warnings: string[];
}

/**
 * A milestone already Done, through Sign off and Mark done: two Specs delivered, one won't
 * do, one issue won't fix and one left open, ac-1 accepted and ac-2 accepted with an
 * exception. For the Done tab and the Done view.
 */
export async function seedDoneMilestone(opts: SeedOptions): Promise<DoneMilestoneScenario> {
  return call<DoneMilestoneScenario>("POST", "/seed-done-milestone", opts);
}

// ── Reading back ────────────────────────────────────────────────────────────

/** Mirrors `MarkDoneCheck` in packages/server/src/services/milestones/stage.ts, as the wire carries it. */
export interface MarkDoneCheckView {
  handle: string;
  stage: MilestoneStage;
  ready: boolean;
  specsNotDone: Array<{ handle: string; title: string; status: string }>;
  acsNotAccepted: Array<{ seq: number; statement: string }>;
  warnings: { openIssues: Array<{ issue: string; onSpec: string; title: string }>; noAcs: boolean };
}

/** Mark done's confirm read: what holds it, and the open-issue / no-AC warnings. */
export async function getMarkDoneCheck(memexId: string, handle: string): Promise<MarkDoneCheckView> {
  const { check } = await call<{ check: MarkDoneCheckView }>(
    "GET",
    `/milestone-mark-done-check?memexId=${encodeURIComponent(memexId)}&handle=${encodeURIComponent(handle)}`,
  );
  return check;
}
