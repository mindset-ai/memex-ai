import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import { documents, memexes, milestoneEvents, milestones, tags, users, type MilestoneEventInsert } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-593 (dec-4, dec-5; ac-11, the migration half) — migration 0176, written by the joint
// build's foundation task (spec-592 t-1): milestone_events.reason_added_channel, its two
// CHECKs, and reasons on spec_archived rows. addScopeChangeReason's use of it (the other
// half of ac-11) is spec-593 t-2's. The worker DB is already migrated; the revert is proven
// inside a transaction that always rolls back.

const AC_11 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-11";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE = resolve(__dirname, "../../drizzle");
const MIGRATION = "0176_spec593_reason_channel.sql";
const REVERT = "reverts/0176_spec593_reason_channel.revert.sql";
const NEW_CHECKS = ["milestone_events_reason_added_channel_valid", "milestone_events_reason_added_channel_with_reason"];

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

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
const memexIds: string[] = [];
const userIds: string[] = [];
let memexId: string;
let m: { id: string; handle: string };
let adder: { id: string; name: string };

/** A scope-change row with a reason, for `m`, with overrides. */
function scopeChange(extra: Partial<MilestoneEventInsert> = {}): MilestoneEventInsert {
  return {
    memexId,
    milestoneId: m.id,
    milestoneHandle: m.handle,
    kind: "spec_left",
    specHandle: "spec-1",
    reason: "Moved to next quarter",
    channel: "rest_ui",
    ...extra,
  };
}

const stamped = (channel: string | null = "mcp") => ({
  reasonAddedByUserId: adder.id,
  reasonAddedByName: adder.name,
  reasonAddedAt: new Date(),
  reasonAddedChannel: channel,
});

