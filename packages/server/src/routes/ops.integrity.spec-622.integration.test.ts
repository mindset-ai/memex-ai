// spec-622 review fixes, rounds 1 and 2 — what GET /api/ops/test-events-partitions adds beyond
// partition bounds:
//
//   integrity  { clean, findings[] }  — round 2 R1: the shared allow-list in
//              scripts/test-events-integrity.mjs (the maintenance script uses the same module).
//              The real test_events in a freshly migrated database must read CLEAN; this
//              file's private parents do not have test_events' shape, so for them only the
//              named findings are asserted.
//   orphans    { count, bytes, insideWindow, undatable } — R3: every unattached table the
//              maintenance role owns, in ANY schema; insideWindow / undatable are the ones the
//              job will not drop.
//   lastRun    { at, status, retentionDays, firstRunAt } | null — the job's COMMENT ON TABLE run
//              record, parsed defensively; a date more than 5 minutes ahead of the clock makes it
//              null. The top-level retentionDays is ALWAYS the server's own (R5).
//   daysAhead  skips a detach-pending child; `oldest` still counts it.
//
// FIXTURES ARE THIS FILE'S OWN. Every case builds a private partitioned parent, and the
// ownership half uses a per-run NOLOGIN role standing in for `test_events_owner` (roles are
// cluster-wide, so the name is unique per worker and run [per std-37]). Nothing here touches
// the shared test_events or the real maintenance role, so it cannot disturb the maintenance
// script's own tests, and it does not depend on how migration 0181 is written.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { mcpTokens, namespaces, users } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { upsertUserByEmail } from "../services/users.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { TEST_EVENTS_RETENTION_DAYS } from "../services/test-event-retention.js";
import { createOpsRouter } from "./ops.js";
import { INTEGRITY_SQL, ORPHANS_SQL } from "../../scripts/test-events-integrity.mjs";

const AC = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-13";
const AC_INTEGRITY = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-5";
const AC_ROLE = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-10";
const AC_MISSED_RUN = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-2";
const PATH = "/api/ops/test-events-partitions";
const DAY = 86_400_000;
const PARTITION_SCHEMA = "test_events_partitions";

const WORKER = (process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? "0").replace(/\D/g, "") || "0";
const RUN = `w${WORKER}_${Date.now().toString(36)}`;
const PREFIX = `spec622_int_${RUN}`;
const ROLE = `spec622_owner_${RUN}`;
const OBJ_SCHEMA = `spec622_objs_${RUN}`;
// Orphan names must match ^test_events_\d{8}$ exactly. A 19xx "date" carrying the worker
// slot cannot collide with a real partition, and each worker owns its own database clone.
const WW = String(Number(WORKER) % 100).padStart(2, "0");
const ORPHAN_PUBLIC = `test_events_19${WW}0101`;
const ORPHAN_SECOND = `test_events_19${WW}0102`;
const ORPHAN_NOT_OURS = `test_events_19${WW}0103`;

const createdTables: string[] = [];
const createdUsers: string[] = [];
let token: string;
let todayUtc: number;

const iso = (ms: number) => new Date(ms).toISOString();
const ymd = (ms: number) => iso(ms).slice(0, 10).replace(/-/g, "");
const run = (statement: string) => db.execute(sql.raw(statement));

type State = {
  retentionDays: number;
  oldest: { name: string; from: string; to: string } | null;
  newest: { name: string; from: string; to: string } | null;
  daysAhead: number;
  checkedAt: string;
  integrity: { clean: boolean; findings: string[] };
  orphans: { count: number; bytes: number | null; insideWindow: number; undatable: number };
  lastRun: { at: string; status: string; retentionDays: number; firstRunAt: string | null } | null;
};

async function makeParent(suffix: string, ownedByRole = true): Promise<string> {
  const name = `${PREFIX}_${suffix}`;
  await run(`CREATE TABLE public.${name} (id bigint, created_at timestamptz NOT NULL, note text) PARTITION BY RANGE (created_at)`);
  createdTables.push(`public.${name}`);
  if (ownedByRole) await run(`ALTER TABLE public.${name} OWNER TO ${ROLE}`);
  return name;
}

async function addPartition(parent: string, qualifiedName: string, fromMs: number, toMs: number): Promise<void> {
  await run(
    `CREATE TABLE ${qualifiedName} PARTITION OF public.${parent} FOR VALUES FROM ('${iso(fromMs)}') TO ('${iso(toMs)}')`,
  );
  await run(`ALTER TABLE ${qualifiedName} OWNER TO ${ROLE}`);
}

