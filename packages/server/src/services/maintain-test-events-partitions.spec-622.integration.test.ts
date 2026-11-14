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
// test_events there is owned by test_events_owner (0180) and the script runs under
// SET ROLE exactly as it will in production.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-622";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "../../scripts/maintain-test-events-partitions.mjs");
const DEPLOY_SH = resolve(HERE, "../../deploy.sh");

// Must equal ADVISORY_LOCK_KEY in the script; the result line reports the key it used and
// the ac-8 test asserts the two agree, so a drift fails loudly rather than silently testing
// a different lock.
const LOCK_KEY = "8387236824803079283";
const APP_NAME = "memex-partition-maintenance";
const OWNER_ROLE = "test_events_owner";
const DAY = 86_400_000;
const HOUR = 3_600_000;

type Part = { name: string; from: number; to: number };
type Result = {
  event: string;
  status: "ok" | "skipped" | "failed";
  lock: { key: string; outcome: string };
  ranAs: string;
  retentionDays: number;
  horizonDays: number;
  dbNow: string;
  cutoff: string | null;
  created: string[];
  dropped: Array<{ name: string; from: string; to: string; finalized?: boolean }>;
  skipped: Array<{ name: string; reason: string; attempts?: number }>;
  oldest: { name: string; from: string; to: string } | null;
  oldestPopulated: { name: string; from: string; to: string } | null;
  error?: string;
};
type Run = { code: number | null; stdout: string; stderr: string; result: Result };

// ── scratch database ──────────────────────────────────────────────────────────────────

const workerUrl = new URL(process.env.DATABASE_URL as string);
const workerDb = decodeURIComponent(workerUrl.pathname.slice(1));
const templateDb = workerDb.replace(/_w\d+$/, "");
const scratchDb = `${templateDb}_s622_w${(process.env.VITEST_POOL_ID ?? "0").replace(/\D/g, "") || "0"}`;
const scratchUrl = (() => {
  const u = new URL(workerUrl.toString());
  u.pathname = `/${scratchDb}`;
  return u.toString();
})();
const adminUrl = (() => {
  const u = new URL(workerUrl.toString());
  u.pathname = "/postgres";
  return u.toString();
})();
const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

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

async function dbNow(): Promise<{ now: number; today: number }> {
  const [{ now }] = await db`SELECT now() AS now`;
  const ms = new Date(now as Date).getTime();
  const d = new Date(ms);
  return { now: ms, today: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) };
}

const dayName = (ms: number) => `test_events_${new Date(ms).toISOString().slice(0, 10).replace(/-/g, "")}`;

async function partitions(): Promise<Array<Part & { owner: string; pending: boolean; isDefault: boolean }>> {
  const rows = await db`
    SELECT c.relname::text AS name, c.relowner::regrole::text AS owner,
           i.inhdetachpending AS pending, pg_get_expr(c.relpartbound, c.oid) AS bound
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'test_events'::regclass
    ORDER BY c.relname
  `;
  return rows.map((r) => {
    const m = /FROM \('([^']+)'\) TO \('([^']+)'\)/.exec(r.bound as string);
    return {
      name: r.name as string,
      owner: r.owner as string,
      pending: r.pending as boolean,
      isDefault: r.bound === "DEFAULT",
      from: m ? new Date(m[1]).getTime() : NaN,
      to: m ? new Date(m[2]).getTime() : NaN,
    };
  });
}

/** Replace test_events' whole partition set with `layout`, created as the maintenance role. */
async function layOut(layout: Part[], opts: { withDefault?: boolean } = {}): Promise<void> {
  for (const p of await partitions()) {
    if (p.pending) await db.unsafe(`ALTER TABLE test_events DETACH PARTITION ${q(p.name)} FINALIZE`);
    await db.unsafe(`DROP TABLE ${q(p.name)}`);
  }
  await db.begin(async (tx) => {
    await tx.unsafe(`SET LOCAL ROLE ${OWNER_ROLE}`);
    for (const p of layout) {
      await tx.unsafe(
        `CREATE TABLE ${q(p.name)} PARTITION OF test_events FOR VALUES FROM ` +
          `('${new Date(p.from).toISOString()}') TO ('${new Date(p.to).toISOString()}')`,
      );
    }
    if (opts.withDefault) await tx.unsafe(`CREATE TABLE test_events_s622_default PARTITION OF test_events DEFAULT`);
  });
}

