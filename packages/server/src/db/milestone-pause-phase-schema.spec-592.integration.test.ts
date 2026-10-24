import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import {
  documents,
  memexes,
  milestoneEvents,
  milestones,
  tags,
  MILESTONE_EVENT_KINDS,
  type MilestoneEventInsert,
} from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-592 t-1 (dec-3, dec-4; ac-10) — migration 0175: milestone_events gains `paused`,
// `unpaused` and `spec_phase_changed`, a pause row always carries a reason, and a phase
// change always names its Spec. The worker DB is already migrated, so these tests write
// against the real result; the revert is proven inside a transaction that always rolls back.

const AC_10 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-10";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE = resolve(__dirname, "../../drizzle");
const MIGRATION = "0175_spec592_milestone_pause_phase.sql";
const REVERT = "reverts/0175_spec592_milestone_pause_phase.revert.sql";
const NEW_KINDS = ["paused", "unpaused", "spec_phase_changed"] as const;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PgErr = { code?: string; constraint_name?: string };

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

const revertBody = (relPath: string) =>
  readDrizzle(relPath)
    .replace(/^\s*BEGIN\s*;/im, "")
    .replace(/COMMIT\s*;\s*$/im, "");

const def = (conname: string) => sql`
  SELECT pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint WHERE conname = ${conname}`;

// Other files in this worker may have left rows of the new kinds behind; the revert refuses
// while any exist, so a revert proof clears them first, inside its own rolled-back transaction.
const clearNewKinds = (tx: Tx) =>
  tx.execute(sql`DELETE FROM milestone_events WHERE kind IN ('paused', 'unpaused', 'spec_phase_changed')`);

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
let seq = 0;
const memexIds: string[] = [];
let memexId: string;
let m: { id: string; handle: string };

