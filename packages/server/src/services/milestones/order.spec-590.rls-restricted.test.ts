// spec-590 t-9 — `milestone order` under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// the order runs under the named Memex's tenant context ITSELF — memex_app with no
// app.memex_id sees no rows — and that another Memex's Specs are neither read nor moved.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { compareBoardOrder } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { NotFoundError } from "../../types/errors.js";
import { createMilestone, reorderMilestoneSpecs } from "./index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;

/** A Memex's Specs as handle → board key, read under its own tenant context. */
async function keysOf(memexId: string): Promise<string> {
  return runWithMemexId(memexId, async () => {
    const rows = await db
      .select({ handle: documents.handle, boardKey: documents.boardKey, placedAt: documents.placedAt })
      .from(documents)
      .where(sql`${documents.memexId} = ${memexId} AND ${documents.docType} = 'spec'`);
    return JSON.stringify([...rows].sort((x, y) => (x.handle < y.handle ? -1 : 1)));
  });
}

/** A Memex's Spec handles in the board order stored for them, read under its own context. */
async function storedOrder(memexId: string): Promise<string[]> {
  return runWithMemexId(memexId, async () => {
    const rows = await db
      .select({ id: documents.id, handle: documents.handle, boardKey: documents.boardKey })
      .from(documents)
      .where(sql`${documents.memexId} = ${memexId} AND ${documents.docType} = 'spec'`);
    return rows
      .map((r) => ({ ...r, boardKey: r.boardKey as string }))
      .sort(compareBoardOrder)
      .map((r) => r.handle);
  });
}

async function milestoneWith(memex: MilestoneFixtureMemex, count: number) {
  const specs: FixtureSpec[] = [];
  for (let i = 0; i < count; i += 1) specs.push(await seedSpec(memex.memexId));
  const ms = await createMilestone({ actorUserId: memex.actor.id, channel: "rest_ui" }, memex.memexId, {
    title: "Order under RLS",
    ownerUserId: memex.actor.id,
    tag: { kind: "new", value: "rls-order" },
  });
  await linkTag(memex.memexId, ms.tag.id, specs.map((s) => s.id));
  return { ms, specs };
}

let msA: Awaited<ReturnType<typeof milestoneWith>>;
let msB: Awaited<ReturnType<typeof milestoneWith>>;

beforeAll(async () => {
  a = await seedMilestoneMemex("msordra");
  b = await seedMilestoneMemex("msordrb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };
  msA = await milestoneWith(a, 3);
  msB = await milestoneWith(b, 3);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("milestone order under memex_app", () => {
  it("re-orders the named Memex's Specs under its own tenant context, even from another's", async () => {
    tagAc(AC(34));
    const bBefore = await keysOf(b.memexId);
    const [s1, s2, s3] = msA.specs.map((s) => s.handle);

    const first = await reorderMilestoneSpecs(ctxA, a.memexId, msA.ms.handle, [s3, s1, s2]);
    expect(first.order).toEqual([s3, s1, s2]);
    expect(await storedOrder(a.memexId)).toEqual([s3, s1, s2]);
    const second = await runWithMemexId(b.memexId, () =>
      reorderMilestoneSpecs(ctxA, a.memexId, msA.ms.handle, [s2, s3, s1]),
    );
    expect(second.order).toEqual([s2, s3, s1]);
    expect(await storedOrder(a.memexId)).toEqual([s2, s3, s1]);
    expect(await keysOf(b.memexId)).toBe(bBefore);
  });

  it("another Memex's milestone is not found, and its Specs do not move", async () => {
    tagAc(AC(34));
    const bBefore = await keysOf(b.memexId);
    const list = [...msB.specs].reverse().map((s) => s.handle);
    // B's handle, asked of a Memex with no milestones: nothing there, and B is not reached.
    const empty = await seedMilestoneMemex("msordrc");
    const err = await reorderMilestoneSpecs(
      { actorUserId: empty.actor.id, channel: "rest_ui" },
      empty.memexId,
      msB.ms.handle,
      list,
    ).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err?.message).toBe(`Milestone ${msB.ms.handle} not found`);
    expect(await keysOf(b.memexId)).toBe(bBefore);
  });
});
