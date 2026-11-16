// spec-591 t-4 (review M-2) — convertIssueToTask's conversion is all-or-nothing against a
// concurrent settle. Its early status read and its transaction are not atomic, so the
// transaction's issue UPDATE also requires status = 'open': an issue settled in between
// rolls the whole conversion back with a 409 — no task, no AC, no links — and the issue
// stays as the other settle left it. The status is flipped exactly in that gap here, by a
// hook on the actor lookup that runs between the read and the transaction.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

const gap = vi.hoisted(() => ({ run: null as (() => Promise<void>) | null }));
vi.mock("./actor.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./actor.js")>();
  return {
    ...real,
    resolveActorColumns: async (...args: Parameters<typeof real.resolveActorColumns>) => {
      const run = gap.run;
      gap.run = null;
      if (run) await run();
      return real.resolveActorColumns(...args);
    },
  };
});

import { db } from "../db/connection.js";
import { acParentLinks, acs, issues, taskSatisfiesAc, tasks } from "../db/schema.js";
import { ConflictError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";
import { convertIssueToTask, createIssue } from "./issues.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-8";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("issueguard");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterEach(() => {
  gap.run = null;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("convertIssueToTask against a concurrent settle (ac-8)", () => {
  it("refuses with a 409 and writes nothing when the issue is settled between its read and its transaction", async () => {
    tagAc(AC_8);
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const issue = await createIssue({ memexId: fx.memexId, docId: spec.id, title: "Race me", body: "x", type: "bug" });
    gap.run = async () => {
      await db.update(issues).set({ status: "wont_fix" }).where(eq(issues.id, issue.id));
    };

    await expect(convertIssueToTask(fx.memexId, issue.id, ctx)).rejects.toBeInstanceOf(ConflictError);

    expect(gap.run).toBeNull(); // the hook really ran, in the gap
    expect(await db.select().from(tasks).where(eq(tasks.docId, spec.id))).toHaveLength(0);
    expect(await db.select().from(acs).where(eq(acs.briefId, spec.id))).toHaveLength(0);
    expect(await db.select().from(acParentLinks).where(eq(acParentLinks.parentId, issue.id))).toHaveLength(0);
    const links = await db
      .select({ taskId: taskSatisfiesAc.taskId })
      .from(taskSatisfiesAc)
      .innerJoin(tasks, eq(tasks.id, taskSatisfiesAc.taskId))
      .where(eq(tasks.docId, spec.id));
    expect(links).toHaveLength(0);
    const [row] = await db.select().from(issues).where(eq(issues.id, issue.id));
    expect(row).toMatchObject({ status: "wont_fix", satisfyingTaskId: null });
  });

  it("converts as before when nothing changes in the gap", async () => {
    tagAc(AC_8);
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const issue = await createIssue({ memexId: fx.memexId, docId: spec.id, title: "Calm", body: "x", type: "todo" });

    const converted = await convertIssueToTask(fx.memexId, issue.id, ctx);

    expect(converted.issue).toMatchObject({ status: "converted", satisfyingTaskId: converted.task.id });
  });
});
