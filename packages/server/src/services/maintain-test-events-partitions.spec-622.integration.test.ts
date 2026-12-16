// spec-622 t-1 — the partition-maintenance script, driven for real.
//
// Every test spawns `scripts/maintain-test-events-partitions.mjs` as its own process with
// DATABASE_URL pointing at a database this file owns, exactly as deploy.sh step 1c and the
// scheduled job run it. Nothing is mocked: the script reads the DATABASE's clock, so every
// fixture is laid out relative to the real now() (there is deliberately no clock override in
// the script — a knob that moves "now" in production code is a knob that can drop the wrong
// days).
//
// ⚠ A SCRATCH DATABASE, NOT THE WORKER CLONE. The fixtures replace test_events' whole
// partition set — including test_events_legacy, which covers every instant before the
// migration — and other files sharing this worker's clone insert rows dated in the past.
// So the file clones the per-worktree template into its own per-worker database
// (`<testDb>_s622_w<N>`, std-37) and drops it afterwards. The template is migrated, so
// test_events there is owned by test_events_owner (0180), new partitions belong in the
// schema test_events_partitions (0181), and the script runs under SET ROLE exactly as it
// will in production.
//
// Every name in the result line, and in these tests, is schema-qualified: since review fix C1
// partitions live in two schemas (old ones in public, new ones in test_events_partitions).

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  INTEGRITY_SQL,
  classifyOrphans,
  evaluateIntegrity,
} from "../../scripts/test-events-integrity.mjs";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-622";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "../../scripts/maintain-test-events-partitions.mjs");
const DEPLOY_SH = resolve(HERE, "../../deploy.sh");
const RETENTION_TS = resolve(HERE, "./test-event-retention.ts");

// Must equal ADVISORY_LOCK_KEY in the script; the result line reports the key it used and
// the ac-8 test asserts the two agree, so a drift fails loudly rather than silently testing
// a different lock.
const LOCK_KEY = "8387236824803079283";
const APP_NAME = "memex-partition-maintenance";
const OWNER_ROLE = "test_events_owner";
const PS = "test_events_partitions";
const DAY = 86_400_000;
const HOUR = 3_600_000;

type Part = { schema?: string; name: string; from: number; to: number; owner?: "role" | "superuser" };
type Holder = { pid: number; application_name: string | null; backend_start: string | null; state: string | null };
type Result = {
  event: string;
  status: "ok" | "skipped" | "failed";
  reason?: string;
  lock: { key: string; outcome: string; holder?: Holder | null; waitedMs?: number };
  ranAs: string;
  retentionDays: number;
  horizonDays: number;
  dbNow: string;
  cutoff: string | null;
  integrity: { clean: boolean; findings: string[] } | null;
  orphans_dropped: string[];
  created: string[];
  dropped: Array<{ name: string; from: string; to: string; finalized?: boolean }>;
  skipped: Array<{ name: string; reason: string; attempts?: number }>;
  oldest: { name: string; from: string; to: string } | null;
  oldestPopulated: { name: string; from: string; to: string } | null;
  runRecord: string;
  error?: string;
};
type Run = { code: number | null; stdout: string; stderr: string; result: Result };

// ── scratch database ──────────────────────────────────────────────────────────────────

const workerUrl = new URL(process.env.DATABASE_URL as string);
const workerDb = decodeURIComponent(workerUrl.pathname.slice(1));
const templateDb = workerDb.replace(/_w\d+$/, "");
const poolId = (process.env.VITEST_POOL_ID ?? "0").replace(/\D/g, "") || "0";
const scratchDb = `${templateDb}_s622_w${poolId}`;
const withDb = (name: string) => {
  const u = new URL(workerUrl.toString());
  u.pathname = `/${name}`;
  return u.toString();
};
const scratchUrl = withDb(scratchDb);
const adminUrl = withDb("postgres");
const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;
const qual = (schema: string, name: string) => `${q(schema)}.${q(name)}`;

let db: postgres.Sql;