async function addDays(parent: string, fromDay: number, toDay: number, schema = "public"): Promise<void> {
  for (let d = fromDay; d < toDay; d++) {
    const from = todayUtc + d * DAY;
    await addPartition(parent, `${schema}.${parent}_${ymd(from)}`, from, from + DAY);
  }
}

async function getState(parent?: string): Promise<State> {
  const local = new Hono();
  local.onError(errorHandler);
  // No parent: the real public.test_events and the real test_events_owner, as production reads.
  local.route("/api/ops", createOpsRouter(parent ? { partitionParent: `public.${parent}`, ownerRole: ROLE } : {}));
  const res = await local.request(PATH, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as State;
}

/**
 * Leave `child` detach-pending, the way an interrupted DETACH … CONCURRENTLY does: its
 * first transaction commits the pending flag, then it waits for older transactions on the
 * parent — one is held open here — and its statement_timeout fires.
 */
async function leaveDetachPending(parent: string, child: string): Promise<void> {
  const url = process.env.DATABASE_URL as string;
  const holder = postgres(url, { max: 1, onnotice: () => {} });
  const detacher = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await holder.begin(async (tx) => {
      await tx.unsafe(`SELECT 1 FROM public.${parent} LIMIT 1`);
      await detacher.unsafe(`SET statement_timeout = '1500ms'`);
      await detacher.unsafe(`ALTER TABLE public.${parent} DETACH PARTITION ${child} CONCURRENTLY`).catch(() => {});
    });
  } finally {
    await holder.end({ timeout: 5 });
    await detacher.end({ timeout: 5 });
  }
  const [row] = (await db.execute(sql`
    SELECT i.inhdetachpending AS pending FROM pg_inherits i WHERE i.inhrelid = ${child}::regclass
  `)) as unknown as Array<{ pending: boolean }>;
  expect(row?.pending, `${child} should be detach-pending`).toBe(true);
}

beforeAll(async () => {
  const [{ now_ms }] = (await db.execute(
    sql`SELECT (extract(epoch FROM now()) * 1000)::float8 AS now_ms`,
  )) as unknown as Array<{ now_ms: number }>;
  const now = new Date(now_ms);
  todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  await run(`CREATE ROLE ${ROLE} NOLOGIN`);
  await run(`CREATE SCHEMA ${OBJ_SCHEMA}`);
  await run(`GRANT USAGE, CREATE ON SCHEMA ${OBJ_SCHEMA} TO ${ROLE}`);
  // The dedicated partition schema (contract C1). Migration 0181 creates it; until that
  // lands in this database the fixture creates it. Never dropped here — it may be 0181's.
  await run(`CREATE SCHEMA IF NOT EXISTS ${PARTITION_SCHEMA}`);
  for (const t of [ORPHAN_PUBLIC, ORPHAN_NOT_OURS]) await run(`DROP TABLE IF EXISTS public.${t}`);
  await run(`DROP TABLE IF EXISTS ${PARTITION_SCHEMA}.${ORPHAN_SECOND}`);

  const user = await upsertUserByEmail(`${PREFIX.replace(/_/g, "-")}@example.test`);
  createdUsers.push(user.id);
  await ensureUserNamespace(user.id);
  token = (await mintMcpToken(user.id, "spec-622 ops integrity test")).raw;
});

afterAll(async () => {
  // Finalise anything left detach-pending, or its parent cannot be dropped cleanly.
  const pending = (await db.execute(sql`
    SELECT i.inhrelid::regclass::text AS child, i.inhparent::regclass::text AS parent
    FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
    WHERE i.inhdetachpending AND p.relname LIKE ${`${PREFIX}%`}
  `).catch(() => [])) as unknown as Array<{ child: string; parent: string }>;
  for (const p of pending) {
    await run(`ALTER TABLE ${p.parent} DETACH PARTITION ${p.child} FINALIZE`).catch(() => {});
    await run(`DROP TABLE IF EXISTS ${p.child}`).catch(() => {});
  }
  for (const t of [...createdTables].reverse()) await run(`DROP TABLE IF EXISTS ${t} CASCADE`).catch(() => {});
  for (const t of [ORPHAN_PUBLIC, ORPHAN_NOT_OURS]) await run(`DROP TABLE IF EXISTS public.${t}`).catch(() => {});
  await run(`DROP TABLE IF EXISTS ${PARTITION_SCHEMA}.${ORPHAN_SECOND}`).catch(() => {});
  await run(`DROP SCHEMA IF EXISTS ${OBJ_SCHEMA} CASCADE`).catch(() => {});
  await run(`DROP OWNED BY ${ROLE}`).catch(() => {});
  await run(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {});
  if (createdUsers.length) {
    await db.delete(mcpTokens).where(inArray(mcpTokens.userId, createdUsers)).catch(() => {});
    await db.delete(namespaces).where(inArray(namespaces.ownerUserId, createdUsers)).catch(() => {});
    await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
  }
});

