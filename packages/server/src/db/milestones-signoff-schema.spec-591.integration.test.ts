import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  ISSUE_RESOLUTION_REASON_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_STAGES as SHARED_STAGES,
  type DoneRecord,
} from "@memex/shared";
import { db } from "./connection.js";
import {
  documents,
  issues,
  memexes,
  milestoneAcEvidence,
  milestoneAcSpecs,
  milestoneAcs,
  milestoneEvents,
  milestones,
  tags,
  users,
  MILESTONE_EVENT_KINDS,
  MILESTONE_STAGES,
  type MilestoneEventInsert,
  type MilestoneOriginalPlan,
} from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-591 t-1 — the sign-off schema: migration 0171 (stage and event-kind CHECKs widened,
// milestones.done_at / done_record, milestone_acs.exception, the milestone_ac_specs and
// milestone_ac_evidence tables) and 0172 (issues.resolution_reason). dec-7, dec-8, dec-9,
// dec-10, dec-12.
//
// The worker DB is already migrated, so these tests read and write the real result. The
// reverts are proven inside a transaction that is always rolled back. RLS on the two new
// tables lives in milestones-signoff-rls.spec-591.integration.test.ts and the two
// *.spec-591.rls-restricted.test.ts files beside it.

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-15";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE = resolve(__dirname, "../../drizzle");
const REPO_ROOT = resolve(__dirname, "../../../..");
const SIGNOFF_MIGRATION = "0171_spec591_milestone_signoff.sql";
const SIGNOFF_REVERT = "reverts/0171_spec591_milestone_signoff.revert.sql";
const ISSUE_MIGRATION = "0172_spec591_issue_resolution_reason.sql";
const ISSUE_REVERT = "reverts/0172_spec591_issue_resolution_reason.revert.sql";
const LATER_REVERT = "reverts/0225_spec692_outcome_events.revert.sql";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PgErr = { code?: string; constraint_name?: string };

/** The pg error behind a drizzle error (drizzle wraps it in `cause`). */
function pgError(err: unknown): PgErr {
  const e = err as { cause?: PgErr } & PgErr;
  return e?.cause ?? e;
}

async function expectPgError(op: Promise<unknown>, expected: PgErr): Promise<void> {
  const err = await op.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected ${JSON.stringify(expected)}`).not.toBeNull();
  expect(pgError(err)).toMatchObject(expected);
}

class Rollback extends Error {}

async function inRolledBackTx(body: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    })
    .catch((err) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

const readDrizzle = (relPath: string) => readFileSync(resolve(DRIZZLE, relPath), "utf8").replace(/\r\n/g, "\n");

/** A file's statements, split the way apply-hand-migrations.mjs splits them. */
function statements(relPath: string): string[] {
  return readDrizzle(relPath)
    .split("--> statement-breakpoint")
    .map((s) =>
      s
        .split("\n")
        .filter((l) => !l.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

/** A revert file's body, without its BEGIN / COMMIT, to run inside a test transaction. */
const revertBody = (relPath: string) =>
  readDrizzle(relPath)
    .replace(/^\s*BEGIN\s*;/im, "")
    .replace(/COMMIT\s*;\s*$/im, "");

/** spec-603 t-7: the 0171 revert refuses while any milestone is in Sign off or Done; a test
 *  that runs it moves other files' such rows back to In progress, inside its own rolled-back
 *  transaction. */
async function clearSignOffAndDone(tx: Tx): Promise<void> {
  await tx.execute(sql`
    UPDATE milestones SET stage = 'in_progress', done_at = NULL, done_record = NULL
     WHERE stage IN ('sign_off', 'done')`);
}

/** The quoted values of a CHECK constraint's definition, sorted. */
async function checkValues(conname: string): Promise<string[]> {
  const [def] = (await db.execute(sql`
    SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${conname}`)) as unknown as Array<{
    def: string;
  }>;
  return [...def.def.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
}

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
let seq = 0;
const memexIds: string[] = [];
const userIds: string[] = [];

async function newUser(label: string): Promise<string> {
  seq += 1;
  const [row] = await db
    .insert(users)
    .values({ email: `ms-signoff-${label}-${runId}-${seq}@example.com`, name: `Fixture ${label}` })
    .returning({ id: users.id });
  userIds.push(row.id);
  return row.id;
}

async function newDoc(memexId: string, docType: "milestone" | "spec"): Promise<{ id: string; handle: string }> {
  seq += 1;
  const handle = `${docType === "spec" ? "spec" : "ms"}-${9000 + seq}`;
  const [row] = await db
    .insert(documents)
    .values({ memexId, handle, title: `fixture ${handle}`, docType })
    .returning({ id: documents.id, handle: documents.handle });
  return row;
}

/** A milestone in Plan: its documents row, a fresh tag, and the milestones row. */
async function newMilestone(memexId: string): Promise<{ id: string; handle: string }> {
  const doc = await newDoc(memexId, "milestone");
  seq += 1;
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `signoff-${runId}-${seq}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc.id, memexId, tagId: tag.id, rankKey: "V" });
  return doc;
}

