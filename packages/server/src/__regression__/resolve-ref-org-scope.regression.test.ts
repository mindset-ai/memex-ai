import { describe, it, expect, vi, beforeEach } from "vitest";

// b-31 dec-8 (Org-scope) × b-36 (canonical refs):
//
// The /mcp boundary forks three ways for entity resolution:
//   1. `resolveMemex(memex)`       — slug-based (`<ns>/<memex>`).
//   2. `resolveMemexFromEntity()`  — UUID-based (legacy code paths).
//   3. `resolveRef(ref)`           — canonical ref (`<ns>/<memex>/specs/spec-N`).
//
// All three MUST thread the OAuth token's `orgFilter` claim into the
// memex-access gate so a token scoped to Org A cannot reach an entity in Org B.
// Paths 1 and 2 are pinned by other tests; this file pins path 3.
//
// spec-111 t-4 moved path 3's gate from the write-only assertMembershipForMemex
// to the read-aware assertReadAccessForMemex (so a non-member can READ a public
// memex by ref, while writes are blocked downstream). The orgFilter-threading
// contract is unchanged — assertReadAccessForMemex still takes orgFilter as its
// 4th positional arg and forwards it to canReadMemex/canWriteMemex.
//
// Failure mode this test catches: a future edit drops the `orgFilter` arg from
// resolveRefForUser → the Org-scope check silently becomes a no-op for ref-based
// tool calls. The result is a cross-Org leak invisible to existing tests.

vi.mock("../mcp/auth.js", () => ({
  assertReadAccessForMemex: vi.fn(),
}));

vi.mock("../services/resolver.js", () => ({
  resolveRef: vi.fn(),
}));

// spec-590 dec-14: the read gate now runs FIRST, on the Memex the ref's slugs name, and
// that lookup goes through `resolveMemexId`. Mocked to name MEMEX_ID so the gate pinned
// below is the one that actually runs ahead of resolution — not the post-resolution
// backstop, which only fires when the slug lookup misses or disagrees (t-21 review). The
// backstop has its own two cases at the end of this file.
vi.mock("../mcp/refs.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp/refs.js")>()),
  resolveMemexId: vi.fn(),
}));

import { resolveRefForUser } from "../mcp/tools.js";
import { assertReadAccessForMemex } from "../mcp/auth.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";
import { resolveMemexId } from "../mcp/refs.js";

const USER_ID = "user-1";
const MEMEX_ID = "memex-A";
const ORG_A = "org-acme";
const ORG_B = "org-globex";
const REF = "acme/work/specs/spec-1";
// The 3rd positional arg (`slugForError`) is the label auth.ts interpolates into its
// refusals. It is the `<namespace>/<memex>` prefix of REF, not a UUID: passing
// `undefined` here used to make every refusal on this path emit the raw memex UUID,
// breaching std-10 cl-23/cl-47/cl-52 (drift std-10/comments/c-4). Asserted by name so
// a future edit cannot quietly revert to the UUID branch.
const MEMEX_LABEL = "acme/work";

