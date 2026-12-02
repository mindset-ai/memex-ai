// spec-665 t-2 — the ingest drain worker.
//
// POST /api/test-events{,/batch} now writes accepted events with one multi-row INSERT, each
// row `summary_pending = true` (t-1, dec-3). This module applies them: the AC summary
// (test_event_latest), the daily roll-up (test_run_daily) and first-verified
// (ac_first_verified) inside one transaction that also clears the flag, then — after
// commit — issue auto-resolve, the verified-milestone email, the Insights unlock and the
// first-AC-verified ladder. Postgres is the queue (dec-1): no new dependency, and a row in
// the table is a row that will be applied.
//
// THE GUARANTEES, and what makes each one hold
//   • No row is applied twice (ac-8). The claim is FOR UPDATE SKIP LOCKED, and the claim,
//     the applies and the flag clear commit together. A second worker skips locked rows and
//     cannot see a cleared one. On top, a per-Memex transaction advisory lock lets only one
//     worker drain a given Memex at a time, so its chunks apply in arrival order.
//   • A crash loses nothing (ac-8). Everything up to the flag clear is one transaction, so a
//     crash mid-chunk rolls back and the rows stay pending for the next drain.
//   • Coalescing is exact (ac-9). A chunk collapses to one summary row per
//     (subject_ref, test_identifier), replaying the per-event rule in arrival_seq order:
//     a later event takes the badge when its run time is at least the current one, and
//     every event counts. The roll-up adds per-outcome counts per day.
//   • Fair (ac-4). Each round visits every Memex with pending rows, one chunk each, starting
//     after the one served last. A 100k-event suite costs other Memexes one chunk of wait.
//   • Bounded (ac-11). The worker runs at most MEMEX_INGEST_WORKER_CONNECTIONS (default 2)
//     lanes, and a lane does its database work strictly one step at a time — the chunk
//     transaction, then each post-commit step awaited in turn — so it never holds more than
//     one pooled connection. The accept path keeps the rest of the pool (dec-2: 2 of 4).
//
// WHERE IT RUNS. Only when MEMEX_INGEST_WORKER=1 (dec-2: memex-ingest, and local dev via
// `make dev` / the e2e webServer). memex-api never sets it. ⚠ An environment that accepts
// test events with no worker running anywhere leaves every verdict pending: the events are
// safe, but no AC moves until a worker drains them.

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { testEvents } from "../db/schema.js";
import { mutate, type ChangeKey } from "./mutate.js";
import type { ChangeEntity } from "./bus.js";
import { afterCommit } from "./after-commit.js";
import { applyEmissionsToSummary, type CollapsedEmission } from "./test-event-latest.js";
import { applyEmissionsToRollup, utcDayFor, type RollupGroup } from "./test-run-daily.js";
import { recordFirstVerifiedMany } from "./test-event-retention.js";
import { maybeAutoResolveIssuesForAcUid } from "./issues.js";
import { fireVerifiedMilestoneForUser } from "./email/verified-milestone-send.js";
import { recordFirstAcVerified } from "./funnel-events.js";
import { recordFirstVerifiedAc } from "./memex-features.js";

/** Events claimed per Memex per round. Same bound as one batch request (MAX_BATCH_EVENTS). */
export const DRAIN_CHUNK_SIZE = 500;
const DEFAULT_IDLE_MS = 1_000;
const DEFAULT_BACKLOG_LOG_MS = 30_000;
const DEFAULT_LANES = 2;
const MAX_LANES = 8;
// First key of the two-int advisory lock: this Spec's number, so the lock space cannot
// collide with another subsystem's single-bigint locks.
const ADVISORY_NAMESPACE = 665;

const TEST_EVENT_ENTITY = "test_event" as ChangeEntity;
// spec-630's Insights unlock watches Spec ACs only; spec-632's ladder counts any AC ref.
const SPEC_AC_REF = /^[^/]+\/[^/]+\/specs\/[^/]+\/acs\/[^/]+$/;
const AC_REF = /\/acs\/[^/]+$/;

