// spec-665 t-3 — the negative cache for emission keys that failed verification.

import { describe, it, expect } from "vitest";
import { RejectedKeyCache } from "./rejected-key-cache.js";

describe("RejectedKeyCache", () => {
  it("remembers a rejected key for the TTL, then forgets it", () => {
    let now = 0;
    const cache = new RejectedKeyCache({ ttlMs: 60_000, now: () => now });
    expect(cache.isRejected("mxk_bad")).toBe(false);
    cache.reject("mxk_bad");
    expect(cache.isRejected("mxk_bad")).toBe(true);
    now = 59_999;
    expect(cache.isRejected("mxk_bad")).toBe(true);
    // A key that has since become valid is not held back past the TTL.
    now = 60_000;
    expect(cache.isRejected("mxk_bad")).toBe(false);
    expect(cache.size).toBe(0);
  });

  it("is per key: rejecting one key says nothing about another", () => {
    const cache = new RejectedKeyCache();
    cache.reject("mxk_one");
    expect(cache.isRejected("mxk_two")).toBe(false);
  });

  it("stays bounded under a flood of distinct keys, evicting the oldest", () => {
    const cache = new RejectedKeyCache({ maxEntries: 3 });
    for (const k of ["a", "b", "c", "d"]) cache.reject(`mxk_${k}`);
    expect(cache.size).toBe(3);
    expect(cache.isRejected("mxk_a")).toBe(false);
    expect(cache.isRejected("mxk_d")).toBe(true);
  });

  it("re-rejecting a key restarts its TTL", () => {
    let now = 0;
    const cache = new RejectedKeyCache({ ttlMs: 100, now: () => now });
    cache.reject("mxk_x");
    now = 90;
    cache.reject("mxk_x");
    now = 150;
    expect(cache.isRejected("mxk_x")).toBe(true);
  });
});
