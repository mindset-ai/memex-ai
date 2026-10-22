// spec-591 t-5 (dec-8; ac-19) — a member Spec's archive / restore history, under the
// RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). It proves archiveDoc / restoreDoc read the Spec's milestone binding and
// write the history row inside their transaction under the Memex's tenant context, and
// that a same-named tag in another Memex records nothing there.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { archiveDoc, restoreDoc } from "../documents.js";
import { setTagOnDoc } from "../tags.js";
import { createMilestone, findMilestone } from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC_19 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-19";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** A milestone of `fx` and a Spec that carries its tag (through the tag service). */
async function member(fx: MilestoneFixtureMemex, value: string) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, { title: value, ownerUserId: fx.actor.id, tag: { kind: "new", value } });
  const spec = await seedSpec(fx.memexId);
  const head = await runWithMemexId(fx.memexId, () => findMilestone(fx.memexId, ms.handle));
  await setTagOnDoc(ctx, fx.memexId, spec.id, head.tag, fx.actor.id);
  return { ms, spec, ctx };
}

const archiveKinds = async (fx: MilestoneFixtureMemex, milestoneId: string) =>
  (
    await runWithMemexId(fx.memexId, async () =>
      db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, milestoneId)),
    )
  )
    .filter((r) => r.kind === "spec_archived" || r.kind === "spec_restored")
    .map((r) => [r.kind, r.specId, r.reason, r.actorName]);

beforeAll(async () => {
  a = await seedMilestoneMemex("msarchrlsa");
  b = await seedMilestoneMemex("msarchrlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-591 t-5 under memex_app", () => {
  it("archive and restore write the member Spec's history in its own Memex only", async () => {
    tagAc(AC_19);
    const own = await member(a, "rls-archive");
    const foreign = await member(b, "rls-archive");

    await runWithMemexId(a.memexId, () => archiveDoc(a.memexId, own.spec.id, own.ctx, "Tenant-scoped"));
    await runWithMemexId(a.memexId, () => restoreDoc(a.memexId, own.spec.id, own.ctx));

    expect(await archiveKinds(a, own.ms.id)).toEqual([
      ["spec_archived", own.spec.id, "Tenant-scoped", a.actor.name],
      ["spec_restored", own.spec.id, null, a.actor.name],
    ]);
    expect(await archiveKinds(b, foreign.ms.id)).toEqual([]);
  });
});