async function newAc(memexId: string, milestoneId: string, n = 1): Promise<string> {
  const [row] = await db
    .insert(milestoneAcs)
    .values({ memexId, milestoneId, seq: n, statement: `statement ${n}`, channel: "rest_ui" })
    .returning({ id: milestoneAcs.id });
  return row.id;
}

const PLAN: MilestoneOriginalPlan = { targetDate: "2026-12-01", specs: [], acs: [] };
const RECORD: DoneRecord = {
  doneAt: "2026-11-20T10:00:00.000Z",
  originalPlan: PLAN,
  delivered: [],
  doneBeforeStart: [],
  wontDo: [],
  moved: [],
  removed: [],
  archivedElsewhere: [],
  issues: { settled: [], open: [] },
  acs: [],
  owner: null,
  assignees: [],
  targetDate: "2026-12-01",
  time: { elapsedDays: 10, activeDays: 10, reopenCount: 0 },
};

/** Move a milestone to In progress (Start's columns), so it can go on to Sign off and Done. */
async function start(milestoneId: string): Promise<void> {
  await db
    .update(milestones)
    .set({ stage: "in_progress", startedAt: new Date(), originalPlan: PLAN, targetDate: "2026-12-01" })
    .where(eq(milestones.documentId, milestoneId));
}

let memexId: string;
let otherMemexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("ms-signoff");
  otherMemexId = await makeTestMemex("ms-signoff-b");
  memexIds.push(memexId, otherMemexId);
});

afterAll(async () => {
  if (memexIds.length > 0) {
    await db.delete(milestoneEvents).where(inArray(milestoneEvents.memexId, memexIds)).catch(() => {});
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
  if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
});

// ── one stage list (std-50) ───────────────────────────────────────────────────

describe("spec-591: the stage CHECK is the shared stage list", () => {
  it("the schema's stage keys are the shared list's keys, and the database CHECK holds exactly them", async () => {
    tagAc(AC_15);
    expect([...MILESTONE_STAGES]).toEqual(SHARED_STAGES.map((s) => s.key));
    expect(await checkValues("milestones_stage_valid")).toEqual([...MILESTONE_STAGES].sort());
  });

  it("a milestone can be in Sign off; an unknown stage is refused", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    await start(m.id);
    await db.update(milestones).set({ stage: "sign_off" }).where(eq(milestones.documentId, m.id));
    await expectPgError(
      db.update(milestones).set({ stage: "shipped" as never }).where(eq(milestones.documentId, m.id)),
      { code: "23514", constraint_name: "milestones_stage_valid" },
    );
  });

  it("no other copy of the stage labels remains in server, UI or e2e source", () => {
    tagAc(AC_15);
    // Any stage key beside its own label ({ plan: 'Plan' }, { key: 'done', label: 'Done' },
    // …) is a copy of the list; only packages/shared may hold one.
    const pairs = SHARED_STAGES.map(({ key, label }) => `\\b${key}['"]?\\s*[:,]\\s*(label:\\s*)?['"]${label}['"]`);
    const copy = new RegExp(pairs.join("|"));
    // The exemptions, each a word that only looks like a stage: the build map's TASK status
    // words (in_progress is a task's status, "In progress"), and the burn-up's Done series
    // (spec-592 t-7: the Specs whose PHASE is Done, beside Reached Verify — not a stage).
    const NOT_STAGE_WORDS = new Set([
      "packages/ui/src/spec-map/buildMapLayout.ts",
      "packages/ui/src/components/milestones/page/progress/burnup/BurnupChart.tsx",
      // The Spec page's PHASE names (Specify/Build/Verify/Done): a Spec's phase, not a milestone stage.
      "packages/ui/src/spec-page/job.ts",
    ]);
    expect(sourceFilesMatching(copy).filter((f) => !NOT_STAGE_WORDS.has(f))).toEqual([]);
  });

  it("the archive reason cap is defined once, in packages/shared (std-50)", () => {
    tagAc(AC_15);
    expect(sourceFilesMatching(/\bARCHIVE_REASON_MAX_LENGTH\s*=/)).toEqual([]);
  });
});

