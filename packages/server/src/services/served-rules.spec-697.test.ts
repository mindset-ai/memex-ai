// spec-697 ac-4 / ac-11 — the rules the long copy prompts carried, now served by the server.
//
// The copy-prompt buttons copy one line (spec-697), so every rule their long text taught an
// agent, and the server did not already serve, has to reach the agent where it does that
// work: a guidance topic or a tool's own description. Each test reads the text an agent is
// actually served (the topic through fetchTopic, the description from the live ToolSpec),
// never a copy. Portable (std-22): none of it names a repository, a path or a toolchain.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import type { ZodTypeAny } from "zod";
import { fetchTopic } from "./guidance.js";
import { acsTools } from "../agent/handlers/acs.js";
import { milestonesTools } from "../agent/handlers/milestones.js";
import { lifecycleTools } from "../agent/handlers/lifecycle.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-697/acs/ac-${n}`;
const tagRule = () => {
  tagAc(AC(4));
  tagAc(AC(11));
};

function tool(list: ReadonlyArray<{ name: string; description: string; schema: Record<string, unknown> }>, name: string) {
  const t = list.find((s) => s.name === name);
  if (!t) throw new Error(`no ${name} tool`);
  return t;
}

const paramDescription = (t: { schema: Record<string, unknown> }, param: string): string =>
  (t.schema[param] as ZodTypeAny | undefined)?.description ?? "";

/** Names that would tie served text to one codebase: our repositories and our paths. */
const NOT_PORTABLE = /memex-ai\b|memex-clients|packages\/|\.tsx?\b|scaffold-data/;

describe("spec-697 — the long prompts' rules are served to the agent (ac-4, ac-11)", () => {
  it("rewording a criterion goes through ac_supersession, in the phases topic and the ac tool", async () => {
    tagRule();
    const { body } = await fetchTopic("phases");
    expect(body).toContain(
      "A comment that proposes new wording for an acceptance criterion is a decision for the person, not a comment to answer.",
    );
    expect(body).toContain("ac_supersession({ verb: 'accept', ref: '<the proposal comment ref>' })");
    expect(body).toContain("ac_supersession({ verb: 'propose', ref: '<the AC ref>', decision_ref, proposed_statement })");
    expect(body).toContain("not with `ac(verb: 'update')`");
    expect(body).toContain("it refuses a criterion that already passes");

    const ac = tool(acsTools, "ac");
    expect(ac.description).toContain(
      "A comment proposing new wording for a criterion is the person's decision, not a comment to answer: ask them, then record it through `ac_supersession`, not through update.",
    );
  });

  it("repo attribution for a Standard is in the standards authoring topic, with no repo names", async () => {
    tagRule();
    const topic = await fetchTopic("authoring-standards");
    expect(topic.whenToRead).toContain("set which repositories it applies to");
    const section = topic.body.slice(topic.body.indexOf("## Which repositories a Standard applies to"));
    expect(section.startsWith("## Which repositories a Standard applies to")).toBe(true);
    expect(section).toContain("Attribution is a set of FLAT tags, one per repository, with no scope");
    expect(section).toContain("Take one away with `removeTags`.");
    expect(section).toContain("a scoped tag replaces any other tag in its scope");
    expect(section).toContain("binds that repository alone");
    expect(section).toContain("binds every repository whose work it governs");
    expect(section).toContain("When you are unsure, leave the Standard untagged and say so.");
    expect(section).toContain("Never invent repository names.");
    expect(section).not.toMatch(NOT_PORTABLE);
  });

  it("an outcome measure's event key is permanent and confirmed, its window 1 to 90 days, in the measure argument", () => {
    tagRule();
    const measure = paramDescription(tool(milestonesTools, "milestone"), "measure");
    expect(measure).toContain("windowDays is 1 to 90");
    expect(measure).toContain("show the person the proposals and wait for their go-ahead");
    expect(measure).toContain("Confirm each event key with them, because it is permanent");
    expect(measure).toContain("a measure counts only events posted with that exact key");
    expect(measure).not.toMatch(NOT_PORTABLE);
  });

  it("reordering the board after a milestone moves is in spec place's group argument", () => {
    tagRule();
    const refs = paramDescription(tool(lifecycleTools, "spec"), "refs");
    expect(refs).toContain("To bring the board in line with the milestone order");
    expect(refs).toContain("group each milestone's not-Done Specs in milestone priority order, highest first");
    expect(refs).toContain("leaving Specs in no milestone where they are");
    expect(refs).toContain("show the person the moves and wait for their go-ahead");
    expect(refs).toContain("read the board again before each placement");
    expect(refs).toContain("never change a milestone's rank");
    expect(refs).not.toMatch(NOT_PORTABLE);
  });

  it("every other copied line's how-to is in the phases topic, portable", async () => {
    tagRule();
    const { body } = await fetchTopic("phases");
    const section = body.slice(
      body.indexOf("## One-line requests from the web app's copy buttons"),
      body.indexOf("## Tool response shapes"),
    );
    expect(section.startsWith("## One-line requests from the web app's copy buttons")).toBe(true);
    for (const rule of [
      "never resolve one in the same pass",
      "never choose for them",
      "write a test that fails before the fix",
      "resolve an issue only once its fix is verified",
      "Never move the Spec to done.",
      "move it only when nothing blocks it",
      "ask why first",
      "never an in-place edit",
      "change nothing until the person chooses",
      "get_information(topic='standards-bootstrap')",
    ]) {
      expect(section, rule).toContain(rule);
    }
    expect(section).not.toMatch(NOT_PORTABLE);
  });

  it("the phases topic says the buttons copy one line and the Org's additions are served with the procedure", async () => {
    tagAc(AC(8));
    const { body } = await fetchTopic("phases");
    expect(body).toContain("An Org's additions are never on the clipboard: this read is where they reach you");
  });
});
