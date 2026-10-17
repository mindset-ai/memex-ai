// spec-583 t-7 (ac-22, dec-5 point 13) — every agent-facing description of the
// supersession accept describes what it now does: rewrite the criterion IN PLACE under
// the same handle.
//
// Before spec-583 the accept retired the criterion and created a replacement under a
// new handle, and three places say so to every agent that reads them:
//   • the MCP tool description an agent reads on tools/list (handlers/acs.ts);
//   • the manifest summary the coding-agent contract is built from [std-16];
//   • the Scaffold rationale the in-app agent and the Scaffold surface render.
// A stale description is not cosmetic: an agent that believes accept mints a successor
// goes looking for it, and retags tests that need no retag.
//
// Asserted on the runtime values, not the source files, so a description assembled
// from parts is checked as the agent receives it.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, toolManifest } from "@memex/shared";
import { acsTools } from "./handlers/acs.js";

const AC_22 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-22";

/** The part of a description that speaks about `accept`, up to the `reject` verb. */
function acceptClause(text: string): string {
  // The VERB's own clause — "**accept**", "accept:" or "accept (…)" — not the word
  // inside propose's prose ("so the accept can tell…").
  const start = text.search(/\*\*accept\*\*|\baccept:|\baccept \(/i);
  expect(start, "the description must describe accept at all").toBeGreaterThanOrEqual(0);
  const rest = text.slice(start);
  const end = rest.search(/\breject\b/i);
  return end > 0 ? rest.slice(0, end) : rest;
}

const surfaces: Array<[string, () => string]> = [
  ["MCP tool description (handlers/acs.ts)", () => acsTools.find((t) => t.name === "ac_supersession")!.description],
  ["manifest summary (@memex/shared tool-manifest) [std-16]", () => toolManifest.find((t) => t.name === "ac_supersession")!.summary],
  [
    "Scaffold rationale (@memex/shared scaffold-data)",
    () => (BASE_SCAFFOLD.tools.find((t) => t.name === "ac_supersession") as { rationale: string }).rationale,
  ],
];

describe("spec-583 t-7 — agent prose describes the in-place accept (ac-22)", () => {
  for (const [name, read] of surfaces) {
    it(`${name} says accept rewrites in place under the same handle`, () => {
      tagAc(AC_22);
      const accept = acceptClause(read());
      expect(accept).toMatch(/in place|same handle/i);
      // The old claim: a replacement / successor is CREATED. Retire-only proposals still
      // retire, so "retire" may appear — but only for the no-replacement case.
      expect(accept).not.toMatch(/replacement (criterion )?is created|creates? (a|its) (replacement|successor)|mints? a successor/i);
      expect(accept).toMatch(/no replacement|without a replacement|retire-only|retires? .*(no|without) replacement/i);
    });
  }

  // dec-5 point 4 / the G2 ruling: only a PASS after the change proves the new
  // statement, and an earlier FAILURE still counts — so a revised criterion can read
  // failing, not untested. Prose that promises "untested" sends an agent hunting a
  // phantom regression when it sees `failing`.
  for (const [name, read] of surfaces.filter(([n]) => !n.startsWith("manifest"))) {
    it(`${name} states the proof rule: a pass after the change proves it, an earlier failure still counts`, () => {
      tagAc(AC_22);
      const accept = acceptClause(read());
      expect(accept).not.toMatch(/reads untested/i);
      expect(accept).toMatch(/pass(es)? after the change/i);
      expect(accept).toMatch(/earlier failure still counts/i);
    });
  }

  it("the proposed_statement parameter uses the retire vocabulary, not 'successor'", () => {
    tagAc(AC_22);
    const tool = acsTools.find((t) => t.name === "ac_supersession")!;
    const described = (tool.schema as Record<string, { description?: string }>).proposed_statement?.description ?? "";
    expect(described).toMatch(/retire the criterion with no replacement/i);
    expect(described).not.toMatch(/successor/i);
  });
});