/** Non-test server, UI and e2e source files whose text matches `pattern`, repo-relative. */
function sourceFilesMatching(pattern: RegExp): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name === "node_modules" || name === "dist") continue;
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && pattern.test(readFileSync(path, "utf8"))) {
        hits.push(relative(REPO_ROOT, path).replace(/\\/g, "/"));
      }
    }
  };
  walk(resolve(REPO_ROOT, "packages/server/src"));
  walk(resolve(REPO_ROOT, "packages/ui/src"));
  walk(resolve(REPO_ROOT, "packages/ui/e2e"));
  return hits;
}

// ── milestones.done_at / done_record (dec-9, dec-10) ─────────────────────────

describe("spec-591 dec-10: done_at and done_record are set exactly when the stage is done", () => {
  it("both start empty, and Mark done's single write lands", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    await start(m.id);
    const where = eq(milestones.documentId, m.id);
    const [before] = await db.select().from(milestones).where(where);
    expect(before).toMatchObject({ doneAt: null, doneRecord: null });
    await db.update(milestones).set({ stage: "sign_off" }).where(where);
    await db.update(milestones).set({ stage: "done", doneAt: new Date(), doneRecord: RECORD }).where(where);
    const [after] = await db.select().from(milestones).where(where);
    expect(after.stage).toBe("done");
    expect(after.doneRecord).toEqual(RECORD);
    // Reopen clears both (dec-9).
    await db.update(milestones).set({ stage: "sign_off", doneAt: null, doneRecord: null }).where(where);
  });

  it("refuses done_at or done_record without stage done, and stage done without them", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    await start(m.id);
    const where = eq(milestones.documentId, m.id);
    const check = { code: "23514", constraint_name: "milestones_done_iff_stage_done" };
    await expectPgError(db.update(milestones).set({ doneAt: new Date(), doneRecord: RECORD }).where(where), check);
    await expectPgError(db.update(milestones).set({ stage: "done" }).where(where), check);
    await expectPgError(db.update(milestones).set({ stage: "done", doneAt: new Date() }).where(where), check);
    await expectPgError(db.update(milestones).set({ stage: "done", doneRecord: RECORD }).where(where), check);
  });
});

// ── milestone_events kinds (dec-8) ───────────────────────────────────────────

describe("spec-591 dec-8: milestone_events gains the sign-off kinds", () => {
  it("accepts the five new kinds, and the database CHECK is the TS list value for value", async () => {
    tagAc(AC_15);
    for (const kind of ["ac_accepted", "ac_acceptance_withdrawn", "spec_archived", "spec_restored", "issue_settled"]) {
      expect(MILESTONE_EVENT_KINDS, kind).toContain(kind);
    }
    // spec-592's 0175 appends three more (paused, unpaused, spec_phase_changed), and
    // spec-608 / spec-599's 0178 three (ac_removed, need_edited, restored).
    expect(MILESTONE_EVENT_KINDS).toHaveLength(21);
    const m = await newMilestone(memexId);
    const rows: MilestoneEventInsert[] = MILESTONE_EVENT_KINDS.map((kind) => ({
      memexId,
      milestoneId: m.id,
      milestoneHandle: m.handle,
      kind,
      specHandle: "spec-1",
      // spec-592's 0175 refuses a reasonless paused / unpaused row.
      reason: "fixture",
      channel: "rest_ui",
    }));
    await db.insert(milestoneEvents).values(rows);
    await expectPgError(
      db.insert(milestoneEvents).values({ ...rows[0], kind: "spec_wont_do" as never }),
      { code: "23514", constraint_name: "milestone_events_kind_valid" },
    );
    expect(await checkValues("milestone_events_kind_valid")).toEqual([...MILESTONE_EVENT_KINDS].sort());
  });
});

