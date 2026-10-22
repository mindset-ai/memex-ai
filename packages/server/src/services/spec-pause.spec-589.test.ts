// spec-589 t-1 (dec-4; ac-14) — the time a Spec spent paused, worked out from its
// journal alone.
//
// `documents.paused_at` holds only the CURRENT pause. The history that milestones
// read (spec-592) is the run of `paused` / `unpaused` rows in spec_lifecycle_events,
// and this pure function is the one place that turns that run into a duration. The
// cases below are the sequences ac-14 names — pause, re-pause, unpause, pause — plus
// the shapes a real journal can hold that a naive "pair them up" would get wrong.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { pausedDurationMs, type PauseJournalRow } from "./spec-pause.js";

const AC_14 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-14";

const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

/** A journal row at T0 + `offsetMs`. */
function row(kind: PauseJournalRow["kind"], offsetMs: number): PauseJournalRow {
  return { kind, createdAt: new Date(T0 + offsetMs) };
}

describe("spec-589 ac-14 — pausedDurationMs", () => {
  it("is zero for a Spec that was never paused", () => {
    tagAc(AC_14);
    expect(pausedDurationMs([], new Date(T0 + 10 * HOUR))).toBe(0);
  });

  it("sums one closed pause as the gap between its paused and unpaused rows", () => {
    tagAc(AC_14);
    const rows = [row("paused", 0), row("unpaused", 2 * HOUR)];
    expect(pausedDurationMs(rows, new Date(T0 + 10 * HOUR))).toBe(2 * HOUR);
  });

  it("counts an open pause up to now", () => {
    tagAc(AC_14);
    const rows = [row("paused", HOUR)];
    expect(pausedDurationMs(rows, new Date(T0 + 4 * HOUR))).toBe(3 * HOUR);
  });

  it("does not reset the interval on a re-pause inside an open pause", () => {
    tagAc(AC_14);
    // pause → re-pause (a new reason) → unpause: ONE interval from the first pause.
    const rows = [row("paused", 0), row("paused", 30 * MIN), row("unpaused", 2 * HOUR)];
    expect(pausedDurationMs(rows, new Date(T0 + 10 * HOUR))).toBe(2 * HOUR);
  });

  it("sums pause / re-pause / unpause / pause, the last one still open", () => {
    tagAc(AC_14);
    const rows = [
      row("paused", 0),
      row("paused", 20 * MIN),
      row("unpaused", HOUR), // first interval: 1h
      row("paused", 3 * HOUR), // second interval: open, 3h → 5h
    ];
    expect(pausedDurationMs(rows, new Date(T0 + 5 * HOUR))).toBe(HOUR + 2 * HOUR);
  });

  it("sums several closed intervals and ignores the gaps between them", () => {
    tagAc(AC_14);
    const rows = [
      row("paused", 0),
      row("unpaused", 10 * MIN),
      row("paused", HOUR),
      row("unpaused", HOUR + 25 * MIN),
      row("paused", 2 * HOUR),
      row("unpaused", 2 * HOUR + 5 * MIN),
    ];
    expect(pausedDurationMs(rows, new Date(T0 + 9 * HOUR))).toBe(40 * MIN);
  });

  it("ignores an unpaused row with no open pause, and every other kind of row", () => {
    tagAc(AC_14);
    // A proceed (pause_overridden) neither opens nor closes an interval; nor does any
    // other journal kind. A stray `unpaused` (nothing open) adds nothing.
    const rows: PauseJournalRow[] = [
      row("unpaused", 0),
      row("paused", HOUR),
      row("pause_overridden", 90 * MIN),
      { kind: "spec_reopened", createdAt: new Date(T0 + 100 * MIN) },
      row("unpaused", 2 * HOUR),
      row("unpaused", 3 * HOUR),
    ];
    expect(pausedDurationMs(rows, new Date(T0 + 9 * HOUR))).toBe(HOUR);
  });

  it("orders the rows by time itself, and leaves the caller's array untouched", () => {
    tagAc(AC_14);
    const rows = [row("unpaused", 2 * HOUR), row("paused", 0), row("paused", 30 * MIN)];
    const before = rows.map((r) => r.kind);
    expect(pausedDurationMs(rows, new Date(T0 + 10 * HOUR))).toBe(2 * HOUR);
    expect(rows.map((r) => r.kind)).toEqual(before);
  });

  it("never counts negative time when `now` is before an open pause (clock skew)", () => {
    tagAc(AC_14);
    const rows = [row("paused", 0), row("unpaused", HOUR), row("paused", 5 * HOUR)];
    expect(pausedDurationMs(rows, new Date(T0 + 4 * HOUR))).toBe(HOUR);
  });
});
