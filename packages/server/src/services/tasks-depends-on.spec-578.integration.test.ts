// spec-578 t-5 (c-8) — the task read carries EVERY dependency, finished or not.
//
// `blockedByTasks` keeps only INCOMPLETE blockers (it answers "what blocks this now"),
// so a dependency vanished from the read the moment the blocking task completed — and
// with it the dependency link on the Spec map (ac-15 draws every relationship).
// `dependsOnTaskIds` is the full set.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { createTask, listTasks, updateTaskStatus } from "./tasks.js";
import { addBlocker } from "./shared/blockers.js";
import { makeTestMemex } from "./test-helpers.js";

const AC15 = "mindset-prod/memex-building-itself/specs/spec-578/acs/ac-15";
let memexId: string;
const docIds: string[] = [];

beforeAll(async () => {
  memexId = await makeTestMemex("dep578");
});
afterAll(async () => {
  if (docIds.length) await db.delete(documents).where(inArray(documents.id, docIds)).catch(() => {});
});

describe("spec-578 t-5: dependsOnTaskIds keeps finished dependencies", () => {
  it("a dependency on a completed task is still listed, while it no longer blocks", async () => {
    tagAc(AC15);
    const doc = await createDocDraft(memexId, "deps fixture", "purpose", "spec");
    docIds.push(doc.id);
    await db.update(documents).set({ status: "build" }).where(eq(documents.id, doc.id));
    const first = await createTask(memexId, doc.id, "First", "d");
    const second = await createTask(memexId, doc.id, "Second", "d");
    await addBlocker(memexId, second.id, `T-${first.seq}`);

    let listed = (await listTasks(memexId, doc.id)).find((t) => t.id === second.id)!;
    expect(listed.dependsOnTaskIds).toEqual([first.id]);
    expect(listed.blockedByTasks.map((t) => t.id)).toEqual([first.id]);

    await updateTaskStatus(memexId, first.id, "complete");
    listed = (await listTasks(memexId, doc.id)).find((t) => t.id === second.id)!;
    expect(listed.blockedByTasks).toEqual([]);
    expect(listed.dependsOnTaskIds).toEqual([first.id]);
  });
});
