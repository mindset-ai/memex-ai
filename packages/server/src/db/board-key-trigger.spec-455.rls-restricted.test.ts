// spec-455 t-2 / t-9 (ac-17, ac-7, ac-25) — the insert key under the RESTRICTED
// `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, as the RLS-subject role. In the owner-connection
// default suite RLS is bypassed (std-36: ENABLE, never FORCE), so these assertions would
// pass there for the wrong reason.
//
// Two claims from 0163's and 0165's headers are proven here, where they can actually fail:
//   1. The documents_assign_board_key trigger is SECURITY INVOKER, so its lookups — the
//      first Spec of the new Spec's phase (F), the largest key below F's, and the bottom
//      key for an empty phase — run under the inserting tenant's RLS view. Another Memex
//      holds Specs that would change every one of those answers if the trigger saw them
//      (a smaller Draft key, a key inside the gap above F, a Specify column), so a
//      trigger that saw across the wall lands somewhere else, and one that saw nothing
//      lands at 'V'.
//   2. move_doc computes the destination's bottom key with owner rights, so a move issued
//      under the SOURCE tenant's context still keys the Spec from the TARGET's rows.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey, keyBelow, keyBetween } from "@memex/shared";
import { db, runWithMemexId } from "./connection.js";
import { documents, memexes, namespaces, orgMemberships } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { moveDoc } from "../services/doc-move.js";
import { upsertUserByEmail } from "../services/users.js";

const AC17 = "mindset-prod/memex-building-itself/specs/spec-455/acs/ac-17";
const AC7 = "mindset-prod/memex-building-itself/specs/spec-455/acs/ac-7";
const AC25 = "mindset-prod/memex-building-itself/specs/spec-455/acs/ac-25";

let memexA: string;
let memexB: string;
let userId: string;
let seq = 0;

// spec-664 retired the draft phase; "verify" stands in for the column this suite
// once seeded as draft (the trigger keys by column identity, not by which phase).
async function insertSpec(memexId: string, boardKey?: string, status = "verify") {
  seq += 1;
  return runWithMemexId(memexId, async () => {
    const [row] = await db
      .insert(documents)
      .values({
        memexId,
        handle: `spec-${7000 + seq}`,
        title: `rls board-key fixture ${seq}`,
        docType: "spec",
        status,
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

describe("spec-455 ac-17 / ac-7 / ac-25 under memex_app: the insert key respects the tenant wall", () => {
  it("the insert trigger sees exactly the inserting Memex's Specs", async () => {
    tagAc(AC17);
    tagAc(AC7);
    tagAc(AC25);
    // B: build M, draft T. A holds what would move every answer if the trigger saw it:
    // a smaller Draft key (F would be A's), a build key just below T, inside B's gap (P
    // would be A's, pushing the key a width longer), and a Specify column B lacks
    // (Specify would not be an empty column).
    await insertSpec(memexB, "M", "build");
    await insertSpec(memexB, "T", "verify");
    await insertSpec(memexA, "N", "verify");
    await insertSpec(memexA, "Szzzz", "build");
    await insertSpec(memexA, "S", "specify");

    const draft = await insertSpec(memexB, undefined, "verify");
    expect(draft.boardKey).toBe(keyBelow("M", "T"));
    expect(draft.boardKey).not.toBe(keyBelow("M", "N"));
    expect(draft.boardKey).not.toBe(keyBelow("Szzzz", "T"));
    expect(draft.boardKey).not.toBe(keyBetween(null, null));

    // Specify is empty in B: the bottom of B's board, not the top of A's Specify column.
    const specify = await insertSpec(memexB, undefined, "specify");
    expect(specify.boardKey).toBe(keyBetween("T", null));
    expect(specify.boardKey).not.toBe(keyBelow("N", "S"));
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

describe("spec-455 ac-17 / ac-25 under memex_app: compaction stays inside the inserting Memex", () => {
  let memexC: string;
  let memexD: string;
  let n = 0;

  async function insertKeyed(memexId: string, boardKey: string | undefined, status: string) {
    n += 1;
    return runWithMemexId(memexId, async () => {
      const [row] = await db
        .insert(documents)
        .values({
          memexId,
          handle: `spec-${7500 + n}`,
          title: `rls compaction fixture ${n}`,
          docType: "spec",
          status,
          ...(boardKey ? { boardKey } : {}),
        })
        .returning();
      return row;
    });
  }

  async function keysOf(memexId: string): Promise<string[]> {
    return runWithMemexId(memexId, async () =>
      (await db
        .select({ k: documents.boardKey })
        .from(documents)
        .where(eq(documents.memexId, memexId))
        .orderBy(documents.boardKey, documents.id)).map((r) => r.k ?? ""),
    );
  }

  beforeAll(async () => {
    memexC = await makeTestMemex("bkrlc");
    memexD = await makeTestMemex("bkrld");
  });

  afterAll(async () => {
    for (const m of [memexC, memexD]) {
      await runWithMemexId(m, async () => db.delete(documents).where(eq(documents.memexId, m))).catch(() => {});
    }
    await db.delete(memexes).where(inArray(memexes.id, [memexC, memexD])).catch(() => {});
  });

  it("board_key_compact called under another tenant's context rewrites nothing", async () => {
    tagAc(AC17);
    tagAc(AC25);
    await insertKeyed(memexD, `Q${"r".repeat(80)}`, "verify");
    await insertKeyed(memexD, "R", "verify");
    const before = await keysOf(memexD);
    // Awaited INSIDE the context: a drizzle query is lazy, and one awaited outside
    // runWithMemexId would run with no tenant GUC at all.
    const compactUnder = async (ctx: string) =>
      runWithMemexId(ctx, async () => {
        const rows = (await db.execute(sql`SELECT board_key_compact(${memexD}::uuid) AS n`)) as unknown as Array<{
          n: number;
        }>;
        return rows[0];
      });
    const cross = await compactUnder(memexC);
    expect(cross.n).toBe(0);
    expect(await keysOf(memexD)).toEqual(before);
    // Under its own context it does compact.
    const own = await compactUnder(memexD);
    expect(own.n).toBe(2);
    expect(await keysOf(memexD)).toEqual([boardSeedKey(1), boardSeedKey(2)]);
  });

  it("an insert that needs compaction compacts only its own Memex and tops its column", async () => {
    tagAc(AC7);
    tagAc(AC25);
    const p = `A${"z".repeat(255)}`;
    await insertKeyed(memexC, p, "build");
    await insertKeyed(memexC, "B", "verify");
    const dBefore = await keysOf(memexD);
    const created = await insertKeyed(memexC, undefined, "verify");
    expect(created.boardKey).toBe(keyBelow(boardSeedKey(1), boardSeedKey(2)));
    expect(await keysOf(memexC)).toEqual([boardSeedKey(1), created.boardKey, boardSeedKey(2)]);
    expect(await keysOf(memexD)).toEqual(dBefore);
  });
});
