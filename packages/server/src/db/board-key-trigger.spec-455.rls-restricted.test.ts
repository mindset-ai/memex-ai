// spec-455 t-2 (ac-17) — the bottom key under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, as the RLS-subject role. In the owner-connection
// default suite RLS is bypassed (std-36: ENABLE, never FORCE), so these assertions would
// pass there for the wrong reason.
//
// Two claims from 0163's header are proven here, where they can actually fail:
//   1. The documents_assign_board_key trigger is SECURITY INVOKER, so its max() runs
//      under the inserting tenant's RLS view. It must see exactly that Memex's Specs:
//      another Memex holds a LARGER key, and the new Spec must not land after it (a
//      trigger that saw across the wall would), nor at 'V' (one that saw nothing would).
//   2. move_doc computes the destination's bottom key with owner rights, so a move issued
//      under the SOURCE tenant's context still keys the Spec from the TARGET's rows.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { keyBetween } from "@memex/shared";
import { db, runWithMemexId } from "./connection.js";
import { documents, memexes, namespaces, orgMemberships } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { moveDoc } from "../services/doc-move.js";
import { upsertUserByEmail } from "../services/users.js";

const AC17 = "mindset-prod/memex-building-itself/specs/spec-455/acs/ac-17";
const AC7 = "mindset-prod/memex-building-itself/specs/spec-455/acs/ac-7";

let memexA: string;
let memexB: string;
let userId: string;
let seq = 0;

async function insertSpec(memexId: string, boardKey?: string) {
  seq += 1;
  return runWithMemexId(memexId, async () => {
    const [row] = await db
      .insert(documents)
      .values({
        memexId,
        handle: `spec-${7000 + seq}`,
        title: `rls board-key fixture ${seq}`,
        docType: "spec",
        ...(boardKey ? { boardKey } : {}),
      })
      .returning();
    return row;
  });
}

async function orgOf(memexId: string): Promise<string> {
  const [row] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  return row.orgId!;
}

beforeAll(async () => {
  memexA = await makeTestMemex("bkrla");
  memexB = await makeTestMemex("bkrlb");
  userId = (await upsertUserByEmail(`spec455-rls-${Date.now()}@memex.ai`)).id;
  await db
    .insert(orgMemberships)
    .values([
      { userId, orgId: await orgOf(memexA), role: "member" },
      { userId, orgId: await orgOf(memexB), role: "member" },
    ])
    .onConflictDoNothing();
});

afterAll(async () => {
  for (const m of [memexA, memexB]) {
    await runWithMemexId(m, async () => db.delete(documents).where(eq(documents.memexId, m))).catch(() => {});
  }
  await db.delete(memexes).where(inArray(memexes.id, [memexA, memexB])).catch(() => {});
});

describe("spec-455 ac-17 under memex_app: the bottom key respects the tenant wall", () => {
  it("the insert trigger sees exactly the inserting Memex's Specs", async () => {
    tagAc(AC17);
    tagAc(AC7);
    await insertSpec(memexA, "zzzzzzV"); // larger than anything in B
    await insertSpec(memexB, "0001V");
    await insertSpec(memexB, "0002V");

    const created = await insertSpec(memexB);
    expect(created.boardKey).toBe(keyBetween("0002V", null));
    expect(created.boardKey).not.toBe(keyBetween("zzzzzzV", null));
    expect(created.boardKey).not.toBe(keyBetween(null, null));
  });

  it("move_doc keys a Spec from the TARGET's rows even under the source tenant's context", async () => {
    tagAc(AC17);
    const moving = await insertSpec(memexA, "zzzzzzzzz1");
    const targetMax = "Zz"; // B's largest key after this insert
    await insertSpec(memexB, targetMax);

    await runWithMemexId(memexA, () =>
      moveDoc(memexA, moving.id, memexB, { actorUserId: userId, actorName: "Mover", channel: "rest_ui" }),
    );

    const [row] = await runWithMemexId(memexB, async () =>
      db.select({ boardKey: documents.boardKey }).from(documents).where(eq(documents.id, moving.id)),
    );
    expect(row.boardKey).toBe(keyBetween(targetMax, null));
  });
});