describe("spec-622 ac-13: integrity (round 2 R1, the shared allow-list)", () => {
  // FIRST in the file on purpose: later cases leave fixtures in test_events_partitions until
  // afterAll, and a non-day relation there is (rightly) a finding against the real table.
  it("reads the real test_events of a freshly migrated database as CLEAN (pinning)", async () => {
    tagAc(AC);
    tagAc(AC_INTEGRITY);
    tagAc(AC_ROLE);
    const body = await getState();
    expect(body.integrity).toEqual({ clean: true, findings: [] });
  });

  it("reports a CHECK constraint added NOT VALID to the real test_events — the endpoint judges by the allow-list", async () => {
    tagAc(AC);
    tagAc(AC_INTEGRITY);
    await run(`ALTER TABLE public.test_events ADD CONSTRAINT spec622_probe CHECK (status IS NOT NULL) NOT VALID`);
    try {
      const body = await getState();
      expect(body.integrity.clean).toBe(false);
      expect(body.integrity.findings).toContain("constraint:test_events.spec622_probe");
    } finally {
      await run(`ALTER TABLE public.test_events DROP CONSTRAINT IF EXISTS spec622_probe`);
    }
    expect((await getState()).integrity.clean).toBe(true);
  });

  it("names a user trigger, a rule, role-owned function/operator/type and a non-catalogue default", async () => {
    tagAc(AC);
    const parent = await makeParent("dirty");
    await addDays(parent, 0, 2);
    const child = `${parent}_${ymd(todayUtc)}`;

    // A function outside pg_catalog, owned by the test user (not the role): reached from a
    // trigger and from a column default.
    await run(`CREATE FUNCTION ${OBJ_SCHEMA}.noop_trg() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END'`);
    await run(`CREATE FUNCTION ${OBJ_SCHEMA}.note_default() RETURNS text LANGUAGE sql AS 'SELECT ''x''::text'`);
    await run(`CREATE TRIGGER audit AFTER INSERT ON public.${parent} FOR EACH ROW EXECUTE FUNCTION ${OBJ_SCHEMA}.noop_trg()`);
    await run(`CREATE RULE swallow AS ON INSERT TO public.${child} DO INSTEAD NOTHING`);
    await run(`ALTER TABLE public.${parent} ALTER COLUMN note SET DEFAULT ${OBJ_SCHEMA}.note_default()`);
    // Objects OWNED BY the maintenance role, wherever they live. Dropped in `finally`, so a
    // failure here cannot leave the role dirty for the cases after it.
    try {
      await run(`CREATE FUNCTION ${OBJ_SCHEMA}.owned_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`);
      await run(`ALTER FUNCTION ${OBJ_SCHEMA}.owned_fn() OWNER TO ${ROLE}`);
      await run(`CREATE OPERATOR ${OBJ_SCHEMA}.### (LEFTARG = int4, RIGHTARG = int4, FUNCTION = int4pl)`);
      await run(`ALTER OPERATOR ${OBJ_SCHEMA}.### (int4, int4) OWNER TO ${ROLE}`);
      await run(`CREATE TYPE ${OBJ_SCHEMA}.owned_enum AS ENUM ('a')`);
      await run(`ALTER TYPE ${OBJ_SCHEMA}.owned_enum OWNER TO ${ROLE}`);

      const body = await getState(parent);

      expect(body.integrity.clean).toBe(false);
      const f = body.integrity.findings;
      expect(f).toContain(`trigger:${parent}.audit`);
      // A row trigger on a partitioned parent is cloned onto every child; the clone counts too.
      expect(f).toContain(`trigger:${child}.audit`);
      expect(f).toContain(`rule:${child}.swallow`);
      expect(f).toContain(`function:${OBJ_SCHEMA}.owned_fn`);
      expect(f).toContain(`operator:${OBJ_SCHEMA}.###`);
      expect(f).toContain(`type:${OBJ_SCHEMA}.owned_enum`);
      expect(f).toContain(`default:${parent}.note`);
      // The enum's own array type is a role-owned type too, and is reported, not hidden.
      expect(f).toContain(`type:${OBJ_SCHEMA}._owned_enum`);
      // Findings are `kind:name` strings — never SQL text.
      for (const x of f) {
        expect(x).toMatch(/^[a-z_-]+(:[a-z_-]+)?:\S+$/);
        expect(x).not.toMatch(/BEGIN|SELECT|RETURN|EXECUTE/i);
      }
    } finally {
      await run(`DROP FUNCTION IF EXISTS ${OBJ_SCHEMA}.owned_fn()`);
      await run(`DROP OPERATOR IF EXISTS ${OBJ_SCHEMA}.### (int4, int4)`);
      await run(`DROP TYPE IF EXISTS ${OBJ_SCHEMA}.owned_enum`);
    }
  });
});