function happyPathResolver() {
  // Mimic the resolver's "found" shape: an entity wrapping a doc with a memexId.
  vi.mocked(resolveCanonicalRef).mockResolvedValue({
    entity: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      doc: { id: "doc-1", memexId: MEMEX_ID, handle: "spec-1", title: "Spec 1" } as any,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

describe("regression: resolveRefForUser threads orgFilter (b-31 dec-8 × b-36)", () => {
  beforeEach(() => {
    vi.mocked(assertReadAccessForMemex).mockReset();
    vi.mocked(resolveCanonicalRef).mockReset();
    vi.mocked(resolveMemexId).mockReset();
    vi.mocked(resolveMemexId).mockResolvedValue(MEMEX_ID);
  });

  it("the gate runs once, BEFORE the ref is resolved, on the Memex the ref names (spec-590 dec-14)", async () => {
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: false });

    await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(resolveMemexId).toHaveBeenCalledWith("acme", "work");
    expect(assertReadAccessForMemex).toHaveBeenCalledTimes(1);
    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, ORG_A);
    const gateAt = vi.mocked(assertReadAccessForMemex).mock.invocationCallOrder[0]!;
    const resolveAt = vi.mocked(resolveCanonicalRef).mock.invocationCallOrder[0]!;
    expect(gateAt).toBeLessThan(resolveAt);
  });

  it("a refusal from the first gate means the ref is never resolved", async () => {
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockRejectedValue(new Error("refused"));

    await expect(resolveRefForUser(USER_ID, REF, ORG_A)).rejects.toThrow("refused");
    expect(resolveCanonicalRef).not.toHaveBeenCalled();
  });

  it("PAT path — orgFilter=undefined → assertReadAccessForMemex called with undefined orgFilter (legacy behaviour)", async () => {
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: false });

    await resolveRefForUser(USER_ID, REF /* orgFilter omitted */);

    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, undefined);
  });

  it("OAuth personal-only — orgFilter=null → forwarded to assertReadAccessForMemex", async () => {
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: false });

    await resolveRefForUser(USER_ID, REF, null);

    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, null);
  });

  it("OAuth org-scoped — orgFilter=<orgId> → forwarded to assertReadAccessForMemex", async () => {
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: false });

    await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, ORG_A);
  });

  it("cross-Org leak prevention — assertReadAccessForMemex rejection bubbles up (load-bearing)", async () => {
    // Simulate: user is a member of both Org A and Org B, but the OAuth token is
    // scoped to Org A and the ref points at Org B's PRIVATE memex. The read gate
    // (canReadMemex → canWriteMemex with the Org-scope filter) denies, surfacing
    // the std-7 "not found"-style error.
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockRejectedValue(
      new Error(
        'You are not a member of Memex "memex-A". Use list_memexes() to see your Memexes.',
      ),
    );

    await expect(resolveRefForUser(USER_ID, REF, ORG_A)).rejects.toThrow(
      /not a member of Memex/,
    );

    // The 4th positional argument is the OAuth Org scope — must be the same value
    // the caller passed. If a future edit silently drops this, the cross-Org check
    // becomes a no-op and the rejection above stops firing for the leak scenario.
    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, ORG_A);
  });

  it("the orgFilter argument is positional — never invent a value the caller didn't pass", async () => {
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: false });

    // Three call shapes, each unambiguous about the orgFilter wire value.
    await resolveRefForUser(USER_ID, REF);
    await resolveRefForUser(USER_ID, REF, null);
    await resolveRefForUser(USER_ID, REF, ORG_B);

    const calls = vi.mocked(assertReadAccessForMemex).mock.calls;
    expect(calls[0][3]).toBe(undefined);
    expect(calls[1][3]).toBe(null);
    expect(calls[2][3]).toBe(ORG_B);
  });
});

// spec-590 dec-14 — the backstop gate. After resolution, the entity's own Memex is
// gated again whenever the first gate did not cover it: the slug lookup named no Memex,
// or named a different one (a Memex created between the two reads). Mocking the lookup
// to MEMEX_ID above hides this branch, so these cases drive it directly (t-21 review).
describe("regression: resolveRefForUser's backstop gate covers the entity's own Memex", () => {
  beforeEach(() => {
    vi.mocked(assertReadAccessForMemex).mockReset();
    vi.mocked(resolveCanonicalRef).mockReset();
    vi.mocked(resolveMemexId).mockReset();
  });

  it("no Memex named by the slugs: the gate runs once, after resolution, on the entity's Memex with the caller's orgFilter", async () => {
    vi.mocked(resolveMemexId).mockResolvedValue(null);
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: true });

    const out = await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(assertReadAccessForMemex).toHaveBeenCalledTimes(1);
    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, ORG_A);
    expect(out.readOnly).toBe(true);
  });

  it("the slugs name a different Memex: the gate runs again on the entity's Memex, and its refusal bubbles up", async () => {
    vi.mocked(resolveMemexId).mockResolvedValue("memex-B");
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex)
      .mockResolvedValueOnce({ readOnly: false })
      .mockRejectedValueOnce(new Error("backstop refused"));

    await expect(resolveRefForUser(USER_ID, REF, ORG_A)).rejects.toThrow("backstop refused");

    const calls = vi.mocked(assertReadAccessForMemex).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([USER_ID, "memex-B", MEMEX_LABEL, ORG_A]);
    expect(calls[1]).toEqual([USER_ID, MEMEX_ID, MEMEX_LABEL, ORG_A]);
  });
});
