import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import { documents, memexes, milestoneEvents, milestones, tags, users, type MilestoneEventInsert } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-590 t-25 (dec-16; ac-50) — migration 0167: who added a scope change's reason
// later, and when. Three nullable columns on milestone_events and the CHECKs that keep
// them honest. No column on documents. The worker DB is already migrated; the revert is
// proven inside a transaction that is always rolled back.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-590";
const AC_50 = `${SPEC}/acs/ac-50`;
const AC_21 = `${SPEC}/acs/ac-21`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE = resolve(__dirname, "../../drizzle");
const MIGRATION = "0167_spec590_milestone_event_reason_added.sql";
const REVERT = "reverts/0167_spec590_milestone_event_reason_added.revert.sql";
const COLUMNS = ["reason_added_by_user_id", "reason_added_by_name", "reason_added_at"] as const;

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

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
let seq = 0;
const memexIds: string[] = [];
const userIds: string[] = [];

async function newUser(label: string): Promise<{ id: string; name: string }> {
  seq += 1;
  const name = `Fixture ${label} ${seq}`;
  const [row] = await db
    .insert(users)
    .values({ email: `ms-reason-${label}-${runId}-${seq}@example.com`, name })
    .returning({ id: users.id });
  userIds.push(row.id);
  return { id: row.id, name };
}

