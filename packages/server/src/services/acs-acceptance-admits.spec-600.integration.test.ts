// spec-600 t-2 (dec-1 option a): accepting a PROPOSED criterion by hand also
// admits it. Before this, setAcAcceptance wrote only the overlay, so the
// criterion stayed `proposed` and every surface that counts the active set
// (coverage, phase assessment, the done check) left it out — accepted or not —
// and no production path could move it proposed → active at all.
//
// DB-backed: the claim is about the row the acceptance write leaves behind and
// what the done check then reads from it.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, memexes } from "../db/schema.js";
import { makeTestMemexWithDevAdmin } from "./test-helpers.js";
import { getUserByEmail } from "./users.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { createAc, rejectAc, setAcAcceptance, clearAcAcceptance } from "./acs.js";
import { assessPhaseTransition } from "./phase-assessment.js";
import { actorCtx } from "./actor.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-600/acs/ac-${n}`;
const ACTOR = "Test Reviewer";

let memexId: string;
let user: NonNullable<Awaited<ReturnType<typeof getUserByEmail>>>;

beforeAll(async () => {
  memexId = (await makeTestMemexWithDevAdmin("s600a")).memexId;
  user = (await getUserByEmail("dev@memex.ai"))!;
});

afterAll(async () => {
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
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Rejected", status: "proposed" });
    await rejectAc(memexId, ac.id);
    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));
    expect((await row(ac.id)).status).toBe("rejected");
  });
});

describe("un-accepting a criterion an acceptance admitted", () => {
  it("removes only the certification; the criterion stays in the Spec", async () => {
    tagAc(AC(3));
    tagAc(AC(5));
    const briefId = await seedSpec();
    const ac = await createAc({ memexId, briefId, kind: "scope", statement: "Proposed", status: "proposed" });
    await setAcAcceptance(memexId, ac.id, ACTOR, actorCtx(user, "rest_ui"));

    await clearAcAcceptance(memexId, ac.id, actorCtx(user, "rest_ui"));

    expect(await row(ac.id)).toMatchObject({ status: "active", acceptedBy: null, acceptedAt: null });
    const facts = (await assessPhaseTransition(memexId, briefId, "done")).facts.acVerification;
    expect(facts).toMatchObject({ totalActive: 1, accepted: 0, untested: 1 });
  });
});
