// spec-600 t-3 (ac-4): the out-of-band backfill admits every proposed criterion a
// person accepted by hand BEFORE t-2 shipped, and nothing else. Runs the real file
// (drizzle/out-of-band/0171_…) against the test DB, so a reviewed SQL and a tested
// SQL cannot drift apart.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, memexes } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { createDocDraft } from "./documents.js";
import { createAc, rejectAc } from "./acs.js";

const AC_4 = "mindset-prod/memex-building-itself/specs/spec-600/acs/ac-4";
const BACKFILL = readFileSync(
  fileURLToPath(
    new URL("../../drizzle/out-of-band/0171_spec600_admit_hand_accepted_proposed_acs.sql", import.meta.url),
  ),
  "utf8",
);

/** The file wraps its statements in BEGIN/COMMIT for psql; postgres.js refuses a raw
 *  BEGIN, so the test runs exactly the statements between them inside a transaction. */
const BODY = /^BEGIN;\n([\s\S]*)^COMMIT;/m.exec(BACKFILL)?.[1];
if (!BODY) throw new Error("backfill file lost its BEGIN; … COMMIT; envelope");
const runBackfill = () => db.transaction((tx) => tx.execute(sql.raw(BODY)));

let memexId: string;
let briefId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s600b");
  briefId = (await createDocDraft(memexId, "Backfill", "purpose", "spec")).id;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

/** The pre-t-2 shape: an acceptance written as an overlay only, status untouched. */
async function legacyAccept(acId: string) {
  await db
    .update(acs)
    .set({ acceptedBy: "Test Reviewer", acceptedAt: new Date("2026-10-01T09:00:00Z") })
    .where(eq(acs.id, acId));
}

const row = async (id: string) => (await db.select().from(acs).where(eq(acs.id, id)))[0]!;
const seed = (statement: string, status?: "proposed") =>
  createAc({ memexId, briefId, kind: "scope", statement, ...(status ? { status } : {}) });

describe("the spec-600 backfill", () => {
  it("admits a hand-accepted proposed criterion, attributed to the backfill, and leaves every other row alone", async () => {
    tagAc(AC_4);
    const accepted = await seed("Accepted while proposed", "proposed");
    await legacyAccept(accepted.id);
    const notAccepted = await seed("Still proposed", "proposed");
    const active = await seed("Already active");
    await legacyAccept(active.id);
    const rejected = await seed("Rejected", "proposed");
    await rejectAc(memexId, rejected.id);
    await legacyAccept(rejected.id);
    const activeBefore = await row(active.id);

    await runBackfill();

    expect(await row(accepted.id)).toMatchObject({
      status: "active",
      acceptedBy: "Test Reviewer",
      actorUserId: null,
      actorName: "spec-600 backfill",
      channel: "server",
    });
    expect((await row(notAccepted.id)).status).toBe("proposed");
    expect((await row(rejected.id)).status).toBe("rejected");
    expect((await row(active.id)).updatedAt).toEqual(activeBefore.updatedAt);
  });

  it("is idempotent: a second run matches nothing", async () => {
    tagAc(AC_4);
    const accepted = await seed("Accepted twice over", "proposed");
    await legacyAccept(accepted.id);
    await runBackfill();
    const once = await row(accepted.id);

    await runBackfill();

    expect((await row(accepted.id)).updatedAt).toEqual(once.updatedAt);
    const [{ n }] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM acs WHERE memex_id = ${memexId} AND status = 'proposed' AND accepted_at IS NOT NULL`,
    )) as unknown as Array<{ n: number }>;
    expect(n).toBe(0);
  });
});
