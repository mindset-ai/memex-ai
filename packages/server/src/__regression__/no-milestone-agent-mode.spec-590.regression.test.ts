// spec-590 dec-7 / ac-20 — the milestone page ships without an assistant, so this Spec
// adds no AgentMode, no MODE_TOOLS entry and no chat mode [per std-38: a new in-app
// agent is a new definition plus its own server-side tool subset — that is spec-591's
// call to make, not this Spec's].
//
// Sits beside agent/tools.creation-surface.spec-590.test.ts, which pins the other half
// of ac-20 (the creation agent does not gain the `milestone` tool) and is not repeated.
//
// Two layers, deliberately tagged differently (t-21 review):
//   - ac-20 itself — TAGGED: no mode name and no MODE_TOOLS key matches /milestone/i,
//     and no scoped mode admits the `milestone` tool. That stays true whatever other
//     Specs do, so it can carry this Spec's AC without going red under them.
//   - the exact mode set — UNTAGGED: pinned so ANY new mode is added on purpose. A later
//     Spec that adds a mode updates KNOWN_MODES and cites itself beside the entry; that
//     edit must not flip spec-590's ac-20, which is why this layer emits nothing.
//
// AgentMode is a type and MODE_TOOLS is module-private, so the server pair is read from
// source; the runtime gate is then asked directly. The UI's two mirrors of the union
// (the intro map's key type and ChatContext's mode state) are read from source too,
// because a chat mode can be born on the client first.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { isToolAllowedInMode, type AgentMode } from "../agent/tools.js";

const AC20 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-20";
const PACKAGES = join(__dirname, "..", "..", "..");

// The mode set as of spec-590. A Spec that adds or removes a mode edits this list and
// cites itself on the line it changes (e.g. `"milestone", // spec-NNN`).
const KNOWN_MODES = ["drift", "issues", "scaffold", "skills", "spec", "standards"];
const SCOPED_MODES: AgentMode[] = ["drift", "issues", "onboarding", "scaffold", "skills", "standards"]; // onboarding: spec-643
// spec-585 t-3: `creation` is a SERVER-only mode — the execution-time pin for the New
// Spec agent's page tools at /agent-tools/execute. It is no chat mode (the New Spec
// modal hosts that agent), and it has no MODE_TOOLS row (the manifest-derived creation
// surface pins it).
// spec-643: `onboarding` is server-only too — the Getting Started B agent runs only on
// Mindset, so it has no legacy chat mode; it does have a MODE_TOOLS row.
const SERVER_ONLY_MODES = ["creation", "onboarding"];

/** Source text with `//` line comments removed, so a commented-out mode is not counted. */
function stripLineComments(src: string): string {
  return src.replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

const read = (rel: string) => stripLineComments(readFileSync(join(PACKAGES, rel), "utf8"));

/** The distinct quoted members of the union that follows `marker`, up to its `;`. */
function unionAfter(src: string, marker: string): string[] {
  const at = src.indexOf(marker);
  expect(at, `${marker} not found`).toBeGreaterThanOrEqual(0);
  const tail = src.slice(at + marker.length);
  const body = tail.slice(0, tail.indexOf(";"));
  return [...new Set([...body.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]!))].sort();
}

/** The keys (bare, camelCase or quoted) of the object literal assigned to `const MODE_TOOLS`. */
function modeToolsKeys(src: string): string[] {
  const at = src.indexOf("const MODE_TOOLS");
  expect(at, "const MODE_TOOLS not found").toBeGreaterThanOrEqual(0);
  const body = src.slice(src.indexOf("= {", at) + 3, src.indexOf("};", at));
  return [...body.matchAll(/^\s*["']?([A-Za-z_$][\w$-]*)["']?\s*:/gm)].map((m) => m[1]!).sort();
}

const serverTools = read("server/src/agent/tools.ts");
const serverModes = () => unionAfter(serverTools, "export type AgentMode =");
const uiIntroModes = () => unionAfter(read("ui/src/components/chat/agentIntros.ts"), "export type AgentChatMode =");
const uiContextModes = () =>
  unionAfter(read("ui/src/components/ChatContext.tsx"), "const [agentMode, setAgentModeState] = useState<");

describe("spec-590 ac-20: no milestone agent mode, MODE_TOOLS entry or chat mode", () => {
  it("no mode name, on the server or the client, and no MODE_TOOLS key names a milestone", () => {
    tagAc(AC20);
    const names = [...serverModes(), ...modeToolsKeys(serverTools), ...uiIntroModes(), ...uiContextModes()];
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((n) => /milestone/i.test(n))).toEqual([]);
  });

  it("no scoped mode's allow-list admits the milestone tool", () => {
    tagAc(AC20);
    for (const mode of SCOPED_MODES) {
      expect(isToolAllowedInMode(mode, "milestone"), mode).toBe(false);
    }
  });
});

describe("the agent mode set is pinned, so any new mode is added on purpose (untagged)", () => {
  it("the server AgentMode union, the UI chat modes and ChatContext's mode state are exactly KNOWN_MODES", () => {
    expect(serverModes()).toEqual([...KNOWN_MODES, ...SERVER_ONLY_MODES].sort());
    expect(uiIntroModes()).toEqual(KNOWN_MODES);
    expect(uiContextModes()).toEqual(KNOWN_MODES);
  });

  it("MODE_TOOLS holds exactly the scoped modes (every mode but the unrestricted spec agent)", () => {
    expect(modeToolsKeys(serverTools)).toEqual([...SCOPED_MODES].sort());
  });

  it("the parsers see planted modes in every shape (guards a parser that would pass anything)", () => {
    const union = stripLineComments(
      "export type AgentMode =\n  | 'spec' // not 'ignored'\n  | \"milestone-board\"\n  | 'x)y>z';",
    );
    expect(unionAfter(union, "export type AgentMode =")).toEqual(["milestone-board", "spec", "x)y>z"]);
    const keys = stripLineComments(
      "const MODE_TOOLS: X = {\n  drift: A,\n  milestoneBoard: B,\n  'quoted-key': C,\n  // commented: D,\n};",
    );
    expect(modeToolsKeys(keys)).toEqual(["drift", "milestoneBoard", "quoted-key"]);
  });
});
