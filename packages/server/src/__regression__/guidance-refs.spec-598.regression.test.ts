// spec-598 t-8 (dec-7, ac-19) — the enforcing half of the guidance-reference check.
//
// `make check` runs in NO CI job and `.husky/pre-push` skips it, so a check living
// only in scripts/ci/check-guidance-refs.mjs would gate nothing. This is its twin
// [per std-2]: the server suite is what branch protection requires. Both lanes call
// the SAME exported function, so the two cannot drift apart.
//
// The red cases drive a doctored manifest or topic list, never the live tree alone:
// a check proven only against the real guidance is indistinguishable from one that
// searches nothing. The green case runs on the real guidance and asserts it found
// references, and two parity cases pin the script's inputs to the server's own: its
// topic list to listTopics(), its read of the instructions to the exported constant.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import * as shared from "@memex/shared";
import { toolManifest } from "@memex/shared";
import {
  findGuidanceRefProblems,
  guidanceTopicFiles,
  knownTopics,
  readInstructions,
  scanGuidanceText,
} from "../../../../scripts/ci/check-guidance-refs.mjs";
import { MEMEX_AGENT_INSTRUCTIONS } from "../mcp/tools.js";
import { listTopics } from "../services/guidance.js";

const AC19 = "mindset-prod/memex-building-itself/specs/spec-598/acs/ac-19";
const SERVER_SRC = join(__dirname, "..");
const GUIDANCE_DIR = join(SERVER_SRC, "guidance");
const topicFiles = guidanceTopicFiles(GUIDANCE_DIR);
const readTopicFile = (slug: string) => readFileSync(join(GUIDANCE_DIR, `${slug}.json`), "utf8");
const instructions = readInstructions(readFileSync(join(SERVER_SRC, "mcp", "tools.ts"), "utf8"));
const topics = knownTopics({ shared, topicFiles });

const check = (overrides: Partial<Parameters<typeof findGuidanceRefProblems>[0]> = {}) =>
  findGuidanceRefProblems({ shared, manifest: toolManifest, instructions, topicFiles, readTopicFile, ...overrides });

/** The manifest with one tool's verb renamed, as a misspelling in guidance would read. */
function withVerbRenamed(tool: string, from: string, to: string) {
  return toolManifest.map((entry) => {
    if (entry.name !== tool) return entry;
    const { [from]: spec, ...rest } = entry.verbs;
    return { ...entry, verbs: { ...rest, [to]: spec } };
  });
}

describe("the guidance-reference check (ac-19)", () => {
  it("is green on the real guidance, and found references to check", () => {
    tagAc(AC19);
    const result = check();
    expect(result.problems).toEqual([]);
    // instructions + topic + 5 blocks + pointer + Spec line + 4 outside-Plan lines
    expect(result.sources).toBeGreaterThanOrEqual(13);
    expect(result.calls).toBeGreaterThanOrEqual(20);
    expect(result.topics).toBeGreaterThanOrEqual(2);
  });

  it("goes red on a misspelled verb, naming the tool, the verb and where", () => {
    tagAc(AC19);
    const red = scanGuidanceText("fixture", "Then call milestone({ verb: 'ordr' }).", { manifest: toolManifest, topics });
    expect(red.problems).toHaveLength(1);
    expect(red.problems[0]).toContain('fixture: milestone has no verb "ordr"');
    // The same through the real guidance: the footers call milestone(verb: 'order').
    const result = check({ manifest: withVerbRenamed("milestone", "order", "reorder") });
    expect(result.problems.some((p) => p.includes('milestone has no verb "order"'))).toBe(true);
    expect(result.problems.some((p) => p.startsWith("guidance block milestone-next-in-progress:"))).toBe(true);
  });

  it("goes red on a view, an of or a backticked verb the manifest lacks", () => {
    tagAc(AC19);
    const scan = (text: string) => scanGuidanceText("fixture", text, { manifest: toolManifest, topics }).problems;
    expect(scan("get({ ref, view: 'promt' })")).toEqual([expect.stringContaining('get has no view "promt"')]);
    expect(scan("list({ of: \"milestone\" })")).toEqual([expect.stringContaining('list has no of "milestone"')]);
    expect(scan("apply it with `spec plaec`")).toEqual([expect.stringContaining('spec has no verb "plaec"')]);
    expect(scan("then milestones_list({ memex })")).toEqual([expect.stringContaining('no tool "milestones_list"')]);
    // A placeholder is not a name, and a call that names no verb is not checked for one.
    expect(scan("get_information(topic='<slug>') then milestone(verb: '<v>') and get_doc(handle)")).toEqual([]);
  });

  it("goes red on a missing topic, naming it and where", () => {
    tagAc(AC19);
    const red = scanGuidanceText("fixture", "Read get_information({ topic: 'milestone' }).", { manifest: toolManifest, topics });
    expect(red.problems).toEqual([expect.stringContaining('fixture: no get_information topic "milestone"')]);
    // The real instructions point at `phases`; take the file away and they go red.
    const result = check({ topicFiles: topicFiles.filter((t) => t !== "phases") });
    expect(result.problems).toEqual([
      expect.stringMatching(/^MEMEX_AGENT_INSTRUCTIONS .*no get_information topic "phases"/),
    ]);
  });

  it("goes red when a manifest entry opts into a topic that does not exist", () => {
    tagAc(AC19);
    const manifest = toolManifest.map((e) => (e.name === "spec" ? { ...e, guidanceTopic: "specs-howto" } : e));
    expect(check({ manifest }).problems).toEqual([
      'toolManifest spec: guidanceTopic "specs-howto" is no get_information topic',
    ]);
  });

  it("knows exactly the topics get_information serves", async () => {
    tagAc(AC19);
    const served = (await listTopics()).map((t) => t.topic);
    expect([...topics].sort()).toEqual([...served].sort());
  });

  it("reads the connect-time instructions exactly as the server sends them", () => {
    tagAc(AC19);
    // The base instructions; spec-695 puts the Spec offer in front of them and a setup
    // script after them for some people, neither of which names a guidance topic.
    expect(instructions).toBe(MEMEX_AGENT_INSTRUCTIONS);
  });
});