async function createScratch(): Promise<void> {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${q(scratchDb)} WITH (FORCE)`);
    // CREATE … TEMPLATE refuses while anything is connected to the template (55006). The
    // template is idle once global setup finishes, but retry briefly rather than flake.
    for (let attempt = 1; ; attempt++) {
      try {
        await admin.unsafe(`CREATE DATABASE ${q(scratchDb)} TEMPLATE ${q(templateDb)}`);
        return;
      } catch (err) {
        if ((err as { code?: string }).code !== "55006" || attempt >= 10) throw err;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
}

beforeAll(async () => {
  await createScratch();
  db = postgres(scratchUrl, { max: 4, onnotice: () => {} });
}, 60_000);

afterAll(async () => {
  await db?.end({ timeout: 5 });
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`DROP DATABASE IF EXISTS ${q(scratchDb)} WITH (FORCE)`);
  await admin.end({ timeout: 5 });
});

// ── fixtures ──────────────────────────────────────────────────────────────────────────

/** The database clock, as epoch ms computed IN SQL (no driver or JS date parsing). */
async function dbNow(): Promise<{ now: number; today: number }> {
  const [{ ms }] = await db`SELECT (extract(epoch FROM now()) * 1000)::float8 AS ms`;
  const now = Number(ms);
  const d = new Date(now);
  return { now, today: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) };
}

const dayName = (ms: number) => `test_events_${new Date(ms).toISOString().slice(0, 10).replace(/-/g, "")}`;
const inPs = (name: string) => `${PS}.${name}`;
const inPublic = (name: string) => `public.${name}`;

type Live = { schema: string; name: string; qname: string; owner: string; pending: boolean; isDefault: boolean; from: number; to: number };

async function partitions(): Promise<Live[]> {
  const rows = await db`
    SELECT n.nspname::text AS schema, c.relname::text AS name, c.relowner::regrole::text AS owner,
           i.inhdetachpending AS pending, pg_get_expr(c.relpartbound, c.oid) = 'DEFAULT' AS is_default,
           (extract(epoch FROM substring(pg_get_expr(c.relpartbound, c.oid) FROM $re$FROM [(]'([^']+)'[)]$re$)::timestamptz) * 1000)::float8 AS from_ms,
           (extract(epoch FROM substring(pg_get_expr(c.relpartbound, c.oid) FROM $re$ TO [(]'([^']+)'[)]$re$)::timestamptz) * 1000)::float8 AS to_ms
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = 'public.test_events'::regclass
    ORDER BY n.nspname, c.relname
  `;
  return rows.map((r) => ({
    schema: r.schema as string,
    name: r.name as string,
    qname: `${r.schema}.${r.name}`,
    owner: r.owner as string,
    pending: r.pending as boolean,
    isDefault: r.is_default as boolean,
    from: r.from_ms === null ? NaN : Number(r.from_ms),
    to: r.to_ms === null ? NaN : Number(r.to_ms),
  }));
}

/** Standalone (non-partition) test_events_* tables a test may have left behind. */
async function strays(): Promise<string[]> {
  const rows = await db`
    SELECT n.nspname::text || '.' || c.relname::text AS qname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname IN ('public', ${PS})
      AND (c.relname ~ '^test_events_[0-9]{8}$' OR c.relname ~ '^test_events_s622_')
      AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid)
  `;
  return rows.map((r) => r.qname as string);
}

/**
 * Replace test_events' whole partition set with `layout`. By default a partition is created
 * in test_events_partitions as the maintenance role (as the script makes them); `schema:
 * 'public'` makes an old-style one (created by the superuser, then handed to the role unless
 * `owner: 'superuser'`). Since round 2 a relation in test_events_partitions that is not a day
 * table is an integrity finding, so fixtures NOT named for a day live in public.
 */
async function layOut(layout: Part[], opts: { withDefault?: boolean } = {}): Promise<void> {
  for (const p of await partitions()) {
    if (p.pending) await db.unsafe(`ALTER TABLE public.test_events DETACH PARTITION ${qual(p.schema, p.name)} FINALIZE`);
    await db.unsafe(`DROP TABLE ${qual(p.schema, p.name)}`);
  }
  for (const s of await strays()) {
    const [schema, name] = s.split(".");
    await db.unsafe(`DROP TABLE ${qual(schema, name)}`);
  }
  for (const p of layout) {
    const schema = p.schema ?? PS;
    const bounds = `FOR VALUES FROM ('${new Date(p.from).toISOString()}') TO ('${new Date(p.to).toISOString()}')`;
    if (schema === PS && p.owner !== "superuser") {
      await db.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
        await tx.unsafe(`CREATE TABLE ${qual(schema, p.name)} PARTITION OF public.test_events ${bounds}`);
      });
    } else {
      await db.unsafe(`CREATE TABLE ${qual(schema, p.name)} PARTITION OF public.test_events ${bounds}`);
      if (p.owner !== "superuser") await db.unsafe(`ALTER TABLE ${qual(schema, p.name)} OWNER TO ${OWNER_ROLE}`);
    }
  }
  if (opts.withDefault) {
    await db.unsafe(`CREATE TABLE ${qual("public", "test_events_s622_default")} PARTITION OF public.test_events DEFAULT`);
    await db.unsafe(`ALTER TABLE ${qual("public", "test_events_s622_default")} OWNER TO ${OWNER_ROLE}`);
  }
}

const signature = async () =>
  JSON.stringify([(await partitions()).map((p) => [p.qname, p.from, p.to, p.pending]), await strays()]);

const tableComment = async (): Promise<string | null> => {
  const [{ c }] = await db`SELECT obj_description('public.test_events'::regclass, 'pg_class') AS c`;
  return (c as string | null) ?? null;
};

// ── running the script ────────────────────────────────────────────────────────────────

function startScript(extraEnv: Record<string, string> = {}): { done: Promise<Run> } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    DATABASE_URL: scratchUrl,
    TEST_EVENTS_RETENTION_DAYS: "3",
    ...extraEnv,
  };
  // The holder rule (C6) reads CLOUD_RUN_TASK_ATTEMPT; never inherit one from the shell.
  if (!("CLOUD_RUN_TASK_ATTEMPT" in extraEnv)) delete env.CLOUD_RUN_TASK_ATTEMPT;
  const child = spawn(process.execPath, [SCRIPT], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (b) => (stdout += b));
  child.stderr.on("data", (b) => (stderr += b));
  const done = new Promise<Run>((resolveRun, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      const json = (text: string) =>
        text
          .split(/\r?\n/)
          .filter((l) => l.trim().startsWith("{"))
          .map((l) => JSON.parse(l) as Result);
      // ac-12: exactly one structured line per run, and on stdout only. Rejected rather than
      // asserted here: an expect() thrown inside an event handler never settles this promise.
      try {
        const fromOut = json(stdout);
        const fromErr = json(stderr);
        if (fromErr.length !== 0 || fromOut.length !== 1) {
          throw new Error(`expected exactly one JSON result line on stdout, none on stderr.\nstdout:\n${stdout}\nstderr:\n${stderr}`);
        }
        resolveRun({ code, stdout, stderr, result: fromOut[0]! });
      } catch (err) {
        reject(err);
      }
    });
  });
  return { done };
}

const runScript = (extraEnv?: Record<string, string>) => startScript(extraEnv).done;

/** Poll until the maintenance backend is waiting on a lock for `qname`; returns its pid. */
async function waitUntilBlockedOn(qname: string, timeoutMs = 15_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db`
      SELECT a.pid FROM pg_locks l
      JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND l.relation = ${qname}::regclass AND a.application_name = ${APP_NAME}
    `;
    if (rows.length > 0) return Number(rows[0].pid);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`maintenance run never blocked on ${qname}`);
}

/** Hold SHARE UPDATE EXCLUSIVE on `qname` until the returned release() is called. */
async function holdShareUpdateExclusive(qname: string): Promise<{ release: () => Promise<void> }> {
  const blocker = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  // SHARE UPDATE EXCLUSIVE is what VACUUM, ANALYZE and other DDL hold: it conflicts with the
  // detach's own SHARE UPDATE EXCLUSIVE and with nothing an INSERT takes.
  const tx = blocker.begin(async (t) => {
    await t.unsafe(`LOCK TABLE ${qname} IN SHARE UPDATE EXCLUSIVE MODE`);
    locked();
    await held;
  });
  await isLocked;
  return {
    release: async () => {
      release();
      await tx.catch(() => {});
      await blocker.end({ timeout: 5 });
    },
  };
}

/** A connection holding the maintenance advisory lock, under the given application_name. */
async function holdAdvisoryLock(applicationName: string): Promise<postgres.Sql> {
  const holder = postgres(scratchUrl, { max: 1, onnotice: () => {}, connection: { application_name: applicationName } });
  await holder.unsafe(`SELECT pg_advisory_lock(${LOCK_KEY})`);
  return holder;
}

/** Leave `qname` in "detach pending", the state an interrupted DETACH … CONCURRENTLY leaves. */
async function strandDetachPending(qname: string): Promise<void> {
  const reader = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  const detacher = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let readerStarted!: () => void;
  const started = new Promise<void>((r) => (readerStarted = r));
  try {
    // An open transaction that has touched test_events: phase 2 of the detach waits for it.
    const readerTx = reader.begin(async (tx) => {
      await tx`SELECT count(*) FROM public.test_events`;
      readerStarted();
      await held;
    });
    await started;
    const [{ pid }] = await detacher`SELECT pg_backend_pid() AS pid`;
    const detach = detacher.unsafe(`ALTER TABLE public.test_events DETACH PARTITION ${qname} CONCURRENTLY`).catch(() => {});
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [row] = await db`SELECT inhdetachpending AS p FROM pg_inherits WHERE inhrelid = ${qname}::regclass`;
      if (row?.p) break;
      if (Date.now() > deadline) throw new Error(`${qname} never became detach-pending`);
      await new Promise((r) => setTimeout(r, 50));
    }
    await db`SELECT pg_cancel_backend(${pid})`;
    await detach;
    release();
    await readerTx;
  } finally {
    release();
    await reader.end({ timeout: 5 });
    await detacher.end({ timeout: 5 });
  }
}

// ── R1 — the shared allow-list: a fresh database is clean, every named bypass is not ─────

describe("spec-622 ac-5 / ac-10 — the integrity allow-list (R1)", () => {
  async function verdict(conn: postgres.Sql = db): Promise<{ clean: boolean; findings: string[] }> {
    const [{ facts }] = await conn.unsafe(INTEGRITY_SQL, [OWNER_ROLE, "public.test_events"]);
    return evaluateIntegrity(facts);
  }

  /** Make a change, evaluate, undo it — whatever happens. */
  async function uncleanWith(change: () => Promise<void>, undo: () => Promise<void>): Promise<string[]> {
    try {
      await change();
      const v = await verdict();
      expect(v.clean).toBe(false);
      return v.findings;
    } finally {
      await undo();
    }
  }

  it("evaluates a freshly migrated database as CLEAN (pinning: a migration that changes test_events must update EXPECTED)", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    // This describe runs first, against the untouched clone of the migrated template.
    expect(await verdict()).toEqual({ clean: true, findings: [] });
  });

  it("is unclean with a permissive policy and FORCE ROW LEVEL SECURITY on test_events", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const f = await uncleanWith(
      async () => {
        await db.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
          await tx.unsafe(`CREATE POLICY s622_probe ON public.test_events AS PERMISSIVE FOR ALL USING (true)`);
          await tx.unsafe(`ALTER TABLE public.test_events FORCE ROW LEVEL SECURITY`);
        });
      },
      async () => {
        await db.unsafe(`ALTER TABLE public.test_events NO FORCE ROW LEVEL SECURITY`);
        await db.unsafe(`DROP POLICY IF EXISTS s622_probe ON public.test_events`);
      },
    );
    expect(f).toContain("policy:test_events.s622_probe");
    expect(f).toContain("rls:test_events");
  });

  it("is unclean with a CHECK constraint added NOT VALID", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const f = await uncleanWith(
      async () => {
        await db.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
          await tx.unsafe(`ALTER TABLE public.test_events ADD CONSTRAINT s622_probe CHECK (status IS NOT NULL) NOT VALID`);
        });
      },
      () => db.unsafe(`ALTER TABLE public.test_events DROP CONSTRAINT IF EXISTS s622_probe`).then(() => {}),
    );
    expect(f).toContain("constraint:test_events.s622_probe");
  });

  it("is unclean with a CHECK added to an attached child — only a detach-pending child may carry its bound CHECK", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const [{ child }] = await db`
      SELECT c.oid::regclass::text AS child FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.test_events'::regclass AND NOT i.inhdetachpending
      ORDER BY c.relname DESC LIMIT 1
    `;
    const f = await uncleanWith(
      async () => {
        await db.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
          await tx.unsafe(`ALTER TABLE ${child} ADD CONSTRAINT s622_child_probe CHECK (created_at IS NOT NULL)`);
        });
      },
      () => db.unsafe(`ALTER TABLE ${child} DROP CONSTRAINT IF EXISTS s622_child_probe`).then(() => {}),
    );
    expect(f.some((x) => x.endsWith(".s622_child_probe") && x.startsWith("constraint:"))).toBe(true);
  });

  it("is unclean with a default calling a side-effecting pg_catalog function (query_to_xml)", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const f = await uncleanWith(
      async () => {
        await db.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
          await tx.unsafe(
            `ALTER TABLE public.test_events ALTER COLUMN actor SET DEFAULT pg_catalog.query_to_xml('select 1', false, false, '')::text`,
          );
        });
      },
      () => db.unsafe(`ALTER TABLE public.test_events ALTER COLUMN actor DROP DEFAULT`).then(() => {}),
    );
    expect(f).toContain("default:test_events.actor");
  });

  it("is unclean with an object owned by a member of the role that is not the role itself", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const login = `s622_mb_w${poolId}_${randomBytes(4).toString("hex")}`;
    const pass = randomBytes(16).toString("hex");
    await db.unsafe(`CREATE ROLE ${login} LOGIN PASSWORD '${pass}'`);
    const u = new URL(scratchUrl);
    u.username = login;
    u.password = pass;
    const member = postgres(u.toString(), { max: 1, onnotice: () => {} });
    try {
      // INHERIT TRUE (the default): the member creates in the partition schema as ITSELF.
      await db.unsafe(`GRANT ${OWNER_ROLE} TO ${login}`);
      const f = await uncleanWith(
        () => member.unsafe(`CREATE FUNCTION ${PS}.s622_member_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`).then(() => {}),
        () => db.unsafe(`DROP FUNCTION IF EXISTS ${PS}.s622_member_fn()`).then(() => {}),
      );
      expect(f).toContain(`function:${PS}.s622_member_fn`);
    } finally {
      await member.end({ timeout: 5 });
      await db.unsafe(`DROP OWNED BY ${login}`).catch(() => {});
      await db.unsafe(`DROP ROLE IF EXISTS ${login}`);
    }
  });

  it("is unclean with a domain in test_events_partitions", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const f = await uncleanWith(
      async () => {
        await db.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
          await tx.unsafe(`CREATE DOMAIN ${PS}.s622_probe AS text CHECK (VALUE <> '')`);
        });
      },
      () => db.unsafe(`DROP DOMAIN IF EXISTS ${PS}.s622_probe`).then(() => {}),
    );
    expect(f).toContain(`domain:${PS}.s622_probe`);
  });

  it("is unclean with a function the role owns, a user trigger, or a non-day relation in the partition schema", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    const asRole = (stmt: string) =>
      db.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
        await tx.unsafe(stmt);
      });
    expect(
      await uncleanWith(
        () => asRole(`CREATE FUNCTION ${PS}.s622_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'`).then(() => {}),
        () => db.unsafe(`DROP FUNCTION IF EXISTS ${PS}.s622_fn()`).then(() => {}),
      ),
    ).toContain(`function:${PS}.s622_fn`);
    expect(
      await uncleanWith(
        () =>
          asRole(
            `CREATE TRIGGER s622_trg BEFORE UPDATE ON public.test_events FOR EACH ROW EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()`,
          ).then(() => {}),
        () => db.unsafe(`DROP TRIGGER IF EXISTS s622_trg ON public.test_events`).then(() => {}),
      ),
    ).toContain("trigger:test_events.s622_trg");
    expect(
      await uncleanWith(
        () => asRole(`CREATE TABLE ${PS}.s622_not_a_day (id int)`).then(() => {}),
        () => db.unsafe(`DROP TABLE IF EXISTS ${PS}.s622_not_a_day`).then(() => {}),
      ),
    ).toContain(`relation:${PS}.s622_not_a_day`);
  });

  it("is unclean when the role graph widens: test_events_owner made a member of another role", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    // Inside a transaction that is rolled back: role grants are cluster-wide.
    let findings: string[] = [];
    await db
      .begin(async (tx) => {
        await tx.unsafe(`GRANT pg_read_all_data TO ${OWNER_ROLE}`);
        const [{ facts }] = await tx.unsafe(INTEGRITY_SQL, [OWNER_ROLE, "public.test_events"]);
        findings = evaluateIntegrity(facts).findings;
        throw new Error("rollback");
      })
      .catch(() => {});
    expect(findings).toContain("role:member-of:pg_read_all_data");
    expect(await verdict()).toEqual({ clean: true, findings: [] });
  });
});

