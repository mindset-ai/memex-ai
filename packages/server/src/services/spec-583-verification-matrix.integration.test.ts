// spec-583 t-3 — after an in-place revision, every AC surface reads the same verdict
// from the same evidence (dec-5 points 4–5).
//
// The rule: a PASS counts only when it ran after the criterion's statement changed;
// a FAIL or ERROR counts whatever its date. t-2 put it behind one chokepoint for the
// in-memory derivations; this file proves the surfaces agree, row by row, and closes
// the one surface that derives on its own — the daily coverage trend, which reads
// the `test_run_daily` rollup in SQL.
//
//   ac-12  the evidence matrix, against every AC surface (+ the trend's current day)
//   ac-13  a second revision re-stamps; one open proposal at a time still holds
//   ac-17  a revision never changes a past day of the trend
//   ac-21  a revised, not-yet-re-proven criterion does not block close

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { resolvePoolMax } from "../db/pool-size.js";
import { acs, documents, memexes, namespaces, specLifecycleEvents, testEventLatest, testEvents, testRunDaily } from "../db/schema.js";
import {
  aggregateAcHealthForBriefs,
  createAc,
  listAcAlignmentOverTime,
  listAcsForBriefWithVerification,
  setAcAcceptance,
  updateAc,
} from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { assessPhaseTransition } from "./phase-assessment.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-583/acs";
const DAY = 24 * 60 * 60 * 1000;

let memexId: string;
let prefix: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

type State = "verified" | "failing" | "untested" | "stale" | "accepted";

/** A one-criterion Spec, so per-Spec counts on the aggregator read as that criterion's state. */
async function seed(statement = "The exporter writes one row per invoice.") {
  const doc = await createDocDraft(memexId, "matrix fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement });
  const decision = await createDecision(memexId, doc.id, "Change the criterion");
  const ref = `${prefix}/specs/${doc.handle}/acs/ac-${ac.seq}`;
  createdRefs.push(ref);
  return { briefId: doc.id, acId: ac.id, decisionId: decision.id, ref };
}

async function revise(f: { acId: string; decisionId: string }, statement: string) {
  const p = await proposeAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: statement });
  await acceptAcSupersession(memexId, p.comment.id, {});
}

/** The verdict as each AC surface reports it. */
async function surfaces(f: { briefId: string; acId: string }) {
  const list = (await listAcsForBriefWithVerification(memexId, f.briefId)).find((r) => r.ac.id === f.acId)!;
  const health = (await aggregateAcHealthForBriefs(memexId, [f.briefId])).get(f.briefId)!;
  const aggregator: State | "?" =
    health.failing ? "failing"
      : health.verified ? "verified"
        : health.accepted ? "accepted"
          : health.stale ? "stale"
            : health.untested ? "untested" : "?";
  const facts = (await assessPhaseTransition(memexId, f.briefId, "verify")).facts.acVerification;
  const phase: State | "?" =
    facts.failing ? "failing"
      : facts.verified ? "verified"
        : facts.accepted ? "accepted"
          : facts.stale ? "stale"
            : facts.untested ? "untested" : "?";
  // The edit guard (verificationStateOfAc): a satisfied criterion refuses a free edit.
  const editRefused = await updateAc(memexId, f.acId, `${list.ac.statement} `)
    .then(() => false, (e: Error) => /already been verified/.test(e.message));
  return { list: list.verificationState, aggregator, phase, editRefused };
}