// ── milestone_acs.exception (dec-7) ──────────────────────────────────────────

describe("spec-591 dec-7: milestone_acs.exception", () => {
  it("is refused without accepted_at, and refused blank", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const where = eq(milestoneAcs.id, acId);
    const check = { code: "23514", constraint_name: "milestone_acs_exception_accepted" };
    await expectPgError(db.update(milestoneAcs).set({ exception: "Only in English for now" }).where(where), check);
    await expectPgError(
      db.update(milestoneAcs).set({ exception: "   ", acceptedAt: new Date(), acceptedBy: "Fixture" }).where(where),
      check,
    );
  });

  it("is accepted with an acceptance, and an acceptance needs none", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const where = eq(milestoneAcs.id, acId);
    await db.update(milestoneAcs).set({ acceptedAt: new Date(), acceptedBy: "Fixture" }).where(where);
    await db.update(milestoneAcs).set({ exception: "Only in English for now", note: "Checked" }).where(where);
    const [row] = await db.select().from(milestoneAcs).where(where);
    expect(row).toMatchObject({ exception: "Only in English for now", note: "Checked", acceptedBy: "Fixture" });
    // Withdrawing clears all four (dec-9).
    await db
      .update(milestoneAcs)
      .set({ acceptedAt: null, acceptedBy: null, exception: null, note: null })
      .where(where);
  });
});

// ── milestone_ac_specs (dec-7) ───────────────────────────────────────────────