// ── ac-7 / ac-1 / ac-12 / ac-5 — drops exactly the right partitions at the real clock ───

describe("spec-622 ac-7 — one run at the database's real clock", () => {
  let T: number;
  let today: number;
  let first: Run;
  let second: Run;
  let expectedDropped: string[];
  let expectedKept: string[];

  beforeAll(async () => {
    ({ now: T, today } = await dbNow());
    const layout: Part[] = [
      // Old-style partitions in public (they age out from there): a day partition, and one
      // not named for a day (the shape of test_events_legacy).
      { schema: "public", name: dayName(today - 9 * DAY), from: today - 9 * DAY, to: today - 8 * DAY },
      { schema: "public", name: "test_events_s622_legacy", from: today - 30 * DAY, to: today - 10 * DAY },
      { name: dayName(today - 8 * DAY), from: today - 8 * DAY, to: today - 7 * DAY },
      // Not named for a day; ends exactly at T − 72h: "at or before" the cutoff, so it goes.
      // The script reads now() a moment after T, so its cutoff is at or past this bound.
      { schema: "public", name: "test_events_s622_edge_drop", from: T - 80 * HOUR, to: T - 72 * HOUR },
      // Ends an hour inside the window: kept.
      { schema: "public", name: "test_events_s622_edge_keep", from: T - 72 * HOUR, to: T - 71 * HOUR },
      // Inside the window, NAMED for an ancient day: kept, because only partitions past the
      // cutoff are candidates at all (the name/bounds gate applies before a DROP).
      { name: "test_events_20000101", from: T - 71 * HOUR, to: T - 60 * HOUR },
      { name: dayName(today), from: today, to: today + DAY },
      // Two days ahead covered by one partition not named for either: no day 10 or 11 is
      // created, because coverage — not names — decides.
      { schema: "public", name: "test_events_s622_wide", from: today + 10 * DAY, to: today + 12 * DAY },
    ];
    expectedDropped = [
      inPublic(dayName(today - 9 * DAY)),
      inPublic("test_events_s622_legacy"),
      inPs(dayName(today - 8 * DAY)),
      inPublic("test_events_s622_edge_drop"),
    ];
    expectedKept = [
      inPublic("test_events_s622_edge_keep"),
      inPs("test_events_20000101"),
      inPs(dayName(today)),
      inPublic("test_events_s622_wide"),
    ];
    await layOut(layout);
    // One row in the newer of the two kept past partitions, so the oldest partition and the
    // oldest POPULATED one differ (ac-12 reports both).
    await db`
      INSERT INTO public.test_events (subject_ref, memex_id, status, created_at)
      VALUES ('s622/fixture', gen_random_uuid(), 'pass', to_timestamp(${(T - 65 * HOUR) / 1000}))
    `;
    first = await runScript();
    second = await runScript();
  }, 90_000);

  it("drops exactly the partitions whose catalogue upper bound is at or before T − 72h, in either schema", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    expect(first.code, first.stdout + first.stderr).toBe(0);
    expect(first.result.dropped.map((d) => d.name).sort()).toEqual([...expectedDropped].sort());
    const names = (await partitions()).map((p) => p.qname);
    for (const gone of expectedDropped) expect(names).not.toContain(gone);
    for (const kept of expectedKept) expect(names).toContain(kept);
    // Dropped, not merely detached: no standalone table is left behind.
    expect(await strays()).toEqual([]);
  });

  it("leaves every day covered out to at least T + 60 days, creating only the uncovered ones", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    const parts = await partitions();
    for (let i = 0; i <= 60; i++) {
      const from = today + i * DAY;
      const covered = parts.some((p) => p.from <= from && p.to >= from + DAY);
      expect(covered, `day +${i} uncovered`).toBe(true);
    }
    expect(Math.max(...parts.map((p) => p.to))).toBeGreaterThanOrEqual(T + 60 * DAY);
    const expectedCreated = Array.from({ length: 60 }, (_, k) => k + 1)
      .filter((i) => i !== 10 && i !== 11)
      .map((i) => inPs(dayName(today + i * DAY)));
    expect(first.result.created.sort()).toEqual(expectedCreated.sort());
  });

  it("creates partitions in test_events_partitions, owned by the maintenance role, with every one of the parent's indexes", async () => {
    tagAc(AC(7));
    tagAc(AC(5));
    const parts = await partitions();
    const created = parts.filter((p) => first.result.created.includes(p.qname));
    expect(created).toHaveLength(first.result.created.length);
    expect(created.filter((p) => p.owner !== OWNER_ROLE || p.schema !== PS)).toEqual([]);
    expect(first.result.ranAs).toBe(OWNER_ROLE);
    const [{ n: parentIdx }] = await db`
      SELECT count(*)::int AS n FROM pg_index WHERE indrelid = 'public.test_events'::regclass
    `;
    const perPart = await db`
      SELECT c.oid::regclass::text AS rel, count(x.indexrelid)::int AS n
      FROM pg_class c LEFT JOIN pg_index x ON x.indrelid = c.oid
      WHERE c.oid = ANY (${first.result.created}::regclass[])
      GROUP BY c.oid
    `;
    expect(perPart).toHaveLength(first.result.created.length);
    expect(perPart.filter((r) => r.n !== parentIdx)).toEqual([]);
    // Constraints arrive as INHERITED (conislocal = false), exactly as CREATE … PARTITION OF
    // leaves them — a later migration that drops or redefines the parent's CHECK reaches them.
    const local = await db`
      SELECT conrelid::regclass::text AS rel, conname FROM pg_constraint
      WHERE conrelid = ANY (${first.result.created}::regclass[]) AND conislocal
    `;
    expect(local).toEqual([]);
  });

  it("creates and drops nothing on a second run immediately afterwards", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    expect(second.code, second.stderr).toBe(0);
    expect(second.result.created).toEqual([]);
    expect(second.result.dropped).toEqual([]);
    expect(second.result.skipped).toEqual([]);
    expect(second.result.orphans_dropped).toEqual([]);
  });

  it("writes one structured result line naming what it created, dropped and skipped", () => {
    tagAc(AC(12));
    const r = first.result;
    expect(r.event).toBe("test_events_partition_maintenance");
    expect(r.status).toBe("ok");
    expect(r.lock).toEqual({ key: LOCK_KEY, outcome: "acquired" });
    expect(r.retentionDays).toBe(3);
    expect(r.horizonDays).toBe(60);
    expect(new Date(r.dbNow).getTime()).toBeGreaterThanOrEqual(Math.floor(T));
    expect(new Date(r.cutoff as string).getTime()).toBe(new Date(r.dbNow).getTime() - 3 * DAY);
    expect(r.integrity).toEqual({ clean: true, findings: [] });
    expect(r.orphans_dropped).toEqual([]);
    expect(r.created.length).toBe(58);
    expect(r.dropped).toHaveLength(4);
    for (const d of r.dropped) {
      expect(typeof d.from).toBe("string");
      expect(typeof d.to).toBe("string");
    }
    expect(r.skipped).toEqual([]);
    expect(r.oldest?.name).toBe(inPublic("test_events_s622_edge_keep"));
    expect(r.oldestPopulated?.name).toBe(inPs("test_events_20000101"));
    // The fixture bound went in via toISOString(), which truncates T's sub-millisecond part.
    expect(new Date(r.oldestPopulated!.from).getTime()).toBe(Math.trunc(T - 71 * HOUR));
    expect(r.runRecord).toBe("written");
  });

  it("records the run on public.test_events as the retention source (C4)", async () => {
    tagAc(AC(12));
    const record = JSON.parse((await tableComment()) as string);
    // The first run found no record, so it started firstRunAt; the second carried it forward.
    expect(record).toEqual({
      writer: "spec-622",
      retentionDays: 3,
      lastRunAt: second.result.dbNow,
      firstRunAt: first.result.dbNow,
      status: "ok",
    });
  });
});

