// spec-600 t-3 (ac-4): the out-of-band backfill admits every proposed criterion a
// person accepted by hand BEFORE t-2 shipped, journals each admission, and touches
// nothing else. Runs the real file (drizzle/out-of-band/0171_…), so a reviewed SQL
// and a tested SQL cannot drift apart.
//
// The file is deliberately unscoped (it is meant for every tenant), so each case runs
// it inside a transaction that is ROLLED BACK once the assertions have read through
// it: the shared test DB is never left changed for another suite [std-37].

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, type Db } from "../db/connection.js";
import { acs, memexes, specLifecycleEvents } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { createDocDraft } from "./documents.js";
import { createAc } from "./acs.js";

const AC_4 = "mindset-prod/memex-building-itself/specs/spec-600/acs/ac-4";
const SPEC_604_AC_2 = "mindset-prod/memex-building-itself/specs/spec-604/acs/ac-2";
const BACKFILL = readFileSync(
  fileURLToPath(
    new URL("../../drizzle/out-of-band/0171_spec600_admit_hand_accepted_proposed_acs.sql", import.meta.url),
  ),
  "utf8",
);

/** The file wraps its statements in BEGIN/COMMIT for psql; postgres.js refuses a raw
 *  BEGIN, so the test runs exactly the statements between them. */
const BODY = /^BEGIN;\n([\s\S]*)^COMMIT;/m.exec(BACKFILL)?.[1];
if (!BODY) throw new Error("backfill file lost its BEGIN; … COMMIT; envelope");

class Rollback extends Error {}

/** Run `check` against a transaction the backfill has been applied to, then roll it back. */
async function inRolledBackBackfill(check: (tx: Db, run: () => Promise<unknown>) => Promise<void>) {
  await db
    .transaction(async (tx) => {
      const run = () => tx.execute(sql.raw(BODY!));
      await check(tx as unknown as Db, run);
      throw new Rollback();
    })
    .catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

const ACCEPTED_AT = new Date("2026-10-01T09:00:00Z");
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
  await db.update(acs).set({ acceptedBy: "Test Reviewer", acceptedAt: ACCEPTED_AT }).where(eq(acs.id, acId));
}

const seed = (statement: string, status?: "proposed" | "rejected") =>
  createAc({ memexId, briefId, kind: "scope", statement, ...(status ? { status } : {}) });
const rowIn = async (tx: Db, id: string) => (await tx.select().from(acs).where(eq(acs.id, id)))[0]!;
const journalIn = (tx: Db, id: string) =>
  tx
    .select()
    .from(specLifecycleEvents)
    .where(and(eq(specLifecycleEvents.acId, id), eq(specLifecycleEvents.kind, "ac_status_changed")));

describe("the spec-600 backfill", () => {
  it("admits a hand-accepted proposed criterion and journals it at its acceptance time; leaves every other row alone", async () => {
    tagAc(AC_4);
    tagAc(SPEC_604_AC_2);
    const accepted = await seed("Accepted while proposed", "proposed");
    await legacyAccept(accepted.id);
    const notAccepted = await seed("Still proposed", "proposed");
    const active = await seed("Already active");
    await legacyAccept(active.id);
    const rejected = await seed("Rejected", "rejected");
    await legacyAccept(rejected.id);
    const activeBefore = (await db.select().from(acs).where(eq(acs.id, active.id)))[0]!;

    await inRolledBackBackfill(async (tx, run) => {
      await run();

      expect(await rowIn(tx, accepted.id)).toMatchObject({
        status: "active",
        acceptedBy: "Test Reviewer",
        actorUserId: null,
        actorName: "spec-600 backfill",
        channel: "server",
      });
      const journal = await journalIn(tx, accepted.id);
      expect(journal).toHaveLength(1);
      expect(journal[0]).toMatchObject({
        briefId,
        fromStatus: "proposed",
        toStatus: "active",
        actorUserId: null,
        actorName: "spec-600 backfill",
        channel: "server",
        createdAt: ACCEPTED_AT,
      });

      expect((await rowIn(tx, notAccepted.id)).status).toBe("proposed");
      expect((await rowIn(tx, rejected.id)).status).toBe("rejected");
      expect((await rowIn(tx, active.id)).updatedAt).toEqual(activeBefore.updatedAt);
      for (const id of [notAccepted.id, rejected.id, active.id]) {
        expect(await journalIn(tx, id)).toHaveLength(0);
      }
    });

    // Rolled back: the shared DB still holds the pre-backfill shape.
    expect((await db.select().from(acs).where(eq(acs.id, accepted.id)))[0]!.status).toBe("proposed");
  });

  it("is idempotent: a second run admits and journals nothing", async () => {
    tagAc(AC_4);
    const accepted = await seed("Accepted twice over", "proposed");
    await legacyAccept(accepted.id);

    await inRolledBackBackfill(async (tx, run) => {
      await run();
      const once = await rowIn(tx, accepted.id);

      await run();

      expect((await rowIn(tx, accepted.id)).updatedAt).toEqual(once.updatedAt);
      expect(await journalIn(tx, accepted.id)).toHaveLength(1);
      const [{ n }] = (await tx.execute(
        sql`SELECT count(*)::int AS n FROM acs WHERE memex_id = ${memexId} AND status = 'proposed' AND accepted_at IS NOT NULL`,
      )) as unknown as Array<{ n: number }>;
      expect(n).toBe(0);
    });
  });
});
