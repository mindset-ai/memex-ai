import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import {
  MILESTONE_AC_STATUSES,
  MILESTONE_EVENT_KINDS,
  documents,
  memexes,
  milestoneAcs,
  milestoneEvents,
  milestones,
  tags,
  users,
  type MilestoneEventInsert,
} from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-608 t-2 (dec-2; ac-15, ac-18) with spec-599 (s-2 "Enforcement and storage") —
// migration 0178, the one migration of the joint build:
//   • milestone_acs: status `removed` and the four removal columns, under one CHECK;
//   • milestone_events: the ac_removed, need_edited and restored kinds, and a reason added
//     later on need_edited;
//   • tags: archived_at / archived_by_user_id / archived_by_name, and the live-tag partial
//     index (decided by EXPLAIN, below).
// The services that write these (spec-608 t-3 / t-4, spec-599 t-1 / t-2) pin their own
// behaviour; this file pins the schema. The worker DB is already migrated; the revert is
// proven inside a transaction that always rolls back.
//
// The tags tests carry no AC tag: spec-599 ac-20 is about the live READS (listMemexTags,
// the pickers, the board filters), which spec-599 t-1 changes and pins. Here the index is
// shown to be the one a live read of the table's own shape uses, which is what decided it.

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-608/acs/ac-15";
const AC_18 = "mindset-prod/memex-building-itself/specs/spec-608/acs/ac-18";
const SPEC_599_AC_17 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-17";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE = resolve(__dirname, "../../drizzle");
const MIGRATION = "0178_spec608_599_milestone_fixes.sql";
const REVERT = "reverts/0178_spec608_599_milestone_fixes.revert.sql";
const PREP = "out-of-band/0178_spec599_tags_archive_prep.sql";
const NEW_KINDS = ["ac_removed", "need_edited", "restored"] as const;
const REMOVAL = "milestone_acs_removal_matches_status";
const TAG_STAMPS = "tags_archived_stamps_only_when_archived";
const LIVE_IDX = "tags_memex_id_live_idx";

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

async function constraintDef(conname: string, via: Pick<typeof db, "execute"> = db): Promise<{ def: string; convalidated: boolean }> {
  const [row] = (await via.execute(def(conname))) as unknown as Array<{ def: string; convalidated: boolean }>;
  return row!;
}

