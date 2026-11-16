// spec-600 t-2 (dec-1 option a): accepting a PROPOSED criterion by hand also
// admits it. Before this, setAcAcceptance wrote only the overlay, so the
// criterion stayed `proposed` and every surface that counts the active set
// (coverage, phase assessment, the done check) left it out — accepted or not —
// and no production path could move it proposed → active at all.
//
// DB-backed: the claim is about the row the acceptance write leaves behind and
// what the done check then reads from it.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, memexes, specLifecycleEvents } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { getUserByEmail } from "./users.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import {
  createAc,
  setAcAcceptance,
  clearAcAcceptance,
  listAcAlignmentOverTime,
} from "./acs.js";
import { assessPhaseTransition } from "./phase-assessment.js";
import { actorCtx } from "./actor.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-600/acs/ac-${n}`;
const SPEC_604_AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-604/acs/ac-${n}`;
const ACTOR = "Test Reviewer";

let memexId: string;
let user: NonNullable<Awaited<ReturnType<typeof getUserByEmail>>>;

beforeAll(async () => {
  memexId = (await makeTestMemexWithDevAdmin("s600a")).memexId;
  user = (await getUserByEmail("dev@memex.ai"))!;
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

async function seedSpec() {
  const doc = await createDocDraft(memexId, "Hand acceptance admits", "purpose", "spec");
  await updateDocStatus(memexId, doc.id, "specify");
  return doc.id;
}

const row = async (id: string) => (await db.select().from(acs).where(eq(acs.id, id)))[0]!;

describe("a hand acceptance on a proposed criterion", () => {
  it("admits it (proposed → active) in the same write, attributed to the person and channel", async () => {
    tagAc(AC(2));
    tagAc(AC(5));
    tagAc(SPEC_604_AC(3));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Proposed", status: "proposed" });

    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));

    const after = await row(ac.id);
    expect(after).toMatchObject({
      status: "active",
      acceptedBy: ACTOR,
      actorUserId: user.id,
      channel: "rest_ui",
    });
    expect(after.acceptedAt).not.toBeNull();
  });

  it("counts it in the done check, which reads the active set only", async () => {
    tagAc(AC(2));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Proposed", status: "proposed" });

    const before = (await assessPhaseTransition(memexId, briefId, "done")).facts.acVerification;
    expect(before).toMatchObject({ totalActive: 0, accepted: 0 });

    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));

    const after = (await assessPhaseTransition(memexId, briefId, "done")).facts.acVerification;
    expect(after).toMatchObject({ totalActive: 1, accepted: 1, untested: 0 });
  });
});

describe("the admission is journalled, so it changes today and never the past", () => {
  it("records proposed → active in the lifecycle journal, attributed", async () => {
    tagAc(AC(5));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Proposed", status: "proposed" });

    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));

    const events = await db
      .select()
      .from(specLifecycleEvents)
      .where(and(eq(specLifecycleEvents.acId, ac.id), eq(specLifecycleEvents.kind, "ac_status_changed")));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      fromStatus: "proposed",
      toStatus: "active",
      actorUserId: user.id,
      channel: "rest_ui",
    });

    // Accepting again (now active) admits nothing, so it journals nothing.
    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));
    const again = await db
      .select()
      .from(specLifecycleEvents)
      .where(eq(specLifecycleEvents.acId, ac.id));
    expect(again).toHaveLength(1);
  });

  it("leaves the alignment history before the acceptance as it was (spec-566 t-6)", async () => {
    tagAc(AC(2));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Proposed", status: "proposed" });
    // The replay gates on created_at, so the criterion must have existed on the
    // days this test makes claims about.
    await db.execute(sql`UPDATE acs SET created_at = now() - interval '5 days' WHERE id = ${ac.id}::uuid`);
    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const totalOn = async (date: string) =>
      (await listAcAlignmentOverTime(memexId, briefId, 30)).find((d) => d.date === date)?.total;

    // Vacuity guard: the day exists in the series, and the proposed criterion is
    // outside the committed set on it.
    expect(await totalOn(threeDaysAgo)).toBe(0);

    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));

    expect(await totalOn(threeDaysAgo), "the past must not be rewritten").toBe(0);
    const series = await listAcAlignmentOverTime(memexId, briefId, 30);
    expect(series[series.length - 1]!.total, "today the criterion is committed").toBe(1);
  });
});

describe("a hand acceptance never moves any other status", () => {
  it("an active criterion stays active", async () => {
    tagAc(AC(5));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Active" });
    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));
    expect((await row(ac.id)).status).toBe("active");
  });

  it("a rejected criterion stays rejected", async () => {
    tagAc(AC(5));
    tagAc(SPEC_604_AC(2));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Rejected", status: "rejected" });
    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));
    expect((await row(ac.id)).status).toBe("rejected");
  });
});

describe("un-accepting a criterion an acceptance admitted", () => {
  it("removes only the certification; the criterion stays in the Spec", async () => {
    tagAc(AC(3));
    tagAc(AC(5));
    tagAc(SPEC_604_AC(3));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Proposed", status: "proposed" });
    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));

    await clearAcAcceptance(memexId, ac.id, actorCtx(user, "rest_ui"));

    expect(await row(ac.id)).toMatchObject({ status: "active", acceptedBy: null, acceptedAt: null });
    const facts = (await assessPhaseTransition(memexId, briefId, "done")).facts.acVerification;
    expect(facts).toMatchObject({ totalActive: 1, accepted: 0, untested: 1 });
  });
});