describe("spec-622 ac-13: orphans (round 2 R3)", () => {
  it("counts every unattached table the role owns, in any schema, and classifies the ones the job will not drop", async () => {
    tagAc(AC);
    tagAc(AC_MISSED_RUN);
    const parent = await makeParent("orphans");
    await addDays(parent, -1, 2);

    const before = await getState(parent);
    expect(before.orphans).toEqual({ count: 0, bytes: 0, insideWindow: 0, undatable: 0 });

    // Droppable: real days long past the window, in public, the partition schema and elsewhere.
    await run(`CREATE TABLE public.${ORPHAN_PUBLIC} (id bigint, note text)`);
    await run(`INSERT INTO public.${ORPHAN_PUBLIC} SELECT g, repeat('x', 200) FROM generate_series(1, 500) g`);
    await run(`ALTER TABLE public.${ORPHAN_PUBLIC} OWNER TO ${ROLE}`);
    await run(`CREATE TABLE ${PARTITION_SCHEMA}.${ORPHAN_SECOND} (id bigint)`);
    await run(`ALTER TABLE ${PARTITION_SCHEMA}.${ORPHAN_SECOND} OWNER TO ${ROLE}`);
    await run(`CREATE TABLE ${OBJ_SCHEMA}.test_events_19${WW}0104 (id bigint)`);
    await run(`ALTER TABLE ${OBJ_SCHEMA}.test_events_19${WW}0104 OWNER TO ${ROLE}`);
    // Inside the window: today's day, detached — never dropped, reported.
    const today = `test_events_${ymd(todayUtc)}`;
    await run(`CREATE TABLE ${OBJ_SCHEMA}.${today} (id bigint)`);
    await run(`ALTER TABLE ${OBJ_SCHEMA}.${today} OWNER TO ${ROLE}`);
    // Undatable: a role-owned table with no day in its name.
    await run(`CREATE TABLE public.${PREFIX}_test_events_misc (id bigint)`);
    createdTables.push(`public.${PREFIX}_test_events_misc`);
    await run(`ALTER TABLE public.${PREFIX}_test_events_misc OWNER TO ${ROLE}`);
    // Not an orphan: a day-named table someone else owns.
    await run(`CREATE TABLE public.${ORPHAN_NOT_OURS} (id bigint)`);

    const body = await getState(parent);
    expect(body.orphans.count).toBe(5);
    expect(body.orphans.insideWindow).toBe(1);
    expect(body.orphans.undatable).toBe(1);
    expect(body.orphans.bytes).toBeGreaterThan(0);

    await run(`DROP TABLE public.${ORPHAN_PUBLIC}`);
    await run(`DROP TABLE ${PARTITION_SCHEMA}.${ORPHAN_SECOND}`);
    await run(`DROP TABLE ${OBJ_SCHEMA}.test_events_19${WW}0104`);
    await run(`DROP TABLE ${OBJ_SCHEMA}.${today}`);
    await run(`DROP TABLE public.${PREFIX}_test_events_misc`);
    await run(`DROP TABLE public.${ORPHAN_NOT_OURS}`);
    expect((await getState(parent)).orphans).toEqual({ count: 0, bytes: 0, insideWindow: 0, undatable: 0 });
  });
});