/** The quoted values of an IN-list CHECK, sorted. */
const listed = (checkDef: string) => [...checkDef.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();

async function columnsOf(table: string, names: readonly string[]) {
  return (await db.execute(sql`
    SELECT column_name, is_nullable, data_type, column_default FROM information_schema.columns
     WHERE table_name = ${table} AND column_name IN ${sql.raw(`(${names.map((n) => `'${n}'`).join(", ")})`)}
     ORDER BY column_name`)) as unknown as Array<Record<string, string | null>>;
}

/** The ON DELETE action and target of a named FK ('n' = SET NULL). */
async function fk(conname: string): Promise<{ target: string; on_delete: string } | undefined> {
  const [row] = (await db.execute(sql`
    SELECT confrelid::regclass::text AS target, confdeltype AS on_delete
      FROM pg_constraint WHERE conname = ${conname} AND contype = 'f'`)) as unknown as Array<{
    target: string;
    on_delete: string;
  }>;
  return row;
}

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
const memexIds: string[] = [];
const userIds: string[] = [];
let memexId: string;
let m: { id: string; handle: string };
let remover: { id: string; name: string };
let seq = 0;

async function newUser(label: string): Promise<{ id: string; name: string }> {
  const name = `Fixture ${label} ${runId}`;
  const [u] = await db
    .insert(users)
    .values({ email: `ms608-${label}-${runId}-${userIds.length}@example.com`, name })
    .returning({ id: users.id });
  userIds.push(u!.id);
  return { id: u!.id, name };
}

/** A fresh active milestone AC on `m`. */
async function newAc(): Promise<string> {
  seq += 1;
  const [row] = await db
    .insert(milestoneAcs)
    .values({ memexId, milestoneId: m.id, seq, statement: `fixture ac ${seq}`, channel: "rest_ui" })
    .returning({ id: milestoneAcs.id });
  return row!.id;
}

const removedBy = (who: { id: string; name: string }, reason: string | null = "No longer needed") => ({
  status: "removed" as const,
  removedAt: new Date(),
  removedByUserId: who.id,
  removedByName: who.name,
  removalReason: reason,
});

function event(extra: Partial<MilestoneEventInsert> = {}): MilestoneEventInsert {
  return { memexId, milestoneId: m.id, milestoneHandle: m.handle, kind: "need_edited", channel: "rest_ui", ...extra };
}

beforeAll(async () => {
  memexId = await makeTestMemex("ms-fix608");
  memexIds.push(memexId);
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle: "ms-9608", title: "fixture ms-9608", docType: "milestone" })
    .returning({ id: documents.id, handle: documents.handle });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `fix608-${runId}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc!.id, memexId, tagId: tag!.id, rankKey: "V" });
  m = doc!;
  remover = await newUser("remover");
});

afterAll(async () => {
  // Nothing of the new kinds, statuses or archive stamps outlives this file: the older
  // migrations' revert tests in the same worker DB re-add narrower CHECKs VALIDATED.
  await db.delete(milestoneEvents).where(inArray(milestoneEvents.memexId, memexIds)).catch(() => {});
  await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
  await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
});

// ── milestone_acs (spec-608 dec-2) ───────────────────────────────────────────

describe("spec-608 ac-15: milestone_acs — a removed AC is a status, with who, when and why", () => {
  it("status is active | removed, and the database CHECK is the TS list value for value", async () => {
    tagAc(AC_15);
    expect([...MILESTONE_AC_STATUSES]).toEqual(["active", "removed"]);
    expect(listed((await constraintDef("milestone_acs_status_valid")).def)).toEqual([...MILESTONE_AC_STATUSES].sort());
    const id = await newAc();
    await expectPgError(db.update(milestoneAcs).set({ status: "deleted" as never }).where(eq(milestoneAcs.id, id)), {
      code: "23514",
      constraint_name: "milestone_acs_status_valid",
    });
  });

  it("adds four nullable removal columns with no default; the remover's id is SET NULL with its user", async () => {
    tagAc(AC_15);
    tagAc(AC_18);
    expect(await columnsOf("milestone_acs", ["removed_at", "removed_by_user_id", "removed_by_name", "removal_reason"])).toEqual([
      { column_name: "removal_reason", is_nullable: "YES", data_type: "text", column_default: null },
      { column_name: "removed_at", is_nullable: "YES", data_type: "timestamp with time zone", column_default: null },
      { column_name: "removed_by_name", is_nullable: "YES", data_type: "text", column_default: null },
      { column_name: "removed_by_user_id", is_nullable: "YES", data_type: "uuid", column_default: null },
    ]);
    expect(await fk("milestone_acs_removed_by_user_id_users_id_fk")).toEqual({ target: "users", on_delete: "n" });
    const id = await newAc();
    const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, id));
    expect(row).toMatchObject({ status: "active", removedAt: null, removedByUserId: null, removedByName: null, removalReason: null });
  });

  it("an active row carrying any removal column is refused", async () => {
    tagAc(AC_15);
    const check = { code: "23514", constraint_name: REMOVAL };
    const id = await newAc();
    const where = eq(milestoneAcs.id, id);
    await expectPgError(db.update(milestoneAcs).set({ removedAt: new Date() }).where(where), check);
    await expectPgError(db.update(milestoneAcs).set({ removedByUserId: remover.id }).where(where), check);
    await expectPgError(db.update(milestoneAcs).set({ removedByName: remover.name }).where(where), check);
    await expectPgError(db.update(milestoneAcs).set({ removalReason: "why" }).where(where), check);
    await expectPgError(
      db.update(milestoneAcs).set({ ...removedBy(remover), status: "active" }).where(where),
      check,
    );
  });

  it("a removed row needs removed_at and the remover's name; the reason may be absent but never blank", async () => {
    tagAc(AC_15);
    const check = { code: "23514", constraint_name: REMOVAL };
    const where = eq(milestoneAcs.id, await newAc());
    await expectPgError(db.update(milestoneAcs).set({ ...removedBy(remover), removedAt: null }).where(where), check);
    await expectPgError(db.update(milestoneAcs).set({ ...removedBy(remover), removedByName: null }).where(where), check);
    await expectPgError(db.update(milestoneAcs).set({ ...removedBy(remover), removalReason: "   " }).where(where), check);
    // In Plan the reason is optional (ac-13): a removed row without one stands.
    const [planRemoval] = await db.update(milestoneAcs).set(removedBy(remover, null)).where(where).returning();
    expect(planRemoval).toMatchObject({ status: "removed", removedByName: remover.name, removalReason: null });
    const [withReason] = await db
      .update(milestoneAcs)
      .set(removedBy(remover, "Covered by ac-3"))
      .where(eq(milestoneAcs.id, await newAc()))
      .returning();
    expect(withReason).toMatchObject({ status: "removed", removedByUserId: remover.id, removalReason: "Covered by ac-3" });
    expect(withReason!.removedAt).toBeInstanceOf(Date);
  });

  it("a removed row keeps its name and time when its remover's user is deleted (SET NULL passes the CHECK)", async () => {
    tagAc(AC_15);
    const gone = await newUser("gone");
    const id = await newAc();
    await db.update(milestoneAcs).set(removedBy(gone)).where(eq(milestoneAcs.id, id));
    await db.delete(users).where(eq(users.id, gone.id));
    const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, id));
    expect(row).toMatchObject({ status: "removed", removedByUserId: null, removedByName: gone.name });
  });

  it("a removed AC with its acceptance cleared still passes the exception CHECK (the service clears it)", async () => {
    tagAc(AC_15);
    const where = eq(milestoneAcs.id, await newAc());
    await db.update(milestoneAcs).set({ acceptedBy: remover.name, acceptedAt: new Date(), exception: "Partly" }).where(where);
    // The service clears accepted_*, note and exception in the removal's own write (dec-2).
    const [removed] = await db
      .update(milestoneAcs)
      .set({ ...removedBy(remover), acceptedBy: null, acceptedAt: null, note: null, exception: null })
      .where(where)
      .returning();
    expect(removed).toMatchObject({ status: "removed", acceptedAt: null, exception: null });
    await expectPgError(db.update(milestoneAcs).set({ exception: "Again" }).where(where), {
      code: "23514",
      constraint_name: "milestone_acs_exception_accepted",
    });
  });

  it("a removal's history row (ac_removed) is accepted by milestone_events", async () => {
    tagAc(AC_15);
    const [row] = await db
      .insert(milestoneEvents)
      .values(event({ kind: "ac_removed", reason: "No longer needed", fromValue: { ac: "ac-1", statement: "s" } }))
      .returning();
    expect(row!.kind).toBe("ac_removed");
  });
});

// ── milestone_events (spec-608 dec-2, dec-4; spec-599) ───────────────────────

describe("spec-608 ac-18: milestone_events — ac_removed, need_edited and spec-599's restored, together", () => {
  it("MILESTONE_EVENT_KINDS and milestone_events_kind_valid both carry all three, value for value", async () => {
    tagAc(AC_18);
    for (const kind of NEW_KINDS) expect(MILESTONE_EVENT_KINDS, kind).toContain(kind);
    expect(MILESTONE_EVENT_KINDS).toHaveLength(21);
    expect(listed((await constraintDef("milestone_events_kind_valid")).def)).toEqual([...MILESTONE_EVENT_KINDS].sort());
    await db.insert(milestoneEvents).values(NEW_KINDS.map((kind) => event({ kind })));
    await expectPgError(db.insert(milestoneEvents).values(event({ kind: "ac_deleted" as never })), {
      code: "23514",
      constraint_name: "milestone_events_kind_valid",
    });
  });

  it("a need_edited row may be given a reason later; ac_removed and restored may not", async () => {
    tagAc(AC_18);
    const later = { reasonAddedByUserId: remover.id, reasonAddedByName: remover.name, reasonAddedAt: new Date(), reasonAddedChannel: "rest_ui" };
    const [edited] = await db.insert(milestoneEvents).values(event({ toValue: { section: "s-1" } })).returning();
    const [given] = await db
      .update(milestoneEvents)
      .set({ reason: "Narrowed who it's for", ...later })
      .where(eq(milestoneEvents.id, edited!.id))
      .returning();
    expect(given).toMatchObject({ kind: "need_edited", reason: "Narrowed who it's for", reasonAddedChannel: "rest_ui" });
    for (const kind of ["ac_removed", "restored"] as const) {
      await expectPgError(db.insert(milestoneEvents).values(event({ kind, reason: "why", ...later })), {
        code: "23514",
        constraint_name: "milestone_events_reason_added_on_scope_change",
      });
    }
    // The kinds 0176 allowed still may.
    await db.insert(milestoneEvents).values(event({ kind: "spec_left", specHandle: "spec-1", reason: "why", ...later }));
  });

  it("every new or widened CHECK is validated", async () => {
    tagAc(AC_18);
    for (const conname of [
      "milestone_acs_status_valid",
      REMOVAL,
      "milestone_events_kind_valid",
      "milestone_events_reason_added_on_scope_change",
      TAG_STAMPS,
    ]) {
      expect(await constraintDef(conname), conname).toMatchObject({ convalidated: true });
    }
  });
});

// ── tags (spec-599 s-2) ──────────────────────────────────────────────────────

describe("spec-599 s-2: tags — the archive stamps", () => {
  it("adds three nullable columns with no default and no reason column; the archiver's id is SET NULL with its user", async () => {
    expect(await columnsOf("tags", ["archived_at", "archived_by_user_id", "archived_by_name", "archive_reason"])).toEqual([
      { column_name: "archived_at", is_nullable: "YES", data_type: "timestamp with time zone", column_default: null },
      { column_name: "archived_by_name", is_nullable: "YES", data_type: "text", column_default: null },
      { column_name: "archived_by_user_id", is_nullable: "YES", data_type: "uuid", column_default: null },
    ]);
    expect(await fk("tags_archived_by_user_id_users_id_fk")).toEqual({ target: "users", on_delete: "n" });
  });

  it("a live tag carries no archive stamps; an archived one may lose its archiver's id with its user", async () => {
    const check = { code: "23514", constraint_name: TAG_STAMPS };
    const [t] = await db.insert(tags).values({ memexId, value: `stamps-${runId}` }).returning({ id: tags.id });
    const where = eq(tags.id, t!.id);
    await expectPgError(db.update(tags).set({ archivedByUserId: remover.id }).where(where), check);
    await expectPgError(db.update(tags).set({ archivedByName: remover.name }).where(where), check);
    const gone = await newUser("archiver");
    await db.update(tags).set({ archivedAt: new Date(), archivedByUserId: gone.id, archivedByName: gone.name }).where(where);
    // Restoring clears all three; a restore that leaves a stamp behind is refused.
    await expectPgError(db.update(tags).set({ archivedAt: null }).where(where), check);
    await db.delete(users).where(eq(users.id, gone.id));
    const [row] = await db.select().from(tags).where(where);
    expect(row).toMatchObject({ archivedByUserId: null, archivedByName: gone.name });
    expect(row!.archivedAt).toBeInstanceOf(Date);
  });

  it("leaves the case-insensitive name index alone: an archived tag still reserves its name", async () => {
    const value = `reserved-${runId}`;
    await db.insert(tags).values({ memexId, value, archivedAt: new Date(), archivedByName: remover.name });
    await expectPgError(db.insert(tags).values({ memexId, value: value.toUpperCase() }), {
      code: "23505",
      constraint_name: "tags_memex_scope_value_ci_unique",
    });
  });
});

describe("spec-599 s-2: the live-tag partial index, decided by EXPLAIN", () => {
  const LIVE_READ = (id: string) =>
    sql`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) SELECT * FROM tags WHERE memex_id = ${id} AND archived_at IS NULL ORDER BY scope, value`;

  async function plan(tx: Tx, id: string): Promise<string> {
    const rows = (await tx.execute(LIVE_READ(id))) as unknown as Array<Record<string, string>>;
    return rows.map((r) => Object.values(r)[0]).join("\n");
  }

  /** One Memex with 3 live and 9 archived tags, inside the caller's (rolled-back) transaction. */
  async function seedArchivedHeavy(tx: Tx): Promise<string> {
    const id = await makeTestMemex("ms-live608");
    memexIds.push(id);
    await tx.insert(tags).values(
      Array.from({ length: 12 }, (_, i) => ({
        memexId: id,
        value: `live-idx-${i}-${runId}`,
        ...(i < 3 ? {} : { archivedAt: new Date(), archivedByName: remover.name }),
      })),
    );
    await tx.execute(sql`ANALYZE tags`);
    // A near-empty table makes any path equally cheap; ask which index serves the read.
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    return id;
  }

  it("exists, is valid, and indexes memex_id over live tags only", async () => {
    const [idx] = (await db.execute(sql`
      SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = ${LIVE_IDX}`)) as unknown as Array<{
      valid: boolean;
      def: string;
    }>;
    expect(idx).toMatchObject({ valid: true });
    expect(idx!.def).toMatch(/ON public\.tags USING btree \(memex_id\) WHERE \(archived_at IS NULL\)$/);
  });

  it("without it, a live read fetches every archived row and throws it away (why it was added)", async () => {
    await inRolledBackTx(async (tx) => {
      const id = await seedArchivedHeavy(tx);
      await tx.execute(sql.raw(`DROP INDEX "${LIVE_IDX}"`));
      const p = await plan(tx, id);
      expect(p).toMatch(/tags_memex_id_idx|tags_memex_scope_value_ci_unique/);
      expect(p).toMatch(/Rows Removed by Filter: 9\b/);
    });
  });

  it("with it, the live read's index scan reads live rows only", async () => {
    await inRolledBackTx(async (tx) => {
      const id = await seedArchivedHeavy(tx);
      const p = await plan(tx, id);
      expect(p, p).toMatch(new RegExp(`(Index Scan using|Bitmap Index Scan on) ${LIVE_IDX}`));
      expect(p, p).not.toMatch(/Rows Removed by Filter/);
      expect(p, p).toMatch(/actual rows=3(\.00)? /);
    });
  });
});

// ── the migration file, its out-of-band prep, and its revert ─────────────────

describe("spec-608 ac-18: migration 0178 and its revert", () => {
  it("bounds lock waits, takes users then the milestone tables first, adds every CHECK NOT VALID then VALIDATEs", () => {
    tagAc(AC_18);
    const stmts = statements(MIGRATION);
    expect(stmts[0]).toBe("SET LOCAL lock_timeout = '5s';");
    expect(stmts[1]).toMatch(
      /^DO \$\$ BEGIN\s+LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE;\s+LOCK TABLE "milestone_acs" IN ACCESS EXCLUSIVE MODE;\s+LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE;\s+END \$\$;$/,
    );
    const all = stmts.join("\n");
    // No default on any new column, no INSERT. The one UPDATE is the tag backfill, which
    // reads milestones and documents and writes tags only, last (spec-599 ac-17).
    expect(all).not.toMatch(/\bINSERT\b|\bDEFAULT\b/);
    const updates = stmts.filter((s) => /\bUPDATE\b/.test(s));
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatch(/^UPDATE "tags" AS t\s+SET "archived_at" = d\."archived_at"/);
    expect(updates[0]).toMatch(/FROM "milestones" AS m\s+JOIN "documents" AS d/);
    expect(updates[0]).toMatch(/t\."id" = m\."tag_id"/);
    expect(stmts.indexOf(updates[0]!)).toBeGreaterThan(stmts.findIndex((s) => s.includes('VALIDATE CONSTRAINT "tags_archived_stamps_only_when_archived"')));
    expect(readDrizzle(MIGRATION)).toMatch(/THE BACKFILL'S COST is bounded by the milestones table/);
    // Every CHECK goes on NOT VALID (inline in a guarded DO block for tags' own one), then
    // each is VALIDATEd in a statement of its own.
    const adds = [...all.matchAll(/ADD CONSTRAINT "([a-z_]+)"\s+CHECK \([\s\S]*?\) NOT VALID;/g)].map((x) => x[1]).sort();
    expect(adds).toEqual(
      ["milestone_acs_status_valid", REMOVAL, "milestone_events_kind_valid", "milestone_events_reason_added_on_scope_change", TAG_STAMPS].sort(),
    );
    expect(all.match(/ADD CONSTRAINT "[a-z_]+"\s+CHECK/g)).toHaveLength(5);
    const validates = stmts.filter((s) => / VALIDATE CONSTRAINT /.test(s)).map((s) => /"([a-z_]+)";$/.exec(s)![1]).sort();
    expect(validates).toEqual(adds);
    // The kind CHECK is dropped under both names it could carry (std-26, as 0175).
    expect(stmts).toContain('ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_check";');
    // The tags work comes last, so tags is locked only for its own catalogue steps.
    const firstTags = stmts.findIndex((s) => s.includes('"tags"'));
    const lastMilestone = stmts.map((s) => /"milestone_(acs|events)"/.test(s)).lastIndexOf(true);
    expect(firstTags).toBeGreaterThan(lastMilestone);
    expect(all).toMatch(/CREATE INDEX IF NOT EXISTS "tags_memex_id_live_idx"\s+ON "tags" \("memex_id"\) WHERE "archived_at" IS NULL;/);
    const text = readDrizzle(MIGRATION);
    expect(text).toMatch(/STD-39, LOCK PROFILE/);
    expect(text).toMatch(/EXPLAIN/);
    expect(readDrizzle(REVERT)).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
  });

  it("the out-of-band prep builds the same index CONCURRENTLY and stops on error", () => {
    tagAc(AC_18);
    const prep = readDrizzle(PREP);
    expect(prep).toMatch(/^\\set ON_ERROR_STOP on$/m);
    expect(prep).toMatch(/CREATE INDEX CONCURRENTLY IF NOT EXISTS "tags_memex_id_live_idx"\s+ON "tags" \("memex_id"\) WHERE "archived_at" IS NULL;/);
    expect(prep).toMatch(/VALIDATE CONSTRAINT "tags_archived_stamps_only_when_archived"/);
  });

  it("is idempotent: applying it again over itself changes nothing", async () => {
    tagAc(AC_18);
    await inRolledBackTx(async (tx) => {
      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      expect(listed((await constraintDef("milestone_events_kind_valid", tx)).def)).toEqual([...MILESTONE_EVENT_KINDS].sort());
      expect((await constraintDef(REMOVAL, tx)).convalidated).toBe(true);
    });
  });

  it("backfills an archived milestone's still-live tag with the milestone's own stamps, and nothing else", async () => {
    tagAc(SPEC_599_AC_17);
    tagAc(AC_18);
    await inRolledBackTx(async (tx) => {
      const archivedAt = new Date("2026-09-01T10:00:00Z");
      const shelved = await fixtureMilestone(tx, "shelved", { archivedAt, archivedByUserId: remover.id, archivedByName: remover.name, archiveReason: "Old" });
      const live = await fixtureMilestone(tx, "live", null);
      const earlier = new Date("2026-08-01T10:00:00Z");
      const already = await fixtureMilestone(tx, "already", { archivedAt, archivedByUserId: null, archivedByName: "Someone", archiveReason: "Old" });
      await tx.update(tags).set({ archivedAt: earlier, archivedByName: "Tag archiver" }).where(eq(tags.id, already.tagId));

      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));

      const tagOf = async (id: string) => (await tx.select().from(tags).where(eq(tags.id, id)))[0]!;
      expect(await tagOf(shelved.tagId)).toMatchObject({ archivedAt, archivedByUserId: remover.id, archivedByName: remover.name });
      expect(await tagOf(live.tagId)).toMatchObject({ archivedAt: null, archivedByUserId: null, archivedByName: null });
      expect(await tagOf(already.tagId)).toMatchObject({ archivedAt: earlier, archivedByName: "Tag archiver" });
    });
  });

  it("the revert lets a tag archived with its archived milestone through (the backfill's case), but no other archived tag", async () => {
    tagAc(AC_18);
    await inRolledBackTx(async (tx) => {
      await clearNew(tx);
      const archivedAt = new Date("2026-09-01T10:00:00Z");
      const shelved = await fixtureMilestone(tx, "revert-ok", { archivedAt, archivedByUserId: null, archivedByName: "x", archiveReason: "Old" });
      await tx.update(tags).set({ archivedAt, archivedByName: "x" }).where(eq(tags.id, shelved.tagId));
      await tx.execute(sql.raw(revertBody(REVERT)));
      const cols = await tx.execute(sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'tags' AND column_name = 'archived_at'`);
      expect(cols).toHaveLength(0);
    });
  });

  it("the revert refuses while a removed AC, a new-kind event or an archived tag exists", async () => {
    tagAc(AC_18);
    const refused = (seed: (tx: Tx) => Promise<unknown>) =>
      inRolledBackTx(async (tx) => {
        await clearNew(tx);
        await seed(tx);
        await tx.execute(sql.raw(revertBody(REVERT)));
      }).then(
        () => null,
        (e: unknown) => String((e as { cause?: unknown }).cause ?? e),
      );
    expect(
      await refused(async (tx) => {
        seq += 1;
        await tx
          .insert(milestoneAcs)
          .values({ memexId, milestoneId: m.id, seq, statement: "r", channel: "rest_ui", ...removedBy(remover) });
      }),
    ).toMatch(/delete or restore them deliberately before reverting 0178/);
    expect(await refused((tx) => tx.insert(milestoneEvents).values(event({ kind: "restored" })))).toMatch(
      /before reverting 0178/,
    );
    expect(
      await refused((tx) => tx.insert(tags).values({ memexId, value: `arch-${runId}`, archivedAt: new Date(), archivedByName: "x" })),
    ).toMatch(/before reverting 0178/);
  });

  it("the revert restores 0177's shape exactly; the migration then re-applies", async () => {
    tagAc(AC_18);
    const removalCols = sql`
      SELECT column_name FROM information_schema.columns
       WHERE (table_name = 'milestone_acs' AND column_name IN ('removed_at', 'removed_by_user_id', 'removed_by_name', 'removal_reason'))
          OR (table_name = 'tags' AND column_name IN ('archived_at', 'archived_by_user_id', 'archived_by_name'))`;
    const gone = sql`SELECT 1 FROM pg_class WHERE relname = ${LIVE_IDX}
      UNION ALL SELECT 1 FROM pg_constraint WHERE conname IN (${REMOVAL}, ${TAG_STAMPS})`;
    await inRolledBackTx(async (tx) => {
      await clearNew(tx);
      await tx.execute(sql.raw(revertBody(REVERT)));
      expect(await tx.execute(removalCols)).toHaveLength(0);
      expect(await tx.execute(gone)).toHaveLength(0);
      const status = await constraintDef("milestone_acs_status_valid", tx);
      expect(listed(status.def)).toEqual(["active"]);
      const kinds = await constraintDef("milestone_events_kind_valid", tx);
      expect(kinds.def).not.toMatch(/ac_removed|need_edited|'restored'/);
      expect(kinds.def).toMatch(/spec_phase_changed/);
      const scope = await constraintDef("milestone_events_reason_added_on_scope_change", tx);
      expect(scope.def).not.toMatch(/need_edited/);
      expect(scope.def).toMatch(/spec_archived/);
      for (const c of [status, kinds, scope]) expect(c.convalidated).toBe(true);

      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      expect(await tx.execute(removalCols)).toHaveLength(7);
      expect(await tx.execute(gone)).toHaveLength(3);
      expect(listed((await constraintDef("milestone_events_kind_valid", tx)).def)).toEqual([...MILESTONE_EVENT_KINDS].sort());
    });
  });
});