// ── M-1 / ac-7 — a day partition's bounds must match its name before it is dropped ──────

describe("spec-622 ac-7 — the name/bounds gate before DROP (review fix M-1)", () => {
  it("skips a day-named partition whose bounds are not exactly that UTC day, drops the honest one, exits non-zero", async () => {
    tagAc(AC(7));
    tagAc(AC(12));
    const { today } = await dbNow();
    const misnamed = "test_events_29991231"; // ended 8 days ago, named for 2999
    const wide = dayName(today - 12 * DAY); // named for one day, spans two
    const honest = dayName(today - 14 * DAY);
    await layOut([
      { name: misnamed, from: today - 9 * DAY, to: today - 8 * DAY },
      { name: wide, from: today - 12 * DAY, to: today - 10 * DAY },
      { name: honest, from: today - 14 * DAY, to: today - 13 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    const run = await runScript();
    expect(run.code).not.toBe(0);
    expect(run.result.status).toBe("failed");
    expect(run.result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: inPs(misnamed), reason: "bounds_mismatch" }),
        expect.objectContaining({ name: inPs(wide), reason: "bounds_mismatch" }),
      ]),
    );
    expect(run.result.dropped.map((d) => d.name)).toEqual([inPs(honest)]);
    const names = (await partitions()).map((p) => p.qname);
    expect(names).toContain(inPs(misnamed));
    expect(names).toContain(inPs(wide));
    const record = JSON.parse((await tableComment()) as string);
    expect(record.status).toBe("failed");
  }, 60_000);

  it("drops nothing inside the window when the login role's DateStyle is 'SQL, DMY' and its TimeZone is far from UTC", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    const { today } = await dbNow();
    const login = `s622_ds_w${poolId}_${randomBytes(4).toString("hex")}`;
    const pass = randomBytes(16).toString("hex");
    await db.unsafe(`CREATE ROLE ${login} LOGIN PASSWORD '${pass}'`);
    try {
      await db.unsafe(`GRANT ${OWNER_ROLE} TO ${login}`);
      // spec-692 t-2: the job's login also holds outcome_events_owner, for the run's Outcome
      // events part (deploy-partition-job.sh step 2); without it the run fails by design.
      await db.unsafe(`GRANT outcome_events_owner TO ${login}`);
      // A role-level setting applies at login, before the script runs a statement. Without the
      // script's pinned DateStyle/TimeZone, bound text would come back as e.g. '12/11/2026
      // 00:00:00 LINT', which a JS Date reads as 11 December — or not at all.
      await db.unsafe(`ALTER ROLE ${login} SET datestyle = 'SQL, DMY'`);
      await db.unsafe(`ALTER ROLE ${login} SET timezone = 'Pacific/Kiritimati'`);
      const inWindow = [0, 1, 2, 3].map((k) => dayName(today - k * DAY));
      const old = dayName(today - 10 * DAY);
      await layOut([
        { name: old, from: today - 10 * DAY, to: today - 9 * DAY },
        ...[3, 2, 1, 0].map((k) => ({ name: dayName(today - k * DAY), from: today - k * DAY, to: today - (k - 1) * DAY })),
      ]);
      const u = new URL(scratchUrl);
      u.username = login;
      u.password = pass;
      const run = await runScript({ DATABASE_URL: u.toString() });
      expect(run.code, run.stdout + run.stderr).toBe(0);
      expect(run.result.ranAs).toBe(OWNER_ROLE);
      expect(run.result.dropped.map((d) => d.name)).toEqual([inPs(old)]);
      const names = (await partitions()).map((p) => p.qname);
      for (const n of inWindow) expect(names).toContain(inPs(n));
      expect(run.result.created).toHaveLength(60);
      expect(run.result.dbNow).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    } finally {
      await db.unsafe(`DROP OWNED BY ${login}`).catch(() => {});
      await db.unsafe(`DROP ROLE IF EXISTS ${login}`);
    }
  }, 60_000);
});

