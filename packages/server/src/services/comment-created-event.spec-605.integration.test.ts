// spec-605 ac-29 — a comment-created change event names the comment's type.
//
// The Drift page reloads its whole inbox on a change that can alter it, and a new
// progress note or discussion comment cannot. The event carries the type so the page
// can tell the two apart without reading anything; an event without it would make the
// page reload on every note a build agent posts.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import { addAnchoredComment, addComment, addTaskComment } from "./comments.js";
import { createDocDraft } from "./documents.js";
import { createTask } from "./tasks.js";
import { createStandard, flagDrift } from "./standards.js";
import { makeTestMemex } from "./test-helpers.js";

const AC_29 = "mindset-prod/memex-building-itself/specs/spec-605/acs/ac-29";
const createdDocIds: string[] = [];
let memexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s605-comment-event");
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
});

async function createdEvents(body: () => Promise<unknown>): Promise<ChangeEvent[]> {
  const events: ChangeEvent[] = [];
  const unsub = bus.subscribe({ memexId }, (e) => events.push(e));
  try {
    await body();
  } finally {
    unsub();
  }
  return events.filter((e) => e.entity === "comment" && e.action === "created");
}

describe("comment-created events carry the comment type (spec-605 ac-29)", () => {
  it("names a progress note, a discussion comment and a drift observation by type", async () => {
    tagAc(AC_29);
    const spec = await createDocDraft(memexId, "Typed events", "purpose", "spec");
    createdDocIds.push(spec.id);
    const task = await createTask(memexId, spec.id, "Build the exporter", "Write the exporter.");
    const std = await createStandard(memexId, { title: "Rules", sections: [{ sectionType: "do", content: "Do X." }] });
    createdDocIds.push(std.id);

    const progress = await createdEvents(() => addTaskComment(memexId, task.id, "Agent", "step one done", { type: "progress" }));
    const discussion = await createdEvents(() => addComment(memexId, spec.sections[0]!.id, "Author", "a thought"));
    const drift = await createdEvents(() => flagDrift(memexId, std.sections[0].id, "it diverged"));
    const anchored = await createdEvents(() =>
      addAnchoredComment(memexId, spec.sections[0]!.id, "Author", "about this sentence", 0, { type: "question" }),
    );

    expect(progress.map((e) => e.payload)).toStrictEqual([{ commentType: "progress" }]);
    expect(discussion.map((e) => e.payload)).toStrictEqual([{ commentType: "discussion" }]);
    expect(drift.map((e) => e.payload?.commentType)).toStrictEqual(["drift"]);
    expect(anchored.map((e) => e.payload)).toStrictEqual([{ commentType: "question" }]);
  });
});
