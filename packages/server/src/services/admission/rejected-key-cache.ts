// spec-665 t-3 — a short negative cache for emission keys that failed verification.
//
// WHY. `verifyEmissionKey` is a database read, and a CI pipeline with a revoked, expired or
// mistyped MEMEX_EMIT_KEY presents the same bad key on every flush of every test file. Each
// of those 401s cost a key lookup. Remembering the failure for a short TTL turns a stream of
// identical bad presentations into one lookup per TTL per key.
//
// WHAT IT NEVER DOES. It never caches a SUCCESS, so revocation takes effect exactly as fast
// as it did before this cache existed. And a key that becomes valid after being rejected
// (in practice: one that was presented before it was minted, or an expiry clock skew) stays
// rejected for at most the TTL.
//
// It stores a SHA-256 of the presented key, never the key itself: the values are
// unverified secrets from unauthenticated callers.

import { createHash } from "node:crypto";

export const DEFAULT_REJECTED_KEY_TTL_MS = 60_000;

/**
 * Bounded so a caller rotating random tokens cannot grow it without limit — the route is
 * reached before authentication, so the set of presented keys is caller-controlled.
 */
export const DEFAULT_REJECTED_KEY_MAX = 10_000;

function digest(raw: string): string {
  return createHash("sha256").update(raw).digest("base64url");
}

export class RejectedKeyCache {
  readonly #ttlMs: number;
  readonly #max: number;
  readonly #now: () => number;
  /** digest → time rejected. Map insertion order is rejection order. */
  readonly #rejected = new Map<string, number>();

  constructor(
    options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
  ) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_REJECTED_KEY_TTL_MS;
    this.#max = options.maxEntries ?? DEFAULT_REJECTED_KEY_MAX;
    this.#now = options.now ?? Date.now;
  }

  /** True when this key failed verification less than the TTL ago. */
  isRejected(raw: string): boolean {
    const key = digest(raw);
    const at = this.#rejected.get(key);
    if (at === undefined) return false;
    if (this.#now() - at < this.#ttlMs) return true;
    this.#rejected.delete(key);
    return false;
  }

  /** Remember a failed verification. */
  reject(raw: string): void {
    const key = digest(raw);
    this.#rejected.delete(key);
    if (this.#rejected.size >= this.#max) {
      // Oldest first: the earliest rejection is the one closest to expiring anyway.
      const oldest = this.#rejected.keys().next().value;
      if (oldest !== undefined) this.#rejected.delete(oldest);
    }
    this.#rejected.set(key, this.#now());
  }

  get size(): number {
    return this.#rejected.size;
  }

  /** Test seam: forget everything. */
  clear(): void {
    this.#rejected.clear();
  }
}