// ── C2 — the integrity check refuses before any DDL ──────────────────────────────────────

describe("spec-622 ac-5 / ac-10 — integrity check before any DDL (review fix C2)", () => {
  async function refusesOnIntegrity(plant: string, unplant: string, finding: RegExp): Promise<void> {
    const { today } = await dbNow();
    // Work to do — a partition to drop, 60 days to create — so a run that ignored the check
    // would visibly change the catalogue.
    await layOut([
      { name: dayName(today - 10 * DAY), from: today - 10 * DAY, to: today - 9 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    const before = await signature();
    const commentBefore = await tableComment();
    await db.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
      await tx.unsafe(plant);
    });
    try {
      const run = await runScript();
      expect(run.code).not.toBe(0);
      expect(run.result.status).toBe("failed");
      expect(run.result.reason).toBe("integrity");
      expect(run.result.integrity?.clean).toBe(false);
      expect(run.result.integrity?.findings.some((f) => finding.test(f))).toBe(true);
      expect(run.result.created).toEqual([]);
      expect(run.result.dropped).toEqual([]);
      expect(await signature()).toBe(before);
      // No DDL at all — not even the run record.
      expect(await tableComment()).toBe(commentBefore);
    } finally {
      await db.unsafe(unplant);
    }
  }

  it("refuses when the maintenance role owns a function (here, one in test_events_partitions)", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    await refusesOnIntegrity(
      `CREATE FUNCTION ${PS}.s622_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
      `DROP FUNCTION IF EXISTS ${PS}.s622_probe()`,
      /^function:test_events_partitions\.s622_probe$/,
    );
  }, 60_000);

  it("refuses when a trigger has been put on public.test_events", async () => {
    tagAc(AC(5));
    tagAc(AC(10));
    await refusesOnIntegrity(
      `CREATE TRIGGER s622_probe BEFORE UPDATE ON public.test_events FOR EACH ROW EXECUTE FUNCTION pg_catalog.suppress_redundant_updates_trigger()`,
      `DROP TRIGGER IF EXISTS s622_probe ON public.test_events`,
      /^trigger:test_events.s622_probe$/,
    );
  }, 60_000);
});

// ── C3 — orphans, and never detaching what cannot be dropped ────────────────────────────

describe("spec-622 ac-7 / ac-5 — orphans and ownership (review fix C3)", () => {
  it("drops a detached day table past the window, in any schema, and nothing that is not one (R3)", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    tagAc(AC(5));
    const { today } = await dbNow();
    await layOut([{ name: dayName(today), from: today, to: today + DAY }]);
    const orphanPs = dayName(today - 20 * DAY);
    const orphanPublic = dayName(today - 25 * DAY);
    const notOurs = dayName(today - 21 * DAY);
    await db.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
      await tx.unsafe(`CREATE TABLE ${qual(PS, orphanPs)} (LIKE public.test_events)`);
    });
    // An orphan in public: the role cannot create there, so the superuser makes it and hands it over.
    await db.unsafe(`CREATE TABLE ${qual("public", orphanPublic)} (LIKE public.test_events)`);
    await db.unsafe(`ALTER TABLE ${qual("public", orphanPublic)} OWNER TO ${OWNER_ROLE}`);
    // Named like a day, but owned by someone else: not an orphan of ours.
    await db.unsafe(`CREATE TABLE ${qual("public", notOurs)} (LIKE public.test_events)`);
    try {
      const run = await runScript();
      expect(run.code, run.stdout + run.stderr).toBe(0);
      expect(run.result.orphans_dropped.sort()).toEqual([inPublic(orphanPublic), inPs(orphanPs)].sort());
      const left = await strays();
      expect(left).toEqual([inPublic(notOurs)]);
    } finally {
      await db.unsafe(`DROP TABLE IF EXISTS ${qual("public", notOurs)}`);
    }
  }, 60_000);

  it("leaves an in-window or undatable orphan in place, reports it, and exits non-zero (R3)", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    tagAc(AC(12));
    const { today } = await dbNow();
    await layOut([{ name: dayName(today), from: today, to: today + DAY }]);
    // A day an operator detached by hand yesterday: inside the window, so never dropped.
    const yesterday = dayName(today - DAY);
    const undatable = "test_events_s622_undatable";
    await db.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
      await tx.unsafe(`CREATE TABLE ${qual(PS, yesterday)} (LIKE public.test_events)`);
    });
    await db.unsafe(`CREATE TABLE ${qual("public", undatable)} (LIKE public.test_events)`);
    await db.unsafe(`ALTER TABLE ${qual("public", undatable)} OWNER TO ${OWNER_ROLE}`);
    try {
      const run = await runScript();
      expect(run.code).not.toBe(0);
      expect(run.result.status).toBe("failed");
      expect(run.result.orphans_dropped).toEqual([]);
      expect(run.result.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: inPs(yesterday), reason: "orphan_inside_window" }),
          expect.objectContaining({ name: inPublic(undatable), reason: "orphan_undatable" }),
        ]),
      );
      expect((await strays()).sort()).toEqual([inPublic(undatable), inPs(yesterday)].sort());
    } finally {
      await db.unsafe(`DROP TABLE IF EXISTS ${qual(PS, yesterday)}, ${qual("public", undatable)}`);
    }
  }, 60_000);

  it("sorts orphans by the shared rule: a real day past the window, a real day inside it, or no day at all", () => {
    tagAc(AC(7));
    tagAc(AC(1));
    const cutoff = Date.UTC(2026, 10, 11, 9, 30); // 2026-11-11T09:30Z
    const rows = [
      "test_events_20261110", // ends 2026-11-11T00:00Z ≤ cutoff: droppable
      "test_events_20261111", // ends 2026-11-12T00:00Z > cutoff: inside the window
      "test_events_20261340", // not a real date: undatable
      "test_events_2026111", // seven digits: undatable
      "test_events_legacy",
      "something_else",
    ].map((name) => ({ schema: "public", name, bytes: 1 }));
    const c = classifyOrphans(rows, cutoff);
    expect(c.droppable.map((r) => r.name)).toEqual(["test_events_20261110"]);
    expect(c.insideWindow.map((r) => r.name)).toEqual(["test_events_20261111"]);
    expect(c.undatable.map((r) => r.name)).toEqual([
      "test_events_20261340",
      "test_events_2026111",
      "test_events_legacy",
      "something_else",
    ]);
    // A day that ends exactly at the cutoff is past it ("at or before").
    expect(classifyOrphans([{ name: "test_events_20261110" }], Date.UTC(2026, 10, 11)).droppable).toHaveLength(1);
  });

  it("never detaches a partition it could not then drop: one owned by another role is skipped as not_owner, still attached", async () => {
    tagAc(AC(7));
    tagAc(AC(5));
    const { today } = await dbNow();
    const foreign = dayName(today - 10 * DAY);
    await layOut([
      { schema: "public", name: foreign, from: today - 10 * DAY, to: today - 9 * DAY, owner: "superuser" },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    const run = await runScript();
    expect(run.code).not.toBe(0);
    expect(run.result.status).toBe("failed");
    expect(run.result.skipped).toEqual([expect.objectContaining({ name: inPublic(foreign), reason: "not_owner" })]);
    const still = (await partitions()).find((p) => p.qname === inPublic(foreign));
    expect(still, "the foreign partition must stay attached").toBeDefined();
    expect(still?.pending).toBe(false);
    expect(await strays()).toEqual([]);
  }, 60_000);
});

// ── ac-8 / C6 — the advisory lock, and who holds it ─────────────────────────────────────

describe("spec-622 ac-8 — the advisory lock and the holder rule (review fix C6)", () => {
  async function withWork(): Promise<string> {
    const { today } = await dbNow();
    await layOut([
      { name: dayName(today - 10 * DAY), from: today - 10 * DAY, to: today - 9 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    return signature();
  }

  it("exits 0 with no DDL, and says why, when a recent maintenance run holds the lock", async () => {
    tagAc(AC(8));
    tagAc(AC(12));
    const before = await withWork();
    const holder = await holdAdvisoryLock(APP_NAME);
    try {
      const run = await runScript();
      expect(run.code).toBe(0);
      expect(run.result.status).toBe("skipped");
      expect(run.result.lock.key).toBe(LOCK_KEY);
      expect(run.result.lock.outcome).toBe("held_elsewhere");
      expect(run.result.lock.holder?.application_name).toBe(APP_NAME);
      expect(run.result.created).toEqual([]);
      expect(run.result.dropped).toEqual([]);
      expect(run.stdout).toMatch(/another maintenance run holds the lock/i);
      expect(await signature()).toBe(before);
    } finally {
      await holder.end({ timeout: 5 });
    }
  }, 30_000);

  it("waits out a holder this login cannot see, then runs and records how long it waited", async () => {
    tagAc(AC(8));
    tagAc(AC(9));
    await withWork();
    // The holder is the superuser, named like a maintenance run; the script logs in as a
    // plain member of test_events_owner, which pg_stat_activity does not show another role's
    // backend_start. That is the deploy-step-1c-vs-job case: it must wait, not alert.
    const login = `s622_lk_w${poolId}_${randomBytes(4).toString("hex")}`;
    const pass = randomBytes(16).toString("hex");
    await db.unsafe(`CREATE ROLE ${login} LOGIN PASSWORD '${pass}'`);
    const holder = await holdAdvisoryLock(APP_NAME);
    try {
      await db.unsafe(`GRANT ${OWNER_ROLE} TO ${login}`);
      // spec-692 t-2: and outcome_events_owner, as the job's login is granted both.
      await db.unsafe(`GRANT outcome_events_owner TO ${login}`);
      const u = new URL(scratchUrl);
      u.username = login;
      u.password = pass;
      const run = startScript({ DATABASE_URL: u.toString(), PARTITION_LOCK_WAIT_SECONDS: "60" });
      await new Promise((r) => setTimeout(r, 3_000));
      await holder.end({ timeout: 5 }); // the "deploy" finishes and lets go
      const done = await run.done;
      expect(done.code, done.stdout + done.stderr).toBe(0);
      expect(done.result.status).toBe("ok");
      expect(done.result.lock.outcome).toBe("acquired");
      expect(done.result.lock.waitedMs).toBeGreaterThanOrEqual(2_000);
      expect(done.result.lock.waitedMs).toBeLessThan(60_000);
      expect(done.result.created).toHaveLength(60);
      expect(done.stdout).toMatch(/waiting up to 60s/);
    } finally {
      await holder.end({ timeout: 5 }).catch(() => {});
      await db.unsafe(`DROP OWNED BY ${login}`).catch(() => {});
      await db.unsafe(`DROP ROLE IF EXISTS ${login}`);
    }
  }, 90_000);

  it("waits the bound, then exits non-zero (lock_held_stale), when the holder is not a maintenance run and never lets go", async () => {
    tagAc(AC(8));
    tagAc(AC(9));
    const before = await withWork();
    const holder = await holdAdvisoryLock("psql");
    try {
      const run = await runScript({ PARTITION_LOCK_WAIT_SECONDS: "3" });
      expect(run.code).not.toBe(0);
      expect(run.result.status).toBe("failed");
      expect(run.result.reason).toBe("lock_held_stale");
      expect(run.result.lock.waitedMs).toBeGreaterThanOrEqual(3_000);
      expect(run.result.lock.holder).toEqual(expect.objectContaining({ application_name: "psql", state: "idle" }));
      expect(await signature()).toBe(before);
    } finally {
      await holder.end({ timeout: 5 });
    }
  }, 30_000);

  it("cannot have its wait switched off: PARTITION_LOCK_WAIT_SECONDS=0 still waits (clamped to at least 1s)", async () => {
    tagAc(AC(8));
    await withWork();
    const holder = await holdAdvisoryLock("psql");
    try {
      const run = await runScript({ PARTITION_LOCK_WAIT_SECONDS: "0" });
      expect(run.code).not.toBe(0);
      expect(run.result.reason).toBe("lock_held_stale");
      expect(run.result.lock.waitedMs).toBeGreaterThanOrEqual(1_000);
    } finally {
      await holder.end({ timeout: 5 });
    }
  }, 30_000);

  it("on a retry attempt, waits rather than skips even for a recent maintenance holder — and fails if it never lets go", async () => {
    tagAc(AC(8));
    tagAc(AC(9));
    await withWork();
    const holder = await holdAdvisoryLock(APP_NAME);
    try {
      const run = await runScript({ CLOUD_RUN_TASK_ATTEMPT: "1", PARTITION_LOCK_WAIT_SECONDS: "3" });
      expect(run.code).not.toBe(0);
      expect(run.result.reason).toBe("lock_held_stale");
      expect(run.result.lock.waitedMs).toBeGreaterThanOrEqual(3_000);
      expect(run.stdout).toMatch(/retry attempt 1/);
    } finally {
      await holder.end({ timeout: 5 });
    }
  }, 30_000);
});

// ── ac-9 / ac-4 / ac-8 — a blocked detach gives way, and emission inserts keep flowing ─────

describe("spec-622 ac-9 — DETACH … CONCURRENTLY under lock_timeout, with bounded retries", () => {
  it("retries, leaves the blocked partition attached, carries on, exits non-zero; inserts and a concurrent run are unaffected", async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    tagAc(AC(8));
    const { today } = await dbNow();
    const blocked = inPs(dayName(today - 12 * DAY));
    const free = inPs(dayName(today - 11 * DAY));
    await layOut([
      // Older first, so the script meets the blocked one BEFORE the free one: dropping the
      // free one afterwards proves it carried on rather than stopping at the first failure.
      { name: dayName(today - 12 * DAY), from: today - 12 * DAY, to: today - 11 * DAY },
      { name: dayName(today - 11 * DAY), from: today - 11 * DAY, to: today - 10 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);

    const blocker = await holdShareUpdateExclusive(blocked);
    try {
      const started = Date.now();
      const run = startScript();
      // The run creates the 60-day horizon first (ATTACH takes SHARE UPDATE EXCLUSIVE on the
      // parent only, so the blocker does not hold that up), then meets the blocked detach.
      await waitUntilBlockedOn(blocked, 45_000);

      // An emission INSERT into today's partition while the run is stuck on the detach.
      const t0 = Date.now();
      await db`
        INSERT INTO public.test_events (subject_ref, memex_id, status)
        VALUES ('s622/during-run', gen_random_uuid(), 'pass')
      `;
      expect(Date.now() - t0).toBeLessThan(5_000);

      // A second run starting now finds the lock held by a recent maintenance run and stands
      // down (ac-8).
      const concurrent = await runScript();
      expect(concurrent.code).toBe(0);
      expect(concurrent.result.lock.outcome).toBe("held_elsewhere");
      expect(concurrent.stdout).toMatch(/another maintenance run holds the lock/i);

      const done = await run.done;
      expect(done.code).not.toBe(0);
      expect(done.result.status).toBe("failed");
      const skip = done.result.skipped.find((s) => s.name === blocked);
      expect(skip?.reason).toBe("lock_timeout");
      // Bounded: three attempts of a 3s lock_timeout, not an indefinite wait.
      expect(skip?.attempts).toBe(3);
      expect(Date.now() - started).toBeLessThan(75_000);
      expect(done.result.dropped.map((d) => d.name)).toEqual([free]);
      expect(done.stdout + done.stderr).toContain(blocked);

      const parts = await partitions();
      const stillThere = parts.find((p) => p.qname === blocked);
      expect(stillThere, "blocked partition must stay attached").toBeDefined();
      expect(stillThere?.pending).toBe(false);
      expect(parts.map((p) => p.qname)).not.toContain(free);
    } finally {
      await blocker.release();
    }
  }, 120_000);

  it("stops, without running DDL on a replacement connection, when its connection is lost mid-run (code review 5)", async () => {
    tagAc(AC(9));
    tagAc(AC(8));
    const { today } = await dbNow();
    const blocked = inPs(dayName(today - 12 * DAY));
    const next = inPs(dayName(today - 11 * DAY));
    await layOut([
      { name: dayName(today - 12 * DAY), from: today - 12 * DAY, to: today - 11 * DAY },
      { name: dayName(today - 11 * DAY), from: today - 11 * DAY, to: today - 10 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    const commentBefore = await tableComment();
    const blocker = await holdShareUpdateExclusive(blocked);
    try {
      const run = startScript();
      const pid = await waitUntilBlockedOn(blocked, 45_000);
      // The connection holding the advisory lock and the SET ROLE goes away mid-run.
      await db`SELECT pg_terminate_backend(${pid})`;
      const done = await run.done;
      expect(done.code).not.toBe(0);
      expect(done.result.status).toBe("failed");
      expect(done.result.error).toMatch(/connection (was )?(lost|replaced)/i);
      // Nothing after the loss ran: the next partition is still attached, and no run record
      // was written from a connection that held neither the lock nor the role.
      expect((await partitions()).map((p) => p.qname)).toContain(next);
      expect(await tableComment()).toBe(commentBefore);
    } finally {
      await blocker.release();
    }
  }, 120_000);

  it("finalises a partition an interrupted run left detach-pending, then drops it", async () => {
    tagAc(AC(9));
    tagAc(AC(7));
    const { today } = await dbNow();
    const stranded = inPs(dayName(today - 9 * DAY));
    await layOut([
      { name: dayName(today - 9 * DAY), from: today - 9 * DAY, to: today - 8 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    await strandDetachPending(stranded);
    expect((await partitions()).find((p) => p.qname === stranded)?.pending).toBe(true);

    const run = await runScript();
    expect(run.code, run.stdout + run.stderr).toBe(0);
    expect(run.result.dropped).toEqual([expect.objectContaining({ name: stranded, finalized: true })]);
    expect(await strays()).toEqual([]);
  }, 60_000);

  it("leaves a detach-pending partition INSIDE the window alone, does not count it as coverage, and fails", async () => {
    tagAc(AC(9));
    const { today } = await dbNow();
    const live = inPs(dayName(today));
    await layOut([{ name: dayName(today), from: today, to: today + DAY }]);
    await strandDetachPending(live);
    const before = await signature();

    const run = await runScript();
    expect(run.code).not.toBe(0);
    expect(run.result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: live, reason: "detach_pending_inside_window" }),
        // Code review 6: a pending child is not coverage. Its day is reported as a gap rather
        // than silently counted — Postgres would refuse a new partition over the pending range
        // anyway (42P17, measured), so the run does not try.
        expect.objectContaining({ name: live, reason: "detach_pending_overlap" }),
      ]),
    );
    expect((await partitions()).find((p) => p.qname === live)?.pending).toBe(true);
    // It still created the rest of the horizon — the pending partition does not stop the run.
    expect(run.result.created.length).toBe(60);
    expect(before).not.toBe(await signature());
  }, 60_000);

  it("refuses to run, with no DDL, if a DEFAULT partition exists (CONCURRENTLY cannot run beside one)", async () => {
    tagAc(AC(9));
    tagAc(AC(12));
    const { today } = await dbNow();
    await layOut([{ name: dayName(today - 10 * DAY), from: today - 10 * DAY, to: today - 9 * DAY }], {
      withDefault: true,
    });
    const before = await signature();
    const run = await runScript();
    expect(run.code).not.toBe(0);
    expect(run.result.status).toBe("failed");
    expect(run.result.error).toMatch(/DEFAULT partition/);
    expect(run.result.created).toEqual([]);
    expect(run.result.dropped).toEqual([]);
    expect(await signature()).toBe(before);
  }, 30_000);
});

// ── C4 / ac-4 — the run record's COMMENT does not block emission inserts ─────────────────

describe("spec-622 ac-4 — COMMENT ON TABLE public.test_events takes a lock inserts do not wait on", () => {
  it("holds SHARE UPDATE EXCLUSIVE, and an INSERT through the parent completes while it is held", async () => {
    tagAc(AC(4));
    tagAc(AC(12));
    const { today } = await dbNow();
    await layOut([{ name: dayName(today), from: today, to: today + DAY }]);
    const commenter = postgres(scratchUrl, { max: 1, onnotice: () => {} });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let modes!: (m: string[]) => void;
    const gotModes = new Promise<string[]>((r) => (modes = r));
    const tx = commenter
      .begin(async (t) => {
        await t.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
        await t.unsafe(`COMMENT ON TABLE public.test_events IS '{"writer":"spec-622-lock-probe"}'`);
        const rows = await t`
          SELECT mode FROM pg_locks WHERE pid = pg_backend_pid() AND relation = 'public.test_events'::regclass
        `;
        modes(rows.map((r) => r.mode as string));
        await held;
        throw new Error("rollback");
      })
      .catch(() => {});
    try {
      expect(await gotModes).toEqual(["ShareUpdateExclusiveLock"]);
      const t0 = Date.now();
      await db`INSERT INTO public.test_events (subject_ref, memex_id, status) VALUES ('s622/comment', gen_random_uuid(), 'pass')`;
      expect(Date.now() - t0).toBeLessThan(1_000);
    } finally {
      release();
      await tx;
      await commenter.end({ timeout: 5 });
    }
  }, 30_000);
});

// ── R4 — retention is a code constant ─────────────────────────────────────────────────

describe("spec-622 ac-7 / ac-12 — retention is a code constant (R4)", () => {
  it("ignores TEST_EVENTS_RETENTION_DAYS and enforces the server's default window", async () => {
    tagAc(AC(7));
    tagAc(AC(12));
    tagAc(AC(1));
    const serverDefault = Number(/const DEFAULT_RETENTION_DAYS = (\d+);/.exec(readFileSync(RETENTION_TS, "utf8"))?.[1]);
    expect(serverDefault).toBe(3);
    const { today } = await dbNow();
    // Days today−3 … today−5: with a 10-day window none would go; with the real 3-day window
    // the two whose day ended before now − 72h do.
    await layOut([
      { name: dayName(today - 5 * DAY), from: today - 5 * DAY, to: today - 4 * DAY },
      { name: dayName(today - 4 * DAY), from: today - 4 * DAY, to: today - 3 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    const run = await runScript({ TEST_EVENTS_RETENTION_DAYS: "10" });
    expect(run.code, run.stdout + run.stderr).toBe(0);
    expect(run.result.retentionDays).toBe(serverDefault);
    expect(new Date(run.result.cutoff as string).getTime()).toBe(new Date(run.result.dbNow).getTime() - serverDefault * DAY);
    expect(run.result.dropped.map((d) => d.name).sort()).toEqual(
      [inPs(dayName(today - 5 * DAY)), inPs(dayName(today - 4 * DAY))].sort(),
    );
    expect(JSON.parse((await tableComment()) as string).retentionDays).toBe(serverDefault);
  }, 60_000);
});

// ── R5 — firstRunAt is carried forward only from a believable record ────────────────────

describe("spec-622 ac-12 — the run record's firstRunAt (R5)", () => {
  async function runWithPreviousComment(comment: string | null): Promise<{ run: Run; record: Record<string, unknown> }> {
    const { today } = await dbNow();
    await layOut([{ name: dayName(today), from: today, to: today + DAY }]);
    await db.unsafe(
      comment === null
        ? `COMMENT ON TABLE public.test_events IS NULL`
        : `COMMENT ON TABLE public.test_events IS '${comment.replace(/'/g, "''")}'`,
    );
    const run = await runScript();
    return { run, record: JSON.parse((await tableComment()) as string) };
  }

  it("carries firstRunAt forward from the previous valid record", async () => {
    tagAc(AC(12));
    const earlier = "2026-10-01T01:00:00.000Z";
    const { run, record } = await runWithPreviousComment(
      JSON.stringify({ writer: "spec-622", retentionDays: 3, lastRunAt: "2026-11-01T01:00:00.000Z", firstRunAt: earlier, status: "ok" }),
    );
    expect(run.code, run.stdout + run.stderr).toBe(0);
    expect(record.firstRunAt).toBe(earlier);
    expect(record.lastRunAt).toBe(run.result.dbNow);
  }, 60_000);

  it("starts firstRunAt afresh when there is no record, a foreign one, or one dated in the future", async () => {
    tagAc(AC(12));
    for (const previous of [
      null,
      "a human note",
      JSON.stringify({ writer: "someone-else", firstRunAt: "2026-01-01T00:00:00.000Z" }),
      JSON.stringify({ writer: "spec-622", retentionDays: 3, lastRunAt: "2999-01-01T00:00:00.000Z", firstRunAt: "2999-01-01T00:00:00.000Z", status: "ok" }),
    ]) {
      const { run, record } = await runWithPreviousComment(previous);
      expect(run.code, `${previous}: ${run.stdout}${run.stderr}`).toBe(0);
      expect(record.firstRunAt, String(previous)).toBe(run.result.dbNow);
    }
  }, 120_000);
});