beforeAll(async () => {
  memexId = await makeTestMemex("ms-chan593");
  memexIds.push(memexId);
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle: "ms-9601", title: "fixture ms-9601", docType: "milestone" })
    .returning({ id: documents.id, handle: documents.handle });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `chan-fixture-${runId}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc!.id, memexId, tagId: tag!.id, rankKey: "V" });
  m = doc!;
  const name = `Fixture adder ${runId}`;
  const [u] = await db
    .insert(users)
    .values({ email: `ms-chan-${runId}@example.com`, name })
    .returning({ id: users.id });
  adder = { id: u!.id, name };
  userIds.push(u!.id);
});

afterAll(async () => {
  await db.delete(milestoneEvents).where(inArray(milestoneEvents.memexId, memexIds)).catch(() => {});
  await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
  await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
});

describe("spec-593 ac-11: milestone_events.reason_added_channel", () => {
  it("is a nullable text column with no default, on milestone_events only", async () => {
    tagAc(AC_11);
    const cols = (await db.execute(sql`
      SELECT table_name, is_nullable, data_type, column_default FROM information_schema.columns
       WHERE column_name = 'reason_added_channel'`)) as unknown as Array<Record<string, string | null>>;
    expect(cols).toEqual([
      { table_name: "milestone_events", is_nullable: "YES", data_type: "text", column_default: null },
    ]);
    const [plain] = await db.insert(milestoneEvents).values(scopeChange()).returning();
    expect(plain!.reasonAddedChannel).toBeNull();
  });

  it("takes an activity channel beside reason_added_at, and refuses any other value", async () => {
    tagAc(AC_11);
    for (const channel of ["rest_ui", "mcp", "in_app_agent", "server"]) {
      const [row] = await db.insert(milestoneEvents).values(scopeChange(stamped(channel))).returning();
      expect(row!.reasonAddedChannel).toBe(channel);
    }
    await expectPgError(db.insert(milestoneEvents).values(scopeChange(stamped("email"))), {
      code: "23514",
      constraint_name: "milestone_events_reason_added_channel_valid",
    });
  });

  it("refuses a channel without reason_added_at", async () => {
    tagAc(AC_11);
    const check = { code: "23514", constraint_name: "milestone_events_reason_added_channel_with_reason" };
    await expectPgError(db.insert(milestoneEvents).values(scopeChange({ reasonAddedChannel: "mcp" })), check);
    const [row] = await db.insert(milestoneEvents).values(scopeChange(stamped("rest_ui"))).returning();
    // Clearing the who and when (they go together, 0168) while the channel stays is refused too.
    await expectPgError(
      db
        .update(milestoneEvents)
        .set({ reasonAddedAt: null, reasonAddedByName: null, reasonAddedByUserId: null })
        .where(eq(milestoneEvents.id, row!.id)),
      check,
    );
  });

  it("a spec_archived row may now carry a reason added later, with its who, when and channel", async () => {
    tagAc(AC_11);
    const [archived] = await db
      .insert(milestoneEvents)
      .values(scopeChange({ kind: "spec_archived", reason: null, toValue: { via: "archive" } }))
      .returning();
    const [given] = await db
      .update(milestoneEvents)
      .set({ reason: "Superseded by spec-2", ...stamped("mcp") })
      .where(eq(milestoneEvents.id, archived!.id))
      .returning();
    expect(given).toMatchObject({
      kind: "spec_archived",
      reason: "Superseded by spec-2",
      reasonAddedByName: adder.name,
      reasonAddedChannel: "mcp",
    });
    expect(given!.reasonAddedAt).toBeInstanceOf(Date);
    // Other kinds still cannot take one (0168's rule, unchanged for them).
    await expectPgError(
      db.insert(milestoneEvents).values(scopeChange({ kind: "spec_restored", ...stamped("rest_ui") })),
      { code: "23514", constraint_name: "milestone_events_reason_added_on_scope_change" },
    );
  });

  it("every new or widened CHECK is validated", async () => {
    tagAc(AC_11);
    for (const conname of [...NEW_CHECKS, "milestone_events_reason_added_on_scope_change"]) {
      const [row] = (await db.execute(def(conname))) as unknown as Array<{ convalidated: boolean }>;
      expect(row, conname).toMatchObject({ convalidated: true });
    }
  });
});

describe("spec-593 ac-11: migration 0176 and its revert", () => {
  it("bounds its lock waits, locks milestone_events alone first, adds NOT VALID then VALIDATEs", () => {
    tagAc(AC_11);
    const stmts = statements(MIGRATION);
    expect(stmts[0]).toBe("SET LOCAL lock_timeout = '5s';");
    expect(stmts[1]).toBe('DO $$ BEGIN LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE; END $$;');
    const body = stmts.slice(2);
    expect(body.every((s) => s.startsWith('ALTER TABLE "milestone_events"'))).toBe(true);
    expect(stmts.join("\n")).not.toMatch(/\bUPDATE\b|\bINSERT\b|"documents"|"milestones"|"users"|DEFAULT/);
    expect(body.filter((s) => / NOT VALID;$/.test(s))).toHaveLength(3);
    expect(body.filter((s) => / VALIDATE CONSTRAINT /.test(s))).toHaveLength(3);
    expect(readDrizzle(MIGRATION)).toMatch(/STD-39, LOCK PROFILE/);
    expect(readDrizzle(REVERT)).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
  });

  it("is idempotent: applying it again over itself changes nothing", async () => {
    tagAc(AC_11);
    await inRolledBackTx(async (tx) => {
      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      const [scope] = (await tx.execute(def("milestone_events_reason_added_on_scope_change"))) as unknown as Array<{
        def: string;
      }>;
      expect(scope!.def).toMatch(/spec_archived/);
    });
  });

  // spec-603 t-7 (spec-593 issue-1): the revert keeps the wider scope-change CHECK. A
  // narrower one — even NOT VALID, which Postgres still checks on every UPDATE of a row —
  // made deleting a reasoned archive's Spec or actor fail through ON DELETE SET NULL.
  it("the revert drops the column and its CHECKs, keeps the wider scope-change CHECK validated; the migration re-applies", async () => {
    tagAc(AC_11);
    const column = sql`
      SELECT 1 FROM information_schema.columns
       WHERE table_name = 'milestone_events' AND column_name = 'reason_added_channel'`;
    const checks = sql`SELECT conname FROM pg_constraint WHERE conname IN ${sql.raw(
      `(${NEW_CHECKS.map((c) => `'${c}'`).join(", ")})`,
    )}`;
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql.raw(revertBody(REVERT)));
      expect(await tx.execute(column)).toHaveLength(0);
      expect(await tx.execute(checks)).toHaveLength(0);
      const [kept] = (await tx.execute(def("milestone_events_reason_added_on_scope_change"))) as unknown as Array<{
        def: string;
      }>;
      expect(kept!.def, "the wider CHECK is kept").toMatch(/spec_archived/);
      const notValid = (await tx.execute(sql`
        SELECT 1 FROM pg_constraint
         WHERE conname = 'milestone_events_reason_added_on_scope_change' AND NOT convalidated`)) as unknown as unknown[];
      expect(notValid, "and stays validated").toEqual([]);

      for (const stmt of statements(MIGRATION)) await tx.execute(sql.raw(stmt));
      expect(await tx.execute(column)).toHaveLength(1);
      expect(await tx.execute(checks)).toHaveLength(2);
      const [wide] = (await tx.execute(def("milestone_events_reason_added_on_scope_change"))) as unknown as Array<{
        def: string;
      }>;
      expect(wide!.def).toMatch(/spec_archived/);
    });
  });
});
