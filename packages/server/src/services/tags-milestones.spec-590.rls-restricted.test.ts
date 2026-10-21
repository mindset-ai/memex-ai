// spec-590 t-8 — the tag service's milestone integration under the RESTRICTED
// `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so a tag write that forgot its tenant context would still find the
// milestone bound to its tag there. Here memex_app with no app.memex_id sees no
// milestones rows at all: these cases prove setTagOnDoc / removeTagFromDoc run under
// the named Memex's context themselves (the history is written), and that renameTag /
// deleteTag read the bindings under it (the guards still refuse).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { milestoneEvents, tags } from "../db/schema.js";
import type { RequestCtx } from "./mutate.js";
import { deleteTag, removeTagFromDoc, renameTag, setTagOnDoc } from "./tags.js";
import { createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("mstagrls");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function boundTag(value: string) {
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Milestone ${value}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value },
  });
  const [tag] = await runWithMemexId(fx.memexId, async () =>
    db.select().from(tags).where(eq(tags.id, ms.tag.id)),
  );
  return { ms, tag };
}

describe("tag writes under memex_app", () => {
  it("apply and remove write their spec_joined / spec_left rows under their own tenant context", async () => {
    tagAc(AC(23));
    const { ms, tag } = await boundTag("rls-scope");
    const spec = await seedSpec(fx.memexId);

    await setTagOnDoc(ctx, fx.memexId, spec.id, tag);
    await removeTagFromDoc(ctx, fx.memexId, spec.id, tag.id);

    const rows = await runWithMemexId(fx.memexId, async () =>
      db
        .select({ kind: milestoneEvents.kind, milestoneId: milestoneEvents.milestoneId })
        .from(milestoneEvents)
        .where(eq(milestoneEvents.specId, spec.id))
        .orderBy(asc(milestoneEvents.createdAt)),
    );
    expect(rows).toEqual([
      { kind: "spec_joined", milestoneId: ms.id },
      { kind: "spec_left", milestoneId: ms.id },
    ]);
  });

  it("delete and rename-out guards see the binding under their own tenant context", async () => {
    tagAc(AC(30));
    const { ms, tag } = await boundTag("rls-guard");

    await expect(deleteTag(ctx, fx.memexId, tag.id)).rejects.toThrow(ms.handle);
    await expect(renameTag(ctx, fx.memexId, tag.id, "release", tag.value)).rejects.toThrow(ms.handle);
  });
});
