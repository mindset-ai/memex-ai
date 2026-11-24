// spec-643 t-4: the onboarding agent is one more definition in the shared set, its prompt
// carries tone and rules only, and nothing this Spec ships is Enterprise-licensed.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, MINDSET_AGENTS, ONBOARDING_COPY, ONBOARDING_STAGES, mindsetHandleForMode } from "@memex/shared";
import { AGENTS_DIR, PROMPT_FIELDS, loadAgentDefinitions } from "./agent-definitions.js";
import { panelToolDefinitions } from "./onboarding-panel-tools.js";
import { hostReadDefinitions } from "./host-reads.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

const source = readFileSync(join(AGENTS_DIR, "memex-onboarding.md"), "utf8");
const prompt = (() => {
  const def = loadAgentDefinitions().find((d) => d.handle === "memex-onboarding")!;
  return PROMPT_FIELDS.map((f) => def.fields[f]).join("\n");
})();

describe("the onboarding agent is a definition in the shared set", () => {
  it("is registered once as mode onboarding / handle memex-onboarding, with a definition that loads", () => {
    tagAc(AC(11));
    expect(MINDSET_AGENTS.filter((a) => a.mode === "onboarding")).toEqual([
      { mode: "onboarding", handle: "memex-onboarding", name: "Memex Onboarding agent" },
    ]);
    expect(mindsetHandleForMode("onboarding")).toBe("memex-onboarding");
    expect(loadAgentDefinitions().map((d) => d.handle)).toContain("memex-onboarding");
  });

  it("is offered its onboarding_state read and the action-panel render tools, and no other mode is", () => {
    tagAc(AC(11));
    tagAc(AC(10));
    expect(hostReadDefinitions("onboarding").map((d) => d.name)).toEqual(["onboarding_state"]);
    expect(panelToolDefinitions("onboarding").map((d) => d.name).sort()).toEqual(
      ["render_decision", "render_install_picker", "render_invite", "render_prompt_buttons", "render_spec_card"],
    );
    for (const { mode } of MINDSET_AGENTS.filter((a) => a.mode !== "onboarding")) {
      expect(hostReadDefinitions(mode).map((d) => d.name), mode).not.toContain("onboarding_state");
      expect(panelToolDefinitions(mode), mode).toEqual([]);
    }
  });
});

describe("its prompt carries tone and rules only (ac-10 guard)", () => {
  it("contains no install command, configuration or MCP address", () => {
    tagAc(AC(10));
    tagAc(AC(6));
    for (const forbidden of [/npx\b/i, /memex-ai install/i, /mcp add/i, /https?:\/\//i, /\/mcp\b/, /mcpServers/, /\.toml\b/, /cursor:\/\//i, /vscode:/i]) {
      expect(source, String(forbidden)).not.toMatch(forbidden);
    }
  });

  it("contains no Scaffold prompt text", () => {
    tagAc(AC(10));
    tagAc(AC(6));
    for (const button of BASE_SCAFFOLD.promptButtons) {
      // Any 40-character run of a button's prompt would be a copy of it.
      const text = button.text.replace(/\s+/g, " ");
      for (let i = 0; i + 40 <= text.length; i += 40) {
        expect(source.replace(/\s+/g, " "), `${button.id} at ${i}`).not.toContain(text.slice(i, i + 40));
      }
    }
  });

  it("contains no stage list: the stages come from the resolver", () => {
    tagAc(AC(10));
    tagAc(AC(6));
    const names = [...ONBOARDING_STAGES, ...Object.values(ONBOARDING_COPY.stages)];
    const mentioned = names.filter((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(prompt));
    expect(mentioned.length, `stage names in the prompt: ${mentioned.join(", ")}`).toBeLessThan(2);
    // Nor a numbered walk-through of steps.
    expect(prompt).not.toMatch(/^\s*\d+\.\s/m);
  });

  it("speaks to the tools it has, and confirms before it writes", () => {
    tagAc(AC(10));
    for (const tool of ["onboarding_state", "render_install_picker", "render_prompt_buttons", "render_spec_card", "render_decision", "render_invite", "render_confirmation"]) {
      expect(prompt, tool).toContain(tool);
    }
  });
});

describe("licence (std-25, dec-5)", () => {
  it("no file this Spec adds or changes carries an .ee marker", () => {
    tagAc(AC(13));
    // Inside a git hook GIT_DIR and friends point at the hook's repo state; drop them so git
    // resolves the worktree from this file's location.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const git = (args: string[], cwd?: string) => execFileSync("git", args, { cwd: cwd ?? AGENTS_DIR, env, encoding: "utf8" });
    const root = git(["rev-parse", "--show-toplevel"]).trim();
    // Every file spec-643 touches names the Spec in a comment.
    const files = git(["grep", "-l", "spec-643", "--", "packages"], root)
      .split("\n")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect(f, f).not.toMatch(/(^|\/)[^/]*\.ee(\.|\/|$)/);
  });
});
