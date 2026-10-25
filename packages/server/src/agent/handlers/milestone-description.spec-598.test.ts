// spec-598 (ac-23, issue-1 / ac-26) — the `milestone` tool description an agent reads.
//
// It is the first milestone text an agent meets when a person says "plan a milestone",
// so it leads with what a milestone is and points to the milestones topic. It warns
// that new words on an accepted milestone AC withdraw its acceptance, names the
// milestone views, carries no bare Spec handle (std-22), and fits Claude Code's 2 KB
// description cap (guidance/README.md) so none of it is cut off.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { milestonesTools } from "./milestones.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-598/acs/ac-${n}`;

const description = (): string => {
  const tool = milestonesTools.find((t) => t.name === "milestone");
  if (!tool) throw new Error("no milestone tool");
  return tool.description;
};

describe("the milestone tool description (spec-598)", () => {
  it("leads with what a milestone is and points to the milestones topic", () => {
    tagAc(AC(23));
    expect(description().startsWith(
      "A milestone is one business outcome delivered by several Specs. What it is for, and when to make one: get_information(topic='milestones').",
    )).toBe(true);
  });

  it("says new words on an accepted milestone AC withdraw its acceptance", () => {
    tagAc(AC(23));
    tagAc(AC(26));
    expect(description()).toContain("new words on an accepted AC withdraw its acceptance");
  });

  it("names the milestone views, carries no bare spec handle, and fits the 2 KB cap", () => {
    tagAc(AC(23));
    const d = description();
    expect(d).toContain("(views: history, burnup, prompt)");
    expect(d).not.toMatch(/\bspec-\d+\b/);
    expect(d.length).toBeLessThanOrEqual(2048);
  });
});