async function newMilestone(): Promise<{ id: string; handle: string }> {
  seq += 1;
  const handle = `ms-${9500 + seq}`;
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle, title: `fixture ${handle}`, docType: "milestone" })
    .returning({ id: documents.id, handle: documents.handle });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `pause-fixture-${runId}-${seq}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc!.id, memexId, tagId: tag!.id, rankKey: "V" });
  return doc!;
}

function event(extra: Partial<MilestoneEventInsert>): MilestoneEventInsert {
  return {
    memexId,
    milestoneId: m.id,
    milestoneHandle: m.handle,
    kind: "paused",
    reason: "Waiting on the design review",
    channel: "rest_ui",
    ...extra,
  };
}

beforeAll(async () => {
  memexId = await makeTestMemex("ms-pause592");
  memexIds.push(memexId);
  m = await newMilestone();
});

afterAll(async () => {
  await db.delete(milestoneEvents).where(inArray(milestoneEvents.memexId, memexIds)).catch(() => {});
  await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
  await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
});

describe("spec-592 ac-10: milestone_events — pause and Spec-phase kinds", () => {
  it("admits the three new kinds, and the database CHECK is the TS list value for value", async () => {
    tagAc(AC_10);
    for (const kind of NEW_KINDS) expect(MILESTONE_EVENT_KINDS, kind).toContain(kind);
    expect(MILESTONE_EVENT_KINDS).toHaveLength(18);
    await db.insert(milestoneEvents).values([
      event({ kind: "paused", toValue: { specs: ["spec-1", "spec-2"] } }),
      event({ kind: "unpaused", reason: "Review done" }),
      event({
        kind: "spec_phase_changed",
        reason: null,
        specHandle: "spec-1",
        fromValue: { phase: "build" },
        toValue: { phase: "verify" },
      }),
    ]);
    const [kind] = (await db.execute(def("milestone_events_kind_valid"))) as unknown as Array<{ def: string }>;
    const inDb = [...kind!.def.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    expect(inDb).toEqual([...MILESTONE_EVENT_KINDS].sort());
    await expectPgError(db.insert(milestoneEvents).values(event({ kind: "milestone_paused" as never })), {
      code: "23514",
      constraint_name: "milestone_events_kind_valid",
    });
  });

  it("refuses a paused or unpaused row without a reason", async () => {
    tagAc(AC_10);
    const check = { code: "23514", constraint_name: "milestone_events_pause_has_reason" };
    await expectPgError(db.insert(milestoneEvents).values(event({ kind: "paused", reason: null })), check);
    await expectPgError(db.insert(milestoneEvents).values(event({ kind: "unpaused", reason: null })), check);
    // A blank reason is still refused by 0166's CHECK, before this one matters.
    await expectPgError(db.insert(milestoneEvents).values(event({ kind: "paused", reason: "  " })), {
      code: "23514",
      constraint_name: "milestone_events_reason_not_blank",
    });
    // Other kinds may still go reasonless.
    await db.insert(milestoneEvents).values(event({ kind: "target_changed", reason: null }));
  });

  it("refuses a spec_phase_changed row that does not name its Spec", async () => {
    tagAc(AC_10);
    await expectPgError(
      db
        .insert(milestoneEvents)
        .values(event({ kind: "spec_phase_changed", reason: null, specHandle: null, toValue: { phase: "done" } })),
      { code: "23514", constraint_name: "milestone_events_phase_change_names_its_spec" },
    );
  });

  it("every new CHECK is validated", async () => {
    tagAc(AC_10);
    for (const conname of [
      "milestone_events_kind_valid",
      "milestone_events_pause_has_reason",
      "milestone_events_phase_change_names_its_spec",
    ]) {
      const [row] = (await db.execute(def(conname))) as unknown as Array<{ convalidated: boolean }>;
      expect(row, conname).toMatchObject({ convalidated: true });
    }
  });
});

describe("spec-592 ac-10: migration 0175 and its revert", () => {
  it("bounds its lock waits, locks milestone_events alone, and states its lock profile", () => {
    tagAc(AC_10);
    const stmts = statements(MIGRATION);
    expect(stmts[0]).toBe("SET LOCAL lock_timeout = '5s';");
    expect(stmts[1]).toBe('DO $$ BEGIN LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE; END $$;');
    const body = stmts.slice(2);
    // Every other statement alters milestone_events and nothing else: no backfill, no other table.
    expect(body.every((s) => s.startsWith('ALTER TABLE "milestone_events"'))).toBe(true);
    expect(stmts.join("\n")).not.toMatch(/\bUPDATE\b|\bINSERT\b|"documents"|"milestones"/);
    // Both names the kind CHECK could carry are dropped (std-26).
    expect(body).toContain('ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_check";');
    // NOT VALID, then VALIDATE (0171's pattern).
    expect(body.filter((s) => / NOT VALID;$/.test(s))).toHaveLength(3);
    expect(body.filter((s) => / VALIDATE CONSTRAINT /.test(s))).toHaveLength(3);
    expect(readDrizzle(MIGRATION)).toMatch(/STD-39, LOCK PROFILE/);
    expect(readDrizzle(REVERT)).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
  });

  it("is idempotent: applying it again over itself changes nothing", async () => {
    tagAc(AC_10);
    await inRolledBackTx(async (tx) => {
      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      const [kind] = (await tx.execute(def("milestone_events_kind_valid"))) as unknown as Array<{ def: string }>;
      expect(kind!.def).toMatch(/spec_phase_changed/);
    });
  });

  it("the revert refuses while any row of the new kinds exists", async () => {
    tagAc(AC_10);
    const err = await inRolledBackTx(async (tx) => {
      await tx.insert(milestoneEvents).values(event({ kind: "paused" }));
      await tx.execute(sql.raw(revertBody(REVERT)));
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    expect(String((err as { cause?: unknown }).cause ?? err)).toMatch(/delete them deliberately before reverting 0175/);
  });

  it("the revert restores the 15-kind CHECK and drops both new CHECKs; the migration then re-applies", async () => {
    tagAc(AC_10);
    const newChecks = sql`
      SELECT conname FROM pg_constraint
       WHERE conname IN ('milestone_events_pause_has_reason', 'milestone_events_phase_change_names_its_spec')`;
    await inRolledBackTx(async (tx) => {
      await clearNewKinds(tx);
      await tx.execute(sql.raw(revertBody(REVERT)));
      expect(await tx.execute(newChecks)).toHaveLength(0);
      const [narrow] = (await tx.execute(def("milestone_events_kind_valid"))) as unknown as Array<{
        def: string;
        convalidated: boolean;
      }>;
      expect(narrow!.def).not.toMatch(/'paused'|'unpaused'|spec_phase_changed/);
      expect(narrow!.def).toMatch(/issue_settled/);
      expect(narrow!.convalidated).toBe(true);

      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      expect(await tx.execute(newChecks)).toHaveLength(2);
      const [wide] = (await tx.execute(def("milestone_events_kind_valid"))) as unknown as Array<{ def: string }>;
      expect(wide!.def).toMatch(/spec_phase_changed/);
    });
  });

  it("the migration and revert are fair-code paths (std-25)", () => {
    tagAc(AC_10);
    for (const f of [MIGRATION, REVERT]) {
      expect(f).not.toMatch(/(^|[/.])ee([/.]|$)/);
      expect(() => readDrizzle(f), `${f} exists`).not.toThrow();
    }
  });
});