/** True when this process should run the drain worker (`MEMEX_INGEST_WORKER=1`). */
export function ingestWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MEMEX_INGEST_WORKER === "1";
}

/**
 * How many lanes — concurrent database connections — the worker may use. From
 * MEMEX_INGEST_WORKER_CONNECTIONS, default 2 (spec-665 dec-2). Junk or a non-positive value
 * falls back to the default rather than to 0 (no drain) or NaN; capped so a typo cannot
 * hand the worker the whole pool.
 */
export function resolveWorkerLanes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.MEMEX_INGEST_WORKER_CONNECTIONS;
  if (raw === undefined || raw === "") return DEFAULT_LANES;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LANES;
  return Math.min(n, MAX_LANES);
}

// ── Reads over the queue index ───────────────────────────────────────────────────────────

/**
 * How many of one Memex's test events are accepted but not yet applied. For the admission
 * gate (spec-665 t-3, dec-4). Reads only the partial index test_events_summary_pending_idx,
 * whose entries ARE the backlog. `cap` bounds the work: a gate asking "is it over N?" can
 * pass N + 1 and stop counting there.
 */
export async function getPendingDepth(
  memexId: string,
  opts: { cap?: number } = {},
): Promise<number> {
  const limit = opts.cap !== undefined ? sql`LIMIT ${opts.cap}` : sql``;
  const rows = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM test_events
      WHERE summary_pending AND memex_id = ${memexId}::uuid
      ${limit}
    ) pending
  `);
  return Number(rows[0]?.n ?? 0);
}

/**
 * The Memexes that have pending rows, via a loose index scan of the queue index: one probe
 * per distinct Memex rather than one row per pending event, so listing them stays cheap
 * however deep one Memex's backlog is.
 */
export async function listPendingMemexes(): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    WITH RECURSIVE m AS (
      (SELECT memex_id AS id FROM test_events WHERE summary_pending ORDER BY memex_id LIMIT 1)
      UNION ALL
      SELECT (SELECT memex_id FROM test_events
              WHERE summary_pending AND memex_id > m.id
              ORDER BY memex_id LIMIT 1)
      FROM m WHERE m.id IS NOT NULL
    )
    SELECT id FROM m WHERE id IS NOT NULL
  `);
  return rows.map((r) => r.id);
}

export interface BacklogSnapshot {
  total: number;
  memexesPending: number;
  top: { memexId: string; depth: number } | null;
}

/** Whole-queue depth for the periodic `ingest_backlog` log line (t-5 builds its metric on it). */
export async function getBacklogSnapshot(): Promise<BacklogSnapshot> {
  const rows = await db.execute<{ memex_id: string; depth: number }>(sql`
    SELECT memex_id, count(*)::int AS depth
    FROM test_events WHERE summary_pending
    GROUP BY memex_id ORDER BY depth DESC
  `);
  const total = rows.reduce((s, r) => s + Number(r.depth), 0);
  const first = rows[0];
  return {
    total,
    memexesPending: rows.length,
    top: first ? { memexId: first.memex_id, depth: Number(first.depth) } : null,
  };
}

// ── Collapsing a chunk (ac-9) ────────────────────────────────────────────────────────────

/** One claimed pending row — the columns the apply needs. */
export interface PendingRow {
  arrivalSeq: number;
  subjectRef: string;
  testIdentifier: string | null;
  status: string;
  createdAt: Date;
  hidden: boolean;
  runId: string | null;
  metadata: Record<string, string> | null;
  emissionKeyUserId: string | null;
}

export interface CollapsedChunk {
  summary: CollapsedEmission[];
  rollup: RollupGroup[];
  /** Earliest pass per subject in the chunk. */
  firstPasses: Array<{ subjectRef: string; at: Date; ownerUserId: string | null }>;
}