describe("spec-622 ac-13: lastRun from the job's table comment (C4, round 2 R5)", () => {
  const record = (o: Record<string, unknown>) =>
    JSON.stringify({
      writer: "spec-622",
      retentionDays: 5,
      lastRunAt: "2026-11-14T01:00:04.123Z",
      firstRunAt: "2026-11-01T01:00:00.000Z",
      status: "ok",
      ...o,
    });

  it("parses the run record, firstRunAt included, and never takes the top-level retentionDays from it", async () => {
    tagAc(AC);
    const parent = await makeParent("lastrun");
    await addDays(parent, 0, 1);
    await run(`COMMENT ON TABLE public.${parent} IS '${record({})}'`);
    const body = await getState(parent);
    expect(body.lastRun).toEqual({
      at: "2026-11-14T01:00:04.123Z",
      status: "ok",
      retentionDays: 5,
      firstRunAt: "2026-11-01T01:00:00.000Z",
    });
    expect(body.retentionDays).toBe(TEST_EVENTS_RETENTION_DAYS);

    await run(`COMMENT ON TABLE public.${parent} IS '${record({ status: "failed", retentionDays: 2 })}'`);
    const failed = await getState(parent);
    expect(failed.lastRun?.status).toBe("failed");
    expect(failed.lastRun?.retentionDays).toBe(2);
    expect(failed.retentionDays).toBe(TEST_EVENTS_RETENTION_DAYS);

    // A record from before R5 has no firstRunAt: it still parses, with firstRunAt null.
    const older = JSON.parse(record({})) as Record<string, unknown>;
    delete older.firstRunAt;
    await run(`COMMENT ON TABLE public.${parent} IS '${JSON.stringify(older)}'`);
    expect((await getState(parent)).lastRun?.firstRunAt).toBeNull();
  });

  it("does not believe a record dated more than 5 minutes after the database clock", async () => {
    tagAc(AC);
    const parent = await makeParent("future");
    await addDays(parent, 0, 1);
    const [{ now_ms }] = (await db.execute(
      sql`SELECT (extract(epoch FROM now()) * 1000)::float8 AS now_ms`,
    )) as unknown as Array<{ now_ms: number }>;
    const later = (ms: number) => new Date(Number(now_ms) + ms).toISOString();

    await run(`COMMENT ON TABLE public.${parent} IS '${record({ lastRunAt: later(60 * 60_000) })}'`);
    expect((await getState(parent)).lastRun, "lastRunAt an hour ahead").toBeNull();
    await run(`COMMENT ON TABLE public.${parent} IS '${record({ firstRunAt: later(60 * 60_000) })}'`);
    expect((await getState(parent)).lastRun, "firstRunAt an hour ahead").toBeNull();
    // Inside the 5-minute slack (clock skew between the job and the server): still believed.
    await run(`COMMENT ON TABLE public.${parent} IS '${record({ lastRunAt: later(60_000) })}'`);
    expect((await getState(parent)).lastRun).not.toBeNull();
  });

  it("gives null for a missing, invalid or foreign comment, and the server's own retention throughout", async () => {
    tagAc(AC);
    const parent = await makeParent("badcomment");
    await addDays(parent, 0, 1);
    const none = await getState(parent);
    expect(none.lastRun).toBeNull();
    expect(none.retentionDays).toBe(TEST_EVENTS_RETENTION_DAYS);

    for (const bad of [
      "a human note about this table",
      "[1,2,3]",
      "null",
      record({ writer: "someone-else" }),
      record({ retentionDays: 0 }),
      record({ retentionDays: 500 }),
      record({ retentionDays: "3" }),
      record({ retentionDays: 2.5 }),
      record({ lastRunAt: "yesterday" }),
      record({ firstRunAt: "last week" }),
      record({ firstRunAt: 12345 }),
      record({ status: "maybe" }),
      `${record({}).slice(0, -1)}`, // truncated JSON
    ]) {
      await run(`COMMENT ON TABLE public.${parent} IS '${bad.replace(/'/g, "''")}'`);
      const body = await getState(parent);
      expect(body.lastRun, bad).toBeNull();
      expect(body.retentionDays, bad).toBe(TEST_EVENTS_RETENTION_DAYS);
    }
  });
});

