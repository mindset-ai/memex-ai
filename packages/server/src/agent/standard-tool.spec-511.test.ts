// spec-511 t-11: flag_drift / propose_standard_change / accept_standard_change fold
// into `standard` (verb flag-drift | propose-change | accept-change). The folded schema
// makes each verb's arguments optional (no one verb needs all of them), and the in-app
// path does not run the zod schema at all (issue-5) — so the handler itself refuses a
// call that is missing what its verb needs, and a verb it does not have, before any
// lookup or write.

import { describe, it, expect, vi } from "vitest";
import { toolSpecs } from "./tool-specs.js";

const standardSpec = toolSpecs.find((s) => s.name === "standard")!;

/** A ctx whose every lookup fails the test: a refusal must happen before any of them. */
function untouchableCtx() {
  const resolveRef = vi.fn(async () => {
    throw new Error("resolveRef must not be reached");
  });
  return { ctx: { userId: "u-1", channel: "in_app_agent", resolveRef } as never, resolveRef };
}

describe("standard refuses what the folded schema can no longer require", () => {
  it("offers exactly the three verbs", () => {
    expect(standardSpec).toBeDefined();
    const verbs = (standardSpec.schema.verb as unknown as { options: string[] }).options;
    expect(verbs).toEqual(["flag-drift", "propose-change", "accept-change"]);
  });

  it.each([
    ["flag-drift", { ref: "ns/mx/standards/std-1/sections/s-1" }, /needs `observation`/],
    ["flag-drift", { observation: "drifted" }, /needs `ref`/],
    ["flag-drift", {}, /needs `ref` and `observation`/],
    ["propose-change", { rationale: "why" }, /needs `operations`/],
    ["accept-change", {}, /needs `ref`/],
  ])("%s with %j is refused before any lookup", async (verb, args, message) => {
    const { ctx, resolveRef } = untouchableCtx();
    await expect(standardSpec.handler({ verb, ...args }, ctx)).rejects.toThrowError(message);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it("an absent or unknown verb is refused, never dispatched", async () => {
    for (const verb of [undefined, "delete", "flag_drift"]) {
      const { ctx, resolveRef } = untouchableCtx();
      await expect(
        standardSpec.handler({ verb, ref: "ns/mx/standards/std-1/comments/c-1" }, ctx),
      ).rejects.toThrowError(/Unknown verb .* for `standard`/);
      expect(resolveRef).not.toHaveBeenCalled();
    }
  });

  it("each verb reaches its own body (the first lookup), not another verb's", async () => {
    const { ctx, resolveRef } = untouchableCtx();
    await expect(
      standardSpec.handler({ verb: "accept-change", ref: "ns/mx/standards/std-1/comments/c-1" }, ctx),
    ).rejects.toThrowError(/resolveRef must not be reached/);
    expect(resolveRef).toHaveBeenCalledWith("ns/mx/standards/std-1/comments/c-1");
  });
});
