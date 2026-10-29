// spec-606 t-2 (dec-2): the out-of-band conversion admits every criterion still
// `proposed` on a Spec that is not done, journals each admission at run time, and
// certifies nothing. Runs the real file (drizzle/out-of-band/0178_…), so a reviewed
// SQL and a tested SQL cannot drift apart — the same shape as spec-600's 0171 test.
//
// The file is deliberately unscoped (it is meant for every tenant), so each case runs
// it inside a transaction that is ROLLED BACK once the assertions have read through
// it: the shared test DB is never left changed for another suite [std-37].

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, type Db } from "../db/connection.js";
import { acs, documents, memexes, specLifecycleEvents } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { createDocDraft } from "./documents.js";
import { createAc } from "./acs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-606/acs/ac-${n}`;
const FILE = "0178_spec606_admit_stuck_proposed_acs.sql";
const CONVERSION = readFileSync(
  fileURLToPath(new URL(`../../drizzle/out-of-band/${FILE}`, import.meta.url)),
  "utf8",
);

/** The file wraps its statements in BEGIN/COMMIT for psql; postgres.js refuses a raw
 *  BEGIN, so the test runs exactly the statements between them. */
const BODY = /^BEGIN;\n([\s\S]*)^COMMIT;/m.exec(CONVERSION)?.[1];
if (!BODY) throw new Error("conversion file lost its BEGIN; … COMMIT; envelope");

class Rollback extends Error {}

/** Run `check` against a transaction the conversion can be applied to, then roll it back. */
async function inRolledBackConversion(check: (tx: Db, run: () => Promise<unknown>) => Promise<void>) {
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

const LEGACY_ACCEPTED_AT = new Date("2026-10-01T09:00:00Z");
let memexId: string;
let openSpec: string;
let doneSpec: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s606c");
  openSpec = (await createDocDraft(memexId, "Still being built", "purpose", "spec")).id;
  doneSpec = (await createDocDraft(memexId, "Closed", "purpose", "spec")).id;
  // Fixture only: a closed Spec. The done-gate is not what this test is about.
  await db.update(documents).set({ status: "done" }).where(eq(documents.id, doneSpec));
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
});

const seed = (briefId: string, statement: string, status?: "proposed" | "rejected") =>
  createAc({ memexId, briefId, kind: "scope", statement, ...(status ? { status } : {}) });
const rowIn = async (tx: Db, id: string) => (await tx.select().from(acs).where(eq(acs.id, id)))[0]!;
const journalIn = (tx: Db, id: string) =>
  tx
    .select()
    .from(specLifecycleEvents)
    .where(and(eq(specLifecycleEvents.acId, id), eq(specLifecycleEvents.kind, "ac_status_changed")));

describe("the spec-606 conversion", () => {
  it("admits a proposed criterion on an open Spec, journals it at run time, and certifies nothing", async () => {
    tagAc(AC(8));
    tagAc(AC(2));
    const stuck = await seed(openSpec, "Stuck in proposed", "proposed");
    // A pre-spec-600 hand acceptance: the conversion must carry it through untouched.
    const legacy = await seed(openSpec, "Accepted before spec-600", "proposed");
    await db
      .update(acs)
      .set({ acceptedBy: "Test Reviewer", acceptedAt: LEGACY_ACCEPTED_AT, reviewedReason: "Checked by hand." })
      .where(eq(acs.id, legacy.id));
    const active = await seed(openSpec, "Already active");
    const rejected = await seed(openSpec, "Rejected", "rejected");
    const before = Object.fromEntries(
      await Promise.all([stuck, legacy, active].map(async (a) => [a.id, (await db.select().from(acs).where(eq(acs.id, a.id)))[0]!])),
    );

    await inRolledBackConversion(async (tx, run) => {
      await run();
      const [{ now }] = (await tx.execute(sql`SELECT now() AS now`)) as unknown as Array<{ now: Date }>;

      for (const ac of [stuck, legacy]) {
        const row = await rowIn(tx, ac.id);
        expect(row).toMatchObject({
          status: "active",
          seq: before[ac.id].seq,
          statement: before[ac.id].statement,
          acceptedBy: before[ac.id].acceptedBy,
          acceptedAt: before[ac.id].acceptedAt,
          reviewedReason: before[ac.id].reviewedReason,
          actorUserId: null,
          actorName: "spec-606 conversion",
          channel: "server",
        });
        const journal = await journalIn(tx, ac.id);
        expect(journal).toHaveLength(1);
        expect(journal[0]).toMatchObject({
          briefId: openSpec,
          fromStatus: "proposed",
          toStatus: "active",
          actorUserId: null,
          actorName: "spec-606 conversion",
          channel: "server",
        });
        // Dated at the run, never backdated to creation or to a legacy acceptance.
        expect(journal[0].createdAt).toEqual(new Date(now));
        expect(journal[0].reason).toMatch(/spec-606/);
        expect(journal[0].reason).toMatch(/not verified/i);
      }
      // The certification-free criterion stays uncertified.
      expect((await rowIn(tx, stuck.id)).acceptedAt).toBeNull();

      expect((await rowIn(tx, active.id)).updatedAt).toEqual(before[active.id].updatedAt);
      expect((await rowIn(tx, rejected.id)).status).toBe("rejected");
      for (const id of [active.id, rejected.id]) expect(await journalIn(tx, id)).toHaveLength(0);
    });

    // Rolled back: the shared DB still holds the pre-conversion shape.
    expect((await db.select().from(acs).where(eq(acs.id, stuck.id)))[0]!.status).toBe("proposed");
  });

  it("leaves a done Spec's proposed criteria exactly as they were", async () => {
    tagAc(AC(8));
    tagAc(AC(3));
    const closed = await seed(doneSpec, "Proposed on a closed Spec", "proposed");
    const before = (await db.select().from(acs).where(eq(acs.id, closed.id)))[0]!;

    await inRolledBackConversion(async (tx, run) => {
      await run();
      expect(await rowIn(tx, closed.id)).toEqual(before);
      expect(await journalIn(tx, closed.id)).toHaveLength(0);
    });
  });

  it("is idempotent: a second run changes no criterion and journals nothing", async () => {
    tagAc(AC(9));
    const stuck = await seed(openSpec, "Converted twice over", "proposed");

    // Counted within this test's own Memex: other workers commit journal rows between the
    // transaction's statements, so an unscoped count would move for reasons not ours [std-37].
    const journalled = async (tx: Db) => {
      const [{ n }] = (await tx.execute(
        sql`SELECT count(*)::int AS n FROM spec_lifecycle_events WHERE memex_id = ${memexId} AND kind = 'ac_status_changed'`,
      )) as unknown as Array<{ n: number }>;
      return n;
    };

    await inRolledBackConversion(async (tx, run) => {
      await run();
      const once = await rowIn(tx, stuck.id);
      const before = await journalled(tx);
      expect(before).toBeGreaterThan(0);

      await run();

      expect(await rowIn(tx, stuck.id)).toEqual(once);
      expect(await journalled(tx)).toBe(before);
    });
  });

  it("lives in out-of-band/, where the migration runner never picks it up", () => {
    tagAc(AC(9));
    // The runner applies drizzle/*.sql with a non-recursive readdir.
    const runnerSees = readdirSync(fileURLToPath(new URL("../../drizzle/", import.meta.url)));
    expect(runnerSees).not.toContain(FILE);
    expect(CONVERSION).toMatch(/OUT OF BAND/);
  });
});