/** A milestone (document, live tag, milestones row) in `tx`, its document archived with `archive`. */
async function fixtureMilestone(
  tx: Tx,
  label: string,
  archive: { archivedAt: Date; archivedByUserId: string | null; archivedByName: string; archiveReason: string } | null,
): Promise<{ id: string; tagId: string }> {
  seq += 1;
  const [doc] = await tx
    .insert(documents)
    .values({ memexId, handle: `ms-${9700 + seq}`, title: `fixture ${label}`, docType: "milestone", ...(archive ?? {}) })
    .returning({ id: documents.id });
  const [tag] = await tx
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `fix608-${label}-${runId}-${seq}` })
    .returning({ id: tags.id });
  await tx.insert(milestones).values({ documentId: doc!.id, memexId, tagId: tag!.id, rankKey: `W${seq}a` });
  return { id: doc!.id, tagId: tag!.id };
}

/** Inside a rolled-back revert test: drop what this file (or any other) left of the new shapes. */
async function clearNew(tx: Tx): Promise<void> {
  await tx.delete(milestoneEvents).where(inArray(milestoneEvents.kind, [...NEW_KINDS]));
  await tx.delete(milestoneAcs).where(eq(milestoneAcs.status, "removed"));
  await tx.execute(sql`DELETE FROM tags WHERE archived_at IS NOT NULL`);
}
