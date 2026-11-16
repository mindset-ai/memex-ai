// spec-590 t-6 — the resolver's `acs` child branch for a milestone parent (dec-10):
// `<ns>/<mx>/milestones/ms-N/acs/ac-N` resolves to the milestone_acs row, never to an
// `acs` row, and — because the branch sits inside the existing child switch, after the
// parent document is resolved — it inherits the parent's archived guard and, through
// resolveRefForUser, its Memex access check (std-7).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { memexes, namespaces } from "../db/schema.js";
import { NotFoundError } from "../types/errors.js";
import { resolveRef } from "./resolver.js";
import { resolveRefForUser } from "../mcp/tools.js";
import { addMilestoneAc, archiveMilestone, createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC_26 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-26";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

async function nsSlugOf(memexId: string): Promise<string> {
  const [row] = await db
    .select({ slug: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  return row.slug;
}

async function milestoneWithAc(fx: MilestoneFixtureMemex, value: string) {
  const ctx = { actorUserId: fx.actor.id, channel: "rest_ui" as const };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Milestone ${value}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value },
  });
  const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, `Statement for ${value}`);
  const ref = `${await nsSlugOf(fx.memexId)}/main/milestones/${ms.handle}`;
  return { ms, ac, ref, ctx };
}

beforeAll(async () => {
  a = await seedMilestoneMemex("msresa");
  b = await seedMilestoneMemex("msresb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("resolver acs branch for a milestone parent", () => {
  it("resolves milestones/ms-N/acs/ac-N to the milestone_acs row", async () => {
    tagAc(AC_26);
    const { ms, ac, ref } = await milestoneWithAc(a, "resolve");
    const res = await resolveRef(`${ref}/acs/${ac.handle}`);
    expect("found" in res).toBe(true);
    if (!("found" in res)) return;
    expect(res.entity.kind).toBe("milestone_ac");
    if (res.entity.kind !== "milestone_ac") return;
    expect(res.entity.row).toMatchObject({ id: ac.id, seq: ac.seq, statement: "Statement for resolve" });
    expect(res.entity.doc.id).toBe(ms.id);
  });

  it("an AC seq the milestone does not have is not found", async () => {
    tagAc(AC_26);
    const { ref } = await milestoneWithAc(a, "absent");
    const res = await resolveRef(`${ref}/acs/ac-99`);
    expect("notFound" in res && res.reason).toMatch(/^ac_not_found/);
  });

  it("an archived milestone's AC is the same not-found as an absent milestone", async () => {
    tagAc(AC_26);
    const { ms, ac, ref, ctx } = await milestoneWithAc(a, "archived");
    await archiveMilestone(ctx, a.memexId, ms.handle, "Archived in a test");
    const archived = await resolveRef(`${ref}/acs/${ac.handle}`);
    const absent = await resolveRef(`${ref.replace(ms.handle, "ms-99999")}/acs/ac-1`);
    expect("notFound" in archived && archived.reason).toBe(
      "notFound" in absent ? absent.reason.replace("ms-99999", ms.handle) : "",
    );
  });

  it("a caller outside the milestone's Memex is refused exactly as for any ref there (std-7)", async () => {
    tagAc(AC_26);
    const { ac, ref } = await milestoneWithAc(b, "foreign");
    const outsider = (r: string) =>
      resolveRefForUser(a.actor.id, r).then(
        () => null,
        (e: unknown) => e as Error,
      );
    const acErr = await outsider(`${ref}/acs/${ac.handle}`);
    // The parent milestone's own ref, through the same gate: the AC inherits its check.
    const parentErr = await outsider(ref);
    expect(acErr).not.toBeNull();
    expect(acErr?.constructor).toBe(parentErr?.constructor);
    expect(acErr?.message).toBe(parentErr?.message);
    // A ref that does not exist in a Memex the caller can read is a NotFoundError.
    const { ref: ownRef } = await milestoneWithAc(a, "own");
    expect(await resolveRefForUser(a.actor.id, `${ownRef}/acs/ac-99`).catch((e: unknown) => e)).toBeInstanceOf(
      NotFoundError,
    );
    // The member of the milestone's own Memex resolves it.
    const own = await resolveRefForUser(b.actor.id, `${ref}/acs/${ac.handle}`);
    expect(own.entity.kind).toBe("milestone_ac");
  });
});