describe("spec-622 ac-13: detach-pending children (code review 6) and the second schema (C1)", () => {
  it("keeps a detach-pending child as oldest — it still holds its rows on disk", async () => {
    tagAc(AC);
    const parent = await makeParent("pending_old");
    const oldestChild = `public.${parent}_old`;
    await addPartition(parent, oldestChild, todayUtc - 10 * DAY, todayUtc - 9 * DAY);
    await addDays(parent, 0, 5);
    await leaveDetachPending(parent, oldestChild);

    const body = await getState(parent);
    expect(body.oldest?.name).toBe(`${parent}_old`);
    expect(body.daysAhead).toBe(5);
  });

  it("leaves a detach-pending child out of daysAhead — inserts can no longer land in it", async () => {
    tagAc(AC);
    // A separate parent: Postgres allows one pending detach per partitioned table.
    const parent = await makeParent("pending_gap");
    await addDays(parent, 0, 30);
    expect((await getState(parent)).daysAhead).toBe(30);

    await leaveDetachPending(parent, `public.${parent}_${ymd(todayUtc + 10 * DAY)}`);

    expect((await getState(parent)).daysAhead).toBe(10);
  });

  it("reads children in public and in test_events_partitions alike", async () => {
    tagAc(AC);
    const parent = await makeParent("schemas");
    await addDays(parent, -2, 0, "public");
    await addDays(parent, 0, 50, PARTITION_SCHEMA);
    for (let d = 0; d < 50; d++) createdTables.push(`${PARTITION_SCHEMA}.${parent}_${ymd(todayUtc + d * DAY)}`);

    const body = await getState(parent);
    expect(body.oldest).toEqual({ name: `${parent}_${ymd(todayUtc - 2 * DAY)}`, from: iso(todayUtc - 2 * DAY), to: iso(todayUtc - DAY) });
    expect(body.newest?.name).toBe(`${parent}_${ymd(todayUtc + 49 * DAY)}`);
    expect(body.newest?.to).toBe(iso(todayUtc + 50 * DAY));
    expect(body.daysAhead).toBe(50);
    expect(body.orphans.count).toBe(0);
  });
});

describe("spec-622 ac-13: the server image carries the shared integrity module (round 2 R1)", () => {
  it("builds with its declaration and ships the .mjs where dist/services resolves ../../scripts", () => {
    tagAc(AC);
    const here = dirname(fileURLToPath(import.meta.url));
    const dockerfile = readFileSync(resolve(here, "../../../../Dockerfile"), "utf8").replace(/\r\n/g, "\n");
    const service = readFileSync(resolve(here, "../services/test-events-partition-state.ts"), "utf8");
    // The import the compiled dist/services/test-events-partition-state.js keeps verbatim.
    expect(service).toContain(`from "../../scripts/test-events-integrity.mjs"`);
    const build = dockerfile.slice(dockerfile.indexOf("AS build"), dockerfile.indexOf("AS production"));
    const production = dockerfile.slice(dockerfile.indexOf("AS production"));
    // Build stage: both files present before tsc runs.
    const copyAt = build.search(
      /COPY [^\n]*packages\/server\/scripts\/test-events-integrity\.mjs[^\n]*test-events-integrity\.d\.mts[^\n]*\.\/packages\/server\/scripts\//,
    );
    expect(copyAt, "build stage must COPY the module and its declaration").toBeGreaterThanOrEqual(0);
    expect(copyAt).toBeLessThan(build.indexOf("pnpm --filter @memex/server build"));
    // Runtime stage: the module beside dist, at packages/server/scripts.
    expect(production).toMatch(/COPY packages\/server\/scripts\/test-events-integrity\.mjs \.\/packages\/server\/scripts\//);
  });
});

describe("spec-622 ac-13: the shared queries bind safely in the endpoint", () => {
  // test-events-partition-state.ts binds the module's queries by splitting on $<digits>. That is
  // sound only while no `$<digits>` sits inside a dollar-quoted body ($$…$$ or $tag$…$tag$), where
  // it would be mis-bound. Pin the exact placeholder set, and that no dollar quote opens at all —
  // a future edit that needs dollar quoting must change bound() too. (A regex anchor such as
  // '…{8}$' is not a dollar quote and binds correctly.)
  for (const [label, text] of [
    ["INTEGRITY_SQL", INTEGRITY_SQL],
    ["ORPHANS_SQL", ORPHANS_SQL],
  ] as const) {
    it(`${label} uses exactly the placeholders $1 and $2, and no dollar quoting`, () => {
      tagAc(AC);
      const placeholders = [...new Set([...text.matchAll(/\$\d+/g)].map((m) => m[0]))].sort();
      expect(placeholders).toEqual(["$1", "$2"]);
      expect(text.match(/\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/g)).toBeNull();
    });
  }
});
