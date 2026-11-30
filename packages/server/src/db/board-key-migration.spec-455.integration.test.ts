import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import postgres from "postgres";
import { boardSeedKey, compareBoardOrder, keyBelow, keyBetween } from "@memex/shared";
import { db } from "./connection.js";
import { documents, memexes, namespaces, orgMemberships } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { moveDoc } from "../services/doc-move.js";
import { upsertUserByEmail } from "../services/users.js";

// spec-455 t-2 / t-9 — the board-key migrations (0163 + 0164, then 0165).
//
// The test database is already migrated, so the catalogue tests read the real result.
// The seed backfill is proven by executing 0163's and 0165's OWN guard + UPDATE statements
// (found by content in each file, the way spec-181's migration test runs its real UP SQL)
// inside a transaction that is always rolled back, so the statements proven here are the
// ones that ship and the worker DB is left as it was. 0163 seeded each band oldest first,
// which reversed every column; 0165 re-seeds newest first. On every database 0165 runs
// after 0163, so the order a board starts from is 0163's seed THEN 0165's.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-455";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0163 = resolve(__dirname, "../../drizzle/0163_spec455_board_key.sql");
const MIGRATION_0165 = resolve(__dirname, "../../drizzle/0165_spec455_board_newest_first.sql");
const REVERT_0165 = resolve(__dirname, "../../drizzle/reverts/0165_spec455_board_newest_first.revert.sql");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A migration's statements, split the way apply-hand-migrations.mjs splits them. */
function migrationStatements(path: string): string[] {
  return readFileSync(path, "utf8")
    .replace(/\r\n/g, "\n")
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

function statementMatching(re: RegExp, path = MIGRATION_0163): string {
  const found = migrationStatements(path).filter((s) => re.test(s));
  expect(found, `exactly one statement of ${path} matches ${re}`).toHaveLength(1);
  return found[0];
}

const SEED_GUARD = () => statementMatching(/board key seed overflow/);
const SEED_UPDATE = () => statementMatching(/^UPDATE "documents"[\s\S]*row_number\(\)/);
const RESEED_GUARD = () => statementMatching(/board key seed overflow/, MIGRATION_0165);
const RESEED_UPDATE = () => statementMatching(/^UPDATE "documents"[\s\S]*row_number\(\)/, MIGRATION_0165);
const RESEED_LOCK = () => statementMatching(/PERFORM 1 FROM "documents"/, MIGRATION_0165);

/** The pg error behind a drizzle error (drizzle wraps it in `cause`). */
function pgError(err: unknown): { code?: string; constraint_name?: string } {
  const e = err as { cause?: { code?: string; constraint_name?: string }; code?: string };
  return e?.cause ?? (e as { code?: string; constraint_name?: string });
}

class Rollback extends Error {}

/** Run `body` in a transaction that is always rolled back. */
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

let handleSeq = 0;
async function insertDoc(
  memexId: string,
  opts: {
    docType?: string;
    status?: string;
    createdAt?: Date;
    archivedAt?: Date | null;
    boardKey?: string | null;
    id?: string;
  } = {},
  tx: Tx | typeof db = db,
) {
  handleSeq += 1;
  const docType = opts.docType ?? "spec";
  const [row] = await tx
    .insert(documents)
    .values({
      ...(opts.id ? { id: opts.id } : {}),
      memexId,
      handle: `${docType === "spec" ? "spec" : "doc"}-${9000 + handleSeq}`,
      title: `board-key fixture ${handleSeq}`,
      docType,
      status: opts.status ?? "draft",
      ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
      ...(opts.archivedAt ? { archivedAt: opts.archivedAt } : {}),
      ...(opts.boardKey !== undefined ? { boardKey: opts.boardKey } : {}),
    })
    .returning();
  return row;
}

async function keyOf(id: string): Promise<string | null> {
  const [row] = await db.select({ k: documents.boardKey }).from(documents).where(eq(documents.id, id));
  return row?.k ?? null;
}

const memexIds: string[] = [];
async function newMemex(prefix: string): Promise<string> {
  const id = await makeTestMemex(prefix);
  memexIds.push(id);
  return id;
}

// spec-664 retired the draft PHASE and 0216 forbids a Spec in it. This file replays
// 0163 / 0165, which banded Specs by status with draft as its own band and column, so
// it needs Specs in the draft phase as they were then: it lifts that one CHECK on this
// worker's database for the file, and the afterAll below puts it back.
beforeAll(async () => {
  await db.execute(sql`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_spec_not_draft`);
});

afterAll(async () => {
  if (memexIds.length === 0) return;
  await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  // spec-664: restore the CHECK this file lifted (see beforeAll below), now that its
  // draft-phase rows are gone. NOT VALID first so a stray row cannot fail the re-add;
  // VALIDATE then proves none is left.
  await db.execute(sql`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_spec_not_draft`);
  await db.execute(
    sql`ALTER TABLE documents ADD CONSTRAINT documents_spec_not_draft CHECK (doc_type <> 'spec' OR status <> 'draft') NOT VALID`,
  );
  await db.execute(sql`ALTER TABLE documents VALIDATE CONSTRAINT documents_spec_not_draft`);
});

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n));

// ── ac-15: the columns, the CHECK, the partial index ─────────────────────────

