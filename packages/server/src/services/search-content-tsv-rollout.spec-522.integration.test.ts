// spec-522 dec-6 — how `content_tsv` reaches a database without rewriting it.
//
// dec-4 wanted a materialised tsvector (s-11: an expression index leaves ~1.5 s of
// ts_rank re-tokenisation on mindset-four). dec-6 replaced its mechanism: a STORED
// generated column rewrites `decisions` under ACCESS EXCLUSIVE and rebuilds the HNSW
// index, blocking every read for the duration. So the column is plain + nullable, a
// trigger keeps it current, production backfills out-of-band (batched) and builds the
// GIN index CONCURRENTLY, and migration 0179 fails closed if that prep was skipped.
//
// Each test below exercises the REAL artifact — the migration file and the out-of-band
// file as shipped — not a restatement of them. DDL runs inside a transaction that is
// always rolled back; every vitest worker has its own cloned database (vitest.config.ts),
// so the momentary ACCESS EXCLUSIVE never reaches another worker [per std-37].

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql, inArray } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { upsertUserByEmail } from "./users.js";
import { createDocDraft } from "./documents.js";
import { createDecision } from "./decisions.js";
import { createIssue } from "./issues.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-522/acs/ac-${n}`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATION = resolve(__dirname, "../../drizzle/0179_spec522_decisions_issues_content_tsv.sql");
const PREP = resolve(__dirname, "../../drizzle/out-of-band/0179_spec522_content_tsv_prep.sql");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Run 0179 the way apply-hand-migrations.mjs does: split on the drizzle
 *  breakpoint, drop leading comment lines, execute each piece in `tx`. */
async function applyMigration(tx: Tx): Promise<void> {
  for (const stmt of readFileSync(MIGRATION, "utf8").split("--> statement-breakpoint")) {
    const body = stmt
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n")
      .trim();
    if (body) await tx.execute(sql.raw(body));
  }
}

