// spec-660 dec-3 / dec-7 — the agent's words about assets sit where it already looks:
// the MCP server instructions, the `spec` tool description, the `assets` topic and the
// specify / build / verify guidance. All of it portable (std-22): no agent, vendor or
// layout named. No phase gate reads assets (dec-7: screenshots are evidence, never a gate).

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, toHandoffEssence } from "@memex/shared";
import { MEMEX_AGENT_INSTRUCTIONS } from "../mcp/tools.js";
import { toolSpecs } from "./tool-specs.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-660";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const specDescription = toolSpecs.find((t) => t.name === "spec")!.description;
const topic = JSON.parse(readFileSync(join(__dirname, "../guidance/assets.json"), "utf8")) as {
  title: string;
  when_to_read: string;
  body: string;
};
const specify = toHandoffEssence(BASE_SCAFFOLD, "specify") ?? "";
const build = toHandoffEssence(BASE_SCAFFOLD, "build") ?? "";
const verify = toHandoffEssence(BASE_SCAFFOLD, "verify") ?? "";

/** Words that would tie the guidance to one agent, vendor or layout (std-22). */
const NOT_PORTABLE = /\b(Claude|Codex|Cursor|Copilot|Devin|Anthropic|OpenAI|CLAUDE\.md|packages\/)\b/;

describe("spec-660: the auto-attach rule reaches the agent", () => {
  it("the server instructions carry it: attach unasked for the checked-out Spec, ask when unsure", () => {
    tagAc(AC(13));
    tagAc(AC(3));
    expect(MEMEX_AGENT_INSTRUCTIONS).toContain("spec({verb:'attach'})");
    expect(MEMEX_AGENT_INSTRUCTIONS).toMatch(/checked out to you/);
    expect(MEMEX_AGENT_INSTRUCTIONS).toMatch(/unasked/);
    expect(MEMEX_AGENT_INSTRUCTIONS).toMatch(/ask which Spec/);
  });

  it("the spec tool description carries it, front-loaded, with the three kinds and no base64", () => {
    tagAc(AC(13));
    expect(specDescription.indexOf("attach:")).toBeLessThan(400);
    expect(specDescription).toMatch(/Attach without being asked/);
    expect(specDescription).toMatch(/checked out to you/);
    expect(specDescription).toMatch(/ask which/);
    expect(specDescription).toMatch(/never as base64/);
    for (const arg of ["`url`", "`text` + `contentType`", "`upload:"]) expect(specDescription).toContain(arg);
  });

  it("the assets topic explains kinds, limits, the two-step upload and the rule", () => {
    tagAc(AC(13));
    expect(topic.body).toMatch(/without being asked/);
    expect(topic.body).toMatch(/checked out to you/);
    expect(topic.body).toMatch(/ask which/);
    expect(topic.body).toMatch(/64 KB/);
    expect(topic.body).toMatch(/10 MB/);
    expect(topic.body).toMatch(/curl/);
    expect(topic.body).toMatch(/pending/);
  });

  it("none of that wording names an agent, vendor or file layout (std-22)", () => {
    tagAc(AC(13));
    for (const [where, text] of [
      ["instructions", MEMEX_AGENT_INSTRUCTIONS.slice(MEMEX_AGENT_INSTRUCTIONS.indexOf("## Assets"), MEMEX_AGENT_INSTRUCTIONS.indexOf("## Skills"))],
      ["spec description", specDescription],
      ["assets topic", `${topic.title} ${topic.when_to_read} ${topic.body}`],
    ] as const) {
      expect(text, where).not.toMatch(NOT_PORTABLE);
    }
  });
});

describe("spec-660: phase guidance", () => {
  it("specify asks for the shaping assets; build opens them first and attaches what it makes", () => {
    tagAc(AC(14));
    expect(specify).toMatch(/Attach the designs, screenshots, diagrams and links that shape the Spec/);
    expect(build).toMatch(/Open the Spec's design and screenshot assets/);
    expect(build).toMatch(/attach what you produce for it/);
    for (const text of [specify, build]) expect(text).not.toMatch(NOT_PORTABLE);
  });

  it("verify asks for a screenshot of each user-facing criterion, as evidence and never a gate", () => {
    tagAc(AC(19));
    expect(verify).toMatch(/Attach a screenshot of each user-facing acceptance criterion passing/);
    expect(verify).toMatch(/never a gate/);
    // No readiness gate reads assets: the phase-assessment service never touches them.
    const services = join(__dirname, "../services");
    const gateFiles = readdirSync(services).filter((f) => /^(phase-assessment|done-gate)/.test(f) && !f.includes(".test."));
    expect(gateFiles.length).toBeGreaterThan(0);
    for (const f of gateFiles) expect(readFileSync(join(services, f), "utf8"), f).not.toMatch(/docAssets|doc_assets|services\/assets/);
  });
});