/**
 * Collapse a chunk into the set-based writes. `rows` must be in arrival order
 * (arrival_seq ascending), which is how the claim returns them. The result is defined as
 * "what applying each row in turn would have done":
 *   - summary: per (subject_ref, test_identifier) pair, every non-hidden row counts once;
 *     a row replaces the pair's status/provenance when its run time is >= the current one
 *     (applyEmissionToSummary's guard) — so among equal timestamps, the later arrival wins;
 *   - roll-up: per (subject, test, UTC day), run / pass / fail / error counts;
 *   - first passes: per subject, the earliest passing run time.
 */
export function collapseChunk(memexId: string, rows: PendingRow[]): CollapsedChunk {
  const pairs = new Map<string, CollapsedEmission>();
  const groups = new Map<string, RollupGroup>();
  const firsts = new Map<string, { subjectRef: string; at: Date; ownerUserId: string | null }>();

  for (const r of rows) {
    if (r.hidden) continue;
    const status = r.status as "pass" | "fail" | "error";
    const test = r.testIdentifier ?? "";

    const pairKey = `${r.subjectRef}\u0000${test}`;
    const cur = pairs.get(pairKey);
    if (!cur) {
      pairs.set(pairKey, {
        subjectRef: r.subjectRef,
        memexId,
        testIdentifier: r.testIdentifier,
        status,
        latestRunAt: r.createdAt,
        runId: r.runId,
        metadata: r.metadata,
        runCount: 1,
      });
    } else {
      cur.runCount += 1;
      if (r.createdAt.getTime() >= cur.latestRunAt.getTime()) {
        cur.status = status;
        cur.latestRunAt = r.createdAt;
        cur.runId = r.runId;
        cur.metadata = r.metadata;
      }
    }

    const day = utcDayFor(r.createdAt);
    const groupKey = `${r.subjectRef}\u0000${test}\u0000${day}`;
    const g =
      groups.get(groupKey) ??
      {
        memexId,
        subjectRef: r.subjectRef,
        testIdentifier: r.testIdentifier,
        day,
        runCount: 0,
        passCount: 0,
        failCount: 0,
        errorCount: 0,
      };
    g.runCount += 1;
    if (status === "pass") g.passCount += 1;
    else if (status === "fail") g.failCount += 1;
    else g.errorCount += 1;
    groups.set(groupKey, g);

    if (status === "pass") {
      const f = firsts.get(r.subjectRef);
      if (!f || r.createdAt.getTime() < f.at.getTime()) {
        firsts.set(r.subjectRef, {
          subjectRef: r.subjectRef,
          at: r.createdAt,
          ownerUserId: r.emissionKeyUserId,
        });
      }
    }
  }

  return {
    summary: [...pairs.values()],
    rollup: [...groups.values()],
    firstPasses: [...firsts.values()],
  };
}

// ── Draining one chunk ───────────────────────────────────────────────────────────────────

export interface DrainChunkResult {
  /** Rows applied and cleared in this chunk (0: nothing pending, or another worker holds the Memex). */
  applied: number;
  /** Post-commit steps that failed (logged by afterCommit; the chunk itself STANDS). */
  sideEffectFailures: number;
}

export interface DrainChunkOptions {
  chunkSize?: number;
  /**
   * Test seam (spec-665 ac-8): runs inside the transaction after the claim and before any
   * apply. A throw here is a crash mid-chunk — the transaction rolls back.
   */
  afterClaim?: (rows: PendingRow[]) => Promise<void>;
}

/**
 * Claim up to one chunk of a Memex's pending events, apply them set-based and clear their
 * flag in ONE transaction, then run the post-commit steps. Never runs more than one database
 * statement at a time, so it holds at most one pooled connection.
 */
