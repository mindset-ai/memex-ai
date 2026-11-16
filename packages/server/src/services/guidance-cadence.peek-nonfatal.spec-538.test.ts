// spec-538 t-16, ac-37 — a peek that cannot read the claim store degrades to
// today's full reservation, and says so with the original error object
// [per std-14, std-50].
//
// Its own file because the store has to be made to throw, which needs a module
// mock that must not leak into the tests that read the real row.
import { describe, it, expect, vi, afterEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import type { GuidanceBlock } from "@memex/shared";

const STORE_DOWN = new Error("claim store unavailable (test)");

vi.mock("./session-claims.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./session-claims.js")>();
  return {
    ...actual,
    readSessionClaims: vi.fn(async () => {
      throw STORE_DOWN;
    }),
  };
});

const { peekCadence } = await import("./guidance-cadence.js");

const AC_37 = "mindset-prod/memex-building-itself/specs/spec-538/acs/ac-37";

const BLOCK: GuidanceBlock = {
  kind: "guidance_block",
  id: "peek-nonfatal",
  source: "base",
  target: {},
  text: "BODY",
  enabled: true,
  order: 1,
  rationale: "fixture",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a failed peek never under-reserves (ac-37)", () => {
  it("returns no prediction and logs the error object", async () => {
    tagAc(AC_37);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const prediction = await peekCadence("any-session", [BLOCK]);

    expect(prediction).toBeUndefined();
    const logged = spy.mock.calls.find((args) => args.includes(STORE_DOWN));
    expect(logged, "the original error object must be logged, not a message").toBeDefined();
  });
});