describe("spec-455 ac-15: board_key, placement columns, CHECK and partial index", () => {
  it("adds board_key (text, COLLATE \"C\") and four nullable placement columns, no defaults", async () => {
    tagAc(AC(15));
    const rows = (await db.execute(sql`
      SELECT column_name, data_type, is_nullable, column_default, collation_name
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'documents'
         AND column_name IN ('board_key', 'placed_by_user_id', 'placed_by_name', 'placed_at', 'placed_channel')
       ORDER BY column_name`)) as unknown as Array<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
      collation_name: string | null;
    }>;
    const byName = Object.fromEntries(rows.map((r) => [r.column_name, r]));
    expect(Object.keys(byName).sort()).toEqual(
      ["board_key", "placed_at", "placed_by_name", "placed_by_user_id", "placed_channel"],
    );
    expect(byName.board_key).toMatchObject({ data_type: "text", collation_name: "C" });
    expect(byName.placed_by_user_id.data_type).toBe("uuid");
    expect(byName.placed_by_name.data_type).toBe("text");
    expect(byName.placed_at.data_type).toBe("timestamp with time zone");
    expect(byName.placed_channel.data_type).toBe("text");
    for (const r of rows) {
      expect(r.is_nullable, r.column_name).toBe("YES");
      expect(r.column_default, r.column_name).toBeNull();
    }

    // placed_by_user_id carries no FK, like grounded_by_user_id.
    const fks = (await db.execute(sql`
      SELECT c.conname
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
       WHERE c.conrelid = 'documents'::regclass AND c.contype = 'f'
         AND a.attname = 'placed_by_user_id'`)) as unknown as unknown[];
    expect(fks).toHaveLength(0);
  });

  it("has the three CHECKs, validated, and the partial (memex_id, board_key) index on Specs", async () => {
    tagAc(AC(15));
    const checks = (await db.execute(sql`
      SELECT conname, convalidated, pg_get_constraintdef(oid) AS def
        FROM pg_constraint
       WHERE conrelid = 'documents'::regclass
         AND conname IN ('documents_spec_has_board_key', 'documents_placed_channel_valid', 'documents_board_key_valid')
       ORDER BY conname`)) as unknown as Array<{ conname: string; convalidated: boolean; def: string }>;
    expect(checks.map((c) => c.conname)).toEqual([
      "documents_board_key_valid",
      "documents_placed_channel_valid",
      "documents_spec_has_board_key",
    ]);
    const keyCheck = checks.find((c) => c.conname === "documents_board_key_valid")!.def;
    expect(keyCheck).toContain("length(board_key) <= 256");
    expect(keyCheck).toContain("^[0-9A-Za-z]*[1-9A-Za-z]$");
    for (const c of checks) expect(c.convalidated, `${c.conname} validated (0164)`).toBe(true);
    const specCheck = checks.find((c) => c.conname === "documents_spec_has_board_key")!.def;
    expect(specCheck).toMatch(/doc_type <> 'spec'::text\) OR \(board_key IS NOT NULL/);
    const channelCheck = checks.find((c) => c.conname === "documents_placed_channel_valid")!.def;
    for (const ch of ["rest_ui", "mcp", "in_app_agent", "server"]) expect(channelCheck).toContain(`'${ch}'`);

    const idx = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'documents'
         AND indexname = 'documents_spec_board_key_idx'`)) as unknown as Array<{ indexdef: string }>;
    expect(idx).toHaveLength(1);
    expect(idx[0].indexdef).toContain("(memex_id, board_key)");
    expect(idx[0].indexdef).toContain("WHERE (doc_type = 'spec'::text)");
    expect(idx[0].indexdef).not.toMatch(/UNIQUE/i);
  });

  it("the database refuses a Spec without a key (trigger off on insert; and on update to NULL)", async () => {
    tagAc(AC(15));
    const memexId = await newMemex("bk15");

    let insertErr: unknown;
    await db
      .transaction(async (tx) => {
        await tx.execute(sql`ALTER TABLE documents DISABLE TRIGGER documents_assign_board_key`);
        await insertDoc(memexId, { boardKey: null }, tx);
      })
      .catch((err) => {
        insertErr = err;
      });
    expect(pgError(insertErr)).toMatchObject({
      code: "23514",
      constraint_name: "documents_spec_has_board_key",
    });

    const spec = await insertDoc(memexId);
    let updateErr: unknown;
    await db
      .update(documents)
      .set({ boardKey: null })
      .where(eq(documents.id, spec.id))
      .catch((err) => {
        updateErr = err;
      });
    expect(pgError(updateErr)).toMatchObject({
      code: "23514",
      constraint_name: "documents_spec_has_board_key",
    });
    expect(await keyOf(spec.id)).not.toBeNull();
  });

  it("a non-Spec document needs no key and gets none", async () => {
    tagAc(AC(15));
    const memexId = await newMemex("bk15n");
    for (const docType of ["document", "standard", "skill", "execution_plan"]) {
      const doc = await insertDoc(memexId, { docType });
      expect(doc.boardKey, docType).toBeNull();
    }
  });

  it("refuses a malformed board key, so one bad row can never become a Memex's max", async () => {
    tagAc(AC(15));
    const memexId = await newMemex("bk15k");
    const spec = await insertDoc(memexId, { boardKey: "V001V" });
    // '~' and 'é' sort above 'z': either would become the Memex's max and make
    // board_key_after raise for every later Spec insert or move into it.
    for (const bad of ["V0~", "Vé", "A0", "", "a-b", "z".repeat(257)]) {
      let err: unknown;
      await db
        .update(documents)
        .set({ boardKey: bad })
        .where(eq(documents.id, spec.id))
        .catch((e) => {
          err = e;
        });
      expect(pgError(err), JSON.stringify(bad)).toMatchObject({
        code: "23514",
        constraint_name: "documents_board_key_valid",
      });
      let insertErr: unknown;
      await insertDoc(memexId, { boardKey: bad }).catch((e) => {
        insertErr = e;
      });
      expect(pgError(insertErr).code, `insert ${JSON.stringify(bad)}`).toBe("23514");
    }
    // The longest valid key is accepted.
    await db.update(documents).set({ boardKey: "z".repeat(256) }).where(eq(documents.id, spec.id));
    expect(await keyOf(spec.id)).toBe("z".repeat(256));
  });

  it("pins the functions' security: INVOKER trigger + key functions, DEFINER move_doc, fixed search_path", async () => {
    tagAc(AC(17));
    tagAc(AC(25));
    const fns = (await db.execute(sql`
      SELECT proname, prosecdef, proconfig, provolatile
        FROM pg_proc
       WHERE proname IN ('documents_assign_board_key', 'board_key_after', 'board_key_before',
                         'board_key_between', 'board_key_below', 'board_key_compact', 'board_key_lock_id',
                         'move_doc')
       ORDER BY proname`)) as unknown as Array<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      provolatile: string;
    }>;
    const byName = Object.fromEntries(fns.map((f) => [f.proname, f]));
    expect(Object.keys(byName).sort()).toEqual([
      "board_key_after",
      "board_key_before",
      "board_key_below",
      "board_key_between",
      "board_key_compact",
      "board_key_lock_id",
      "documents_assign_board_key",
      "move_doc",
    ]);
    expect(byName.documents_assign_board_key.prosecdef).toBe(false);
    for (const pure of ["board_key_after", "board_key_before", "board_key_between", "board_key_below", "board_key_lock_id"]) {
      expect(byName[pure].prosecdef, pure).toBe(false);
      expect(byName[pure].provolatile, `${pure} is IMMUTABLE`).toBe("i");
    }
    // Compaction writes, so it is VOLATILE — and INVOKER, so RLS scopes what it writes.
    expect(byName.board_key_compact.prosecdef).toBe(false);
    expect(byName.board_key_compact.provolatile).toBe("v");
    expect(byName.move_doc.prosecdef).toBe(true);
    for (const f of fns) expect(f.proconfig, f.proname).toContain("search_path=public, pg_temp");
  });

  it("placed_channel accepts the std-32 vocabulary and refuses anything else", async () => {
    tagAc(AC(15));
    const memexId = await newMemex("bk15c");
    const spec = await insertDoc(memexId);
    await db.update(documents).set({ placedChannel: "mcp" }).where(eq(documents.id, spec.id));
    let err: unknown;
    await db
      .update(documents)
      .set({ placedChannel: "carrier_pigeon" })
      .where(eq(documents.id, spec.id))
      .catch((e) => {
        err = e;
      });
    expect(pgError(err)).toMatchObject({ code: "23514", constraint_name: "documents_placed_channel_valid" });
  });
});

// ── ac-16 / ac-11: the seed backfill ──────────────────────────────────────────

describe("spec-455 ac-16 / ac-11: the seed backfill (0163, re-seeded by 0165)", () => {
  let memexA: string;
  let memexB: string;
  /** memexA's Specs in the order 0163 then 0165 must produce: newest first per band. */
  let expectedA: string[];
  /** memexA's Specs in the order 0163 ALONE produced: oldest first per band. */
  let oldestFirstA: string[];
  let expectedB: string[];
  let nonSpecId: string;
  let doneIds: string[];
  let verifyIds: string[];
  /** A Spec a user drags between 0163 and 0165 (int ran 0163 first). */
  let draggedId: string;

  beforeAll(async () => {
    memexA = await newMemex("bk16a");
    memexB = await newMemex("bk16b");

    // Inserted deliberately OUT of the expected order, with controlled created_at, so
    // neither insertion order nor the trigger's keys can pass for the seed.
    const s = async (status: string, created: number, archived = false) =>
      (await insertDoc(memexA, { status, createdAt: day(created), archivedAt: archived ? day(90) : null })).id;
    const draftNew = await s("draft", 40);
    const buildOld = await s("build", 3);
    const verifyNew = await s("verify", 30);
    // Legacy statuses: the board shows review in Specify and implementation in Build, so
    // 0165 seeds them in those bands; a status no column shows goes after draft.
    const review = await s("review", 1);
    const implementation = await s("implementation", 60);
    const approved = await s("approved", 8);
    const doneNew = await s("done", 20);
    const specifyOld = await s("specify", 2);
    const draftOld = await s("draft", 5);
    const buildArchived = await s("build", 1, true); // archived, oldest in its band
    const verifyOld = await s("verify", 4);
    const doneOld = await s("done", 6);
    const specifyNew = await s("specify", 10);
    const buildNew = await s("build", 50);
    // Two drafts created at the same instant: the tie breaks on id, ascending.
    const tieIds = [await s("draft", 7), await s("draft", 7)].sort();
    nonSpecId = (await insertDoc(memexA, { docType: "document", createdAt: day(0) })).id;

    expectedA = [
      doneNew, doneOld,
      verifyNew, verifyOld,
      implementation, buildNew, buildOld, buildArchived,
      specifyNew, specifyOld, review,
      draftNew, ...tieIds, draftOld,
      approved,
    ];
    // 0163 put every status outside the five after draft, oldest first.
    oldestFirstA = [
      doneOld, doneNew,
      verifyOld, verifyNew,
      buildArchived, buildOld, buildNew,
      specifyOld, specifyNew,
      draftOld, ...tieIds, draftNew,
      review, approved, implementation,
    ];
    doneIds = [doneNew, doneOld];
    verifyIds = [verifyNew, verifyOld];
    draggedId = buildOld;

    const b1 = (await insertDoc(memexB, { status: "draft", createdAt: day(1) })).id;
    const b0 = (await insertDoc(memexB, { status: "done", createdAt: day(9) })).id;
    const b2 = (await insertDoc(memexB, { status: "draft", createdAt: day(2) })).id;
    expectedB = [b0, b2, b1];
  });

  async function boardOf(tx: Tx, memexId: string) {
    return (await tx.execute(sql`
      SELECT id, board_key AS "boardKey", status,
             placed_by_user_id AS "placedByUserId", placed_by_name AS "placedByName",
             placed_at AS "placedAt", placed_channel AS "placedChannel"
        FROM documents
       WHERE memex_id = ${memexId} AND doc_type = 'spec'
       ORDER BY board_key, id`)) as unknown as Array<{
      id: string;
      boardKey: string;
      status: string;
      placedByUserId: string | null;
      placedByName: string | null;
      placedAt: string | null;
      placedChannel: string | null;
    }>;
  }

  async function runSeed0163(tx: Tx) {
    await tx.execute(sql.raw(SEED_GUARD()));
    await tx.execute(sql.raw(SEED_UPDATE()));
  }

  async function runReseed0165(tx: Tx) {
    await tx.execute(sql.raw(RESEED_GUARD()));
    await tx.execute(sql.raw(RESEED_LOCK()));
    await tx.execute(sql.raw(RESEED_UPDATE()));
  }

  /** What every database runs: 0163's seed, then 0165's re-seed. */
  async function runSeed(tx: Tx) {
    await runSeed0163(tx);
    await runReseed0165(tx);
  }

  it("0163 alone seeded each band oldest first — the reversed board 0165 corrects", async () => {
    tagAc(AC(16));
    await inRolledBackTx(async (tx) => {
      await runSeed0163(tx);
      expect((await boardOf(tx, memexA)).map((r) => r.id)).toEqual(oldestFirstA);
    });
  });

  it("0163 then 0165: bands done, verify, build, specify, draft, NEWEST first, ties by id, archived included, per Memex", async () => {
    tagAc(AC(16));
    tagAc(AC(11));
    await inRolledBackTx(async (tx) => {
      await runSeed(tx);
      const a = await boardOf(tx, memexA);
      expect(a.map((r) => r.id)).toEqual(expectedA);
      const b = await boardOf(tx, memexB);
      expect(b.map((r) => r.id)).toEqual(expectedB);

      // Every Spec keyed with boardSeedKey(n), n = 1.. restarting per Memex.
      expect(a.map((r) => r.boardKey)).toEqual(expectedA.map((_, i) => boardSeedKey(i + 1)));
      expect(b.map((r) => r.boardKey)).toEqual(expectedB.map((_, i) => boardSeedKey(i + 1)));

      // Non-Spec documents are untouched.
      const [doc] = (await tx.execute(
        sql`SELECT board_key FROM documents WHERE id = ${nonSpecId}`,
      )) as unknown as Array<{ board_key: string | null }>;
      expect(doc.board_key).toBeNull();
    });
  });

  it("0165 alone (whatever order it starts from) gives the same newest-first board", async () => {
    tagAc(AC(16));
    await inRolledBackTx(async (tx) => {
      await runReseed0165(tx);
      const a = await boardOf(tx, memexA);
      expect(a.map((r) => r.id)).toEqual(expectedA);
      expect(a.map((r) => r.boardKey)).toEqual(expectedA.map((_, i) => boardSeedKey(i + 1)));
    });
  });

  it("a Spec placed between 0163 and 0165 is re-seeded, and its placement attribution cleared", async () => {
    tagAc(AC(16));
    await inRolledBackTx(async (tx) => {
      await runSeed0163(tx);
      // A drag on int after 0163: the top of the board, with the placer recorded.
      await tx.execute(sql`
        UPDATE documents
           SET board_key = '0001V', placed_by_user_id = gen_random_uuid(), placed_by_name = 'Placer',
               placed_at = now(), placed_channel = 'rest_ui'
         WHERE id = ${draggedId}`);
      expect((await boardOf(tx, memexA))[0].id).toBe(draggedId);

      await runReseed0165(tx);
      const a = await boardOf(tx, memexA);
      expect(a.map((r) => r.id)).toEqual(expectedA);
      const dragged = a.find((r) => r.id === draggedId)!;
      expect(dragged.boardKey).toBe(boardSeedKey(expectedA.indexOf(draggedId) + 1));
      // The position is now system-assigned: nobody placed it there.
      for (const row of a) {
        expect(row, row.id).toMatchObject({
          placedByUserId: null,
          placedByName: null,
          placedAt: null,
          placedChannel: null,
        });
      }
    });
  });

  it("0165's key expression is 0163's, character for character", () => {
    tagAc(AC(16));
    const exprOf = (update: string) => {
      const start = update.indexOf('SET "board_key" =') + 'SET "board_key" ='.length;
      const end = update.indexOf("'V'", start) + "'V'".length;
      return update.slice(start, end).replace(/\s+/g, " ").trim();
    };
    expect(exprOf(RESEED_UPDATE())).toBe(exprOf(SEED_UPDATE()));
    expect(exprOf(RESEED_UPDATE())).toContain("7388168");
    expect(RESEED_UPDATE()).toMatch(/"created_at" DESC,\s*"id"/);
    expect(RESEED_GUARD()).toMatch(/count\(\*\) >= 7388168/);
  });

  it("locks every Spec row in id order before the re-seed writes them — placement's lock order", () => {
    tagAc(AC(16));
    const lock = RESEED_LOCK();
    // NO KEY UPDATE: id-ordered like placement, without blocking FK KEY SHARE checks.
    expect(lock).toMatch(/"doc_type" = 'spec' ORDER BY "id" FOR NO KEY UPDATE/);
    const statements = migrationStatements(MIGRATION_0165);
    expect(statements.indexOf(lock)).toBeGreaterThanOrEqual(0);
    expect(statements.indexOf(lock)).toBeLessThan(statements.indexOf(RESEED_UPDATE()));
    // board-placement.ts takes its row locks the same way.
    const placement = readFileSync(resolve(__dirname, "../services/board-placement.ts"), "utf8");
    expect(placement).toMatch(/ORDER BY id\s+FOR NO KEY UPDATE/);
  });

  it("the SQL order (ORDER BY board_key, id) is compareBoardOrder's order", async () => {
    tagAc(AC(16));
    await inRolledBackTx(async (tx) => {
      await runSeed(tx);
      const rows = await boardOf(tx, memexA);
      const sorted = [...rows].reverse().sort(compareBoardOrder);
      expect(sorted.map((r) => r.id)).toEqual(rows.map((r) => r.id));
    });
  });

  it("the generator accepts every seeded key and can insert between any two adjacent seeds", async () => {
    tagAc(AC(16));
    await inRolledBackTx(async (tx) => {
      await runSeed(tx);
      const keys = (await boardOf(tx, memexA)).map((r) => r.boardKey);
      expect(() => keyBetween(null, keys[0])).not.toThrow();
      expect(keyBetween(keys[keys.length - 1], null) > keys[keys.length - 1]).toBe(true);
      for (let i = 0; i + 1 < keys.length; i++) {
        const mid = keyBetween(keys[i], keys[i + 1]);
        expect(mid > keys[i] && mid < keys[i + 1], `${keys[i]} < ${mid} < ${keys[i + 1]}`).toBe(true);
        expect(mid.length).toBeLessThanOrEqual(5);
      }
    });
  });

  it("the seed expression equals boardSeedKey(n) at every digit boundary", async () => {
    tagAc(AC(16));
    const update = SEED_UPDATE();
    const expr = update.slice(update.indexOf('SET "board_key" =') + 'SET "board_key" ='.length, update.indexOf("\nFROM ("));
    const ns = [0, 1, 30, 31, 61, 62, 63, 3843, 3844, 3845, 238327, 238328, 238329, 7388166, 7388167];
    const rows = (await db.execute(sql`
      SELECT seed.n::bigint AS n, ${sql.raw(expr)} AS key
        FROM (SELECT unnest(ARRAY[${sql.raw(ns.join(","))}]::bigint[]) AS n) AS seed`)) as unknown as Array<{
      n: string;
      key: string;
    }>;
    expect(rows.map((r) => r.key)).toEqual(ns.map((n) => boardSeedKey(n)));
  });

  it("ac-11: a Spec reopened from Done returns to the top of Verify", async () => {
    tagAc(AC(11));
    await inRolledBackTx(async (tx) => {
      await runSeed(tx);
      // Reopen the most recently created done Spec — the TOP of the Done band, the one
      // furthest from Verify: a status change never touches the key, and every done key
      // sorts before every verify key.
      const reopened = doneIds[0];
      await tx.execute(sql`UPDATE documents SET status = 'verify' WHERE id = ${reopened}`);
      const verifyColumn = (await boardOf(tx, memexA)).filter((r) => r.status === "verify");
      expect(verifyColumn.map((r) => r.id)).toEqual([reopened, ...verifyIds]);
    });
  });

  it("seeds start mid-space, and the guard refuses a seed past 31·62³ rather than wrapping", () => {
    tagAc(AC(16));
    expect(boardSeedKey(1)).toBe("V001V");
    const guard = SEED_GUARD();
    expect(guard).toMatch(/count\(\*\) >= 7388168/);
    expect(guard).toMatch(/RAISE EXCEPTION/);
    expect(7388168).toBe(31 * 62 ** 3);
    expect(() => boardSeedKey(7388168)).toThrow(RangeError);
  });
});

// ── ac-7 / ac-17 / ac-25: the insert trigger, move_doc ─────────────────────────
//
// The SQL key functions' parity with @memex/shared is proven in
// board-key-sql-parity.spec-455.integration.test.ts.

/** A Memex's Specs in board order (key, then id). */
async function boardRows(memexId: string, tx: Tx | typeof db = db) {
  return (await tx.execute(sql`
    SELECT id, board_key AS "boardKey", status
      FROM documents
     WHERE memex_id = ${memexId} AND doc_type = 'spec'
     ORDER BY board_key, id`)) as unknown as Array<{ id: string; boardKey: string; status: string }>;
}

/** A board seeded the way 0165 leaves one: bands done → draft, archived Specs in it. */
async function seededBoard(prefix: string, bands: ReadonlyArray<readonly [string, number]>) {
  const memexId = await newMemex(prefix);
  let n = 1;
  for (const [status, count] of bands) {
    for (let i = 0; i < count; i++) {
      await insertDoc(memexId, { status, boardKey: boardSeedKey(n), archivedAt: i === 1 ? day(9) : null });
      n += 1;
    }
  }
  return memexId;
}

/** The statuses the board shows in one column (the UI's columnOf). */
const COLUMN: Record<string, readonly string[]> = {
  specify: ["specify", "review"],
  review: ["specify", "review"],
  build: ["build", "implementation"],
  implementation: ["build", "implementation"],
};
const sameColumn = (a: string, b: string) => (COLUMN[a] ?? [a]).includes(b);

/**
 * Insert a key-less Spec in `status` and assert dec-5: it sorts before every Spec of
 * its column and after every Spec that preceded that column's first Spec — the board
 * before it is unchanged, with the new Spec spliced in directly above the first one —
 * and its key is keyBelow(P, F).
 */
async function expectTopOfColumn(memexId: string, status: string) {
  const before = await boardRows(memexId);
  const first = before.findIndex((r) => sameColumn(status, r.status));
  expect(first, `the board already has a Spec in ${status}'s column`).toBeGreaterThanOrEqual(0);
  const created = await insertDoc(memexId, { status });
  const after = await boardRows(memexId);
  expect(after.map((r) => r.id)).toEqual([
    ...before.slice(0, first).map((r) => r.id),
    created.id,
    ...before.slice(first).map((r) => r.id),
  ]);
  expect(created.boardKey).toBe(keyBelow(first === 0 ? null : before[first - 1].boardKey, before[first].boardKey));
  return created;
}

type Notice = { severity?: string; message?: string };
type Client = ReturnType<typeof postgres>;

/** Run `body` with a connection of its own that records every NOTICE / WARNING. */
async function withNotices(body: (client: Client, notices: Notice[]) => Promise<void>): Promise<void> {
  const notices: Notice[] = [];
  const client = postgres(process.env.DATABASE_URL as string, {
    max: 1,
    onnotice: (n) => notices.push(n as Notice),
  });
  try {
    await body(client, notices);
  } finally {
    await client.end({ timeout: 2 });
  }
}

/** A key-less Spec inserted on `client`, so its trigger's notices reach that client. */
async function insertVia(client: Client, memexId: string, status: string) {
  handleSeq += 1;
  const [row] = await client<Array<{ id: string; board_key: string }>>`
    INSERT INTO documents (memex_id, handle, title, doc_type, status)
    VALUES (${memexId}, ${`spec-${100000 + handleSeq}`}, ${`board-key fixture ${handleSeq}`}, 'spec', ${status})
    RETURNING id, board_key`;
  return row;
}

/**
 * Create a Draft `cycles` times, advancing it to Specify when `advance(i)` says so, and
 * check after every insert that the new Spec tops Draft: it is the first Draft Spec and
 * exactly the Specs that preceded the previous first Draft precede it (compaction keeps
 * the order, so that count is stable). Counts compactions and warnings from notices.
 */
async function runPattern(memexId: string, cycles: number, advance: (i: number) => boolean) {
  const breaks: string[] = [];
  let maxLength = 0;
  let compactions = 0;
  let warnings = 0;
  await withNotices(async (client, notices) => {
    for (let i = 1; i <= cycles; i++) {
      const [{ ahead }] = await client<Array<{ ahead: number }>>`
        SELECT count(*)::int AS ahead FROM documents d
         WHERE d.memex_id = ${memexId} AND d.doc_type = 'spec'
           AND (d.board_key, d.id) < (
             SELECT board_key, id FROM documents
              WHERE memex_id = ${memexId} AND doc_type = 'spec' AND status = 'draft'
              ORDER BY board_key, id LIMIT 1)`;
      const row = await insertVia(client, memexId, "draft");
      const [{ rank, first }] = await client<Array<{ rank: number; first: string }>>`
        SELECT (SELECT count(*)::int FROM documents
                 WHERE memex_id = ${memexId} AND doc_type = 'spec'
                   AND (board_key, id) < (${row.board_key}::text COLLATE "C", ${row.id}::uuid)) AS rank,
               (SELECT id FROM documents
                 WHERE memex_id = ${memexId} AND doc_type = 'spec' AND status = 'draft'
                 ORDER BY board_key, id LIMIT 1) AS first`;
      if (first !== row.id || rank !== ahead) breaks.push(`#${i}: rank ${rank} (expected ${ahead}), first ${first}`);
      maxLength = Math.max(maxLength, row.board_key.length);
      if (advance(i)) await client`UPDATE documents SET status = 'specify' WHERE id = ${row.id}`;
    }
    compactions = notices.filter((n) => /compacted \d+ Spec keys/.test(n.message ?? "")).length;
    warnings = notices.filter((n) => n.severity === "WARNING").length;
  });
  return { breaks, maxLength, compactions, warnings };
}

const SEEDED_BANDS = [
  ["done", 3],
  ["verify", 2],
  ["build", 3],
  ["specify", 3],
  ["draft", 4],
] as const;

describe("spec-455 ac-7 / ac-25 / ac-17: a new Spec lands at the top of its own column (dec-5)", () => {
  it("a new Draft Spec lands before every Draft Spec and after every Spec that preceded the first Draft", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    tagAc(AC(17));
    const memexId = await seededBoard("bk7d", SEEDED_BANDS);
    const created = await expectTopOfColumn(memexId, "draft");
    expect(created.boardKey).toBe(keyBelow(boardSeedKey(11), boardSeedKey(12)));
    // And the next one tops the column again, above the one just created.
    const next = await expectTopOfColumn(memexId, "draft");
    expect(next.boardKey).toBe(keyBelow(boardSeedKey(11), created.boardKey!));
  });

  it("the same for Specify", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    tagAc(AC(17));
    const memexId = await seededBoard("bk7s", SEEDED_BANDS);
    const created = await expectTopOfColumn(memexId, "specify");
    expect(created.boardKey).toBe(keyBelow(boardSeedKey(8), boardSeedKey(9)));
  });

  it("1,500 new Drafts one after another: every one tops Draft, and keys stay at most 30 characters", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    // Bisecting the gap above Draft hit the 256 cap at about 1,260 creations, after
    // which every new Spec silently took the bottom key. Leaning toward F spends one
    // width per ~61 creations: 1,500 need at most 6 + ceil((1500 − 61) / 61) = 30.
    const memexId = await seededBoard("bk7g", SEEDED_BANDS);
    const p = boardSeedKey(11);
    const n = 1500;
    const created: string[] = [];
    await db.transaction(async (tx) => {
      for (let i = 0; i < n; i++) created.push((await insertDoc(memexId, { status: "draft" }, tx)).boardKey!);
    });
    // Each new Spec is the new top of Draft: strictly below the previous top, above P.
    const breaks = created.flatMap((k, i) => {
      const prevTop = i === 0 ? boardSeedKey(12) : created[i - 1];
      return k < prevTop && k > p ? [] : [`#${i + 1}: ${p} < ${k} < ${prevTop}`];
    });
    expect(breaks).toEqual([]);
    const longest = Math.max(...created.map((k) => k.length));
    expect(longest).toBeLessThanOrEqual(6 + Math.ceil((n - 61) / 61));
    // The column reads newest first, the seeded Drafts below every new one.
    const drafts = (await boardRows(memexId)).filter((r) => r.status === "draft").map((r) => r.boardKey);
    expect(drafts.slice(0, n)).toEqual([...created].reverse());
  }, 120_000);

  it("an archived Spec at the top of its band still counts as F: the new Spec lands above it", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    const memexId = await newMemex("bk7a");
    await insertDoc(memexId, { status: "specify", boardKey: "M" });
    const archivedTop = await insertDoc(memexId, { status: "draft", boardKey: "P", archivedAt: day(4) });
    await insertDoc(memexId, { status: "draft", boardKey: "T" });
    const created = await insertDoc(memexId, { status: "draft" });
    expect(created.boardKey).toBe(keyBelow("M", "P"));
    const order = (await boardRows(memexId)).map((r) => r.id);
    expect(order.indexOf(created.id)).toBe(order.indexOf(archivedTop.id) - 1);
  });

  it("legacy statuses share their board column: review tops Specify, implementation tops Build", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    const memexId = await newMemex("bk7l");
    await insertDoc(memexId, { status: "done", boardKey: "D" });
    await insertDoc(memexId, { status: "implementation", boardKey: "H" });
    await insertDoc(memexId, { status: "build", boardKey: "J" });
    await insertDoc(memexId, { status: "review", boardKey: "N" });
    await insertDoc(memexId, { status: "specify", boardKey: "Q" });
    await insertDoc(memexId, { status: "draft", boardKey: "X" });
    // A new Specify Spec tops the column whose first card is a review Spec.
    expect((await expectTopOfColumn(memexId, "specify")).boardKey).toBe(keyBelow("J", "N"));
    // A new review Spec lands at the same place: the top of that same column.
    const review = await expectTopOfColumn(memexId, "review");
    expect(review.boardKey! < "N").toBe(true);
    // A new Build Spec tops the column whose first card is an implementation Spec.
    expect((await expectTopOfColumn(memexId, "build")).boardKey).toBe(keyBelow("D", "H"));
  });

  it("columns interleaved by drags: P is whatever Spec precedes F, of any phase", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    const memexId = await newMemex("bk7i");
    // build, draft, build, draft — a draft Spec was dragged between two build Specs.
    const keys = ["F", "M", "T", "X"];
    const statuses = ["build", "draft", "build", "draft"];
    for (let i = 0; i < keys.length; i++) await insertDoc(memexId, { status: statuses[i], boardKey: keys[i] });
    const draft = await expectTopOfColumn(memexId, "draft");
    expect(draft.boardKey).toBe(keyBelow("F", "M"));
    // The first build Spec is first on the board: P is null.
    const build = await expectTopOfColumn(memexId, "build");
    expect(build.boardKey).toBe(keyBelow(null, "F"));
  });

  it("a Spec in an empty column takes the bottom key — after every key in its Memex, archived included, and only its own Memex", async () => {
    tagAc(AC(17));
    tagAc(AC(7));
    const memexId = await newMemex("bk17");
    const other = await newMemex("bk17o");
    await insertDoc(other, { status: "draft", boardKey: "zzzzzzzzV" }); // a larger key in ANOTHER Memex
    await insertDoc(other, { status: "draft", boardKey: "0000V" }); // and a smaller Draft one
    const keys = ["0001V", "A", "zz", "zzy"];
    for (const k of keys) await insertDoc(memexId, { status: "build", boardKey: k });
    await insertDoc(memexId, { status: "verify", boardKey: "zzzA", archivedAt: day(3) });

    // No Draft Spec in this Memex: the bottom key.
    const next = await insertDoc(memexId, { status: "draft" });
    expect(next.boardKey).toBe(keyBetween("zzzA", null));
    expect(next.boardKey! > "zzzA").toBe(true);
    expect(next.boardKey! < "zzzzzzzzV").toBe(true);

    // Draft now has a Spec: the next Draft Spec tops that column, directly after the
    // archived verify Spec that precedes it.
    const after = await insertDoc(memexId, { status: "draft" });
    expect(after.boardKey).toBe(keyBelow("zzzA", next.boardKey!));
  });

  it("an empty Memex's first Spec gets keyBetween(null, null); non-Specs don't count", async () => {
    tagAc(AC(17));
    tagAc(AC(7));
    const memexId = await newMemex("bk17e");
    await insertDoc(memexId, { docType: "document" });
    const first = await insertDoc(memexId);
    expect(first.boardKey).toBe(keyBetween(null, null));
  });

  it("a tie at F still inserts, and the new Spec still tops its column: it takes the gap below the tied key", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    const memexId = await newMemex("bk7t");
    const lowId = "00000000-0000-4000-8000-000000000001";
    const highId = "ffffffff-ffff-4fff-8fff-fffffffffffe";
    await insertDoc(memexId, { status: "done", boardKey: "A" });
    // A build Spec tied with the first Draft Spec, and before it by id: P.key = F.key.
    await insertDoc(memexId, { status: "build", boardKey: "M", id: lowId });
    const f = await insertDoc(memexId, { status: "draft", boardKey: "M", id: highId });
    await insertDoc(memexId, { status: "draft", boardKey: "T" });

    const created = await insertDoc(memexId, { status: "draft" });
    expect(created.boardKey).toBe(keyBelow("A", "M"));
    const drafts = (await boardRows(memexId)).filter((r) => r.status === "draft").map((r) => r.id);
    expect(drafts[0]).toBe(created.id);
    expect(drafts[1]).toBe(f.id);

    // Tied with nothing below it: the gap before the tied key.
    const lone = await newMemex("bk7u");
    await insertDoc(lone, { status: "build", boardKey: "M", id: "00000000-0000-4000-8000-000000000002" });
    await insertDoc(lone, { status: "draft", boardKey: "M", id: "ffffffff-ffff-4fff-8fff-fffffffffffd" });
    expect((await insertDoc(lone, { status: "draft" })).boardKey).toBe(keyBelow(null, "M"));
  });

  it("where no key of 256 characters fits above F, the trigger compacts the Memex and still tops the column", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    await withNotices(async (client, notices) => {
      const memexId = await newMemex("bk7c");
      const p = `A${"z".repeat(255)}`;
      await insertDoc(memexId, { status: "build", boardKey: p });
      await insertDoc(memexId, { status: "draft", boardKey: "B" });
      await insertDoc(memexId, { status: "draft", boardKey: "C" });
      expect(() => keyBelow(p, "B")).toThrow(RangeError);
      const row = await insertVia(client, memexId, "draft");
      // Compacted to seeds 1..3 (build, B, C), then the top of Draft above seed 2.
      expect(row.board_key).toBe(keyBelow(boardSeedKey(1), boardSeedKey(2)));
      expect((await boardRows(memexId)).map((r) => r.boardKey)).toEqual([
        boardSeedKey(1),
        row.board_key,
        boardSeedKey(2),
        boardSeedKey(3),
      ]);
      expect(notices.some((n) => n.severity === "NOTICE" && /compacted 3 Spec keys/.test(n.message ?? ""))).toBe(true);
      expect(notices.filter((n) => n.severity === "WARNING")).toEqual([]);

      // The same from the open end: F is first on the board and has no 256-wide step down.
      const floor = await newMemex("bk7f");
      const f = `${"0".repeat(255)}1`;
      await insertDoc(floor, { status: "draft", boardKey: f });
      await insertDoc(floor, { status: "draft", boardKey: "C" });
      expect(() => keyBelow(null, f)).toThrow(RangeError);
      expect((await insertDoc(floor, { status: "draft" })).boardKey).toBe(keyBelow(null, boardSeedKey(1)));
    });
  });

  it("past 64 characters (placement's headroom) the trigger compacts, so a stored key never passes it", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    await withNotices(async (client, notices) => {
      const memexId = await newMemex("bk7h");
      // P and F 64 characters apart by one unit: the top of Draft would need 65.
      const p = `V${"0".repeat(62)}1`;
      const f = `V${"0".repeat(62)}2`;
      expect(keyBelow(p, f).length).toBe(65);
      await insertDoc(memexId, { status: "build", boardKey: p });
      await insertDoc(memexId, { status: "draft", boardKey: f });
      const row = await insertVia(client, memexId, "draft");
      expect(row.board_key).toBe(keyBelow(boardSeedKey(1), boardSeedKey(2)));
      expect(notices.some((n) => /compacted 2 Spec keys in memex .* needed 65 characters/.test(n.message ?? ""))).toBe(
        true,
      );
    });
  });

  it("when a Spec row is locked, compaction is deferred: the insert never waits, falls back to the bottom, and WARNS", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    await withNotices(async (client, notices) => {
      const memexId = await newMemex("bk7w");
      const p = `A${"z".repeat(255)}`;
      const locked = await insertDoc(memexId, { status: "build", boardKey: p });
      await insertDoc(memexId, { status: "draft", boardKey: "B" });
      await insertDoc(memexId, { status: "draft", boardKey: "C" });
      // A placement (or anything) holding one Spec row of this Memex.
      const holder = postgres(process.env.DATABASE_URL as string, { max: 1, onnotice: () => {} });
      try {
        await holder`BEGIN`;
        await holder`SELECT id FROM documents WHERE id = ${locked.id} FOR NO KEY UPDATE`;
        const started = Date.now();
        const row = await insertVia(client, memexId, "draft");
        expect(Date.now() - started).toBeLessThan(5_000); // NOWAIT, not lock_timeout
        expect(row.board_key).toBe(keyBetween("C", null));
        expect(notices.some((n) => /compaction of memex .* deferred/.test(n.message ?? ""))).toBe(true);
        const warning = notices.find((n) => n.severity === "WARNING" && /spec-455 board key/.test(n.message ?? ""));
        expect(warning?.message).toContain(memexId);
        expect(warning?.message).toContain("F: 1 characters, P: 256 characters");
      } finally {
        await holder`ROLLBACK`;
        await holder.end({ timeout: 2 });
      }
      // Released: the next insert compacts and tops Draft.
      const next = await insertVia(client, memexId, "draft");
      const drafts = (await boardRows(memexId)).filter((r) => r.status === "draft");
      expect(drafts[0].id).toBe(next.id);
      expect(next.board_key.length).toBe(5);
    });
  });

  it("create-then-advance, 1,000 cycles: every new Spec tops Draft, keys stay within 64, no bottom fallback", async () => {
    tagAc(AC(7));
    tagAc(AC(17));
    tagAc(AC(25));
    // A phase move never changes a key, so the Spec just advanced to Specify becomes the
    // next P with no room left under F: without compaction the key grows a character per
    // cycle and hits the 256 cap at about 252 Specs.
    const memexId = await seededBoard("bkcta", SEEDED_BANDS);
    const run = await runPattern(memexId, 1000, () => true);
    expect(run.breaks).toEqual([]);
    expect(run.warnings).toBe(0);
    expect(run.maxLength).toBeLessThanOrEqual(64);
    // One compaction per ~60 cycles (a key grows from 5 to 65 characters in between).
    expect(run.compactions).toBeGreaterThanOrEqual(14);
    expect(run.compactions).toBeLessThanOrEqual(20);
  }, 180_000);

  it("create three, advance the newest, 1,000 cycles: the same", async () => {
    tagAc(AC(7));
    tagAc(AC(17));
    tagAc(AC(25));
    const memexId = await seededBoard("bkct3", SEEDED_BANDS);
    const run = await runPattern(memexId, 1000, (i) => i % 3 === 0);
    expect(run.breaks).toEqual([]);
    expect(run.warnings).toBe(0);
    expect(run.maxLength).toBeLessThanOrEqual(64);
    expect(run.compactions).toBeGreaterThanOrEqual(1);
    expect(run.compactions).toBeLessThanOrEqual(20);
  }, 180_000);

  it("board_key_compact keeps the exact board order, rewrites only that Memex's keys, and touches no placed_*", async () => {
    tagAc(AC(17));
    tagAc(AC(25));
    const memexId = await newMemex("bkcmp");
    const other = await newMemex("bkcmo");
    // Long keys, a tie broken by id, an archived Spec, a placed Spec, a non-Spec doc.
    const tieLow = "00000000-0000-4000-8000-000000000003";
    const tieHigh = "ffffffff-ffff-4fff-8fff-fffffffffffc";
    await insertDoc(memexId, { status: "done", boardKey: `V${"k".repeat(120)}` });
    await insertDoc(memexId, { status: "build", boardKey: "Vl", id: tieHigh });
    await insertDoc(memexId, { status: "draft", boardKey: "Vl", id: tieLow });
    await insertDoc(memexId, { status: "verify", boardKey: "0000z", archivedAt: day(2) });
    const placed = await insertDoc(memexId, { status: "specify", boardKey: `y${"0".repeat(200)}1` });
    await db
      .update(documents)
      .set({ placedByName: "Placer", placedChannel: "mcp", placedAt: day(6) })
      .where(eq(documents.id, placed.id));
    const nonSpec = await insertDoc(memexId, { docType: "document" });
    await insertDoc(other, { status: "draft", boardKey: `Q${"r".repeat(80)}` });
    await insertDoc(other, { status: "draft", boardKey: "R" });

    const snapshot = async (m: string) =>
      (await db.execute(sql`
        SELECT id, board_key, placed_by_name, placed_channel, placed_at, status, title
          FROM documents WHERE memex_id = ${m} ORDER BY id`)) as unknown as Array<Record<string, unknown>>;
    const before = await boardRows(memexId);
    const otherBefore = await snapshot(other);
    const placedBefore = (await snapshot(memexId)).map(({ board_key: _k, ...rest }) => rest);

    const [{ n }] = (await db.execute(sql`SELECT board_key_compact(${memexId}::uuid) AS n`)) as unknown as Array<{
      n: number;
    }>;
    const after = await boardRows(memexId);
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    expect(after.map((r) => r.boardKey)).toEqual(before.map((_, i) => boardSeedKey(i + 1)));
    expect(n).toBe(before.length);
    expect((await snapshot(memexId)).map(({ board_key: _k, ...rest }) => rest)).toEqual(placedBefore);
    expect(await snapshot(other)).toEqual(otherBefore);
    // A non-Spec document is not on the board: it still has no key.
    expect(await keyOf(nonSpec.id)).toBeNull();
    // Already compact: nothing to write.
    const [again] = (await db.execute(sql`SELECT board_key_compact(${memexId}::uuid) AS n`)) as unknown as Array<{
      n: number;
    }>;
    expect(again.n).toBe(0);
  });

  it("the fallback catches ONLY 22023: any other error from the key function aborts the insert", async () => {
    tagAc(AC(25));
    const memexId = await newMemex("bk7x");
    await insertDoc(memexId, { status: "draft", boardKey: "T" });
    // Stand in a key function that fails some other way; WHEN OTHERS would swallow it
    // and quietly key the Spec at the bottom.
    let err: unknown;
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql.raw(`CREATE OR REPLACE FUNCTION board_key_below(lo text, hi text) RETURNS text
        LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp
        AS $f$ BEGIN RAISE EXCEPTION 'a defect, not the cap' USING ERRCODE = 'XX000'; END; $f$`));
      await tx.execute(sql`SAVEPOINT probe`);
      await insertDoc(memexId, { status: "draft" }, tx).catch((e) => {
        err = e;
      });
      await tx.execute(sql`ROLLBACK TO SAVEPOINT probe`);
    });
    expect(pgError(err).code).toBe("XX000");
  });

  it("keeps a key the insert supplies", async () => {
    tagAc(AC(17));
    const memexId = await newMemex("bk17k");
    await insertDoc(memexId, { boardKey: "zzz" });
    const explicit = await insertDoc(memexId, { boardKey: "0001V" });
    expect(explicit.boardKey).toBe("0001V");
  });

  // spec-664: the real create path starts a Spec in Specify (draft is a flag now).
  it("the real create path (createDocDraft) lands the new Spec at the top of Specify", async () => {
    tagAc(AC(17));
    tagAc(AC(7));
    const memexId = await newMemex("bk17c");
    await insertDoc(memexId, { status: "build", boardKey: "B" });
    await insertDoc(memexId, { status: "specify", boardKey: "Q" });
    await insertDoc(memexId, { status: "specify", boardKey: "R" });
    const created = await createDocDraft(memexId, "Created via the service", "Purpose", "spec");
    expect(await keyOf(created.id)).toBe(keyBelow("B", "Q"));
  });
});