export async function drainMemexChunk(
  memexId: string,
  opts: DrainChunkOptions = {},
): Promise<DrainChunkResult> {
  const chunkSize = opts.chunkSize ?? DRAIN_CHUNK_SIZE;
  // std-8: the bus frame is emitted only when something was applied. mutate() reads its key
  // list after the callback resolves, so the callback fills it on a non-empty chunk; an
  // empty chunk leaves it empty and emits nothing.
  const keys: ChangeKey[] = [];

  // Tenant context for the whole transaction [per std-36]: test_run_daily and
  // ac_first_verified carry RLS, and an INSERT with no app.memex_id RAISES under memex_app
  // (spec-520 issue-8).
  const outcome = await runWithMemexId(memexId, () =>
    mutate({ channel: "server" }, keys, () =>
      db.transaction(async (tx) => {
        const locked = await tx.execute<{ locked: boolean }>(
          sql`SELECT pg_try_advisory_xact_lock(${ADVISORY_NAMESPACE}::int, hashtext(${memexId}::text)) AS locked`,
        );
        if (locked[0]?.locked !== true) return null;

        const rows: PendingRow[] = await tx
          .select({
            arrivalSeq: testEvents.arrivalSeq,
            subjectRef: testEvents.subjectRef,
            testIdentifier: testEvents.testIdentifier,
            status: testEvents.status,
            createdAt: testEvents.createdAt,
            hidden: testEvents.hidden,
            runId: testEvents.runId,
            metadata: testEvents.metadata,
            emissionKeyUserId: testEvents.emissionKeyUserId,
          })
          .from(testEvents)
          .where(and(eq(testEvents.summaryPending, true), eq(testEvents.memexId, memexId)))
          .orderBy(asc(testEvents.arrivalSeq))
          .limit(chunkSize)
          .for("update", { skipLocked: true })
          .then((rs) => rs.map((r) => ({ ...r, arrivalSeq: Number(r.arrivalSeq) })));
        if (rows.length === 0) return null;

        await opts.afterClaim?.(rows);

        const collapsed = collapseChunk(memexId, rows);
        // Lock order: test_event_latest, then test_run_daily, then ac_first_verified, then
        // test_events — the summary-before-rollup order the emission path always used
        // (std-39 cl-9).
        await applyEmissionsToSummary(tx, collapsed.summary);
        await applyEmissionsToRollup(tx, collapsed.rollup);
        const firstPassSubjects = await recordFirstVerifiedMany(
          tx,
          memexId,
          collapsed.firstPasses.map(({ subjectRef, at }) => ({ subjectRef, at })),
        );
        await tx
          .update(testEvents)
          .set({ summaryPending: false })
          .where(
            and(
              eq(testEvents.summaryPending, true),
              eq(testEvents.memexId, memexId),
              inArray(
                testEvents.arrivalSeq,
                rows.map((r) => r.arrivalSeq),
              ),
            ),
          );

        keys.push({
          memexId,
          entity: TEST_EVENT_ENTITY,
          action: "updated",
          payload: { applied: rows.length },
          narrative: `applied ${rows.length} test result(s)`,
        });
        return { rows, collapsed, firstPassSubjects };
      }),
    ),
  );

  if (!outcome) return { applied: 0, sideEffectFailures: 0 };
  const sideEffectFailures = await runPostCommitSteps(memexId, outcome);
  return { applied: outcome.rows.length, sideEffectFailures };
}

/**
 * What the request path did after each passing event, now once per chunk and per distinct
 * subject / key owner. Every step is advisory and runs behind afterCommit [per std-53]:
 * the chunk has committed, so a failure here is logged and never undoes or retries it.
 * Awaited one at a time so the lane keeps to one connection (ac-11).
 */
