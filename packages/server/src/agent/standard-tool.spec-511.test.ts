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
  // spec-669 dec-1 added `describe` (a Standard's short name + plain sentence) as a
  // fourth verb here rather than as a tool of its own (std-54).
  it("offers exactly the four verbs", () => {
    expect(standardSpec).toBeDefined();
    const verbs = (standardSpec.schema.verb as unknown as { options: string[] }).options;
    expect(verbs).toEqual(["flag-drift", "propose-change", "accept-change", "describe"]);
  });

  it.each([
    [{ shortName: "Paths, not subdomains" }, /needs `ref`/],
    [{ ref: "ns/mx/standards/std-1" }, /needs `shortName`, `plainSummary`, or both/],
    [{ ref: "ns/mx/standards/std-1", shortName: "x", observation: "drifted", reason: "A one-line reason for the Inbox." }, /does not take `observation`/],
  ])("describe with %j is refused before any lookup", async (args, message) => {
    const { ctx, resolveRef } = untouchableCtx();
    await expect(standardSpec.handler({ verb: "describe", ...args }, ctx)).rejects.toThrowError(message);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it.each(["flag-drift", "propose-change", "accept-change"])(
    "%s refuses describe's arguments instead of ignoring them",
    async (verb) => {
      const { ctx, resolveRef } = untouchableCtx();
      const base =
        verb === "flag-drift"
          ? { ref: "ns/mx/standards/std-1/sections/s-1", observation: "drifted", reason: "A one-line reason for the Inbox." }
          : verb === "propose-change"
            ? { operations: [{ op: "delete", ref: "ns/mx/standards/std-1/clauses/cl-1" }], reason: "A one-line reason for the Inbox." }
            : { ref: "ns/mx/standards/std-1/comments/c-1" };
      await expect(
        standardSpec.handler({ verb, ...base, shortName: "A name" }, ctx),
      ).rejects.toThrowError(/shortName/);
      expect(resolveRef).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["flag-drift", { ref: "ns/mx/standards/std-1/sections/s-1" }, /needs `observation`/],
    ["flag-drift", { observation: "drifted", reason: "A one-line reason for the Inbox." }, /needs `ref`/],
    ["flag-drift", {}, /needs `ref` and `observation`/],
    ["propose-change", { rationale: "why" }, /needs `operations`/],
    ["accept-change", {}, /needs `ref`/],
  ])("%s with %j is refused before any lookup", async (verb, args, message) => {
    const { ctx, resolveRef } = untouchableCtx();
    await expect(standardSpec.handler({ verb, ...args }, ctx)).rejects.toThrowError(message);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it("an absent or unknown verb is refused, never dispatched", async () => {
    // Own keys only: a prototype name must be an unknown verb, not a TypeError.
    for (const verb of [undefined, "delete", "flag_drift", "constructor", "toString", "__proto__"]) {
      const { ctx, resolveRef } = untouchableCtx();
      await expect(
        standardSpec.handler({ verb, ref: "ns/mx/standards/std-1/comments/c-1" }, ctx),
      ).rejects.toThrowError(/Unknown verb .* for `standard`/);
      expect(resolveRef).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["operations", [{ op: "edit", ref: "ns/mx/standards/std-1/clauses/cl-1", body: "x" }]],
    ["body", "x"],
    ["observation", "x"],
    ["decisionRef", "x"],
    ["rationale", "x"],
  ])(
    "accept-change refuses a supplied %s instead of ignoring it (spec-530 ac-11)",
    async (arg, value) => {
      const { ctx, resolveRef } = untouchableCtx();
      await expect(
        standardSpec.handler(
          { verb: "accept-change", ref: "ns/mx/standards/std-1/comments/c-1", [arg]: value },
          ctx,
        ),
      ).rejects.toThrowError(new RegExp(`takes the proposal \`ref\` and nothing else — remove \`${arg}\``));
      expect(resolveRef).not.toHaveBeenCalled();
    },
  );

  // spec-511 issue-6: flag-drift and propose-change refuse another verb's arguments
  // too. The MCP schema is loose and the in-app path skips it, so an ignored argument
  // would let an agent report a change that never landed.
  it.each([
    ["flag-drift", "operations", [{ op: "delete", ref: "ns/mx/standards/std-1/clauses/cl-1" }]],
    ["flag-drift", "rationale", "x"],
    ["flag-drift", "body", "x"],
    ["propose-change", "observation", "x"],
    ["propose-change", "decisionRef", "x"],
    ["propose-change", "body", "x"],
  ])("%s refuses a supplied %s instead of ignoring it", async (verb, arg, value) => {
    const base = verb === "flag-drift"
      ? { ref: "ns/mx/standards/std-1/sections/s-1", observation: "drifted", reason: "A one-line reason for the Inbox." }
      : { operations: [{ op: "delete", ref: "ns/mx/standards/std-1/clauses/cl-1" }], reason: "A one-line reason for the Inbox." };
    const { ctx, resolveRef } = untouchableCtx();
    await expect(standardSpec.handler({ verb, ...base, [arg]: value }, ctx)).rejects.toThrowError(
      new RegExp(`standard\\(verb: "${verb}"\\)\` does not take \`${arg}\``),
    );
    expect(resolveRef).not.toHaveBeenCalled();
  });

  it("propose-change refuses a top-level ref and points to operations[].ref", async () => {
    const { ctx, resolveRef } = untouchableCtx();
    await expect(
      standardSpec.handler(
        {
          verb: "propose-change",
          reason: "A one-line reason for the Inbox.",
          ref: "ns/mx/standards/std-1",
          operations: [{ op: "delete", ref: "ns/mx/standards/std-1/clauses/cl-1" }],
        },
        ctx,
      ),
    ).rejects.toThrowError(/does not take `ref`\. Name each target clause as the `ref` of an entry in `operations`\./);
    expect(resolveRef).not.toHaveBeenCalled();
  });

  // Each verb's body checks the entity kind its ref must resolve to, so feeding one
  // verb the entity another verb wants tells the bodies apart: a swapped dispatch
  // would refuse with the OTHER verb's message.
  function ctxResolvingTo(kind: "section" | "comment") {
    // `doc` is part of every ResolvedRef: resolveRefArg reads its docType (spec-590's
    // milestone-ref guard), so a stub without it is not a ref the real seam returns.
    const resolveRef = vi.fn(async () => ({
      entity: { kind, row: { id: "row-1" } },
      memexId: "m-1",
      doc: { docType: "standard" },
    }));
    return { ctx: { userId: "u-1", channel: "in_app_agent", resolveRef } as never, resolveRef };
  }

  it("accept-change runs its own body: a section ref is refused as not a proposal comment", async () => {
    const { ctx } = ctxResolvingTo("section");
    await expect(
      standardSpec.handler({ verb: "accept-change", ref: "ns/mx/standards/std-1/sections/s-1" }, ctx),
    ).rejects.toThrowError(/standard\(verb: "accept-change"\) takes a proposal comment ref \(c-N\); got section/);
  });

  it("flag-drift runs its own body: a comment ref is refused as not a standard section", async () => {
    const { ctx } = ctxResolvingTo("comment");
    await expect(
      standardSpec.handler(
        { verb: "flag-drift", ref: "ns/mx/standards/std-1/comments/c-1", observation: "drifted", reason: "A one-line reason for the Inbox." },
        ctx,
      ),
    ).rejects.toThrowError(/Expected a standard section ref .*; got comment/);
  });

  it("propose-change runs its own body: a section target is refused as not a clause", async () => {
    const { ctx } = ctxResolvingTo("section");
    await expect(
      standardSpec.handler(
        { verb: "propose-change", reason: "A one-line reason for the Inbox.", operations: [{ op: "delete", ref: "ns/mx/standards/std-1/sections/s-1" }] },
        ctx,
      ),
    ).rejects.toThrowError(/standard\(verb: "propose-change"\) targets clauses \(cl-N\); got section/);
  });
});