describe("spec-455 ac-17: move_doc gives a moved Spec the destination's bottom key", () => {
  let source: string;
  let target: string;
  let emptyTarget: string;
  let userId: string;

  async function orgOf(memexId: string): Promise<string> {
    const [row] = await db
      .select({ orgId: namespaces.ownerOrgId })
      .from(memexes)
      .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
      .where(eq(memexes.id, memexId));
    return row.orgId!;
  }

  beforeAll(async () => {
    source = await newMemex("bkmvs");
    target = await newMemex("bkmvt");
    emptyTarget = await newMemex("bkmve");
    userId = (await upsertUserByEmail(`spec455-move-${Date.now()}@memex.ai`)).id;
    await db
      .insert(orgMemberships)
      .values(
        await Promise.all(
          [source, target, emptyTarget].map(async (m) => ({ userId, orgId: await orgOf(m), role: "member" })),
        ),
      )
      .onConflictDoNothing();
  });

  const ctx = () => ({ actorUserId: userId, actorName: "Mover", channel: "rest_ui" as const });

  it("lands after the target's largest key, and the source key is gone", async () => {
    tagAc(AC(17));
    tagAc(AC(7));
    // dec-5 changed where a NEW Spec lands, not a moved one: the moved Spec and the
    // target's Specs are all Drafts, so the top-of-column rule would give a different key.
    // The source key is LARGER than anything in the target, so keeping it, or computing
    // the bottom of the source, would both give a different answer.
    const moving = await insertDoc(source, { boardKey: "zzzzzzV" });
    await db
      .update(documents)
      .set({ placedByUserId: userId, placedByName: "Placer", placedAt: day(4), placedChannel: "rest_ui" })
      .where(eq(documents.id, moving.id));
    await insertDoc(source, { boardKey: "zzzzzzzzz1" });
    for (const k of ["0001V", "0002V", "y"]) await insertDoc(target, { boardKey: k });
    await insertDoc(target, { boardKey: "yz", archivedAt: day(2) });

    await moveDoc(source, moving.id, target, ctx());

    const [row] = await db
      .select({
        memexId: documents.memexId,
        boardKey: documents.boardKey,
        placedByUserId: documents.placedByUserId,
        placedByName: documents.placedByName,
        placedAt: documents.placedAt,
        placedChannel: documents.placedChannel,
      })
      .from(documents)
      .where(eq(documents.id, moving.id));
    expect(row.memexId).toBe(target);
    expect(row.boardKey).toBe(keyBetween("yz", null));
    expect(row.boardKey).not.toBe("zzzzzzV");
    // The system assigned this position in the target Memex: nobody placed it there.
    expect(row).toMatchObject({ placedByUserId: null, placedByName: null, placedAt: null, placedChannel: null });
  });

  it("into an empty Memex a Spec takes the empty board's key", async () => {
    tagAc(AC(17));
    const moving = await insertDoc(source, { boardKey: "M" });
    await moveDoc(source, moving.id, emptyTarget, ctx());
    expect(await keyOf(moving.id)).toBe(keyBetween(null, null));
  });

  it("a moved non-Spec document still has no key", async () => {
    tagAc(AC(17));
    const doc = await insertDoc(source, { docType: "document" });
    await moveDoc(source, doc.id, target, ctx());
    expect(await keyOf(doc.id)).toBeNull();
  });
});