async function runPostCommitSteps(
  memexId: string,
  outcome: {
    rows: PendingRow[];
    collapsed: CollapsedChunk;
    firstPassSubjects: Set<string>;
  },
): Promise<number> {
  let failures = 0;
  const note = (r: { ok: boolean }) => {
    if (!r.ok) failures++;
  };

  const passing = outcome.rows.filter((r) => r.status === "pass" && !r.hidden);
  const passingSubjects = [...new Set(passing.map((r) => r.subjectRef))];
  const owners = [...new Set(passing.map((r) => r.emissionKeyUserId).filter((u): u is string => !!u))];

  // spec-112 ac-22: a passing event can close a converted Issue's Task. Inside the tenant
  // context (spec-520 t-7) or RLS filters the lookup to nothing.
  for (const subjectRef of passingSubjects) {
    note(
      await afterCommit("ingest-drain auto-resolve", () =>
        runWithMemexId(memexId, () => maybeAutoResolveIssuesForAcUid(subjectRef)),
      ),
    );
  }

  // spec-453 t-2: the "See it verified" email, attributed to the emission key's owner.
  for (const owner of owners) {
    note(await afterCommit("ingest-drain verified milestone", () => fireVerifiedMilestoneForUser(owner)));
  }

  // spec-630: a subject's FIRST pass can unlock Insights. The unlock is once per Memex, so
  // one call covers every first pass in the chunk.
  const firstSpecAc = outcome.collapsed.firstPasses.find(
    (f) => outcome.firstPassSubjects.has(f.subjectRef) && SPEC_AC_REF.test(f.subjectRef),
  );
  if (firstSpecAc) {
    note(
      await afterCommit("ingest-drain insights unlock", () =>
        recordFirstVerifiedAc(memexId, {
          channel: "server",
          ...(firstSpecAc.ownerUserId ? { actorUserId: firstSpecAc.ownerUserId } : {}),
        }),
      ),
    );
  }

  // spec-632 dec-4: the ladder's verified rung, per key owner with a passing AC (not a
  // Standard clause).
  const ladderOwners = [
    ...new Set(
      passing
        .filter((r) => AC_REF.test(r.subjectRef) && r.emissionKeyUserId)
        .map((r) => r.emissionKeyUserId as string),
    ),
  ];
  for (const owner of ladderOwners) {
    note(await afterCommit("ingest-drain first AC verified", () => recordFirstAcVerified(owner, memexId)));
  }

  return failures;
}

// ── Rounds and the worker loop ───────────────────────────────────────────────────────────

/** A counting semaphore: at most `size` holders at once. Records the peak (ac-11). */
class Lanes {
  private inFlight = 0;
  private waiters: Array<() => void> = [];
  peak = 0;
  constructor(readonly size: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.inFlight >= this.size) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.inFlight++;
    this.peak = Math.max(this.peak, this.inFlight);
    try {
      return await fn();
    } finally {
      this.inFlight--;
      this.waiters.shift()?.();
    }
  }
}

export interface DrainRoundResult {
  applied: number;
  memexesServed: number;
  /** Order the Memexes were served in this round (for the fairness proof, ac-4). */
  order: string[];
}

/**
 * One fair round: every Memex with pending rows gets one chunk, starting after the Memex
 * served first last round, across at most `lanes` concurrent lanes.
 */
async function runRound(
  lanes: Lanes,
  state: { lastFirst: string | null },
  opts: DrainChunkOptions,
): Promise<DrainRoundResult> {
  const memexes = await lanes.run(() => listPendingMemexes());
  if (memexes.length === 0) return { applied: 0, memexesServed: 0, order: [] };
  // Rotate so the Memex after last round's first goes first; the loose scan returns them
  // sorted, so a fixed order would always serve the same Memex first.
  const pivot = state.lastFirst === null ? 0 : memexes.findIndex((m) => m > state.lastFirst!);
  const start = pivot < 0 ? 0 : pivot;
  const order = [...memexes.slice(start), ...memexes.slice(0, start)];
  state.lastFirst = order[0]!;

  const results = await Promise.all(
    order.map((memexId) =>
      lanes.run(async () => {
        try {
          return (await drainMemexChunk(memexId, opts)).applied;
        } catch (err) {
          // The chunk rolled back; its rows stay pending and the next round retries them.
          console.error(`[ingest-drain] chunk for memex ${memexId} failed — rows stay pending:`, err);
          return 0;
        }
      }),
    ),
  );
  return {
    applied: results.reduce((s, n) => s + n, 0),
    memexesServed: order.length,
    order,
  };
}

