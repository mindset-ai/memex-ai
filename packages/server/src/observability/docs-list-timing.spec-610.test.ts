// spec-610 t-1 / ac-8 — the per-step timing of a docs list read.
//
// The recorder is driven with an injected clock so the durations are exact, not
// "greater than zero": a recorder that silently reported 0 for every step would
// pass a `>= 0` assertion and leave the prod baseline (ac-9) reading nothing.

import { describe, it, expect, vi, afterEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  startListTiming,
  logDocsListTiming,
  NO_TIMING,
  DOCS_LIST_TIMING_EVENT,
} from "./docs-list-timing.js";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-610/acs/ac-8";

function steppedClock(...ticks: number[]): () => number {
  let i = 0;
  return () => ticks[Math.min(i++, ticks.length - 1)];
}

afterEach(() => vi.restoreAllMocks());

describe("startListTiming", () => {
  it("records each step's duration and the read's total from one clock", async () => {
    tagAc(AC_8);
    // start=0 · base 0→12 · grounding 12→40 · read ends at 55
    const timing = startListTiming(steppedClock(0, 0, 12, 12, 40, 55));
    await timing.step("base", async () => "rows");
    await timing.step("grounding", async () => undefined);
    const snap = timing.snapshot();
    expect(snap.steps).toEqual({ base: 12, grounding: 28 });
    expect(snap.totalMs).toBe(55);
  });

  it("returns the step's own result and still records a step that throws", async () => {
    const timing = startListTiming(steppedClock(0, 0, 5, 5, 9, 9));
    await expect(timing.step("base", async () => 42)).resolves.toBe(42);
    await expect(
      timing.step("acHealth", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(timing.snapshot().steps).toEqual({ base: 5, acHealth: 4 });
  });

  it("accumulates counters across calls", () => {
    tagAc(AC_8);
    const timing = startListTiming(steppedClock(0));
    timing.add("groundingQueries", 2);
    timing.add("groundingQueries", 1);
    timing.add("acHealthRows", 7);
    expect(timing.snapshot().counts).toEqual({ groundingQueries: 3, acHealthRows: 7 });
  });
});

describe("record / finish (review round 1: M1, M2)", () => {
  it("records a measured duration under a name, alongside stepped ones", () => {
    tagAc(AC_8);
    const timing = startListTiming(steppedClock(0, 9));
    timing.record("acHealthFetch", 3.14159);
    timing.record("acHealthFetch", 1);
    expect(timing.snapshot().steps).toEqual({ acHealthFetch: 4.1 });
  });

  it("reports how many OTHER reads were in flight when this one started, and releases its slot on finish", () => {
    tagAc(AC_8);
    // The counter is module-wide; earlier tests' recorders may still hold slots, so
    // measure against a baseline rather than from zero.
    const base = startListTiming(steppedClock(0)).finish().concurrentReads;
    const a = startListTiming(steppedClock(0));
    const b = startListTiming(steppedClock(0));
    const c = startListTiming(steppedClock(0));
    expect(c.finish().concurrentReads).toBe(base + 2);
    expect(b.finish().concurrentReads).toBe(base + 1);
    a.finish();
    // finish is idempotent: a second call must not release a slot twice.
    a.finish();
    const d = startListTiming(steppedClock(0));
    expect(d.finish().concurrentReads).toBe(base);
  });

  it("reports the event-loop utilisation over the read as a 0..1 fraction", () => {
    const t = startListTiming();
    const u = t.finish().eventLoopUtilization;
    expect(u).toBeGreaterThanOrEqual(0);
    expect(u).toBeLessThanOrEqual(1);
  });
});

describe("NO_TIMING", () => {
  it("runs the step and records nothing", async () => {
    await expect(NO_TIMING.step("base", async () => "ok")).resolves.toBe("ok");
    NO_TIMING.add("groundingQueries", 3); // must not throw
    NO_TIMING.record("acHealthFetch", 3);
  });
});

describe("logDocsListTiming", () => {
  it("writes ONE line that parses whole as JSON, so Cloud Logging lifts it into jsonPayload", () => {
    tagAc(AC_8);
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logDocsListTiming({
      memexId: "00000000-0000-0000-0000-000000000001",
      docType: "spec",
      include: ["acHealth", "tags"],
      docCount: 3,
      error: false,
      shared: false,
      traceId: "abc123",
      concurrentReads: 2,
      eventLoopUtilization: 0.5,
      totalMs: 55,
      steps: { base: 12, grounding: 28 },
      counts: { groundingQueries: 4, acHealthRows: 10, acHealthBytes: 900 },
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(line.includes("\n")).toBe(false);
    const rec = JSON.parse(line);
    expect(rec).toMatchObject({
      severity: "INFO",
      event: DOCS_LIST_TIMING_EVENT,
      docType: "spec",
      include: ["acHealth", "tags"],
      docCount: 3,
      error: false,
      traceId: "abc123",
      concurrentReads: 2,
      totalMs: 55,
      steps: { base: 12, grounding: 28 },
      counts: { groundingQueries: 4, acHealthRows: 10, acHealthBytes: 900 },
    });
  });
});