/** Roll a transaction back after its assertions ran. */
class Rollback extends Error {}
async function inRolledBackTx(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((err) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

const DEC_EXPR = sql.raw(
  "to_tsvector('english', coalesce(title, '') || ' ' || coalesce(context, '') || ' ' || coalesce(resolution, ''))",
);
const ISS_EXPR = sql.raw("to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))");

const createdDocIds: string[] = [];
const REST: { channel: "rest_ui"; actorUserId?: string } = { channel: "rest_ui" };
let memexId: string;
let docId: string;
let decisionId: string;
let issueId: string;

beforeAll(async () => {
  const made = await makeTestMemexWithDevAdmin("s522tsv");
  memexId = made.memexId;
  const dev = await upsertUserByEmail("dev@memex.ai");
  REST.actorUserId = dev.id;

  const doc = await createDocDraft(memexId, "Zorblat rollout", "purpose", "spec", undefined, undefined, dev.id, REST);
  docId = doc.id;
  createdDocIds.push(doc.id);

  const dec = await createDecision(memexId, doc.id, "Zorblat title", "zorblat context", "human", REST);
  decisionId = dec.id;
  const iss = await createIssue({
    memexId,
    docId: doc.id,
    title: "Zorblat issue",
    body: "zorblat body",
    type: "bug",
    createdByUserId: dev.id,
  });
  issueId = iss.id;
});

afterAll(async () => {
  if (createdDocIds.length) {
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
});

describe("spec-522 dec-6 — content_tsv without a table rewrite", () => {
  it("0179 applied from scratch adds a plain nullable column and never rewrites either table", async () => {
    tagAc(AC(19));

    await inRolledBackTx(async (tx) => {
      // Put the database back in its pre-0179 state, then apply 0179 for real.
      await tx.execute(sql`DROP TRIGGER IF EXISTS decisions_content_tsv_refresh ON decisions`);
      await tx.execute(sql`DROP TRIGGER IF EXISTS issues_content_tsv_refresh ON issues`);
      await tx.execute(sql`ALTER TABLE decisions DROP COLUMN content_tsv`);
      await tx.execute(sql`ALTER TABLE issues DROP COLUMN content_tsv`);

      const nodes = sql`SELECT relname, relfilenode::text AS node FROM pg_class
                        WHERE relname IN ('decisions', 'issues') ORDER BY relname`;
      const before = (await tx.execute(nodes)) as unknown as { relname: string; node: string }[];
      await applyMigration(tx);
      const after = (await tx.execute(nodes)) as unknown as { relname: string; node: string }[];

      // A rewrite allocates a new relfilenode. Unchanged = catalog-only.
      expect(after).toEqual(before);

      const cols = (await tx.execute(sql`
        SELECT table_name, data_type, is_nullable, is_generated, column_default
        FROM information_schema.columns
        WHERE column_name = 'content_tsv' AND table_name IN ('decisions', 'issues')
        ORDER BY table_name
      `)) as unknown as Record<string, string | null>[];
      expect(cols).toEqual([
        { table_name: "decisions", data_type: "tsvector", is_nullable: "YES", is_generated: "NEVER", column_default: null },
        { table_name: "issues", data_type: "tsvector", is_nullable: "YES", is_generated: "NEVER", column_default: null },
      ]);

      // And the small remainder was filled in-file (fresh / test databases).
      const nulls = (await tx.execute(sql`
        SELECT (SELECT count(*) FROM decisions WHERE content_tsv IS NULL)
             + (SELECT count(*) FROM issues WHERE content_tsv IS NULL) AS n
      `)) as unknown as { n: string }[];
      expect(Number(nulls[0].n)).toBe(0);
    });
  });

  it("on a prepared database 0179 takes no table lock that blocks readers, and bounds its waits", async () => {
    tagAc(AC(23));

    // PR #938 review H1: `ADD COLUMN IF NOT EXISTS` takes ACCESS EXCLUSIVE even when the
    // column exists, and the runner holds every lock until COMMIT. This test's database
    // is already prepared (column, triggers, indexes in place) — exactly prod's state
    // after out-of-band/0179 — so 0179 must leave behind nothing stronger than the row
    // locks of its (empty) remainder backfill.
    await inRolledBackTx(async (tx) => {
      await applyMigration(tx);
      const locks = (await tx.execute(sql`
        SELECT c.relname, l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
         WHERE l.pid = pg_backend_pid() AND c.relname IN ('decisions', 'issues')
      `)) as unknown as { relname: string; mode: string }[];
      // Vacuity guard: the migration did touch both tables.
      expect(new Set(locks.map((l) => l.relname))).toEqual(new Set(["decisions", "issues"]));
      const blocking = locks.filter(
        (l) => !["AccessShareLock", "RowShareLock", "RowExclusiveLock"].includes(l.mode),
      );
      expect(blocking).toEqual([]);

      const timeout = (await tx.execute(sql`SHOW lock_timeout`)) as unknown as {
        lock_timeout: string;
      }[];
      expect(timeout[0].lock_timeout).toBe("5s");
    });
  });

  it("the trigger keeps content_tsv equal to the dec-4 expression on INSERT and on each source column's UPDATE", async () => {
    tagAc(AC(20));
    tagAc(AC(9));

    // Re-apply the SHIPPED migration first, so this asserts the trigger that file
    // installs — not whatever a cached test template happened to carry.
    await inRolledBackTx(async (tx) => {
      await applyMigration(tx);

      const decParity = async () =>
        (
          (await tx.execute(sql`
            SELECT content_tsv IS NOT NULL AND content_tsv = ${DEC_EXPR} AS ok,
                   content_tsv::text AS tsv
            FROM decisions WHERE id = ${decisionId}
          `)) as unknown as { ok: boolean; tsv: string }[]
        )[0];
      const issParity = async () =>
        (
          (await tx.execute(sql`
            SELECT content_tsv IS NOT NULL AND content_tsv = ${ISS_EXPR} AS ok,
                   content_tsv::text AS tsv
            FROM issues WHERE id = ${issueId}
          `)) as unknown as { ok: boolean; tsv: string }[]
        )[0];

      // INSERT: a fresh row through the real trigger.
      const inserted = (await tx.execute(sql`
        INSERT INTO decisions (doc_id, memex_id, seq, title, context)
        VALUES (${docId}, ${memexId}, 990001, 'Glimmer insert', 'glimmer body')
        RETURNING content_tsv IS NOT NULL AND content_tsv = ${DEC_EXPR} AS ok
      `)) as unknown as { ok: boolean }[];
      expect(inserted[0].ok, "decisions INSERT").toBe(true);

      // Each decision source column alone — including set to NULL, where coalesce is
      // load-bearing — and the value must actually MOVE, not just stay equal.
      const steps: [string, ReturnType<typeof sql>][] = [
        ["title", sql`UPDATE decisions SET title = 'Florp heading' WHERE id = ${decisionId}`],
        ["context", sql`UPDATE decisions SET context = 'florp narrative' WHERE id = ${decisionId}`],
        ["resolution", sql`UPDATE decisions SET resolution = 'florp verdict' WHERE id = ${decisionId}`],
        ["resolution → NULL", sql`UPDATE decisions SET resolution = NULL WHERE id = ${decisionId}`],
        ["context → NULL", sql`UPDATE decisions SET context = NULL WHERE id = ${decisionId}`],
      ];
      for (const [label, stmt] of steps) {
        const prev = (await decParity()).tsv;
        await tx.execute(stmt);
        const now = await decParity();
        expect(now.ok, `decisions after ${label}`).toBe(true);
        expect(now.tsv, `decisions after ${label} changed`).not.toBe(prev);
      }

      for (const [label, stmt] of [
        ["title", sql`UPDATE issues SET title = 'Florp issue' WHERE id = ${issueId}`],
        ["body", sql`UPDATE issues SET body = 'florp details' WHERE id = ${issueId}`],
      ] as const) {
        const prev = (await issParity()).tsv;
        await tx.execute(stmt);
        const now = await issParity();
        expect(now.ok, `issues after ${label}`).toBe(true);
        expect(now.tsv, `issues after ${label} changed`).not.toBe(prev);
      }
    });
  });

  it("an UPDATE that touches no source column leaves content_tsv alone (no re-tokenising on unrelated writes)", async () => {
    tagAc(AC(20));

    await inRolledBackTx(async (tx) => {
      await applyMigration(tx);
      // Null it out of band, then write an unrelated column: `UPDATE OF title,
      // context, resolution` must NOT fire, so it stays NULL.
      await tx.execute(sql`UPDATE decisions SET content_tsv = NULL WHERE id = ${decisionId}`);
      await tx.execute(sql`UPDATE decisions SET seq = seq WHERE id = ${decisionId}`);
      const rows = (await tx.execute(
        sql`SELECT content_tsv IS NULL AS untouched FROM decisions WHERE id = ${decisionId}`,
      )) as unknown as { untouched: boolean }[];
      expect(rows[0].untouched).toBe(true);
    });
  });

  it("the out-of-band prep backfills only NULL rows, is safe to re-run, and leaves valid GIN indexes", async () => {
    tagAc(AC(21));

    // Simulate the pre-prep state for THIS file's rows only (writing content_tsv
    // itself does not fire the trigger).
    await db.execute(sql`UPDATE decisions SET content_tsv = NULL WHERE memex_id = ${memexId}`);
    await db.execute(sql`UPDATE issues SET content_tsv = NULL WHERE memex_id = ${memexId}`);

    // The real artifact, through the real client, exactly as an operator runs it.
    const runPrep = () =>
      execFileSync("psql", [process.env.DATABASE_URL as string, "-q", "-f", PREP], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });

    runPrep();
    const verify = async () =>
      (await db.execute(sql`
        SELECT t.tbl,
               CASE t.tbl WHEN 'decisions'
                 THEN (SELECT count(*) FROM decisions WHERE content_tsv IS NULL OR content_tsv <> ${DEC_EXPR})
                 ELSE (SELECT count(*) FROM issues WHERE content_tsv IS NULL OR content_tsv <> ${ISS_EXPR}) END::int AS bad,
               i.indisvalid AS valid
          FROM (VALUES ('decisions', 'decisions_content_tsv_idx'),
                       ('issues', 'issues_content_tsv_idx')) AS t(tbl, name)
          JOIN pg_class c ON c.relname = t.name
          JOIN pg_index i ON i.indexrelid = c.oid
         ORDER BY t.tbl
      `)) as unknown as { tbl: string; bad: number; valid: boolean }[];

    const first = await verify();
    expect(first).toEqual([
      { tbl: "decisions", bad: 0, valid: true },
      { tbl: "issues", bad: 0, valid: true },
    ]);

    // Re-running after completion changes nothing and does not fail.
    const stamp = sql`SELECT xmin::text AS x FROM decisions WHERE id = ${decisionId}`;
    const xminBefore = ((await db.execute(stamp)) as unknown as { x: string }[])[0].x;
    runPrep();
    const xminAfter = ((await db.execute(stamp)) as unknown as { x: string }[])[0].x;
    expect(xminAfter, "a filled row must not be rewritten on re-run").toBe(xminBefore);
    expect(await verify()).toEqual(first);
  });

  it("0179 refuses to backfill a large unfilled table — the prep was skipped", async () => {
    tagAc(AC(22));

    await expect(
      db.transaction(async (tx) => {
        // 2 001 decisions under this file's doc, then strip their content_tsv.
        await tx.execute(sql`
          INSERT INTO decisions (doc_id, memex_id, seq, title)
          SELECT ${docId}, ${memexId}, 900000 + g, 'bulk ' || g FROM generate_series(1, 2001) g
        `);
        await tx.execute(sql`UPDATE decisions SET content_tsv = NULL WHERE memex_id = ${memexId}`);
        await applyMigration(tx);
      }),
    ).rejects.toThrow(/out-of-band\/0179/);
  });

  it("0179's closing assertion refuses when an index name holds the wrong index", async () => {
    tagAc(AC(22));

    await expect(
      db.transaction(async (tx) => {
        // IF NOT EXISTS matches on the NAME alone; squat it with a btree.
        await tx.execute(sql`DROP INDEX decisions_content_tsv_idx`);
        await tx.execute(sql`CREATE INDEX decisions_content_tsv_idx ON decisions (id)`);
        await applyMigration(tx);
      }),
    ).rejects.toThrow(/index name is taken by something else/);
  });
});