// ── the revert ────────────────────────────────────────────────────────────────

describe("spec-455: the revert script undoes 0163 + 0164", () => {
  it("drops the columns, CHECKs, index, trigger and functions and restores 0094's move_doc", async () => {
    const revert = readFileSync(
      resolve(__dirname, "../../drizzle/reverts/0163_spec455_board_key.revert.sql"),
      "utf8",
    )
      .replace(/^\s*BEGIN\s*;/im, "")
      .replace(/COMMIT\s*;\s*$/im, "");
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql.raw(revert));
      const cols = (await tx.execute(sql`
        SELECT column_name FROM information_schema.columns
         WHERE table_name = 'documents'
           AND column_name IN ('board_key', 'placed_by_user_id', 'placed_by_name', 'placed_at', 'placed_channel')`)) as unknown as unknown[];
      expect(cols).toHaveLength(0);
      const leftovers = (await tx.execute(sql`
        SELECT 1 FROM pg_proc WHERE proname IN ('board_key_after', 'documents_assign_board_key')
        UNION ALL SELECT 1 FROM pg_trigger WHERE tgname = 'documents_assign_board_key'
        UNION ALL SELECT 1 FROM pg_indexes WHERE indexname = 'documents_spec_board_key_idx'`)) as unknown as unknown[];
      expect(leftovers).toHaveLength(0);
      const [fn] = (await tx.execute(
        sql`SELECT prosrc FROM pg_proc WHERE proname = 'move_doc'`,
      )) as unknown as Array<{ prosrc: string }>;
      expect(fn.prosrc).not.toContain("board_key");
      expect(fn.prosrc).toContain("SET memex_id = p_to_memex_id, handle = v_handle");
    });
  });

  it("restores move_doc exactly as 0094 defined it", () => {
    const moveDocBlock = (path: string) => {
      const text = readFileSync(resolve(__dirname, path), "utf8").replace(/\r\n/g, "\n");
      const start = text.indexOf("CREATE OR REPLACE FUNCTION move_doc(");
      const terminator = "\n$" + "$;"; // the dollar-quote close, spelled so no tool collapses "$$"
      const end = text.indexOf(terminator, start);
      expect(start, path).toBeGreaterThanOrEqual(0);
      expect(end, path).toBeGreaterThan(start);
      return text.slice(start, end + terminator.length);
    };
    const original = moveDocBlock("../../drizzle/0094_move_doc_function.sql");
    expect(original).toContain("SECURITY DEFINER");
    expect(moveDocBlock("../../drizzle/reverts/0163_spec455_board_key.revert.sql")).toBe(original);
  });

  it("bounds its lock waits like the migration does", () => {
    const revert = readFileSync(
      resolve(__dirname, "../../drizzle/reverts/0163_spec455_board_key.revert.sql"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(revert).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
  });
});

