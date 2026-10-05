// spec-580 t-1 — the single scaffold-addition target parser.
//
// Before spec-580 each route carried its own `parseTarget`, an allow-list
// CONSTRUCTOR: it copied the four stored keys into a fresh object and dropped
// everything else, so `{ phase, channel }` came back 201 with the channel gone
// (spec-510 issue-8). These tests pin the replacement: the four keys keep their
// existing validation, and any other key is REFUSED, classified as either
// BASE-only (declared by GuidanceTarget, not storable on an addition) or unknown.

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { parseScaffoldTarget } from "./scaffold-target.js";
import { ValidationError } from "../types/errors.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-580/acs";
const AC_5 = `${SPEC}/ac-5`;
const AC_6 = `${SPEC}/ac-6`;
const AC_10 = `${SPEC}/ac-10`;
const AC_8 = `${SPEC}/ac-8`;

function refusal(raw: unknown): ValidationError {
  try {
    parseScaffoldTarget(raw);
  } catch (err) {
    if (err instanceof ValidationError) return err;
    throw err;
  }
  throw new Error(`expected parseScaffoldTarget(${JSON.stringify(raw)}) to throw`);
}

describe("parseScaffoldTarget — the four stored keys", () => {
  it("accepts every stored key with today's validation and returns them unchanged", () => {
    expect(
      parseScaffoldTarget({ phase: "build", tool: "create_task", transition: "verify", button: "b" }),
    ).toEqual({ phase: "build", tool: "create_task", transition: "verify", button: "b" });
    expect(parseScaffoldTarget({ phase: "specify" })).toEqual({ phase: "specify" });
  });

  it("treats an absent, null or empty target as the empty target", () => {
    expect(parseScaffoldTarget(undefined)).toEqual({});
    expect(parseScaffoldTarget(null)).toEqual({});
    expect(parseScaffoldTarget({})).toEqual({});
  });

  it("keeps the existing per-key refusals", () => {
    expect(refusal({ phase: "shipping" }).message).toMatch(/target\.phase 'shipping' is not a valid Phase/);
    expect(refusal({ transition: "draft" }).message).toMatch(/not a valid Transition/);
    expect(refusal({ tool: "" }).message).toMatch(/target\.tool must be a non-empty string/);
    expect(refusal({ button: 7 }).message).toMatch(/target\.button must be a non-empty string/);
    expect(refusal([]).message).toMatch(/target must be an object/);
    expect(refusal("build").message).toMatch(/target must be an object/);
  });
});

describe("parseScaffoldTarget — keys it does not honour are refused, never dropped", () => {
  it("refuses a BASE-only key, naming it as reserved to base guidance", () => {
    tagAc(AC_5);
    tagAc(AC_10);
    for (const key of ["channel", "grounding"]) {
      const err = refusal({ phase: "build", [key]: "x" });
      expect(err.message).toContain(`\`${key}\``);
      expect(err.message).toMatch(/reserved to base guidance/);
      expect(err.message).not.toMatch(/not a target dimension/);
    }
  });

  it("refuses an unknown key, naming it as not a target dimension", () => {
    tagAc(AC_5);
    tagAc(AC_10);
    const err = refusal({ phase: "build", phse: "build" });
    expect(err.message).toContain("`phse`");
    expect(err.message).toMatch(/not a target dimension/);
    expect(err.message).not.toMatch(/reserved to base guidance/);
  });

  it("reports every refused key, each under its own class, in one error", () => {
    tagAc(AC_5);
    const err = refusal({ channel: "mcp", foo: 1, grounding: "verified", bar: 2 });
    const [baseOnly, unknown] = err.message.split(/;\s*/);
    expect(baseOnly).toContain("`channel`");
    expect(baseOnly).toContain("`grounding`");
    expect(baseOnly).toMatch(/reserved to base guidance/);
    expect(unknown).toContain("`foo`");
    expect(unknown).toContain("`bar`");
    expect(unknown).toMatch(/not a target dimension/);
  });

  it("refuses the unhonoured key even when every stored key is valid — nothing is half-accepted", () => {
    tagAc(AC_5);
    expect(() => parseScaffoldTarget({ phase: "build", tool: "create_task", channel: "mcp" })).toThrow(
      ValidationError,
    );
  });

  it("classifies BASE-only from GuidanceTarget's declared keys, not from a list in the parser", () => {
    // ac-6's runtime half: `channel` and `grounding` are not named anywhere in
    // the parser's logic — they are BASE-only because GuidanceTarget declares
    // them and the stored four do not include them. The compile-time half
    // (a new GuidanceTarget property not added to the key map fails tsc) is the
    // `satisfies` clause in scaffold-target.ts; see the spec-580 QA report for
    // the mutation probe that reddened tsc.
    tagAc(AC_6);
    const err = refusal({ channel: "mcp", grounding: "verified" });
    expect(err.message).toMatch(/`channel`, `grounding`|`grounding`, `channel`/);
    expect(err.message).not.toMatch(/not a target dimension/);
  });
});

describe("parseScaffoldTarget — the only definition of the honoured keys (ac-8)", () => {
  // A source scan, because the claim IS about source shape: three writers, one
  // parser, no second list of keys to drift. Behaviour of each caller is
  // asserted end to end in its own integration test.
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const callers = {
    "routes/scaffold.ts": read("../routes/scaffold.ts"),
    "routes/personal-scaffold.ts": read("../routes/personal-scaffold.ts"),
    "agent/handlers/scaffold.ts": read("../agent/handlers/scaffold.ts"),
  };

  it("every target writer calls parseScaffoldTarget and defines no parser of its own", () => {
    tagAc(AC_8);
    for (const [file, src] of Object.entries(callers)) {
      expect(src, file).toMatch(/import \{ parseScaffoldTarget \} from "[./]+services\/scaffold-target\.js"/);
      expect(src, file).toMatch(/parseScaffoldTarget\(/);
      expect(src, file).not.toMatch(/function parseTarget\b/);
      expect(src, file).not.toMatch(/VALID_PHASES|VALID_TRANSITIONS/);
    }
  });

  it("the agent's input schema does not enumerate the target keys", () => {
    tagAc(AC_8);
    const handler = callers["agent/handlers/scaffold.ts"];
    const start = handler.indexOf("target: z");
    const end = handler.indexOf("text: z");
    // A reshaped schema (`target:z.object`, a hoisted `TargetSchema`) must red
    // this test, not slice to "" and pass vacuously.
    expect(start, "propose_scaffold_change's `target: z` schema entry not found").toBeGreaterThanOrEqual(0);
    expect(end, "`text: z` must follow `target: z`").toBeGreaterThan(start);
    const targetSchema = handler.slice(start, end);
    expect(targetSchema).not.toMatch(/\b(phase|tool|transition|button): z\./);
  });
});
