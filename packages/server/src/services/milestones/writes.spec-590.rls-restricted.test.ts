// spec-590 t-6 — the milestone writes under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// each write runs under the named Memex's tenant context ITSELF — memex_app with no
// app.memex_id sees no rows — and that another Memex's rows are neither read nor written.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneEvents, milestones } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import {
  addMilestoneAc,
  archiveMilestone,
  boundMilestoneFor,
  createMilestone,
  rankMilestone,
  startMilestone,
  updateMilestone,
} from "./index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;

async function rowsOf(memexId: string) {
  return runWithMemexId(memexId, async () => {
    const ms = await db.select().from(milestones).where(eq(milestones.memexId, memexId));
    const ev = await db.select().from(milestoneEvents).where(eq(milestoneEvents.memexId, memexId));
    return JSON.stringify({
      ms: [...ms].sort((x, y) => (x.documentId < y.documentId ? -1 : 1)),
      ev: ev.length,
    });
  });
}

beforeAll(async () => {
  a = await seedMilestoneMemex("msrlsa");
  b = await seedMilestoneMemex("msrlsb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };
  await createMilestone({ actorUserId: b.actor.id, channel: "rest_ui" }, b.memexId, {
    title: "Other tenant",
    ownerUserId: b.actor.id,
    tag: { kind: "new", value: "other" },
  });
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("milestone writes under memex_app", () => {
  it("create, update, ac, start, rank and archive run under their own tenant context", async () => {
    tagAc(AC(2));
    tagAc(AC(24));
    tagAc(AC(29));
    const bBefore = await rowsOf(b.memexId);

    const tagId = await seedTag(a.memexId, "rls-existing");
    const spec = await seedSpec(a.memexId);
    await linkTag(a.memexId, tagId, [spec.id]);

    const first = await createMilestone(ctxA, a.memexId, {
      title: "First",
      ownerUserId: a.actor.id,
      assigneeUserIds: [a.member.id],
      targetDate: "2026-12-01",
      tag: { kind: "existing", tagId },
    });
    expect(first.joinedSpecHandles).toEqual([spec.handle]);
    const second = await createMilestone(ctxA, a.memexId, {
      title: "Second",
      ownerUserId: a.member.id,
      tag: { kind: "new", value: "rls-new" },
    });

    await updateMilestone(ctxA, a.memexId, first.handle, {
      ownerUserId: a.member.id,
      references: [{ kind: "link", label: "Doc", url: "https://example.test/d" }],
    });
    await addMilestoneAc(ctxA, a.memexId, first.handle, "It works under RLS");
    const started = await startMilestone(ctxA, a.memexId, first.handle);
    expect(started.originalPlan.specs.map((s) => s.handle)).toEqual([spec.handle]);
    await rankMilestone(ctxA, a.memexId, second.handle, { top: true });
    await archiveMilestone(ctxA, a.memexId, second.handle, "Archived in a test");

    const bound = await boundMilestoneFor(a.memexId, [tagId]);
    expect(bound.get(tagId)?.handle).toBe(first.handle);
    expect(await rowsOf(b.memexId)).toBe(bBefore);
  });

  it("targets the named Memex even when the caller runs under another tenant", async () => {
    tagAc(AC(2));
    const bBefore = await rowsOf(b.memexId);
    const ms = await runWithMemexId(b.memexId, () =>
      createMilestone(ctxA, a.memexId, {
        title: "Cross-context",
        ownerUserId: a.actor.id,
        tag: { kind: "new", value: "rls-cross" },
      }),
    );
    const [row] = await runWithMemexId(a.memexId, async () =>
      db.select().from(milestones).where(eq(milestones.documentId, ms.id)),
    );
    expect(row.memexId).toBe(a.memexId);
    expect(await rowsOf(b.memexId)).toBe(bBefore);
  });
});