describe("spec-591 dec-7: milestone_ac_specs — one row per covering Spec", () => {
  it("links an AC to a Spec once, attributed (std-32)", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const spec = await newDoc(memexId, "spec");
    const actor = await newUser("linker");
    const [row] = await db
      .insert(milestoneAcSpecs)
      .values({ memexId, milestoneAcId: acId, specId: spec.id, actorUserId: actor, actorName: "Fixture linker", channel: "mcp" })
      .returning();
    expect(row.addedAt).toBeInstanceOf(Date);
    await expectPgError(
      db.insert(milestoneAcSpecs).values({ memexId, milestoneAcId: acId, specId: spec.id, channel: "mcp" }),
      { code: "23505", constraint_name: "milestone_ac_specs_milestone_ac_id_spec_id_unique" },
    );
    await expectPgError(
      db.insert(milestoneAcSpecs).values({ memexId, milestoneAcId: acId, specId: (await newDoc(memexId, "spec")).id, channel: "slack" }),
      { code: "23514", constraint_name: "milestone_ac_specs_channel_valid" },
    );
  });

  it("refuses a link naming another Memex's AC or Spec (composite FKs)", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const otherSpec = await newDoc(otherMemexId, "spec");
    const ownSpec = await newDoc(memexId, "spec");
    // This Memex's AC, another Memex's Spec.
    await expectPgError(
      db.insert(milestoneAcSpecs).values({ memexId, milestoneAcId: acId, specId: otherSpec.id, channel: "rest_ui" }),
      { code: "23503", constraint_name: "milestone_ac_specs_spec_memex_fk" },
    );
    // A row stamped with the other Memex, naming this Memex's AC.
    await expectPgError(
      db
        .insert(milestoneAcSpecs)
        .values({ memexId: otherMemexId, milestoneAcId: acId, specId: otherSpec.id, channel: "rest_ui" }),
      { code: "23503", constraint_name: "milestone_ac_specs_milestone_ac_memex_fk" },
    );
    // The same Memex on both sides is accepted.
    await db.insert(milestoneAcSpecs).values({ memexId, milestoneAcId: acId, specId: ownSpec.id, channel: "rest_ui" });
  });

  it("deleting the AC or the Spec deletes its links", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const keep = await newAc(memexId, m.id, 2);
    const spec = await newDoc(memexId, "spec");
    const other = await newDoc(memexId, "spec");
    await db.insert(milestoneAcSpecs).values([
      { memexId, milestoneAcId: acId, specId: spec.id, channel: "rest_ui" },
      { memexId, milestoneAcId: keep, specId: other.id, channel: "rest_ui" },
    ]);
    await db.delete(milestoneAcs).where(eq(milestoneAcs.id, acId));
    expect(await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.milestoneAcId, acId))).toHaveLength(0);
    await db.delete(documents).where(eq(documents.id, other.id));
    expect(await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.milestoneAcId, keep))).toHaveLength(0);
  });

  it("is indexed for the AC's reads and for the Spec delete's cascade", async () => {
    tagAc(AC_15);
    const idx = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'milestone_ac_specs'`)) as unknown as Array<{ indexdef: string }>;
    const defs = idx.map((i) => i.indexdef);
    expect(defs.some((d) => /\(milestone_ac_id, spec_id\)/.test(d))).toBe(true);
    expect(defs.some((d) => /\(spec_id\)/.test(d))).toBe(true);
  });
});

// ── milestone_ac_evidence (dec-7) ────────────────────────────────────────────

describe("spec-591 dec-7: milestone_ac_evidence — one row per note, soft-deleted", () => {
  it("stores a plain-text note up to the shared cap, refusing a blank or longer one", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const base = { memexId, milestoneAcId: acId, channel: "rest_ui" as const };
    const check = { code: "23514", constraint_name: "milestone_ac_evidence_body_valid" };
    await expectPgError(db.insert(milestoneAcEvidence).values({ ...base, body: "   " }), check);
    await expectPgError(db.insert(milestoneAcEvidence).values({ ...base, body: "x".repeat(MILESTONE_AC_EVIDENCE_MAX + 1) }), check);
    const [row] = await db
      .insert(milestoneAcEvidence)
      .values({ ...base, body: "y".repeat(MILESTONE_AC_EVIDENCE_MAX) })
      .returning();
    expect(row).toMatchObject({ removedAt: null, removedByUserId: null, removedByName: null });
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  it("stamps removed_at and the remover together; the remover's id alone may be cleared by a user delete", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    const author = await newUser("author");
    const [row] = await db
      .insert(milestoneAcEvidence)
      .values({ memexId, milestoneAcId: acId, body: "PR #12", actorUserId: author, actorName: "Fixture author", channel: "rest_ui" })
      .returning({ id: milestoneAcEvidence.id });
    const where = eq(milestoneAcEvidence.id, row.id);
    const check = { code: "23514", constraint_name: "milestone_ac_evidence_removed_together" };
    await expectPgError(db.update(milestoneAcEvidence).set({ removedAt: new Date() }).where(where), check);
    await expectPgError(db.update(milestoneAcEvidence).set({ removedByName: "Fixture author" }).where(where), check);
    await expectPgError(db.update(milestoneAcEvidence).set({ removedByUserId: author }).where(where), check);
    await db
      .update(milestoneAcEvidence)
      .set({ removedAt: new Date(), removedByUserId: author, removedByName: "Fixture author" })
      .where(where);
    await db.delete(users).where(eq(users.id, author));
    const [kept] = await db.select().from(milestoneAcEvidence).where(where);
    expect(kept).toMatchObject({ actorUserId: null, removedByUserId: null, removedByName: "Fixture author", body: "PR #12" });
  });

  it("refuses a note stamped with another Memex than its AC's (composite FK)", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    await expectPgError(
      db.insert(milestoneAcEvidence).values({ memexId: otherMemexId, milestoneAcId: acId, body: "x", channel: "rest_ui" }),
      { code: "23503", constraint_name: "milestone_ac_evidence_milestone_ac_memex_fk" },
    );
  });

  it("deleting the AC deletes its notes; the table is indexed on milestone_ac_id", async () => {
    tagAc(AC_15);
    const m = await newMilestone(memexId);
    const acId = await newAc(memexId, m.id);
    await db.insert(milestoneAcEvidence).values({ memexId, milestoneAcId: acId, body: "x", channel: "rest_ui" });
    await db.delete(milestoneAcs).where(eq(milestoneAcs.id, acId));
    expect(await db.select().from(milestoneAcEvidence).where(eq(milestoneAcEvidence.milestoneAcId, acId))).toHaveLength(0);
    const [idx] = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'milestone_ac_evidence_milestone_ac_id_idx'`)) as unknown as Array<{
      indexdef: string;
    }>;
    expect(idx.indexdef).toMatch(/\(milestone_ac_id\)/);
  });
});

