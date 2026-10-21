// spec-590 dec-7 / ac-20 — the milestone page ships without an assistant, so this Spec
// adds no AgentMode, no MODE_TOOLS entry and no chat mode [per std-38: a new in-app
// agent is a new definition plus its own server-side tool subset — that is spec-591's
// call to make, not this Spec's].
//
// Sits beside agent/tools.creation-surface.spec-590.test.ts, which pins the other half
// of ac-20 (the creation agent does not gain the `milestone` tool) and is not repeated.
//
// How: the mode sets are pinned to their known members, so ANY new mode fails here and
// has to be added on purpose, not only one called "milestone". AgentMode is a type and
// MODE_TOOLS is module-private, so the server pair is read from source; the runtime
// gate is then asked directly that no scoped mode admits the milestone tool. The UI's
// two mirrors of the union (the intro map's key type and ChatContext's mode state) are
// read from source too, because a chat mode can be born on the client first.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { isToolAllowedInMode, type AgentMode } from "../agent/tools.js";

const AC20 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-20";
const PACKAGES = join(__dirname, "..", "..", "..");
const KNOWN_MODES = ["drift", "issues", "scaffold", "skills", "spec", "standards"];
const SCOPED_MODES: AgentMode[] = ["drift", "issues", "scaffold", "skills", "standards"];

const read = (rel: string) => readFileSync(join(PACKAGES, rel), "utf8");

/** The quoted members of the first union that follows `marker`, up to its `;`, `>` or `)`. */
function unionAfter(src: string, marker: string): string[] {
  const at = src.indexOf(marker);
  expect(at, `${marker} not found`).toBeGreaterThanOrEqual(0);
  const tail = src.slice(at + marker.length);
  const end = tail.search(/[;>)]/);
  return [...tail.slice(0, end).matchAll(/["']([a-z-]+)["']/g)].map((m) => m[1]).sort();
}

/** The keys of the object literal assigned to `const MODE_TOOLS`. */
function modeToolsKeys(src: string): string[] {
  const at = src.indexOf("const MODE_TOOLS");
  expect(at, "const MODE_TOOLS not found").toBeGreaterThanOrEqual(0);
  const body = src.slice(src.indexOf("= {", at) + 3, src.indexOf("};", at));
  return [...body.matchAll(/^\s*([a-z]+):/gm)].map((m) => m[1]).sort();
}

describe("spec-590 ac-20: no milestone agent mode, MODE_TOOLS entry or chat mode", () => {
  const serverTools = read("server/src/agent/tools.ts");

  it("the server AgentMode union is exactly the known modes", () => {
    tagAc(AC20);
    expect(unionAfter(serverTools, "export type AgentMode =")).toEqual(KNOWN_MODES);
  });

  it("MODE_TOOLS holds exactly the known scoped modes (every mode but the unrestricted spec agent)", () => {
    tagAc(AC20);
    expect(modeToolsKeys(serverTools)).toEqual([...SCOPED_MODES].sort());
  });

  it("no scoped mode's allow-list admits the milestone tool", () => {
    tagAc(AC20);
    for (const mode of SCOPED_MODES) {
      expect(isToolAllowedInMode(mode, "milestone"), mode).toBe(false);
    }
  });

  it("the UI chat modes are exactly the known modes, in both places the client names them", () => {
    tagAc(AC20);
    expect(unionAfter(read("ui/src/components/chat/agentIntros.ts"), "export type AgentChatMode =")).toEqual(
      KNOWN_MODES,
    );
    expect(unionAfter(read("ui/src/components/ChatContext.tsx"), "const [agentMode, setAgentModeState] = useState<")).toEqual(
      KNOWN_MODES,
    );
  });

  it("the parsers see a planted mode (guards a parser that would pass anything)", () => {
    expect(unionAfter("export type AgentMode =\n  | 'spec'\n  | 'milestone';", "export type AgentMode =")).toEqual([
      "milestone",
      "spec",
    ]);
    expect(modeToolsKeys("const MODE_TOOLS: X = {\n  drift: A,\n  milestone: B,\n};")).toEqual(["drift", "milestone"]);
  });
});