// ── ac-12 — deploy.sh step 1c stays a non-fatal second runner ─────────────────────────────

describe("spec-622 ac-12 — deploy.sh step 1c", () => {
  it("runs the same script and logs a failure as a WARNING without aborting the deploy", () => {
    tagAc(AC(12));
    const sh = readFileSync(DEPLOY_SH, "utf8").replace(/\r\n/g, "\n");
    const block = /if ! DATABASE_URL="\$\{DB_URL\}" node "\$\{PKG_DIR\}\/scripts\/maintain-test-events-partitions\.mjs"; then\n([\s\S]*?)\nfi\n/.exec(
      sh,
    );
    expect(block, "step 1c must invoke the script inside `if ! …; then … fi`").not.toBeNull();
    expect(block![1]).toMatch(/WARNING/);
    expect(block![1]).not.toMatch(/\bexit\b/);
  });
});

// ── CLOUD_SQL_SOCKET — the Cloud Run job reaches Cloud SQL through a socket directory ──────

describe("spec-622 t-1 — connecting through a Cloud SQL socket (CLOUD_SQL_SOCKET)", () => {
  const userInfo = `${encodeURIComponent(decodeURIComponent(workerUrl.username))}:${encodeURIComponent(decodeURIComponent(workerUrl.password))}`;
  // The natural socket URL: credentials and database, no host. postgres.js cannot parse it.
  const socketUrl = `postgresql://${userInfo}@/${scratchDb}`;

  const refusals: Array<[string, Record<string, string>, RegExp]> = [
    ["a relative socket directory", { CLOUD_SQL_SOCKET: "cloudsql/p:r:i", DATABASE_URL: socketUrl }, /CLOUD_SQL_SOCKET must be an absolute/],
    [
      "a ?host= in the URL as well as the socket",
      { CLOUD_SQL_SOCKET: "/cloudsql/p:r:i", DATABASE_URL: `postgresql://${userInfo}@localhost/${scratchDb}?host=/cloudsql/p:r:i` },
      /\?host= and CLOUD_SQL_SOCKET/,
    ],
    ["a URL naming no database", { CLOUD_SQL_SOCKET: "/cloudsql/p:r:i", DATABASE_URL: `postgresql://${userInfo}@/` }, /must still name the user and the database/],
  ];
  for (const [label, env, message] of refusals) {
    it(`refuses ${label}, before connecting, with one result line saying why`, async () => {
      tagAc(AC(12));
      const run = await runScript(env);
      expect(run.code).not.toBe(0);
      expect(run.result.status).toBe("failed");
      expect(run.result.error).toMatch(message);
      expect(run.result.lock.outcome).toBe("not_attempted");
    });
  }

  // A real socket needs a POSIX socket file; Windows' Node maps socket paths to named pipes.
  // CI (Linux) runs it. The relay stands in for the Cloud SQL connector's socket: it accepts
  // on <dir>/.s.PGSQL.5432 and forwards to the test server's TCP port.
  it.skipIf(process.platform === "win32")(
    "runs end to end through the socket directory, taking user, password and database from the URL",
    async () => {
      tagAc(AC(12));
      tagAc(AC(7));
      const dir = mkdtempSync(join(tmpdir(), "s622-cloudsql-"));
      const relay = createServer((client) => {
        const upstream = createConnection(Number(workerUrl.port || 5432), workerUrl.hostname || "127.0.0.1");
        client.pipe(upstream).pipe(client);
        client.on("error", () => upstream.destroy());
        upstream.on("error", () => client.destroy());
      });
      await new Promise<void>((r) => relay.listen(join(dir, ".s.PGSQL.5432"), r));
      try {
        const { today } = await dbNow();
        await layOut([{ name: dayName(today), from: today, to: today + DAY }]);
        const run = await runScript({ CLOUD_SQL_SOCKET: dir, DATABASE_URL: socketUrl });
        expect(run.code, run.stderr).toBe(0);
        expect(run.stdout).toContain(`Cloud SQL socket in ${dir}`);
        expect(run.result.lock.outcome).toBe("acquired");
        expect(run.result.ranAs).toBe(OWNER_ROLE);
        expect(run.result.created).toHaveLength(60);
      } finally {
        await new Promise<void>((r) => relay.close(() => r()));
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