// ── issues.resolution_reason (dec-12) ────────────────────────────────────────

describe("spec-591 dec-12: issues.resolution_reason", () => {
  it("is NULL by default, or a non-blank reason", async () => {
    tagAc(AC_15);
    const spec = await newDoc(memexId, "spec");
    const [issue] = await db
      .insert(issues)
      .values({ memexId, docId: spec.id, seq: 1, title: "t", body: "b", type: "bug" })
      .returning();
    expect(issue.resolutionReason).toBeNull();
    const where = eq(issues.id, issue.id);
    await expectPgError(db.update(issues).set({ status: "wont_fix", resolutionReason: " " }).where(where), {
      code: "23514",
      constraint_name: "issues_resolution_reason_not_blank",
    });
    await db.update(issues).set({ status: "wont_fix", resolutionReason: "An edge case nobody hits" }).where(where);
    expect(ISSUE_RESOLUTION_REASON_MAX).toBeGreaterThan(0);
  });
});

// ── the migration files and their reverts (std-39) ────────────────────────────

describe("spec-591: migrations 0171 + 0172 and their reverts", () => {
  it("each file bounds its lock waits before its first statement and states its lock profile, as does each revert", () => {
    tagAc(AC_15);
    for (const file of [SIGNOFF_MIGRATION, ISSUE_MIGRATION]) {
      expect(statements(file)[0], file).toMatch(/^SET LOCAL lock_timeout = '5s';$/);
      expect(readDrizzle(file), file).toMatch(/STD-39, LOCK PROFILE/);
    }
    for (const file of [SIGNOFF_REVERT, ISSUE_REVERT]) {
      expect(readDrizzle(file), file).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
    }
  });

  it("every CHECK 0171 and 0172 add to an existing table goes on NOT VALID and is then VALIDATEd", () => {
    tagAc(AC_15);
    for (const file of [SIGNOFF_MIGRATION, ISSUE_MIGRATION]) {
      const stmts = statements(file);
      const added = stmts
        .filter((s) => /^ALTER TABLE/.test(s))
        .flatMap((s) => [...s.matchAll(/ADD CONSTRAINT "([a-z_]+)"\s+CHECK[\s\S]*?NOT VALID/g)].map((x) => x[1]));
      expect(added.length, file).toBeGreaterThan(0);
      for (const name of added) {
        expect(stmts.some((s) => s.includes(`VALIDATE CONSTRAINT "${name}"`)), `${file} validates ${name}`).toBe(true);
      }
    }
  });

  it("0172 locks only issues, so its ACCESS EXCLUSIVE is never asked for while 0171's locks are held", () => {
    tagAc(AC_15);
    const tablesTouched = statements(ISSUE_MIGRATION)
      .slice(1)
      .map((s) => /^ALTER TABLE "([a-z_]+)"/.exec(s)?.[1]);
    expect(new Set(tablesTouched)).toEqual(new Set(["issues"]));
    expect(statements(SIGNOFF_MIGRATION).some((s) => /"issues"/.test(s))).toBe(false);
  });

  it("the evidence cap in 0171, in schema.ts and in the database is the shared constant", async () => {
    tagAc(AC_15);
    const cap = new RegExp(`char_length\\(\\(?"?body"?\\)?(::text)?\\)? <= ${MILESTONE_AC_EVIDENCE_MAX}\\b`);
    expect(readDrizzle(SIGNOFF_MIGRATION)).toMatch(cap);
    // schema.ts cannot import @memex/shared (db-schema boundary), so its duplicate is pinned here.
    const check = getTableConfig(milestoneAcEvidence).checks.find((c) => c.name === "milestone_ac_evidence_body_valid");
    expect(new PgDialect().sqlToQuery(check!.value).sql).toMatch(new RegExp(`<= ${MILESTONE_AC_EVIDENCE_MAX}\\b`));
    const [def] = (await db.execute(sql`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = 'milestone_ac_evidence_body_valid'`)) as unknown as Array<{ def: string }>;
    expect(def.def).toMatch(new RegExp(`<= ${MILESTONE_AC_EVIDENCE_MAX}\\)`));
  });

  // spec-603 t-7 (spec-591 issue-12): the 0171 revert refuses while a milestone is in Sign
  // off or Done, and keeps the wider event-kind CHECK (a narrower one, valid or not, would
  // fail the SET NULL that deleting a kept row's Spec or actor fires). Rows other files
  // left in this worker's DB are moved out of the way inside the rolled-back transaction.
  it("revert 0172 then 0171 removes what they add, keeps the wider event-kind CHECK, and both re-apply cleanly", async () => {
    tagAc(AC_15);
    const newTables = sql`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN ('milestone_ac_specs', 'milestone_ac_evidence')`;
    const newColumns = sql`
      SELECT table_name || '.' || column_name AS col FROM information_schema.columns
       WHERE (table_name = 'milestones' AND column_name IN ('done_at', 'done_record'))
          OR (table_name = 'milestone_acs' AND column_name = 'exception')
          OR (table_name = 'issues' AND column_name = 'resolution_reason')`;
    const def = (conname: string) => sql`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ${conname}`;
    await inRolledBackTx(async (tx) => {
      // Re-applying 0171 VALIDATEs its 15-kind CHECK, which a row of a later kind — spec-592's
      // (0175), or spec-608 / spec-599's (0178), as this file's own all-kinds test leaves — would
      // fail; this transaction rolls back.
      await tx.execute(sql`
        DELETE FROM milestone_events
         WHERE kind IN ('paused', 'unpaused', 'spec_phase_changed', 'ac_removed', 'need_edited', 'restored')`);
      await clearSignOffAndDone(tx);
      // spec-692's 0225 sits on top (its count tables reference milestone_acs through the
      // key 0171 added), so its revert runs first, as an operator would run them.
      await tx.execute(sql.raw(revertBody(LATER_REVERT)));
      await tx.execute(sql.raw(revertBody(ISSUE_REVERT)));
      await tx.execute(sql.raw(revertBody(SIGNOFF_REVERT)));
      expect(await tx.execute(newTables)).toHaveLength(0);
      expect(await tx.execute(newColumns)).toHaveLength(0);
      const [stage] = (await tx.execute(def("milestones_stage_valid"))) as unknown as Array<{ def: string }>;
      expect(stage.def).not.toMatch(/sign_off|done/);
      const [kind] = (await tx.execute(def("milestone_events_kind_valid"))) as unknown as Array<{ def: string }>;
      expect(kind.def, "the wider kind list is kept").toMatch(/ac_accepted/);
      expect(kind.def).toMatch(/issue_settled/);
      const reverted = (await tx.execute(sql`
        SELECT conname FROM pg_constraint
         WHERE NOT convalidated AND conname IN ('milestones_stage_valid', 'milestone_events_kind_valid')`)) as unknown as unknown[];
      expect(reverted, "no NOT VALID CHECK is left behind").toEqual([]);
      expect(await tx.execute(def("milestone_acs_id_memex_id_key"))).toHaveLength(0);

      for (const file of [SIGNOFF_MIGRATION, ISSUE_MIGRATION]) {
        for (const stmt of statements(file)) await tx.execute(sql.raw(stmt));
      }
      expect(await tx.execute(newTables)).toHaveLength(2);
      expect(await tx.execute(newColumns)).toHaveLength(4);
      const policies = (await tx.execute(sql`
        SELECT tablename FROM pg_policies
         WHERE tablename IN ('milestone_ac_specs', 'milestone_ac_evidence')
           AND policyname = tablename || '_memex_isolation'`)) as unknown as unknown[];
      expect(policies).toHaveLength(2);
      const unvalidated = (await tx.execute(sql`
        SELECT conname FROM pg_constraint
         WHERE NOT convalidated
           AND conname IN ('milestones_stage_valid', 'milestones_done_iff_stage_done',
                           'milestone_events_kind_valid', 'milestone_acs_exception_accepted',
                           'issues_resolution_reason_not_blank')`)) as unknown as unknown[];
      expect(unvalidated).toEqual([]);
    });
  });

  // spec-603 t-7 (spec-591 issue-12): what the old revert broke. A history row of a kind
  // the narrower CHECK did not list, kept by the revert, made deleting its Spec or its
  // actor fail (23514), because Postgres checks even a NOT VALID CHECK on the UPDATE an
  // ON DELETE SET NULL fires — rolling the whole DELETE back.
  it("after the revert, deleting a kept history row's actor and Spec succeeds", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6");
    const actor = await newUser("revert-actor");
    const ms = await newMilestone(memexId);
    seq += 1;
    const [spec] = await db
      .insert(documents)
      .values({ memexId, handle: `spec-${9000 + seq}`, title: "fixture spec", docType: "spec", boardKey: "V" })
      .returning({ id: documents.id, handle: documents.handle });
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql`DELETE FROM milestone_events WHERE kind IN ('paused', 'unpaused', 'spec_phase_changed')`);
      await clearSignOffAndDone(tx);
      await tx.insert(milestoneEvents).values({
        memexId,
        milestoneId: ms.id,
        milestoneHandle: ms.handle,
        kind: "ac_accepted",
        specId: spec!.id,
        specHandle: spec!.handle,
        actorUserId: actor,
        actorName: "Fixture actor",
        channel: "rest_ui",
      } as MilestoneEventInsert);
      // spec-692's 0225 sits on top (its count tables reference milestone_acs through the
      // key 0171 added), so its revert runs first, as an operator would run them.
      await tx.execute(sql.raw(revertBody(LATER_REVERT)));
      await tx.execute(sql.raw(revertBody(ISSUE_REVERT)));
      await tx.execute(sql.raw(revertBody(SIGNOFF_REVERT)));
      await tx.execute(sql`DELETE FROM users WHERE id = ${actor}::uuid`);
      await tx.execute(sql`DELETE FROM documents WHERE id = ${spec!.id}::uuid`);
      const [row] = (await tx.execute(sql`
        SELECT actor_user_id, spec_id FROM milestone_events
         WHERE milestone_id = ${ms.id}::uuid AND kind = 'ac_accepted'`)) as unknown as Array<{
        actor_user_id: string | null;
        spec_id: string | null;
      }>;
      expect(row, "the history row stays, its links set null").toEqual({ actor_user_id: null, spec_id: null });
    });
  });

  it("the 0171 revert refuses while a milestone is in Sign off, naming the stage", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6");
    const ms = await newMilestone(memexId);
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql`DELETE FROM milestone_events WHERE kind IN ('paused', 'unpaused', 'spec_phase_changed')`);
      await clearSignOffAndDone(tx);
      await tx.execute(sql`
        UPDATE milestones SET stage = 'sign_off', started_at = now(), target_date = '2026-12-01',
               original_plan = ${JSON.stringify(PLAN)}::jsonb
         WHERE document_id = ${ms.id}::uuid`);
      // spec-692's 0225 sits on top (its count tables reference milestone_acs through the
      // key 0171 added), so its revert runs first, as an operator would run them.
      await tx.execute(sql.raw(revertBody(LATER_REVERT)));
      await tx.execute(sql.raw(revertBody(ISSUE_REVERT)));
      const err = await tx.execute(sql.raw(revertBody(SIGNOFF_REVERT))).then(
        () => null,
        (e: unknown) => e,
      );
      expect(pgError(err)).toMatchObject({ code: "P0001" });
      expect(String((err as { cause?: { message?: string } })?.cause?.message ?? err)).toContain("sign_off");
    });
  });
});

// ── licence (std-25) ─────────────────────────────────────────────────────────

describe("spec-591: no file t-1 adds carries the .ee. marker", () => {
  it("the migrations, reverts and tests are fair-code paths that exist", () => {
    tagAc(AC_15);
    const files = [
      `packages/server/drizzle/${SIGNOFF_MIGRATION}`,
      `packages/server/drizzle/${SIGNOFF_REVERT}`,
      `packages/server/drizzle/${ISSUE_MIGRATION}`,
      `packages/server/drizzle/${ISSUE_REVERT}`,
      "packages/server/src/db/milestones-signoff-schema.spec-591.integration.test.ts",
      "packages/server/src/db/milestones-signoff-rls.spec-591.integration.test.ts",
    ];
    for (const f of files) {
      expect(f, f).not.toMatch(/(^|[/.])ee([/.]|$)/);
      expect(() => readFileSync(resolve(REPO_ROOT, f)), `${f} exists`).not.toThrow();
    }
  });
});