async function newMilestone(memexId: string): Promise<{ id: string; handle: string }> {
  seq += 1;
  const handle = `ms-${9000 + seq}`;
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle, title: `fixture ${handle}`, docType: "milestone" })
    .returning({ id: documents.id, handle: documents.handle });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `reason-fixture-${runId}-${seq}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc.id, memexId, tagId: tag.id, rankKey: "V" });
  return doc;
}

let memexId: string;
let m: { id: string; handle: string };
let adder: { id: string; name: string };

/** A scope-change row with a reason, for `m`, with overrides. */
function scopeChange(extra: Partial<MilestoneEventInsert> = {}): MilestoneEventInsert {
  return {
    memexId,
    milestoneId: m.id,
    milestoneHandle: m.handle,
    kind: "spec_joined",
    specHandle: "spec-1",
    reason: "Belongs here",
    channel: "rest_ui",
    ...extra,
  };
}

const stamped = () => ({ reasonAddedByUserId: adder.id, reasonAddedByName: adder.name, reasonAddedAt: new Date() });

beforeAll(async () => {
  memexId = await makeTestMemex("ms-reason");
  memexIds.push(memexId);
  m = await newMilestone(memexId);
  adder = await newUser("adder");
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

describe("spec-590 ac-50: milestone_events — who added a reason later, and when", () => {
  it("has the three columns, all nullable; documents gains none of them", async () => {
    tagAc(AC_50);
    const cols = (await db.execute(sql`
      SELECT table_name, column_name, is_nullable, data_type FROM information_schema.columns
       WHERE column_name IN ('reason_added_by_user_id', 'reason_added_by_name', 'reason_added_at')`)) as unknown as Array<{
      table_name: string;
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>;
    expect(cols.every((c) => c.table_name === "milestone_events")).toBe(true);
    const byName = new Map(cols.map((c) => [c.column_name, c]));
    expect(byName.get("reason_added_by_user_id")).toMatchObject({ is_nullable: "YES", data_type: "uuid" });
    expect(byName.get("reason_added_by_name")).toMatchObject({ is_nullable: "YES", data_type: "text" });
    expect(byName.get("reason_added_at")).toMatchObject({
      is_nullable: "YES",
      data_type: "timestamp with time zone",
    });
  });

  it("a row starts with all three null, and takes all three on a scope change with a reason", async () => {
    tagAc(AC_50);
    const [plain] = await db.insert(milestoneEvents).values(scopeChange()).returning();
    expect(plain).toMatchObject({ reasonAddedByUserId: null, reasonAddedByName: null, reasonAddedAt: null });
    const [set] = await db
      .update(milestoneEvents)
      .set(stamped())
      .where(eq(milestoneEvents.id, plain.id))
      .returning();
    expect(set).toMatchObject({ reasonAddedByUserId: adder.id, reasonAddedByName: adder.name });
    expect(set.reasonAddedAt).toBeInstanceOf(Date);
    const [left] = await db
      .insert(milestoneEvents)
      .values(scopeChange({ kind: "spec_left", ...stamped() }))
      .returning();
    expect(left.reasonAddedByName).toBe(adder.name);
  });

  it("refuses a partial set", async () => {
    tagAc(AC_50);
    const check = { code: "23514", constraint_name: "milestone_events_reason_added_together" };
    const at = new Date();
    await expectPgError(db.insert(milestoneEvents).values(scopeChange({ reasonAddedAt: at })), check);
    await expectPgError(db.insert(milestoneEvents).values(scopeChange({ reasonAddedByName: adder.name })), check);
    await expectPgError(db.insert(milestoneEvents).values(scopeChange({ reasonAddedByUserId: adder.id })), check);
    await expectPgError(
      db.insert(milestoneEvents).values(scopeChange({ reasonAddedByUserId: adder.id, reasonAddedAt: at })),
      check,
    );
    await expectPgError(
      db.insert(milestoneEvents).values(scopeChange({ reasonAddedByUserId: adder.id, reasonAddedByName: adder.name })),
      check,
    );
  });

  it("refuses a set on any kind but spec_joined / spec_left", async () => {
    tagAc(AC_50);
    const check = { code: "23514", constraint_name: "milestone_events_reason_added_on_scope_change" };
    for (const kind of ["created", "archived", "target_changed"] as const) {
      await expectPgError(
        db.insert(milestoneEvents).values(scopeChange({ kind, specHandle: null, ...stamped() })),
        check,
      );
    }
  });

  it("refuses a set on a row with no reason", async () => {
    tagAc(AC_50);
    const check = { code: "23514", constraint_name: "milestone_events_reason_added_on_scope_change" };
    await expectPgError(db.insert(milestoneEvents).values(scopeChange({ reason: null, ...stamped() })), check);
    const [row] = await db.insert(milestoneEvents).values(scopeChange({ ...stamped() })).returning();
    await expectPgError(db.update(milestoneEvents).set({ reason: null }).where(eq(milestoneEvents.id, row.id)), check);
  });

  it("deleting the user who added a reason clears only the link: the name and time still read", async () => {
    tagAc(AC_50);
    // The FK is ON DELETE SET NULL (dec-16), so the CHECK lets the user id go once the
    // reason was stamped; name and time stay paired, as actor_user_id / actor_name do.
    const gone = await newUser("gone");
    const [row] = await db
      .insert(milestoneEvents)
      .values(scopeChange({ reasonAddedByUserId: gone.id, reasonAddedByName: gone.name, reasonAddedAt: new Date() }))
      .returning();
    await db.delete(users).where(eq(users.id, gone.id));
    const [after] = await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, row.id));
    expect(after).toMatchObject({ reasonAddedByUserId: null, reasonAddedByName: gone.name, reason: "Belongs here" });
    expect(after.reasonAddedAt).toBeInstanceOf(Date);
  });
});

describe("spec-590 ac-50: migration 0167 and its revert", () => {
  it("bounds its lock waits, takes users before milestone_events, and states its lock profile", () => {
    tagAc(AC_50);
    const stmts = statements(MIGRATION);
    expect(stmts[0]).toMatch(/^SET LOCAL lock_timeout = '5s';$/);
    expect(stmts[1]).toBe('DO $$ BEGIN LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE; END $$;');
    expect(readDrizzle(MIGRATION)).toMatch(/STD-39, LOCK PROFILE/);
    expect(readDrizzle(REVERT)).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
    // Only milestone_events is altered: nothing on documents (dec-16), no backfill.
    expect(stmts).toHaveLength(3);
    expect(stmts[2]).toMatch(/^ALTER TABLE "milestone_events"\s/);
    expect(stmts.join("\n")).not.toMatch(/\bUPDATE\b|\bINSERT\b|"documents"/);
  });

  it("the revert removes the three columns and both CHECKs, and the migration then re-applies cleanly", async () => {
    tagAc(AC_50);
    const columns = sql`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'milestone_events' AND column_name IN ${sql.raw(`(${COLUMNS.map((c) => `'${c}'`).join(", ")})`)}`;
    const checks = sql`
      SELECT conname FROM pg_constraint
       WHERE conname IN ('milestone_events_reason_added_together', 'milestone_events_reason_added_on_scope_change')`;
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql.raw(revertBody(REVERT)));
      expect(await tx.execute(columns)).toHaveLength(0);
      expect(await tx.execute(checks)).toHaveLength(0);
      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      expect(await tx.execute(columns)).toHaveLength(3);
      expect(await tx.execute(checks)).toHaveLength(2);
    });
  });
});

describe("spec-590 ac-21: no file t-25 adds carries the .ee. marker", () => {
  it("the migration, revert and test are fair-code paths", () => {
    tagAc(AC_21);
    for (const f of [MIGRATION, REVERT]) {
      expect(f).not.toMatch(/(^|[/.])ee([/.]|$)/);
      expect(() => readDrizzle(f), `${f} exists`).not.toThrow();
    }
  });
});
