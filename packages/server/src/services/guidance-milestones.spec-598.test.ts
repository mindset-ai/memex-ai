// spec-598 dec-8 / dec-7 — the generated `milestones` topic.
//
// The topic is projected from the Scaffold at read time, never a JSON file: its
// stage lines are MILESTONE_NEXT_STEP_PROSE itself, and its verb and view lists are
// rendered from the `milestone` manifest entry and the `get` view table, so a verb or
// view added there reaches the topic with no edit (ac-9). It also carries what a
// milestone is for and the two recipes (ac-20), and the rules agents need (ac-2).
//
// Two of the assertions belong to other Specs' guidance ACs (spec-598 dec-5): the
// pause, burn-up, stage-filter and re-rank lines close spec-592 ac-5, and the
// scope-reason lines close spec-593 ac-6. Each emission key is scoped to one Spec,
// so those tags land on a run with that Spec's key.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  MILESTONE_NEXT_STEP_PROSE,
  MILESTONE_PEOPLE_ONLY_TEXT,
  MILESTONE_STAGES,
  MILESTONES_TOPIC_PROSE,
  toMilestonesTopic,
  toolManifest,
} from "@memex/shared";
import { fetchTopic, listTopics } from "./guidance.js";
import { milestoneGetViews } from "../agent/handlers/reads.js";

const AC = (spec: string, n: number) => `mindset-prod/memex-building-itself/specs/${spec}/acs/ac-${n}`;

const milestoneVerbs = (): string[] => {
  const entry = toolManifest.find((t) => t.name === "milestone");
  if (!entry) throw new Error("no milestone manifest entry");
  return Object.keys(entry.verbs);
};

describe("get_information(topic: 'milestones') — generated from the Scaffold (spec-598)", () => {
  it("is served from the generated registry, listed in the index, with no JSON file behind it", async () => {
    tagAc(AC("spec-598", 9));
    expect(existsSync(join(__dirname, "..", "guidance", "milestones.json"))).toBe(false);
    const index = await listTopics();
    expect(index.find((t) => t.topic === "milestones")).toEqual({
      topic: "milestones",
      title: MILESTONES_TOPIC_PROSE.title,
      whenToRead: MILESTONES_TOPIC_PROSE.whenToRead,
    });
    const topic = await fetchTopic("milestones");
    expect(topic.body).toBe(toMilestonesTopic({ verbs: milestoneVerbs(), views: milestoneGetViews() }));
  });

  it("composes the stage lines and the people-only wording from the shared constants", async () => {
    tagAc(AC("spec-598", 9));
    tagAc(AC("spec-598", 2));
    const { body } = await fetchTopic("milestones");
    for (const s of MILESTONE_STAGES) {
      expect(body).toContain(`- **${s.label}:** ${MILESTONE_NEXT_STEP_PROSE[s.key]}`);
    }
    expect(body).toContain(MILESTONE_PEOPLE_ONLY_TEXT);
  });

  it("renders its verb and view lists, so a new verb or view appears with no edit", async () => {
    tagAc(AC("spec-598", 9));
    const { body } = await fetchTopic("milestones");
    expect(body).toContain(`(${milestoneVerbs().join(", ")})`);
    expect(body).toContain(`(views: ${milestoneGetViews().join(", ")})`);
    expect(milestoneGetViews()).toEqual(expect.arrayContaining(["content", "history", "burnup", "prompt"]));
    const withNew = toMilestonesTopic({ verbs: [...milestoneVerbs(), "restore"], views: [...milestoneGetViews(), "story"] });
    expect(withNew).toContain("reason, restore)");
    expect(withNew).toContain(`${milestoneGetViews().at(-1)}, story)`);
  });

  it("explains what a milestone is for and how to plan or group one (ac-20)", async () => {
    tagAc(AC("spec-598", 20));
    tagAc(AC("spec-598", 9));
    const { body } = await fetchTopic("milestones");
    for (const heading of [
      "## What a milestone is for",
      "## Planning a milestone from a document",
      "## Grouping loose Specs into a milestone",
    ]) {
      expect(body).toContain(heading);
    }
    expect(body).toContain("Not worth it when they are only related");
    expect(MILESTONES_TOPIC_PROSE.whenToRead).toMatch(/plan a milestone or to group Specs into one/);
  });

  it("states membership, the order of work, people-only steps and the accepted-AC rule (ac-2)", async () => {
    tagAc(AC("spec-598", 2));
    const { body } = await fetchTopic("milestones");
    expect(body).toContain("exactly when it carries the milestone's tag");
    expect(body).toContain("The order of work is the board order filtered by the milestone's tag");
    expect(body).toContain("Test events never verify a milestone AC");
    expect(body).toContain("Changing the words of an accepted AC withdraws its acceptance");
    expect(body).toContain("don't reword one unless the person asked, and tell them when you have");
  });

  it("tells agents about pausing, the burn-up, stage filters and the re-rank follow-up (spec-592 ac-5)", async () => {
    tagAc(AC("spec-592", 5));
    const { body } = await fetchTopic("milestones");
    expect(body).toContain("A milestone's pause is advisory: it stops no agent call; only its paused Specs stop you");
    expect(body).toContain("Pause its Specs only on the person's go-ahead");
    expect(body).toContain("Use the `burnup` view for a milestone review");
    expect(body).toContain("list({ of: 'milestones', memex, stage? })");
    expect(body).toContain("apply it with `spec place` (after, before, top). Never pass positions or keys.");
  });

  it("tells agents which scope changes need a reason and how to give one (spec-593 ac-6)", async () => {
    tagAc(AC("spec-593", 6));
    const { body } = await fetchTopic("milestones");
    expect(body).toContain("a Spec that joins, leaves, moves out or is archived without a reason needs one");
    expect(body).toContain("`get` on the milestone lists them");
    expect(body).toContain("milestone({ verb: 'reason' })");
    expect(body).toContain("undo the change by putting the tag back");
  });
});
