import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey, compareBoardOrder, keyBetween } from "@memex/shared";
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

afterAll(async () => {
  if (memexIds.length === 0) return;
  await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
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
                         'board_key_between', 'move_doc')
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
      "board_key_between",
      "documents_assign_board_key",
      "move_doc",
    ]);
    expect(byName.documents_assign_board_key.prosecdef).toBe(false);
    for (const pure of ["board_key_after", "board_key_before", "board_key_between"]) {
      expect(byName[pure].prosecdef, pure).toBe(false);
      expect(byName[pure].provolatile, `${pure} is IMMUTABLE`).toBe("i");
    }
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
    const legacy = await s("review", 1); // not a Spec phase: goes after the draft band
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
      buildNew, buildOld, buildArchived,
      specifyNew, specifyOld,
      draftNew, ...tieIds, draftOld,
      legacy,
    ];
    oldestFirstA = [
      doneOld, doneNew,
      verifyOld, verifyNew,
      buildArchived, buildOld, buildNew,
      specifyOld, specifyNew,
      draftOld, ...tieIds, draftNew,
      legacy,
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

// ── ac-17: the bottom key — board_key_after, the insert trigger, move_doc ──────

/** A deterministic PRNG (mulberry32) so the key corpus is the same every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function keyCorpus(): string[] {
  const edge = [
    "V", "1", "9", "A", "Z", "a", "y", "z", "zz", "zzz", "zy", "zzy", "z1", "zz1", "zzz1",
    "0000V", "0001V", "00zzV", "zzzzV", "01", "001", "0z", "A0B", "Zz", "zZ", "yz", "yzz",
    "z".repeat(254) + "y", "z".repeat(255), "z".repeat(200) + "0V", "y".repeat(256),
    // The carry and its trailing-'0'-to-'1' rule, and the all-'z' extension.
    "V001z", "V00zz", "Vzzzz", "0000z", "zzzzy", "zzzzz", "zzzzzz", "zzzzzzA",
    // Long keys: only the step prefix is stepped, so the result comes back short.
    `V${"k3Q".repeat(18)}`, "V".repeat(250) + "W", "V001VV", "zzzzzzzz" + "0".repeat(40) + "1",
  ];
  const rand = prng(455);
  const random: string[] = [];
  while (random.length < 400) {
    const len = 1 + Math.floor(rand() * 24);
    let k = "";
    // Leading z runs are what the walk branches on, so make them common.
    if (rand() < 0.4) k += "z".repeat(1 + Math.floor(rand() * 4));
    while (k.length < len) k += DIGITS[Math.floor(rand() * 62)];
    k = k.slice(0, len);
    if (k.endsWith("0")) k = k.slice(0, -1) + DIGITS[1 + Math.floor(rand() * 61)];
    random.push(k);
  }
  return [...edge, ...random];
}

async function sqlAfter(keys: string[]): Promise<Array<string>> {
  const rows = (await db.execute(sql`
    SELECT k.ord, board_key_after(k.key) AS after
      FROM unnest(ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]) WITH ORDINALITY AS k(key, ord)
     ORDER BY k.ord`)) as unknown as Array<{ after: string }>;
  return rows.map((r) => r.after);
}

async function sqlAfterError(key: string | null): Promise<string | undefined> {
  try {
    await db.execute(sql`SELECT board_key_after(${key}::text)`);
    return undefined;
  } catch (err) {
    return pgError(err).code;
  }
}

describe("spec-455 ac-17 / ac-25: board_key_after is keyBetween(k, null)", () => {
  it("equals keyBetween(k, null) over a few hundred valid keys, and 'V' for an empty board", async () => {
    tagAc(AC(17));
    tagAc(AC(25));
    const keys = keyCorpus();
    expect(keys.length).toBeGreaterThanOrEqual(400);
    expect(await sqlAfter(keys)).toEqual(keys.map((k) => keyBetween(k, null)));

    const [empty] = (await db.execute(sql`SELECT board_key_after(NULL) AS after`)) as unknown as Array<{
      after: string;
    }>;
    expect(empty.after).toBe(keyBetween(null, null));
  });

  it("refuses what keyBetween refuses: malformed keys, over-long keys, a result over 256", async () => {
    tagAc(AC(17));
    tagAc(AC(25));
    for (const bad of ["", "A0", "ab-c", "é", "z".repeat(257), "z".repeat(256)]) {
      expect(() => keyBetween(bad, null), JSON.stringify(bad)).toThrow(RangeError);
      expect(await sqlAfterError(bad), JSON.stringify(bad)).toBe("22023");
    }
  });
});

// ── ac-25: board_key_between (and board_key_before) are keyBetween ─────────────

type Pair = readonly [string | null, string | null];

const byBytes = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/** The TS answer for a pair, or "throws" where keyBetween throws a RangeError. */
function tsBetween([a, b]: Pair): string {
  try {
    return keyBetween(a, b);
  } catch (err) {
    if (err instanceof RangeError) return "throws";
    throw err;
  }
}

/**
 * The SQL/TS parity corpus of (a, b) pairs: null ends, ties, adjacent and seeded
 * random ordered pairs over the key corpus, prefix pairs, keys grown long by
 * repeated bisection, the 256-character cap from both sides, and the refusals —
 * out of order, malformed, over-long.
 */
function pairCorpus(): Pair[] {
  const keys = [...new Set(keyCorpus())].sort(byBytes);
  const pairs: Pair[] = [[null, null]];
  for (const k of keys) pairs.push([k, null], [null, k], [k, k]);
  for (let i = 0; i + 1 < keys.length; i++) pairs.push([keys[i], keys[i + 1]]);
  const rand = prng(25);
  for (let n = 0; n < 500; n++) {
    const i = Math.floor(rand() * keys.length);
    const j = Math.floor(rand() * keys.length);
    pairs.push([keys[Math.min(i, j)], keys[Math.max(i, j)]]);
    if (n < 60 && i !== j) pairs.push([keys[Math.max(i, j)], keys[Math.min(i, j)]]); // out of order
  }
  // Prefix pairs: a is a prefix of b, the adjacent-digit descents, the 'z' runs.
  for (const k of ["A", "V", "z", "zz", "0001V", "y", "Vz", "1"]) {
    for (const tail of ["1", "01", "001", "V", "z", "zz", "zzz1", "0z", "00001", "zzzzzzzzV"]) {
      pairs.push([k, k + tail]);
    }
  }
  pairs.push(["A", "B"], ["A", "B1"], ["Az", "B"], ["Azz", "B"], ["Azzz1", "B"], ["Y", "Z"], ["y", "z"], ["yz", "z"]);
  pairs.push(["0001", "0002"], ["1", "2"], ["0z", "1"], ["00001", "00002"], ["000001", "1"]);
  // Long keys grown the way a hot gap grows them: repeated drops at one spot.
  let lo = "V";
  let hi = "W";
  for (let n = 0; n < 1400; n++) {
    const mid = keyBetween(lo, hi);
    if (n % 2 === 0) hi = mid;
    else lo = mid;
    if (n % 37 === 0) pairs.push([lo, hi], [lo, null], [null, hi]);
    if (mid.length >= 250) break;
  }
  pairs.push([lo, hi], [hi, hi]);
  // The cap, reached from every path.
  const z255 = "z".repeat(255);
  pairs.push(
    ["A" + "z".repeat(254), "B"], // 256: fits
    ["A" + z255, "B"], // 257: refused
    ["z".repeat(256), "z".repeat(256)], // a tie at 256: k + 'V' is 257
    ["y".repeat(255), "y".repeat(255)], // a tie at 255: fits
    [null, "0".repeat(255) + "1"], // before the floor of a 256-wide prefix: 257
    [null, "0".repeat(254) + "1"], // ...of a 255-wide one: fits
    ["z".repeat(256), null], // after an all-z 256: 257
    ["y".repeat(256), "z".repeat(256)],
  );
  // Malformed and over-long, on either side.
  for (const bad of ["", "A0", "ab-c", "é", " ", "z".repeat(257)]) {
    pairs.push([bad, null], [null, bad], [bad, "V"], ["1", bad], [bad, bad]);
  }
  return pairs;
}

async function sqlBetween(pairs: Pair[]): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT board_key_between(p.a, p.b) AS k
      FROM unnest(
             ARRAY[${sql.join(pairs.map(([a]) => sql`${a}`), sql`, `)}]::text[],
             ARRAY[${sql.join(pairs.map(([, b]) => sql`${b}`), sql`, `)}]::text[]
           ) WITH ORDINALITY AS p(a, b, ord)
     ORDER BY p.ord`)) as unknown as Array<{ k: string }>;
  return rows.map((r) => r.k);
}

async function sqlBetweenError([a, b]: Pair): Promise<string | undefined> {
  try {
    await db.execute(sql`SELECT board_key_between(${a}::text, ${b}::text)`);
    return undefined;
  } catch (err) {
    return pgError(err).code;
  }
}

describe("spec-455 ac-25: board_key_between is keyBetween(a, b)", () => {
  const pairs = pairCorpus();
  const answered = pairs.filter((p) => tsBetween(p) !== "throws");
  const refused = pairs.filter((p) => tsBetween(p) === "throws");

  it("the corpus covers every path: both ends open, each end open, ties, gaps, the cap, refusals", () => {
    tagAc(AC(25));
    expect(answered.length).toBeGreaterThan(2000);
    expect(answered.some(([a, b]) => a === null && b === null)).toBe(true);
    expect(answered.some(([a, b]) => a !== null && a === b)).toBe(true);
    expect(answered.some(([a, b]) => a !== null && b !== null && b.startsWith(a) && a !== b)).toBe(true);
    expect(answered.some(([a, b]) => tsBetween([a, b]).length === 256)).toBe(true);
    expect(answered.some(([a, b]) => (a?.length ?? 0) > 200 && (b?.length ?? 0) > 200)).toBe(true);
    expect(refused.length).toBeGreaterThan(60);
  });

  it("returns exactly keyBetween(a, b) for every pair the TS answers", async () => {
    tagAc(AC(25));
    expect(await sqlBetween(answered)).toEqual(answered.map(tsBetween));
  });

  it("raises 22023 for every pair where keyBetween throws", async () => {
    tagAc(AC(25));
    const codes: Array<[Pair, string | undefined]> = [];
    for (const p of refused) codes.push([p, await sqlBetweenError(p)]);
    const wrong = codes.filter(([, code]) => code !== "22023");
    expect(wrong.map(([[a, b], code]) => `${JSON.stringify([a?.slice(0, 12), b?.slice(0, 12)])}: ${code}`)).toEqual([]);
  });

  it("board_key_before(k) is keyBetween(null, k), and 'V' for an empty board", async () => {
    tagAc(AC(25));
    const keys = keyCorpus();
    const rows = (await db.execute(sql`
      SELECT board_key_before(k.key) AS before
        FROM unnest(ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]) WITH ORDINALITY AS k(key, ord)
       ORDER BY k.ord`)) as unknown as Array<{ before: string }>;
    expect(rows.map((r) => r.before)).toEqual(keys.map((k) => tsBetween([null, k])));
    const [empty] = (await db.execute(sql`SELECT board_key_before(NULL) AS before`)) as unknown as Array<{
      before: string;
    }>;
    expect(empty.before).toBe(keyBetween(null, null));
  });
});

/** A Memex's Specs in board order (key, then id). */
async function boardRows(memexId: string) {
  return (await db.execute(sql`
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

