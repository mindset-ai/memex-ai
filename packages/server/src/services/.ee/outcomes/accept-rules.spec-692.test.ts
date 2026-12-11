// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — the database-free rules: one event's shape and time window, and the
// per-Memex rate limiter's minute.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE } from "@memex/shared";
import { checkOutcomeEvent } from "./accept.js";
import { OutcomeRateLimiter } from "./rate-limit.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const NOW = new Date("2026-12-11T12:00:00.000Z");
const DAY = 86_400_000;
const good = { event_id: "e1", event_key: "signup.done", subject: "u-1", occurred_at: "2026-12-11T11:00:00Z" };

describe("spec-692: checkOutcomeEvent", () => {
  it("accepts a well-formed event, with or without a spec_ref", () => {
    tagAc(AC(2));
    const ok = checkOutcomeEvent(good, NOW);
    expect(ok.ok).toBe(true);
    expect(checkOutcomeEvent({ ...good, spec_ref: "spec-12" }, NOW).ok).toBe(true);
    expect(checkOutcomeEvent({ ...good, occurred_at: "2026-12-11T11:00:00.123+02:00" }, NOW).ok).toBe(true);
  });

  it("refuses a malformed event as invalid_event, naming what is wrong", () => {
    tagAc(AC(3));
    const bad: unknown[] = [
      null,
      42,
      [],
      { ...good, event_id: "" },
      { ...good, event_key: "Has Spaces" },
      { ...good, subject: "two words" },
      { ...good, occurred_at: "2026-12-11 11:00" }, // no zone
      { ...good, occurred_at: "not a time" },
      { ...good, spec_ref: "has a space" },
      { ...good, spec_ref: "" },
      { event_key: good.event_key, subject: good.subject, occurred_at: good.occurred_at },
    ];
    for (const b of bad) {
      const r = checkOutcomeEvent(b, NOW);
      expect(r.ok, JSON.stringify(b)).toBe(false);
      if (!r.ok) {
        expect(r.reason).toBe("invalid_event");
        expect(r.detail.length).toBeGreaterThan(5);
      }
    }
  });

  it("refuses an occurred_at older than 90 days or ahead of now as occurred_at_out_of_range", () => {
    tagAc(AC(3));
    for (const at of [new Date(NOW.getTime() - 91 * DAY), new Date(NOW.getTime() + DAY)]) {
      const r = checkOutcomeEvent({ ...good, occurred_at: at.toISOString() }, NOW);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe("occurred_at_out_of_range");
    }
    expect(checkOutcomeEvent({ ...good, occurred_at: new Date(NOW.getTime() - 89 * DAY).toISOString() }, NOW).ok).toBe(true);
  });
});

describe("spec-692: OutcomeRateLimiter", () => {
  it("grants up to the limit per Memex per minute, gives back, and resets at the next minute", () => {
    tagAc(AC(21));
    let t = 0;
    const lim = new OutcomeRateLimiter({ limit: 10, now: () => t });
    expect(lim.remaining("m1")).toBe(10);
    expect(lim.take("m1", 7)).toBe(7);
    expect(lim.take("m1", 7)).toBe(3);
    expect(lim.remaining("m1")).toBe(0);
    expect(lim.remaining("m2")).toBe(10); // another Memex has its own minute
    lim.giveBack("m1", 2);
    expect(lim.remaining("m1")).toBe(2);
    t = 60_000;
    expect(lim.remaining("m1")).toBe(10);
  });

  it("defaults to the contract's per-minute limit", () => {
    tagAc(AC(21));
    expect(new OutcomeRateLimiter().remaining("x")).toBe(OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE);
  });
});