const signature = async () => JSON.stringify((await partitions()).map((p) => [p.name, p.from, p.to, p.pending]));

// ── running the script ────────────────────────────────────────────────────────────────

function startScript(extraEnv: Record<string, string> = {}): { done: Promise<Run>; pid: () => number | undefined } {
  const child = spawn(process.execPath, [SCRIPT], {
    env: { ...process.env, DATABASE_URL: scratchUrl, TEST_EVENTS_RETENTION_DAYS: "3", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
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
  return { done, pid: () => child.pid };
}

const runScript = (extraEnv?: Record<string, string>) => startScript(extraEnv).done;

/** Poll until the maintenance backend is waiting on a lock for `relname`. */
async function waitUntilBlockedOn(relname: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db`
      SELECT 1 FROM pg_locks l
      JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted AND l.relation = ${relname}::regclass AND a.application_name = ${APP_NAME}
    `;
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`maintenance run never blocked on ${relname}`);
}

/** Leave `name` in "detach pending", the state an interrupted DETACH … CONCURRENTLY leaves. */
async function strandDetachPending(name: string): Promise<void> {
  const reader = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  const detacher = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let readerStarted!: () => void;
  const started = new Promise<void>((r) => (readerStarted = r));
  try {
    // An open transaction that has touched test_events: phase 2 of the detach waits for it.
    const readerTx = reader.begin(async (tx) => {
      await tx`SELECT count(*) FROM test_events`;
      readerStarted();
      await held;
    });
    await started;
    const [{ pid }] = await detacher`SELECT pg_backend_pid() AS pid`;
    const detach = detacher.unsafe(`ALTER TABLE test_events DETACH PARTITION ${q(name)} CONCURRENTLY`).catch(() => {});
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [row] = await db`
        SELECT inhdetachpending AS p FROM pg_inherits WHERE inhrelid = ${name}::regclass
      `;
      if (row?.p) break;
      if (Date.now() > deadline) throw new Error(`${name} never became detach-pending`);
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

// ── ac-7 / ac-1 / ac-12 — drops exactly the right partitions at the real clock ───────────

describe("spec-622 ac-7 — one run at the database's real clock", () => {
  let T: number;
  let today: number;
  let first: Run;
  let second: Run;
  let expectedKept: string[];
  const expectedDropped = ["test_events_29991231", "", "test_events_s622_edge_drop"];

  beforeAll(async () => {
    ({ now: T, today } = await dbNow());
    expectedDropped[1] = dayName(today - 8 * DAY);
    const layout: Part[] = [
      // Ended long ago, but NAMED as if it were far in the future: dropped on its bounds.
      { name: "test_events_29991231", from: today - 9 * DAY, to: today - 8 * DAY },
      { name: dayName(today - 8 * DAY), from: today - 8 * DAY, to: today - 7 * DAY },
      // Ends exactly at T − 72h: "at or before" the cutoff, so it goes. The script reads
      // now() a moment after T, so its cutoff is at or past this bound.
      { name: "test_events_s622_edge_drop", from: T - 80 * HOUR, to: T - 72 * HOUR },
      // Ends an hour inside the window: kept.
      { name: "test_events_s622_edge_keep", from: T - 72 * HOUR, to: T - 71 * HOUR },
      // Inside the window, but NAMED as if it were ancient: kept on its bounds.
      { name: "test_events_20000101", from: T - 71 * HOUR, to: T - 60 * HOUR },
      { name: dayName(today), from: today, to: today + DAY },
      // Two days ahead covered by one partition not named for either: no day 10 or 11 is
      // created, because coverage — not names — decides.
      { name: "test_events_s622_wide", from: today + 10 * DAY, to: today + 12 * DAY },
    ];
    expectedKept = ["test_events_s622_edge_keep", "test_events_20000101", dayName(today), "test_events_s622_wide"];
    await layOut(layout);
    // One row in the newer of the two kept past partitions, so the oldest partition and the
    // oldest POPULATED one differ (ac-12 reports both).
    await db`
      INSERT INTO test_events (subject_ref, memex_id, status, created_at)
      VALUES ('s622/fixture', gen_random_uuid(), 'pass', ${new Date(T - 65 * HOUR)})
    `;
    first = await runScript();
    second = await runScript();
  }, 90_000);

  it("drops exactly the partitions whose catalogue upper bound is at or before T − 72h", async () => {
    tagAc(AC(7));
    tagAc(AC(1));
    expect(first.code, first.stderr).toBe(0);
    expect(first.result.dropped.map((d) => d.name).sort()).toEqual([...expectedDropped].sort());
    const names = (await partitions()).map((p) => p.name);
    for (const gone of expectedDropped) expect(names).not.toContain(gone);
    for (const kept of expectedKept) expect(names).toContain(kept);
    // Dropped, not merely detached: no standalone table is left behind.
    const left = await db`SELECT relname FROM pg_class WHERE relname IN ${db(expectedDropped)}`;
    expect(left).toHaveLength(0);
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
      .map((i) => dayName(today + i * DAY));
    expect(first.result.created.sort()).toEqual(expectedCreated.sort());
  });

  it("creates partitions owned by the maintenance role, with every one of the parent's indexes", async () => {
    tagAc(AC(7));
    const parts = await partitions();
    const created = parts.filter((p) => first.result.created.includes(p.name));
    expect(created.filter((p) => p.owner !== OWNER_ROLE)).toEqual([]);
    expect(first.result.ranAs).toBe(OWNER_ROLE);
    const [{ n: parentIdx }] = await db`
      SELECT count(*)::int AS n FROM pg_index WHERE indrelid = 'test_events'::regclass
    `;
    const perPart = await db`
      SELECT c.relname::text AS name, count(x.indexrelid)::int AS n
      FROM pg_class c LEFT JOIN pg_index x ON x.indrelid = c.oid
      WHERE c.relname IN ${db(first.result.created)}
      GROUP BY c.relname
    `;
    expect(perPart.filter((r) => r.n !== parentIdx)).toEqual([]);
    // Constraints arrive as INHERITED (conislocal = false), exactly as CREATE … PARTITION OF
    // leaves them — a later migration that drops or redefines the parent's CHECK reaches them.
    const local = await db`
      SELECT conrelid::regclass::text AS rel, conname FROM pg_constraint
      WHERE conrelid IN (SELECT oid FROM pg_class WHERE relname IN ${db(first.result.created)}) AND conislocal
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
  });

  it("writes one structured result line naming what it created, dropped and skipped", () => {
    tagAc(AC(12));
    const r = first.result;
    expect(r.event).toBe("test_events_partition_maintenance");
    expect(r.status).toBe("ok");
    expect(r.lock).toEqual({ key: LOCK_KEY, outcome: "acquired" });
    expect(r.retentionDays).toBe(3);
    expect(r.horizonDays).toBe(60);
    expect(new Date(r.dbNow).getTime()).toBeGreaterThanOrEqual(T);
    expect(new Date(r.cutoff as string).getTime()).toBe(new Date(r.dbNow).getTime() - 3 * DAY);
    expect(r.created.length).toBe(58);
    expect(r.dropped).toHaveLength(3);
    for (const d of r.dropped) {
      expect(typeof d.from).toBe("string");
      expect(typeof d.to).toBe("string");
    }
    expect(r.skipped).toEqual([]);
    expect(r.oldest?.name).toBe("test_events_s622_edge_keep");
    expect(r.oldestPopulated?.name).toBe("test_events_20000101");
    expect(new Date(r.oldestPopulated!.from).getTime()).toBe(T - 71 * HOUR);
  });
});

// ── ac-8 — a second run while one holds the lock does nothing ─────────────────────────────

describe("spec-622 ac-8 — the advisory lock", () => {
  it("exits 0 with no DDL, and says why, when another session holds the maintenance lock", async () => {
    tagAc(AC(8));
    tagAc(AC(12));
    const { today } = await dbNow();
    // Work to do — one partition to drop, 59 days to create — so a run that ignored the lock
    // would visibly change the catalogue.
    await layOut([
      { name: dayName(today - 10 * DAY), from: today - 10 * DAY, to: today - 9 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    const before = await signature();
    const holder = postgres(scratchUrl, { max: 1, onnotice: () => {} });
    try {
      // Advisory locks are per-database, so the holder takes it in the same database the
      // script connects to — as deploy.sh step 1c and the scheduled job both do.
      await holder.unsafe(`SELECT pg_advisory_lock(${LOCK_KEY})`);
      const run = await runScript();
      expect(run.code).toBe(0);
      expect(run.result.status).toBe("skipped");
      expect(run.result.lock).toEqual({ key: LOCK_KEY, outcome: "held_elsewhere" });
      expect(run.result.created).toEqual([]);
      expect(run.result.dropped).toEqual([]);
      expect(run.stdout).toMatch(/another maintenance run holds the lock/i);
      expect(await signature()).toBe(before);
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
    const blocked = dayName(today - 12 * DAY);
    const free = dayName(today - 11 * DAY);
    await layOut([
      // Older first, so the script meets the blocked one BEFORE the free one: dropping the
      // free one afterwards proves it carried on rather than stopping at the first failure.
      { name: blocked, from: today - 12 * DAY, to: today - 11 * DAY },
      { name: free, from: today - 11 * DAY, to: today - 10 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);

    const blocker = postgres(scratchUrl, { max: 1, onnotice: () => {} });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // SHARE UPDATE EXCLUSIVE is what VACUUM, ANALYZE and other DDL hold: it conflicts with
    // the detach's own SHARE UPDATE EXCLUSIVE and with nothing an INSERT takes.
    const blockerTx = blocker.begin(async (tx) => {
      await tx.unsafe(`LOCK TABLE ${q(blocked)} IN SHARE UPDATE EXCLUSIVE MODE`);
      locked();
      await held;
    });
    try {
      await isLocked;
      const started = Date.now();
      const run = startScript();
      // The run creates the 60-day horizon first (ATTACH takes SHARE UPDATE EXCLUSIVE on the
      // parent only, so the blocker does not hold that up), then meets the blocked detach.
      await waitUntilBlockedOn(blocked, 45_000);

      // An emission INSERT into today's partition while the run is stuck on the detach.
      const t0 = Date.now();
      await db`
        INSERT INTO test_events (subject_ref, memex_id, status)
        VALUES ('s622/during-run', gen_random_uuid(), 'pass')
      `;
      expect(Date.now() - t0).toBeLessThan(5_000);

      // A second run starting now finds the lock held and stands down (ac-8).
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
      const stillThere = parts.find((p) => p.name === blocked);
      expect(stillThere, "blocked partition must stay attached").toBeDefined();
      expect(stillThere?.pending).toBe(false);
      expect(parts.map((p) => p.name)).not.toContain(free);
    } finally {
      release();
      await blockerTx.catch(() => {});
      await blocker.end({ timeout: 5 });
    }
  }, 120_000);

  it("finalises a partition an interrupted run left detach-pending, then drops it", async () => {
    tagAc(AC(9));
    tagAc(AC(7));
    const { today } = await dbNow();
    const stranded = dayName(today - 9 * DAY);
    await layOut([
      { name: stranded, from: today - 9 * DAY, to: today - 8 * DAY },
      { name: dayName(today), from: today, to: today + DAY },
    ]);
    await strandDetachPending(stranded);
    expect((await partitions()).find((p) => p.name === stranded)?.pending).toBe(true);

    const run = await runScript();
    expect(run.code, run.stderr).toBe(0);
    expect(run.result.dropped).toEqual([expect.objectContaining({ name: stranded, finalized: true })]);
    const left = await db`SELECT 1 FROM pg_class WHERE relname = ${stranded}`;
    expect(left).toHaveLength(0);
  }, 60_000);

  it("leaves a detach-pending partition INSIDE the window alone and fails, rather than strand a live day", async () => {
    tagAc(AC(9));
    const { today } = await dbNow();
    const live = dayName(today);
    await layOut([{ name: live, from: today, to: today + DAY }]);
    await strandDetachPending(live);
    const before = await signature();

    const run = await runScript();
    expect(run.code).not.toBe(0);
    expect(run.result.skipped).toEqual([expect.objectContaining({ name: live, reason: "detach_pending_inside_window" })]);
    expect((await partitions()).find((p) => p.name === live)?.pending).toBe(true);
    // It still created the horizon — the pending partition does not stop the rest of the run.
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
