import { afterAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { keyBelow } from "@memex/shared";
import { db } from "./connection.js";
import { documents, memexes } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { placeSpecs } from "../services/board-placement.js";
import { upsertUserByEmail } from "../services/users.js";

// spec-455 t-9 (ac-7, ac-14, ac-24) — keys computed before a compaction must never be
// committed after it.
//
// A compaction (0165, board_key_compact) rewrites every Spec key of one Memex inside the
// inserting transaction. Two races were reproduced against it before the per-Memex
// advisory lock existed:
//   M1  a placement read the board and planned its keys, then a compacting insert
//       committed, then the placement wrote its stale keys: the Spec landed far from
//       the drop;
//   M2  an insert's trigger read P and F while another transaction's compaction was
//       still uncommitted, then committed a pre-compaction key: the new Spec landed
//       far from the top of its column, with a key past the 64-character headroom.
// Now the trigger and placeSpecs take board_key_lock_id(memex) SHARED before reading
// the board, and a compaction takes it EXCLUSIVE with a try that never waits. These
// tests drive the two races with two real connections: one holds a compacting insert
// open, the other runs while it is held, then the first commits.

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

type Notice = { severity?: string; message?: string };
type Client = ReturnType<typeof postgres>;

const clients: Client[] = [];
const memexIds: string[] = [];

function connect(notices: Notice[] = []): Client {
  const client = postgres(process.env.DATABASE_URL as string, {
    max: 1,
    onnotice: (n) => notices.push(n as Notice),
  });
  clients.push(client);
  return client;
}

async function newMemex(prefix: string): Promise<string> {
  const id = await makeTestMemex(prefix);
  memexIds.push(id);
  return id;
}

afterAll(async () => {
  for (const c of clients) await c.end({ timeout: 2 }).catch(() => {});
  if (memexIds.length === 0) return;
  await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
  await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
});

let seq = 0;
async function insert(client: Client, memexId: string, status: string, boardKey?: string) {
  seq += 1;
  const handle = `spec-${20000 + seq}`;
  const [row] = await client<Array<{ id: string; handle: string; board_key: string }>>`
    INSERT INTO documents (memex_id, handle, title, doc_type, status, board_key)
    VALUES (${memexId}, ${handle}, ${`race fixture ${seq}`}, 'spec', ${status}, ${boardKey ?? null})
    RETURNING id, handle, board_key`;
  return row;
}

/** The handles of one column, in board order. */
async function column(client: Client, memexId: string, status: string): Promise<string[]> {
  const rows = await client<Array<{ handle: string }>>`
    SELECT handle FROM documents
     WHERE memex_id = ${memexId} AND doc_type = 'spec' AND status = ${status}
     ORDER BY board_key, id`;
  return rows.map((r) => r.handle);
}

/**
 * Wait until `n` backends of this database wait on a lock, or `settled()` turns true
 * (without the advisory lock the racer does not wait at all), or 3s pass.
 */
async function untilWaitingOrSettled(probe: Client, n: number, settled: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!settled() && Date.now() < deadline) {
    const [row] = await probe<Array<{ waiting: number }>>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row.waiting >= n) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

function track<T>(p: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
  let done = false;
  const promise = p.finally(() => {
    done = true;
  });
  return { promise, settled: () => done };
}

describe("spec-455: the per-Memex advisory lock", () => {
  it("is board_key_lock_id(memex) = hashtextextended(memex_id::text, 455), one definition for SQL and TS", async () => {
    tagAc(AC(24));
    const memexId = await newMemex("bkadv");
    const c = connect();
    const [row] = await c<Array<{ mine: string; expected: string }>>`
      SELECT board_key_lock_id(${memexId}::uuid)::text AS mine,
             hashtextextended(${memexId}::text, 455)::text AS expected`;
    expect(row.mine).toBe(row.expected);
  });

  it("a transaction's own SHARED hold never blocks its own EXCLUSIVE try; another's does", async () => {
    tagAc(AC(24));
    const memexId = await newMemex("bkadw");
    const a = connect();
    const b = connect();
    await a`BEGIN`;
    try {
      await a`SELECT pg_advisory_xact_lock_shared(board_key_lock_id(${memexId}::uuid))`;
      const [own] = await a<Array<{ ok: boolean }>>`SELECT pg_try_advisory_xact_lock(board_key_lock_id(${memexId}::uuid)) AS ok`;
      expect(own.ok).toBe(true);
    } finally {
      await a`ROLLBACK`;
    }
    await a`BEGIN`;
    try {
      await a`SELECT pg_advisory_xact_lock_shared(board_key_lock_id(${memexId}::uuid))`;
      await b`BEGIN`;
      const [other] = await b<Array<{ ok: boolean }>>`SELECT pg_try_advisory_xact_lock(board_key_lock_id(${memexId}::uuid)) AS ok`;
      expect(other.ok).toBe(false);
      await b`ROLLBACK`;
    } finally {
      await a`ROLLBACK`;
    }
  });

  it("while another transaction holds the Memex, compaction is deferred and a valid long key is kept", async () => {
    tagAc(AC(7));
    tagAc(AC(24));
    const memexId = await newMemex("bkdef");
    const notices: Notice[] = [];
    const holder = connect();
    const c = connect(notices);
    const p = `V${"z".repeat(65)}`;
    await insert(c, memexId, "specify", p);
    const f = await insert(c, memexId, "verify", "W");
    expect(keyBelow(p, "W").length).toBe(67);
    await holder`BEGIN`;
    try {
      // An open placement (or insert) of this Memex holds the lock SHARED.
      await holder`SELECT pg_advisory_xact_lock_shared(board_key_lock_id(${memexId}::uuid))`;
      const started = Date.now();
      const row = await insert(c, memexId, "verify");
      expect(Date.now() - started).toBeLessThan(2_000); // the try never waits
      expect(row.board_key).toBe(keyBelow(p, "W")); // 67 characters: past the headroom, valid
      expect(await column(c, memexId, "verify")).toEqual([row.handle, f.handle]);
      expect(notices.some((n) => /compaction of memex .* deferred/.test(n.message ?? ""))).toBe(true);
      expect(notices.filter((n) => n.severity === "WARNING")).toEqual([]);
    } finally {
      await holder`ROLLBACK`;
    }
  });
});

describe("spec-455 races: nothing planned before a compaction is written after it", () => {
  it("M1: a placement planned while a compacting insert is open lands exactly at the drop", async () => {
    tagAc(AC(14));
    tagAc(AC(24));
    const memexId = await newMemex("bkrm1");
    const notices: Notice[] = [];
    const a = connect(notices);
    const probe = connect();
    const user = await upsertUserByEmail(`spec455-race-${Date.now()}@memex.ai`);
    // Five Done, sixty Specify with keys growing toward Draft's top, then Draft: F, G1..G9.
    for (let i = 1; i <= 5; i++) await insert(a, memexId, "done", `U${i}`);
    for (let k = 1; k <= 60; k++) await insert(a, memexId, "specify", `V005U${"z".repeat(k)}`);
    const f = await insert(a, memexId, "verify", "V005V");
    const g: string[] = [];
    for (let i = 1; i <= 9; i++) g.push((await insert(a, memexId, "verify", `V00${"6789ABCDE"[i - 1]}V`)).handle);

    await a`BEGIN`;
    let created!: { handle: string; board_key: string };
    let placing!: { promise: Promise<unknown>; settled: () => boolean };
    try {
      created = await insert(a, memexId, "verify"); // needs 66 characters: compacts, uncommitted
      expect(notices.some((n) => /compacted \d+ Spec keys/.test(n.message ?? ""))).toBe(true);
      // Drop G9 directly after G1 while the compaction is still open.
      placing = track(placeSpecs({ actorUserId: user.id, channel: "rest_ui" }, memexId, [g[8]], { after: g[0] }));
      await untilWaitingOrSettled(probe, 1, placing.settled);
    } finally {
      await a`COMMIT`;
    }
    await placing.promise;
    expect(await column(a, memexId, "verify")).toEqual([
      created.handle,
      f.handle,
      g[0],
      g[8],
      ...g.slice(1, 8),
    ]);
  });

  it("M2: an insert racing an open compacting insert still tops its column, within the headroom", async () => {
    tagAc(AC(7));
    tagAc(AC(24));
    const memexId = await newMemex("bkrm2");
    const notices: Notice[] = [];
    const a = connect(notices);
    const b = connect(notices);
    const probe = connect();
    for (let i = 1; i <= 5; i++) await insert(a, memexId, "done", `U${i}`);
    await insert(a, memexId, "specify", `V${"z".repeat(65)}`);
    const f = await insert(a, memexId, "verify", "W");
    const g1 = await insert(a, memexId, "verify", "X");
    const g2 = await insert(a, memexId, "verify", "Y");

    await a`BEGIN`;
    let t1!: { handle: string; board_key: string };
    let racing!: { promise: Promise<{ handle: string; board_key: string }>; settled: () => boolean };
    try {
      t1 = await insert(a, memexId, "verify"); // needs 67 characters: compacts, uncommitted
      racing = track(insert(b, memexId, "verify"));
      await untilWaitingOrSettled(probe, 1, racing.settled);
    } finally {
      await a`COMMIT`;
    }
    const t2 = await racing.promise;
    expect(t2.board_key.length).toBeLessThanOrEqual(64);
    expect(await column(a, memexId, "verify")).toEqual([t2.handle, t1.handle, f.handle, g1.handle, g2.handle]);
    expect(notices.filter((n) => n.severity === "WARNING")).toEqual([]);
  });
});