beforeAll(async () => {
  memexId = await makeTestMemex("mx583");
  const [row] = await db
    .select({ m: memexes.slug, n: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  prefix = `${row!.n}/${row!.m}`;
});

afterAll(async () => {
  if (createdRefs.length) {
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testRunDaily).where(inArray(testRunDaily.subjectRef, createdRefs)).catch(() => {});
  }
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-3 — the evidence matrix, on every AC surface (ac-12)", () => {
  const past = () => new Date(Date.now() - 2 * DAY);

  const rows: Array<{ name: string; expected: State; build: () => Promise<{ briefId: string; acId: string }> }> = [
    {
      name: "pass before the revision only",
      expected: "untested",
      build: async () => {
        const f = await seed();
        await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a", createdAt: past() });
        await revise(f, "one row per LINE ITEM");
        return f;
      },
    },
    {
      name: "pass after the revision",
      expected: "verified",
      build: async () => {
        const f = await seed();
        await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a", createdAt: past() });
        await revise(f, "one row per LINE ITEM");
        await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a" });
        return f;
      },
    },
    {
      name: "fail before the revision plus pass after it",
      expected: "failing",
      build: async () => {
        const f = await seed();
        await seedTestEvent({ subjectRef: f.ref, status: "fail", testIdentifier: "t › old", createdAt: past() });
        await revise(f, "one row per LINE ITEM");
        await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › new" });
        return f;
      },
    },
    {
      name: "fail after the revision",
      expected: "failing",
      build: async () => {
        const f = await seed();
        await revise(f, "one row per LINE ITEM");
        await seedTestEvent({ subjectRef: f.ref, status: "fail", testIdentifier: "t › a" });
        return f;
      },
    },
    {
      name: "manually accepted, then revised",
      expected: "untested",
      build: async () => {
        const f = await seed();
        await setAcAcceptance(memexId, f.acId, "Reviewer");
        await revise(f, "one row per LINE ITEM");
        return f;
      },
    },
    {
      name: "never revised (unchanged from today)",
      expected: "verified",
      build: async () => {
        const f = await seed();
        await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a" });
        return f;
      },
    },
  ];

  for (const row of rows) {
    it(`${row.name} → ${row.expected}, identically on the list, the aggregator, phase assessment and the edit guard`, async () => {
      tagAc(`${SPEC}/ac-12`);
      tagAc(`${SPEC}/ac-7`);
      tagAc(`${SPEC}/ac-2`);

      const f = await row.build();
      const s = await surfaces(f);
      expect(s.list).toBe(row.expected);
      expect(s.aggregator).toBe(row.expected);
      expect(s.phase).toBe(row.expected);
      // Only a satisfied criterion refuses a free edit.
      expect(s.editRefused).toBe(row.expected === "verified" || row.expected === "accepted");
    });
  }
});

describe("spec-583 t-3 — the daily coverage trend (ac-12 trend half, ac-17)", () => {
  it("keeps past days, drops today after a revision with no new run, and returns once re-proven", async () => {
    tagAc(`${SPEC}/ac-12`);
    tagAc(`${SPEC}/ac-17`);

    const f = await seed();
    await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a", createdAt: new Date(Date.now() - 3 * DAY) });

    const impl = (days: Awaited<ReturnType<typeof listAcAlignmentOverTime>>) =>
      days.filter((d) => d.kind === "implementation");
    const before = impl(await listAcAlignmentOverTime(memexId, f.briefId, 7));
    // Precondition: green on the run day and every day since, today included.
    expect(before.at(-1)!.verified).toBe(1);
    const pastBefore = before.slice(0, -1);

    await revise(f, "one row per LINE ITEM");

    const after = impl(await listAcAlignmentOverTime(memexId, f.briefId, 7));
    // ac-17: every past day byte-identical.
    expect(after.slice(0, -1)).toEqual(pastBefore);
    // Today: the only pass predates the revision, so it no longer counts.
    expect(after.at(-1)!.verified).toBe(0);
    expect(after.at(-1)!.total).toBe(1);

    await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a" });
    const reproven = impl(await listAcAlignmentOverTime(memexId, f.briefId, 7));
    expect(reproven.at(-1)!.verified).toBe(1);
    expect(reproven.slice(0, -1)).toEqual(pastBefore);
  });
});

/**
 * Set the session TimeZone on EVERY pooled connection. A plain `SET` lands on whichever
 * connection runs it, so hold all of them at once (pg_sleep) while each sets its own.
 */
async function setPoolTimeZone(tz: string): Promise<void> {
  await Promise.all(
    Array.from({ length: resolvePoolMax() }, () =>
      db.execute(sql`SELECT set_config('TimeZone', ${tz}, false), pg_sleep(0.3)`),
    ),
  );
}

describe("spec-583 t-3 — the trend's revision day is a UTC day, like the rollup's (ac-12)", () => {
  // test_run_daily.day is the emission's UTC date (utcDayFor). The revision's date must
  // be taken in UTC too, or a session in another zone moves it across midnight.
  it("counts a pass on the revision's UTC day under a non-UTC session time zone", async () => {
    tagAc(`${SPEC}/ac-12`);

    const [{ tz: original }] = (await db.execute(sql`SELECT current_setting('TimeZone') AS tz`)) as unknown as Array<{ tz: string }>;
    await setPoolTimeZone("Asia/Tokyo");
    try {
      // Precondition: the zone took on EVERY pooled connection — read through the same
      // concurrent fan-out, so each connection reports its own setting.
      const zones = await Promise.all(
        Array.from({ length: resolvePoolMax() }, () =>
          db.execute(sql`SELECT current_setting('TimeZone') AS tz, pg_backend_pid() AS pid, pg_sleep(0.3)`),
        ),
      );
      const rows = zones.map((r) => (r as unknown as Array<{ tz: string; pid: number }>)[0]!);
      expect(new Set(rows.map((r) => r.pid)).size).toBe(resolvePoolMax());
      expect(rows.every((r) => r.tz === "Asia/Tokyo")).toBe(true);

      const f = await seed();
      await revise(f, "one row per LINE ITEM");
      // Pin the revision at 15:30Z yesterday — already TODAY in Tokyo (UTC+9) — and a
      // re-proving pass at 15:45Z, the same UTC day, after the revision.
      const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
      const revisedAt = new Date(`${yesterday}T15:30:00Z`);
      await db.update(acs).set({ statementChangedAt: revisedAt }).where(eq(acs.id, f.acId));
      await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a", createdAt: new Date(`${yesterday}T15:45:00Z`) });

      const days = (await listAcAlignmentOverTime(memexId, f.briefId, 3)).filter((d) => d.kind === "implementation");
      // Today: the latest run (yesterday UTC) is on/after the revision's UTC day → green.
      expect(days.at(-1)!.verified).toBe(1);
    } finally {
      await setPoolTimeZone(original);
    }
  });
});

describe("spec-583 t-3 — a second revision (ac-13)", () => {
  it("re-stamps, so a pass between two revisions proves nothing; one open proposal at a time", async () => {
    tagAc(`${SPEC}/ac-13`);

    const f = await seed();
    await revise(f, "v2");
    await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a" });
    expect((await surfaces(f)).list).toBe("verified");

    // Wait past the first pass so the second revision is strictly later.
    await new Promise((r) => setTimeout(r, 10));
    const p = await proposeAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: "v3" });
    // One open proposal per criterion.
    await expect(
      proposeAcSupersession({ memexId, acId: f.acId, decisionId: f.decisionId, proposedStatement: "v3b" }),
    ).rejects.toThrow(/already holds an unaccepted supersession proposal/);
    await acceptAcSupersession(memexId, p.comment.id, {});

    expect((await surfaces(f)).list).toBe("untested");
    await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a" });
    expect((await surfaces(f)).list).toBe("verified");
  });
});

describe("spec-583 t-3 — a revised criterion does not block close (ac-21)", () => {
  it("lets a Spec holding a revised, not-yet-re-proven criterion move to done", async () => {
    tagAc(`${SPEC}/ac-21`);

    const f = await seed();
    await seedTestEvent({ subjectRef: f.ref, status: "pass", testIdentifier: "t › a", createdAt: new Date(Date.now() - DAY) });
    await revise(f, "one row per LINE ITEM");
    // Precondition: really revised and really unproven.
    expect((await surfaces(f)).list).toBe("untested");

    await updateDocStatus(memexId, f.briefId, "verify");
    await updateDocStatus(memexId, f.briefId, "done");
    const [doc] = await db.select().from(documents).where(and(eq(documents.id, f.briefId)));
    expect(doc!.status).toBe("done");
  });
});
