// spec-578 issue-2 — the AC read's proposal lookup is served by an index.
//
// dec-13 (spec-578) widened listAcsForBriefWithVerification's proposal query from OPEN
// proposals to open AND resolved ones (the accepted proposal is what pairs a superseded
// AC with its successor). The only ac_id index was 0150's PARTIAL one
// (`WHERE ac_id IS NOT NULL AND resolved_at IS NULL`), which a query without the
// resolved_at predicate cannot use: the planner fell back to the memex-wide comments
// index and filtered ac_id row by row — every comment of the Memex, on an endpoint
// AcPanel polls.
//
// The SQL below is a hand copy of the shape that function issues (services/acs.ts,
// "every supersession proposal on these criteria"). Accepted risk, chosen knowingly
// (PR #754 review L2): if that query's predicates change, this probe keeps passing on
// the old shape. Probing the builder's own SQL would mean exporting the query from
// acs.ts only for this test, which std-51 forbids. Keep the two in step by hand.
import { describe, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "../db/connection.js";

const TARGET = "doc_comments_ac_proposal_idx";

/**
 * Can this query use TARGET? On a near-empty test table the planner's choice between
 * equally cheap indexes is noise, so ask the sharper question: inside a transaction that
 * is rolled back, drop whichever OTHER index the planner picks until it must either use
 * TARGET or fall back to a sequential scan. The DDL never commits.
 */
async function usableIndex(query: ReturnType<typeof sql>): Promise<string> {
  let chosen = "";
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      for (let i = 0; i < 8; i++) {
        const rows = (await tx.execute(sql`EXPLAIN ${query}`)) as unknown as Array<Record<string, string>>;
        const plan = rows.map((r) => Object.values(r)[0]).join("\n");
        // Both shapes: "Index [Only] Scan using X" and "Bitmap Index Scan on X".
        const used = plan.match(/Index (?:Only )?Scan using (\S+)|Bitmap Index Scan on (\S+)/)?.slice(1).find(Boolean);
        if (!used || used === TARGET) {
          chosen = used ?? "sequential scan";
          break;
        }
        await tx.execute(sql.raw(`DROP INDEX "${used}"`));
      }
      throw new Error("rollback");
    });
  } catch (err) {
    if ((err as Error).message !== "rollback") throw err;
  }
  return chosen;
}

describe("spec-578 issue-2: the AC read's proposal lookup can use an ac_id index", () => {
  it("open AND resolved proposals for a Spec's ACs are found through the ac_id index", async () => {
    const memexId = "00000000-0000-0000-0000-000000000000";
    const acIds = ["00000000-0000-0000-0000-000000000001", "00000000-0000-0000-0000-000000000002"];
    const used = await usableIndex(sql`
      SELECT ac_id, content, resolution, created_at, resolved_at
      FROM doc_comments
      WHERE memex_id = ${memexId}
        AND ac_id = ANY(${sql.param(acIds)}::uuid[])
        AND comment_type = 'plan_revision'`);
    expect(used).toBe(TARGET);
  });

  it("the done-gate's open-proposal lookup is still index-served", async () => {
    const used = await usableIndex(sql`
      SELECT id FROM doc_comments
      WHERE ac_id = ${"00000000-0000-0000-0000-000000000001"}
        AND comment_type = 'plan_revision'
        AND resolved_at IS NULL`);
    expect(used).toBe(TARGET);
  });
});
