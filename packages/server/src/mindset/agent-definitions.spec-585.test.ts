// spec-585 t-2 (ac-24, ac-35): the repo's agent definitions are the one place agent
// prompt prose lives, and they match the shared handle list exactly.
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { MINDSET_AGENTS, mindsetAgentByHandle } from "@memex/shared";
import { FIELD_MAX_CHARS, PROMPT_FIELDS, loadAgentDefinitions, parseAgentDefinition } from "./agent-definitions.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

/** The legacy-chat UI tools that no longer exist for Mindset agents. */
const RETIRED_UI_TOOLS = ["render_quote", "render_callout", "render_steps", "render_choices", "render_action_buttons", "render_progress"];

describe("the shipped agent definitions", () => {
  const defs = loadAgentDefinitions();

  it("exist for exactly the seven handles in MINDSET_AGENTS, and the session allow-list admits each", () => {
    tagAc(AC(24));
    expect(defs.map((d) => d.handle).sort()).toEqual(MINDSET_AGENTS.map((a) => a.handle).sort());
    for (const d of defs) expect(mindsetAgentByHandle(d.handle)?.name).toBe(d.name);
  });

  it("fit Mindset's per-field cap and are never empty", () => {
    tagAc(AC(35));
    for (const d of defs) {
      for (const f of PROMPT_FIELDS) {
        expect(d.fields[f].length, `${d.handle}.${f}`).toBeGreaterThan(0);
        expect(d.fields[f].length, `${d.handle}.${f}`).toBeLessThanOrEqual(FIELD_MAX_CHARS);
      }
    }
  });

  it("speak to the page tools that exist and never to the retired render family or MDX widgets", () => {
    tagAc(AC(35));
    for (const d of defs) {
      const all = PROMPT_FIELDS.map((f) => d.fields[f]).join("\n");
      for (const tool of RETIRED_UI_TOOLS) expect(all, `${d.handle} mentions ${tool}`).not.toContain(tool);
      expect(all, `${d.handle} emits an MDX widget`).not.toMatch(/<[A-Z][A-Za-z]+Card\b/);
      expect(all, `${d.handle} confirms before writing`).toContain("render_confirmation");
    }
  });

  it("read Org-appended guidance from situational awareness", () => {
    tagAc(AC(35));
    for (const d of defs) expect(PROMPT_FIELDS.map((f) => d.fields[f]).join("\n"), d.handle).toContain("orgGuidance");
  });
});

describe("parseAgentDefinition refuses a malformed file", () => {
  const good = (body: string) => `---\nhandle: memex-x\nname: X\nllmModel: claude-sonnet-5\ndescription: d\n---\n${body}`;
  const sections = (over: Record<string, string> = {}) =>
    PROMPT_FIELDS.map((f) => `# ${f}\n${over[f] ?? `text for ${f}`}\n`).join("\n");

  it("over the cap", () => {
    tagAc(AC(35));
    expect(() => parseAgentDefinition(good(sections({ background: "x".repeat(FIELD_MAX_CHARS + 1) })), "f.md")).toThrow(/caps it at 2000/);
  });

  it("missing, empty or out-of-order sections", () => {
    tagAc(AC(35));
    expect(() => parseAgentDefinition(good(sections({ purpose: "" })), "f.md")).toThrow(/empty/);
    expect(() => parseAgentDefinition(good("# personality\nx\n# purpose\ny\n"), "f.md")).toThrow(/in that order/);
  });

  it("missing front matter keys", () => {
    tagAc(AC(35));
    expect(() => parseAgentDefinition(`---\nhandle: a\n---\n${sections()}`, "f.md")).toThrow(/missing "name"/);
  });
});
