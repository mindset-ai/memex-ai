// spec-455 t-3 (ac-23) — placeSpecs under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the default owner-connection suite RLS is
// bypassed (std-36: ENABLE, never FORCE), so the explicit memex_id filters alone would
// make these pass there. Here they prove the service runs under the named Memex's
// tenant context ITSELF — memex_app with no app.memex_id sees no rows at all, so a
// placement would be refused as not-found — and that another Memex's rows are neither
// read (its handles do not resolve) nor written (its rows are byte-identical after).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, memexes } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { placeSpecs } from "./board-placement.js";
import { NotFoundError } from "../types/errors.js";

const AC23 = "mindset-prod/memex-building-itself/specs/spec-455/acs/ac-23";

let memexA: string;
let memexB: string;

async function seed(memexId: string, specs: Array<{ handle: string; key: string }>): Promise<void> {
  await runWithMemexId(memexId, async () => {
    await db.insert(documents).values(
      specs.map((s) => ({
        memexId,
        handle: s.handle,
        title: `rls placement fixture ${s.handle}`,
        docType: "spec",
        boardKey: s.key,
      })),
    );
  });
}

async function order(memexId: string): Promise<string[]> {
  const rows = await runWithMemexId(memexId, async () =>
    (await db.execute(sql`
      SELECT handle FROM documents
       WHERE memex_id = ${memexId}::uuid AND doc_type = 'spec'
       ORDER BY board_key, id`)) as unknown as Array<{ handle: string }>,
  );
  return rows.map((r) => r.handle);
}

async function rowsOf(memexId: string) {
  const rows = await runWithMemexId(memexId, async () =>
    db.select().from(documents).where(eq(documents.memexId, memexId)),
  );
  return [...rows].sort((x, y) => (x.id < y.id ? -1 : 1));
}

beforeAll(async () => {
  memexA = await makeTestMemex("plrla");
  memexB = await makeTestMemex("plrlb");
  await seed(memexA, [
    { handle: "spec-1", key: "V001V" },
    { handle: "spec-2", key: "V002V" },
    { handle: "spec-3", key: "V003V" },
  ]);
  // B shares A's handles, interleaves A's keys, and holds a handle A lacks.
  await seed(memexB, [
    { handle: "spec-1", key: "V001k" },
    { handle: "spec-2", key: "V002k" },
    { handle: "spec-3", key: "V003k" },
    { handle: "spec-4", key: "V004V" },
  ]);
});

afterAll(async () => {
  for (const m of [memexA, memexB]) {
    await runWithMemexId(m, async () => db.delete(documents).where(eq(documents.memexId, m))).catch(() => {});
  }
  await db.delete(memexes).where(inArray(memexes.id, [memexA, memexB])).catch(() => {});
});

describe("spec-455 ac-23 under memex_app: a placement stays inside the Memex it names", () => {
  it("places under its own tenant context, with no context set by the caller", async () => {
    tagAc(AC23);
    const bBefore = await rowsOf(memexB);
    await placeSpecs({ channel: "rest_ui" }, memexA, ["spec-3"], { top: true });
    expect(await order(memexA)).toEqual(["spec-3", "spec-1", "spec-2"]);
    expect(await rowsOf(memexB)).toEqual(bBefore);
  });

  it("targets the named Memex even when the caller runs under another tenant", async () => {
    tagAc(AC23);
    const bBefore = await rowsOf(memexB);
    await runWithMemexId(memexB, () =>
      placeSpecs({ channel: "mcp" }, memexA, ["spec-1"], { after: "spec-2" }),
    );
    expect(await order(memexA)).toEqual(["spec-3", "spec-2", "spec-1"]);
    expect(await rowsOf(memexB)).toEqual(bBefore);
  });

  it("does not resolve another Memex's handle", async () => {
    tagAc(AC23);
    const bBefore = await rowsOf(memexB);
    const err = await placeSpecs({ channel: "rest_ui" }, memexA, ["spec-4"], { top: true }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NotFoundError);
    expect(await rowsOf(memexB)).toEqual(bBefore);
  });
});
