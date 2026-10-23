// spec-590 t-37 (review M1) — the ON DELETE RESTRICT backstop answers with the same coded
// refusal as the guard, so the Manage-tags page can tell "a milestone holds this tag"
// (stop offering Delete) from any other failure (let the person retry).
//
// The guard (assertTagChangeAllowed) is made to miss the binding, the way a milestone
// created between the guard's read and the DELETE would: then the RESTRICT FK refuses
// and deleteTag must turn the 23503 into ValidationError code TAG_MILESTONE_BOUND —
// whether the guard sees the binding on its re-run or (still) does not.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TAG_MILESTONE_BOUND_CODE } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";
import { ValidationError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";

// How many of the next guard calls pass without reading (a missed binding); the rest
// run the real guard. Reset in `finally` (std-37).
const guard = vi.hoisted(() => ({ skip: 0 }));
vi.mock("./milestones/tag-binding.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./milestones/tag-binding.js")>();
  return {
    ...real,
    assertTagChangeAllowed: (...args: Parameters<typeof real.assertTagChangeAllowed>) => {
      if (guard.skip > 0) {
        guard.skip -= 1;
        return Promise.resolve();
      }
      return real.assertTagChangeAllowed(...args);
    },
  };
});

import { deleteTag } from "./tags.js";
import { createMilestone } from "./milestones/index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("tagbackstop");
  ctx = { actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function boundTagId(): Promise<string> {
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Backstop ${++seq}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: `backstop-${seq}` },
  });
  return ms.tag.id;
}

async function refusal(op: Promise<unknown>): Promise<ValidationError> {
  const err = await op.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  return err as ValidationError;
}

describe("deleteTag's RESTRICT backstop is coded TAG_MILESTONE_BOUND", () => {
  it("when the guard's re-run sees the binding", async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const tagId = await boundTagId();
    guard.skip = 1;
    try {
      const err = await refusal(deleteTag(ctx, fx.memexId, tagId));
      expect(err.code).toBe(TAG_MILESTONE_BOUND_CODE);
    } finally {
      guard.skip = 0;
    }
  });

  it("when the guard's re-run still misses it", async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const tagId = await boundTagId();
    guard.skip = 2;
    try {
      const err = await refusal(deleteTag(ctx, fx.memexId, tagId));
      expect(err.code).toBe(TAG_MILESTONE_BOUND_CODE);
      expect(err.message).toContain("cannot be deleted");
    } finally {
      guard.skip = 0;
    }
  });

  it("the guard itself refuses with the code", async () => {
    tagAc(AC(56));
    tagAc(AC(30));
    const err = await refusal(deleteTag(ctx, fx.memexId, await boundTagId()));
    expect(err.code).toBe(TAG_MILESTONE_BOUND_CODE);
  });
});
