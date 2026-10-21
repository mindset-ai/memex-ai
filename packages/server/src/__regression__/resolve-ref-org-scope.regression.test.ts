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
// to the read-aware gate (so a non-member can READ a public memex by ref, while
// writes are blocked downstream). spec-590 dec-14 and spec-596 t-4 then moved it
// AHEAD of resolution, as ONE gate: resolveWorkspaceForRead on the `<ns>/<memex>`
// the ref names, which looks the Memex up and read-checks it with orgFilter as its
// 3rd positional arg. assertReadAccessForMemex remains only as the backstop, when
// the resolved entity's Memex differs from the one the ref named.
//
// Failure mode this test catches: a future edit drops the `orgFilter` arg from
// resolveRefForUser → the Org-scope check silently becomes a no-op for ref-based
// tool calls. The result is a cross-Org leak invisible to existing tests.

vi.mock("../mcp/auth.js", async (importOriginal) => ({
  // The real error class, so resolveRefForUser can tell a std-7 refusal from a crash.
  McpAuthError: (await importOriginal<typeof import("../mcp/auth.js")>()).McpAuthError,
  // The backstop gate on the entity's own Memex.
  assertReadAccessForMemex: vi.fn(),
  // spec-590 dec-14 / spec-596 t-4: the ONE Memex-level gate, run before the resolver.
  resolveWorkspaceForRead: vi.fn(),
}));

vi.mock("../services/resolver.js", () => ({
  resolveRef: vi.fn(),
}));

import { resolveRefForUser } from "../mcp/tools.js";
import { assertReadAccessForMemex, McpAuthError, resolveWorkspaceForRead } from "../mcp/auth.js";
import { resolveRef as resolveCanonicalRef } from "../services/resolver.js";

const USER_ID = "user-1";
const MEMEX_ID = "memex-A";
const ORG_A = "org-acme";
const ORG_B = "org-globex";
const REF = "acme/work/specs/spec-1";
// The `<namespace>/<memex>` prefix of REF: the identifier the gate looks up AND the
// label auth.ts interpolates into its refusals — never a UUID. Passing `undefined` used
// to make every refusal on this path emit the raw memex UUID, breaching std-10
// cl-23/cl-47/cl-52 (drift std-10/comments/c-4). Asserted by name so a future edit
// cannot quietly revert to the UUID branch.
const MEMEX_LABEL = "acme/work";
const REFUSAL_TEXT = 'Memex "acme/work" not found. Call list_memexes() to see the Memexes you can access.';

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

function resetAll() {
  vi.mocked(assertReadAccessForMemex).mockReset();
  vi.mocked(resolveCanonicalRef).mockReset();
  vi.mocked(resolveWorkspaceForRead).mockReset();
}

