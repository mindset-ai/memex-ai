// spec-665 ac-9 — collapsing a chunk must equal applying its events one by one in arrival
// order. The reference below is a straight transcription of the per-event upserts
// (applyEmissionToSummary / applyEmissionToRollup / recordFirstVerified) as a fold, and
// the property is checked over many random chunks — with duplicated pairs, equal
// timestamps, out-of-order timestamps (a backfill), hidden rows and null test ids.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  collapseChunk,
  ingestWorkerEnabled,
  resolveWorkerLanes,
  type PendingRow,
} from "./test-event-drain.js";
import { utcDayFor } from "./test-run-daily.js";

const AC9 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-9";
const MEMEX = "00000000-0000-0000-0000-000000000665";

interface SummaryState {
  status: string;
  latestRunAt: number;
  runId: string | null;
  runCount: number;
}

/** Applying each row in turn, exactly as the per-event path did. */
function referenceFold(rows: PendingRow[]) {
  const summary = new Map<string, SummaryState>();
  const rollup = new Map<string, [number, number, number, number]>();
  const firsts = new Map<string, number>();
  for (const r of rows) {
    if (r.hidden) continue;
    const pair = `${r.subjectRef}|${r.testIdentifier ?? ""}`;
    const at = r.createdAt.getTime();
    const s = summary.get(pair);
    if (!s) summary.set(pair, { status: r.status, latestRunAt: at, runId: r.runId, runCount: 1 });
    else {
      const newer = at >= s.latestRunAt;
      summary.set(pair, {
        status: newer ? r.status : s.status,
        latestRunAt: Math.max(at, s.latestRunAt),
        runId: newer ? r.runId : s.runId,
        runCount: s.runCount + 1,
      });
    }
    const g = `${pair}|${utcDayFor(r.createdAt)}`;
    const c = rollup.get(g) ?? [0, 0, 0, 0];
    c[0]++;
    if (r.status === "pass") c[1]++;
    else if (r.status === "fail") c[2]++;
    else c[3]++;
    rollup.set(g, c);
    if (r.status === "pass") firsts.set(r.subjectRef, Math.min(firsts.get(r.subjectRef) ?? Infinity, at));
  }
  return { summary, rollup, firsts };
}

function randomChunk(seed: number): PendingRow[] {
  let x = seed;
  const rnd = () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
  const base = Date.UTC(2026, 11, 1, 23, 59, 0);
  const statuses = ["pass", "fail", "error"];
  return Array.from({ length: 1 + Math.floor(rnd() * 60) }, (_, i) => ({
    arrivalSeq: i + 1,
    subjectRef: `ns/mx/specs/spec-1/acs/ac-${1 + Math.floor(rnd() * 4)}`,
    testIdentifier: rnd() < 0.15 ? null : `t::${Math.floor(rnd() * 3)}`,
    status: statuses[Math.floor(rnd() * 3)]!,
    // Few distinct instants (ties are common, as in one multi-row INSERT), some going
    // backwards, some across UTC midnight.
    createdAt: new Date(base + Math.floor(rnd() * 5) * 30_000),
    hidden: rnd() < 0.05,
    runId: `run-${i}`,
    metadata: null,
    emissionKeyUserId: null,
  }));
}

describe("spec-665 ac-9: collapseChunk equals the one-by-one fold", () => {
  it("matches the reference over 500 random chunks", () => {
    tagAc(AC9);
    for (let seed = 1; seed <= 500; seed++) {
      const rows = randomChunk(seed);
      const ref = referenceFold(rows);
      const got = collapseChunk(MEMEX, rows);

      const gotSummary = new Map(
        got.summary.map((p) => [
          `${p.subjectRef}|${p.testIdentifier ?? ""}`,
          { status: p.status, latestRunAt: p.latestRunAt.getTime(), runId: p.runId, runCount: p.runCount },
        ]),
      );
      expect(gotSummary).toEqual(ref.summary);

      const gotRollup = new Map(
        got.rollup.map((g) => [
          `${g.subjectRef}|${g.testIdentifier ?? ""}|${g.day}`,
          [g.runCount, g.passCount, g.failCount, g.errorCount],
        ]),
      );
      expect(gotRollup).toEqual(ref.rollup);

      expect(new Map(got.firstPasses.map((f) => [f.subjectRef, f.at.getTime()]))).toEqual(ref.firsts);
    }
  });

  it("the later arrival wins a tie on run time", () => {
    tagAc(AC9);
    const at = new Date("2026-12-02T10:00:00Z");
    const row = (seq: number, status: string): PendingRow => ({
      arrivalSeq: seq,
      subjectRef: "ns/mx/specs/spec-1/acs/ac-1",
      testIdentifier: "t",
      status,
      createdAt: at,
      hidden: false,
      runId: null,
      metadata: null,
      emissionKeyUserId: null,
    });
    const got = collapseChunk(MEMEX, [row(1, "pass"), row(2, "fail"), row(3, "pass"), row(4, "fail")]);
    expect(got.summary).toHaveLength(1);
    expect(got.summary[0]).toMatchObject({ status: "fail", runCount: 4 });
  });
});

describe("spec-665 ac-11 / dec-2: where the worker runs and how wide", () => {
  it("runs only with MEMEX_INGEST_WORKER=1, and defaults to 2 connections", () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-665/acs/ac-11");
    expect(ingestWorkerEnabled({})).toBe(false);
    expect(ingestWorkerEnabled({ MEMEX_INGEST_WORKER: "0" })).toBe(false);
    expect(ingestWorkerEnabled({ MEMEX_INGEST_WORKER: "true" })).toBe(false);
    expect(ingestWorkerEnabled({ MEMEX_INGEST_WORKER: "1" })).toBe(true);
    expect(resolveWorkerLanes({})).toBe(2);
    expect(resolveWorkerLanes({ MEMEX_INGEST_WORKER_CONNECTIONS: "1" })).toBe(1);
    // Junk, zero and negatives fall back to the default — never 0 (no drain) or NaN.
    for (const bad of ["", "abc", "0", "-3"]) {
      expect(resolveWorkerLanes({ MEMEX_INGEST_WORKER_CONNECTIONS: bad })).toBe(2);
    }
    // A typo cannot hand the worker the whole pool.
    expect(resolveWorkerLanes({ MEMEX_INGEST_WORKER_CONNECTIONS: "400" })).toBe(8);
  });
});