/**
 * Drain until nothing is pending (or `maxRounds`). The same rounds the worker runs, minus
 * the sleeping — for tests, scripts and anything that must see results applied now.
 */
export async function drainAllPending(
  opts: { lanes?: number; maxRounds?: number } & DrainChunkOptions = {},
): Promise<{ applied: number; rounds: DrainRoundResult[]; peakLanes: number }> {
  const lanes = new Lanes(opts.lanes ?? resolveWorkerLanes());
  const state = { lastFirst: null as string | null };
  const rounds: DrainRoundResult[] = [];
  let applied = 0;
  for (let i = 0; i < (opts.maxRounds ?? 1_000); i++) {
    const round = await runRound(lanes, state, opts);
    if (round.memexesServed === 0) break;
    rounds.push(round);
    applied += round.applied;
    // Pending rows remain but none could be claimed: another worker holds them. Stop
    // rather than spin; they are that worker's to finish.
    if (round.applied === 0) break;
  }
  return { applied, rounds, peakLanes: lanes.peak };
}

export interface IngestWorkerHandle {
  stop(): Promise<void>;
  /** The most lanes ever in flight at once (ac-11). */
  peakLanes(): number;
}

let wake: (() => void) | null = null;

/**
 * Cut the worker's idle sleep short. The accept path calls this after its insert: on
 * memex-ingest the route and the worker share a process, so a fresh batch starts draining
 * at once instead of after the idle interval. A no-op where no worker runs.
 */
export function nudgeIngestWorker(): void {
  wake?.();
}

/**
 * Start the drain loop. Rounds run back to back while there is work; when a round finds
 * nothing it sleeps `idleMs` (or until nudged). Every `backlogLogMs` it logs one JSON line,
 * `event: "ingest_backlog"`, with the total backlog and the deepest Memex (t-5's alerting
 * builds a log-based metric on it).
 */
export function startIngestWorker(
  opts: { lanes?: number; idleMs?: number; backlogLogMs?: number } = {},
): IngestWorkerHandle {
  const lanes = new Lanes(opts.lanes ?? resolveWorkerLanes());
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  const backlogLogMs = opts.backlogLogMs ?? DEFAULT_BACKLOG_LOG_MS;
  const state = { lastFirst: null as string | null };
  let stopped = false;
  let lastBacklogLog = 0;
  let sleepTimer: NodeJS.Timeout | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        if (sleepTimer) clearTimeout(sleepTimer);
        sleepTimer = null;
        wake = null;
        resolve();
      };
      wake = done;
      sleepTimer = setTimeout(done, ms);
      sleepTimer.unref?.();
    });

  const loop = (async () => {
    console.log(
      JSON.stringify({ event: "ingest_worker_started", lanes: lanes.size }),
    );
    while (!stopped) {
      let applied = 0;
      try {
        if (Date.now() - lastBacklogLog >= backlogLogMs) {
          lastBacklogLog = Date.now();
          const snap = await lanes.run(() => getBacklogSnapshot());
          console.log(
            JSON.stringify({
              severity: "INFO",
              event: "ingest_backlog",
              total: snap.total,
              memexes_pending: snap.memexesPending,
              top_memex_id: snap.top?.memexId ?? null,
              top_memex_depth: snap.top?.depth ?? 0,
            }),
          );
        }
        applied = (await runRound(lanes, state, {})).applied;
      } catch (err) {
        console.error("[ingest-drain] round failed — retrying after the idle interval:", err);
      }
      if (!stopped && applied === 0) await sleep(idleMs);
    }
  })();

  return {
    async stop() {
      stopped = true;
      wake?.();
      await loop;
    },
    peakLanes: () => lanes.peak,
  };
}