describe("regression: resolveRefForUser threads orgFilter (b-31 dec-8 × b-36)", () => {
  beforeEach(() => {
    resetAll();
    vi.mocked(resolveWorkspaceForRead).mockResolvedValue({ memexId: MEMEX_ID, readOnly: false });
  });

  it("the gate runs once, BEFORE the ref is resolved, on the Memex the ref names (spec-590 dec-14, spec-596 t-4)", async () => {
    happyPathResolver();

    await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(resolveWorkspaceForRead).toHaveBeenCalledTimes(1);
    expect(resolveWorkspaceForRead).toHaveBeenCalledWith(USER_ID, MEMEX_LABEL, ORG_A);
    expect(vi.mocked(resolveWorkspaceForRead).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(resolveCanonicalRef).mock.invocationCallOrder[0],
    );
    // One gate, not two: the entity lives in the Memex the gate admitted.
    expect(assertReadAccessForMemex).not.toHaveBeenCalled();
  });

  it("spec-596 t-4: on a pre-gate refusal the caller gets THAT refusal, never the resolver's reason", async () => {
    const refusal = new McpAuthError(REFUSAL_TEXT);
    vi.mocked(resolveWorkspaceForRead).mockRejectedValue(refusal);
    // The resolver still runs (only it can find a rename redirect), and here finds nothing.
    vi.mocked(resolveCanonicalRef).mockResolvedValue({ notFound: true, reason: "doc_not_found: spec-1" } as never);

    await expect(resolveRefForUser(USER_ID, REF, ORG_B)).rejects.toBe(refusal);
    expect(assertReadAccessForMemex).not.toHaveBeenCalled();
  });

  it("spec-590 dec-14: on a pre-gate refusal a PRESENT ref gets the same refusal as an absent one", async () => {
    const refusal = new McpAuthError(REFUSAL_TEXT);
    vi.mocked(resolveWorkspaceForRead).mockRejectedValue(refusal);
    happyPathResolver();

    await expect(resolveRefForUser(USER_ID, REF, ORG_B)).rejects.toBe(refusal);
    expect(assertReadAccessForMemex).not.toHaveBeenCalled();
  });

  it("the gate's write flag is the one returned (a non-member on a public Memex is read-only)", async () => {
    vi.mocked(resolveWorkspaceForRead).mockResolvedValue({ memexId: MEMEX_ID, readOnly: true });
    happyPathResolver();

    const out = await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(out.readOnly).toBe(true);
    expect(out.memexId).toBe(MEMEX_ID);
  });

  it("PAT path — orgFilter=undefined → forwarded to the gate as undefined (legacy behaviour)", async () => {
    happyPathResolver();

    await resolveRefForUser(USER_ID, REF /* orgFilter omitted */);

    expect(resolveWorkspaceForRead).toHaveBeenCalledWith(USER_ID, MEMEX_LABEL, undefined);
  });

  it("OAuth personal-only — orgFilter=null → forwarded to the gate", async () => {
    happyPathResolver();

    await resolveRefForUser(USER_ID, REF, null);

    expect(resolveWorkspaceForRead).toHaveBeenCalledWith(USER_ID, MEMEX_LABEL, null);
  });

  it("OAuth org-scoped — orgFilter=<orgId> → forwarded to the gate", async () => {
    happyPathResolver();

    await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(resolveWorkspaceForRead).toHaveBeenCalledWith(USER_ID, MEMEX_LABEL, ORG_A);
  });

  it("cross-Org leak prevention — the gate's refusal bubbles up (load-bearing)", async () => {
    // Simulate: user is a member of both Org A and Org B, but the OAuth token is
    // scoped to Org A and the ref points at Org B's PRIVATE memex. The read gate
    // (canReadMemex → canWriteMemex with the Org-scope filter) denies, surfacing
    // the std-7 "not found" refusal.
    happyPathResolver();
    vi.mocked(resolveWorkspaceForRead).mockRejectedValue(new McpAuthError(REFUSAL_TEXT));

    await expect(resolveRefForUser(USER_ID, REF, ORG_A)).rejects.toThrow(/not found/);

    // The 3rd positional argument is the OAuth Org scope — must be the same value
    // the caller passed. If a future edit silently drops this, the cross-Org check
    // becomes a no-op and the rejection above stops firing for the leak scenario.
    expect(resolveWorkspaceForRead).toHaveBeenCalledWith(USER_ID, MEMEX_LABEL, ORG_A);
  });

  it("the orgFilter argument is positional — never invent a value the caller didn't pass", async () => {
    happyPathResolver();

    // Three call shapes, each unambiguous about the orgFilter wire value.
    await resolveRefForUser(USER_ID, REF);
    await resolveRefForUser(USER_ID, REF, null);
    await resolveRefForUser(USER_ID, REF, ORG_B);

    const calls = vi.mocked(resolveWorkspaceForRead).mock.calls;
    expect(calls[0][2]).toBe(undefined);
    expect(calls[1][2]).toBe(null);
    expect(calls[2][2]).toBe(ORG_B);
  });
});

// spec-590 dec-14 — the backstop gate. After resolution, the entity's own Memex is
// gated again whenever the first gate did not cover it: the slugs named a different
// Memex (one renamed or re-created between the two reads). A Memex that does not exist
// never reaches it: the first gate refuses it (spec-596 t-4), and only a gated redirect
// can leave the function instead.
describe("regression: resolveRefForUser's backstop gate covers the entity's own Memex", () => {
  beforeEach(resetAll);

  it("the slugs name a different Memex: the gate runs again on the entity's Memex, with the caller's orgFilter, and its refusal bubbles up", async () => {
    vi.mocked(resolveWorkspaceForRead).mockResolvedValue({ memexId: "memex-B", readOnly: false });
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockRejectedValue(new Error("backstop refused"));

    await expect(resolveRefForUser(USER_ID, REF, ORG_A)).rejects.toThrow("backstop refused");

    expect(resolveWorkspaceForRead).toHaveBeenCalledWith(USER_ID, MEMEX_LABEL, ORG_A);
    expect(assertReadAccessForMemex).toHaveBeenCalledTimes(1);
    expect(assertReadAccessForMemex).toHaveBeenCalledWith(USER_ID, MEMEX_ID, MEMEX_LABEL, ORG_A);
  });

  it("the slugs name a different Memex: an admitting backstop decides the write flag", async () => {
    vi.mocked(resolveWorkspaceForRead).mockResolvedValue({ memexId: "memex-B", readOnly: false });
    happyPathResolver();
    vi.mocked(assertReadAccessForMemex).mockResolvedValue({ readOnly: true });

    const out = await resolveRefForUser(USER_ID, REF, ORG_A);

    expect(out.readOnly).toBe(true);
    expect(out.memexId).toBe(MEMEX_ID);
  });

  it("no Memex named by the slugs: the first gate's refusal stands even if the resolver found something", async () => {
    const refusal = new McpAuthError(REFUSAL_TEXT);
    vi.mocked(resolveWorkspaceForRead).mockRejectedValue(refusal);
    happyPathResolver();

    await expect(resolveRefForUser(USER_ID, REF, ORG_A)).rejects.toBe(refusal);
    expect(assertReadAccessForMemex).not.toHaveBeenCalled();
  });
});