describe("spec-455: the revert script undoes 0165", () => {
  /** The `CREATE OR REPLACE FUNCTION documents_assign_board_key()` block of a file. */
  const triggerFnBlock = (path: string) => {
    const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
    const start = text.indexOf("CREATE OR REPLACE FUNCTION documents_assign_board_key()");
    const terminator = "\n$" + "$;";
    const end = text.indexOf(terminator, start);
    expect(start, path).toBeGreaterThanOrEqual(0);
    expect(end, path).toBeGreaterThan(start);
    return text.slice(start, end + terminator.length);
  };

  it("restores 0163's trigger function verbatim", () => {
    expect(triggerFnBlock(REVERT_0165)).toBe(triggerFnBlock(MIGRATION_0163));
    expect(triggerFnBlock(MIGRATION_0165)).not.toBe(triggerFnBlock(MIGRATION_0163));
  });

  it("drops the new functions, leaves every key and placement alone, and new Specs land at the bottom again", async () => {
    const revert = readFileSync(REVERT_0165, "utf8")
      .replace(/^\s*BEGIN\s*;/im, "")
      .replace(/COMMIT\s*;\s*$/im, "");
    const memexId = await newMemex("bkrv");
    await insertDoc(memexId, { status: "draft", boardKey: "V002V" });
    const dragged = await insertDoc(memexId, { status: "draft", boardKey: "V001V" });
    await db
      .update(documents)
      .set({ placedByName: "Placer", placedChannel: "rest_ui", placedAt: day(5) })
      .where(eq(documents.id, dragged.id));
    // Every key in the database, not just this Memex's: the revert must touch none.
    const allKeys = async (tx: Tx) =>
      JSON.stringify(
        await tx.execute(sql`
          SELECT id, board_key, placed_by_name, placed_channel FROM documents
           WHERE doc_type = 'spec' ORDER BY id`),
      );
    await inRolledBackTx(async (tx) => {
      const before = await allKeys(tx);
      await tx.execute(sql.raw(revert));
      const leftovers = (await tx.execute(sql`
        SELECT proname FROM pg_proc
         WHERE proname IN ('board_key_between', 'board_key_before', 'board_key_below',
                           'board_key_compact', 'board_key_lock_id')`)) as unknown as unknown[];
      expect(leftovers).toHaveLength(0);
      expect(await allKeys(tx)).toBe(before);
      // 0163's rule again: a new Draft Spec takes the bottom key, not the top of Draft.
      const added = await insertDoc(memexId, { status: "draft" }, tx);
      expect(added.boardKey).toBe(keyBetween("V002V", null));
    });
  });

  it("is ordered before 0163's revert in its own header, for the right reason", () => {
    const revert = readFileSync(REVERT_0165, "utf8").replace(/\r\n/g, "\n");
    expect(revert).toMatch(/BEFORE 0163's revert/);
    expect(revert).toMatch(/drops the board_key\s+--\s+column/);
    expect(revert).not.toMatch(/^UPDATE /m);
  });

  it("bounds its lock waits like the migration does", () => {
    const revert = readFileSync(REVERT_0165, "utf8").replace(/\r\n/g, "\n");
    expect(revert).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
  });

  it("drops board_key_compact under both signatures it has ever had", () => {
    const revert = readFileSync(REVERT_0165, "utf8").replace(/\r\n/g, "\n");
    expect(revert).toContain("DROP FUNCTION IF EXISTS board_key_compact(uuid, boolean);");
    expect(revert).toContain("DROP FUNCTION IF EXISTS board_key_compact(uuid);");
  });
});

describe("spec-455: 0165 leaves exactly one board_key_compact", () => {
  it("a database that applied an earlier draft (one-argument compact) ends with only the two-argument one", async () => {
    tagAc(AC(25));
    const statements = migrationStatements(MIGRATION_0165).filter((s) => /board_key_compact\(uuid\)|FUNCTION board_key_compact/.test(s));
    expect(statements[0]).toBe("DROP FUNCTION IF EXISTS board_key_compact(uuid);");
    await inRolledBackTx(async (tx) => {
      // An earlier draft of 0165 created board_key_compact(uuid).
      await tx.execute(sql.raw(`CREATE FUNCTION board_key_compact(p_memex_id uuid) RETURNS integer
        LANGUAGE sql AS $f$ SELECT 0 $f$`));
      for (const s of statements) await tx.execute(sql.raw(s));
      const sigs = (await tx.execute(sql`
        SELECT oid::regprocedure::text AS sig FROM pg_proc WHERE proname = 'board_key_compact'`)) as unknown as Array<{
        sig: string;
      }>;
      expect(sigs.map((r) => r.sig)).toEqual(["board_key_compact(uuid,boolean)"]);
    });
  });
});