/**
 * Insert a key-less Spec in `status` and assert dec-5: it sorts before every Spec of
 * its phase and after every Spec that preceded that phase's first Spec — the board
 * before it is unchanged, with the new Spec spliced in directly above the first one.
 */
async function expectTopOfColumn(memexId: string, status: string) {
  const before = await boardRows(memexId);
  const first = before.findIndex((r) => r.status === status);
  expect(first, `the board already has a ${status} Spec`).toBeGreaterThanOrEqual(0);
  const created = await insertDoc(memexId, { status });
  const after = await boardRows(memexId);
  expect(after.map((r) => r.id)).toEqual([
    ...before.slice(0, first).map((r) => r.id),
    created.id,
    ...before.slice(first).map((r) => r.id),
  ]);
  expect(created.boardKey).toBe(keyBetween(first === 0 ? null : before[first - 1].boardKey, before[first].boardKey));
  return created;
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
    expect(created.boardKey).toBe(keyBetween(boardSeedKey(11), boardSeedKey(12)));
    // And the next one tops the column again, above the one just created.
    const next = await expectTopOfColumn(memexId, "draft");
    expect(next.boardKey).toBe(keyBetween(boardSeedKey(11), created.boardKey));
  });

  it("the same for Specify", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    tagAc(AC(17));
    const memexId = await seededBoard("bk7s", SEEDED_BANDS);
    const created = await expectTopOfColumn(memexId, "specify");
    expect(created.boardKey).toBe(keyBetween(boardSeedKey(8), boardSeedKey(9)));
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
    expect(draft.boardKey).toBe(keyBetween("F", "M"));
    // The first build Spec is first on the board: P is null.
    const build = await expectTopOfColumn(memexId, "build");
    expect(build.boardKey).toBe(keyBetween(null, "F"));
  });

  it("a Spec in an empty phase takes the bottom key — after every key in its Memex, archived included, and only its own Memex", async () => {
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
    expect(after.boardKey).toBe(keyBetween("zzzA", next.boardKey));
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
    expect(() => keyBetween("M", "M")).not.toThrow(); // but it is AFTER "M", below F

    const created = await insertDoc(memexId, { status: "draft" });
    expect(created.boardKey).toBe(keyBetween("A", "M"));
    const drafts = (await boardRows(memexId)).filter((r) => r.status === "draft").map((r) => r.id);
    expect(drafts[0]).toBe(created.id);
    expect(drafts[1]).toBe(f.id);

    // Tied with nothing below it: the gap before the tied key.
    const lone = await newMemex("bk7u");
    await insertDoc(lone, { status: "build", boardKey: "M", id: "00000000-0000-4000-8000-000000000002" });
    await insertDoc(lone, { status: "draft", boardKey: "M", id: "ffffffff-ffff-4fff-8fff-fffffffffffd" });
    expect((await insertDoc(lone, { status: "draft" })).boardKey).toBe(keyBetween(null, "M"));
  });

  it("where the gap above F would pass 256 characters, the insert still succeeds with the bottom key", async () => {
    tagAc(AC(7));
    tagAc(AC(25));
    const memexId = await newMemex("bk7c");
    const p = "A" + "z".repeat(255);
    await insertDoc(memexId, { status: "build", boardKey: p });
    await insertDoc(memexId, { status: "draft", boardKey: "B" });
    await insertDoc(memexId, { status: "draft", boardKey: "C" });
    expect(() => keyBetween(p, "B")).toThrow(RangeError);
    const created = await insertDoc(memexId, { status: "draft" });
    expect(created.boardKey).toBe(keyBetween("C", null));

    // The same from the open end: F is first on the board and has no 256-wide prepend.
    const floor = await newMemex("bk7f");
    const f = "0".repeat(255) + "1";
    await insertDoc(floor, { status: "draft", boardKey: f });
    await insertDoc(floor, { status: "draft", boardKey: "C" });
    expect(() => keyBetween(null, f)).toThrow(RangeError);
    expect((await insertDoc(floor, { status: "draft" })).boardKey).toBe(keyBetween("C", null));
  });

  it("keeps a key the insert supplies", async () => {
    tagAc(AC(17));
    const memexId = await newMemex("bk17k");
    await insertDoc(memexId, { boardKey: "zzz" });
    const explicit = await insertDoc(memexId, { boardKey: "0001V" });
    expect(explicit.boardKey).toBe("0001V");
  });

  it("the real create path (createDocDraft) lands the new Spec at the top of Draft", async () => {
    tagAc(AC(17));
    tagAc(AC(7));
    const memexId = await newMemex("bk17c");
    await insertDoc(memexId, { status: "build", boardKey: "B" });
    await insertDoc(memexId, { status: "draft", boardKey: "Q" });
    await insertDoc(memexId, { status: "draft", boardKey: "R" });
    const created = await createDocDraft(memexId, "Created via the service", "Purpose", "spec");
    expect(await keyOf(created.id)).toBe(keyBetween("B", "Q"));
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

  it("drops the new functions, re-seeds oldest first, and new Specs land at the bottom again", async () => {
    const revert = readFileSync(REVERT_0165, "utf8")
      .replace(/^\s*BEGIN\s*;/im, "")
      .replace(/COMMIT\s*;\s*$/im, "");
    const memexId = await newMemex("bkrv");
    const oldest = (await insertDoc(memexId, { status: "draft", createdAt: day(1) })).id;
    const newest = (await insertDoc(memexId, { status: "draft", createdAt: day(2) })).id;
    await inRolledBackTx(async (tx) => {
      await tx.execute(sql.raw(revert));
      const leftovers = (await tx.execute(sql`
        SELECT proname FROM pg_proc WHERE proname IN ('board_key_between', 'board_key_before')`)) as unknown as unknown[];
      expect(leftovers).toHaveLength(0);
      const board = (await tx.execute(sql`
        SELECT id, board_key AS "boardKey" FROM documents
         WHERE memex_id = ${memexId} AND doc_type = 'spec' ORDER BY board_key, id`)) as unknown as Array<{
        id: string;
        boardKey: string;
      }>;
      expect(board.map((r) => r.id)).toEqual([oldest, newest]);
      expect(board.map((r) => r.boardKey)).toEqual([boardSeedKey(1), boardSeedKey(2)]);
      const added = await insertDoc(memexId, { status: "draft" }, tx);
      expect(added.boardKey).toBe(keyBetween(boardSeedKey(2), null));
    });
  });

  it("bounds its lock waits like the migration does", () => {
    const revert = readFileSync(REVERT_0165, "utf8").replace(/\r\n/g, "\n");
    expect(revert).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
  });
});
