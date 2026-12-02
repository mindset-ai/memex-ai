// spec-665 t-3 (dec-4) — the admission gate as a per-Memex backlog brake, tested through
// its interface with a stubbed pending-depth lookup (no database).

import { describe, it, expect, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  EmissionGate,
  SHED_CAUSES,
  type ShedReport,
} from "./emission-gate.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-665/acs";
const AC_BACKLOG_MARK = `${SPEC}/ac-15`;
const AC_ONLY_RULE = `${SPEC}/ac-16`;

const OVER = "memex-over";
const UNDER = "memex-under";

function stubDepths(depths: Record<string, number>) {
  return vi.fn(async (memexId: string) => depths[memexId] ?? 0);
}

describe("spec-665 ac-15: the per-Memex backlog mark", () => {
  it("enforcing: a Memex over the mark is refused with backlog_mark; another Memex is admitted", async () => {
    tagAc(AC_BACKLOG_MARK);
    const onShed = vi.fn();
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 100,
      depthOf: stubDepths({ [OVER]: 101, [UNDER]: 5 }),
      onShed,
    });

    expect(await gate.admit(OVER, 7)).toEqual({ ok: false, cause: "backlog_mark", depth: 101 });
    expect(await gate.admit(UNDER, 7)).toEqual({ ok: true });
    expect(onShed).toHaveBeenCalledTimes(1);
    expect(onShed.mock.calls[0][0]).toEqual<ShedReport>({
      memexId: OVER,
      events: 7,
      cause: "backlog_mark",
      depth: 101,
      mode: "enforcing",
    });
  });

  it("at the mark is admitted; only strictly above it is refused", async () => {
    tagAc(AC_BACKLOG_MARK);
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 100,
      depthOf: stubDepths({ [OVER]: 100 }),
    });
    expect((await gate.admit(OVER)).ok).toBe(true);
  });

  it("shadow: over the mark is reported as a would-shed and the batch is accepted", async () => {
    tagAc(AC_BACKLOG_MARK);
    const onShed = vi.fn();
    const gate = new EmissionGate({
      mode: "shadow",
      mark: 100,
      depthOf: stubDepths({ [OVER]: 500 }),
      onShed,
    });

    expect(await gate.admit(OVER, 3)).toEqual({ ok: true });
    expect(onShed).toHaveBeenCalledWith({
      memexId: OVER,
      events: 3,
      cause: "backlog_mark",
      depth: 500,
      mode: "shadow",
    });
    expect(gate.wouldShed.requests).toBe(1);
    expect(gate.wouldShed.events).toBe(3);
    expect(gate.wouldShed.eventsByCause.backlog_mark).toBe(3);
    expect(gate.arrivals).toEqual({ events: 3, requests: 1 });
  });

  it("caches the depth per Memex for the window: one lookup per Memex, not per request", async () => {
    tagAc(AC_BACKLOG_MARK);
    let now = 1_000;
    const depthOf = stubDepths({ [OVER]: 10, [UNDER]: 1 });
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 100,
      depthOf,
      cacheMs: 5_000,
      now: () => now,
    });

    // Concurrent requests for one Memex share a single in-flight lookup.
    await Promise.all([gate.admit(OVER), gate.admit(OVER), gate.admit(OVER)]);
    await gate.admit(OVER);
    await gate.admit(UNDER);
    expect(depthOf.mock.calls.map((c) => c[0])).toEqual([OVER, UNDER]);

    // After the window, the next request reads again.
    now += 5_000;
    await gate.admit(OVER);
    expect(depthOf).toHaveBeenCalledTimes(3);
  });

  it("a backlog that drains below the mark re-opens the Memex once the cached reading expires", async () => {
    tagAc(AC_BACKLOG_MARK);
    let now = 0;
    let depth = 1_000;
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 100,
      depthOf: async () => depth,
      cacheMs: 5_000,
      now: () => now,
    });
    expect((await gate.admit(OVER)).ok).toBe(false);
    depth = 0;
    expect((await gate.admit(OVER)).ok).toBe(false); // still the cached reading
    now = 5_000;
    expect((await gate.admit(OVER)).ok).toBe(true);
  });

  it("fails OPEN when the depth lookup throws, and reports the original error", async () => {
    tagAc(AC_BACKLOG_MARK);
    const boom = new Error("column summary_pending does not exist");
    const onLookupError = vi.fn();
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 1,
      depthOf: async () => {
        throw boom;
      },
      onLookupError,
    });
    expect(await gate.admit(OVER)).toEqual({ ok: true });
    expect(onLookupError).toHaveBeenCalledWith(boom, OVER);
  });

  it("a throwing shed observer cannot turn a refusal into an error", async () => {
    tagAc(AC_BACKLOG_MARK);
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 1,
      depthOf: async () => 2,
      onShed: () => {
        throw new Error("telemetry down");
      },
    });
    expect((await gate.admit(OVER)).ok).toBe(false);
  });
});

describe("spec-665 ac-16: the backlog mark is the ONLY admission rule", () => {
  it("the shed vocabulary has exactly one cause — no key slice, no instance ceiling, no event budget", () => {
    tagAc(AC_ONLY_RULE);
    expect([...SHED_CAUSES]).toEqual(["backlog_mark"]);
  });

  it("many concurrent requests from one key to a Memex under the mark are all admitted", async () => {
    tagAc(AC_ONLY_RULE);
    const gate = new EmissionGate({
      mode: "enforcing",
      mark: 100,
      depthOf: async () => 0,
    });
    // spec-525's per-key slice refused a credential's SECOND concurrent request on prod.
    // Under the backlog rule, concurrency is not a reason to refuse.
    const results = await Promise.all(
      Array.from({ length: 200 }, () => gate.admit(UNDER, 500)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(gate.wouldShed.requests).toBe(0);
  });
});

describe("spec-665 ac-15: the shadow would-shed is a queryable log line", () => {
  it("writes one JSON line: event=emission_shed, cause=backlog_mark, memex id and depth", async () => {
    tagAc(AC_BACKLOG_MARK);
    const { logEmissionShed } = await import("../../observability/emission-shed-log.js");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      logEmissionShed({
        memexId: OVER,
        events: 12,
        cause: "backlog_mark",
        depth: 90_001,
        mode: "shadow",
      });
    } finally {
      spy.mockRestore();
    }
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      event: "emission_shed",
      severity: "INFO",
      cause: "backlog_mark",
      memexId: OVER,
      depth: 90_001,
      events: 12,
      requests: 1,
      mode: "shadow",
    });
  });
});
