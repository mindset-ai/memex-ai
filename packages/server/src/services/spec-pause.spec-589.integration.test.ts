// spec-589 t-1 (dec-4, dec-1) — the data layer a pause stands on, against a real
// Postgres:
//   - the migration: one new column on documents, three new journal kinds behind a
//     validated CHECK that still refuses anything else (ac-13);
//   - pauseSpec / unpauseSpec / proceedPausedSpec: the column change and its journal
//     row commit together through mutate(), attributed (std-8, std-32); a failed
//     journal insert leaves paused_at as it was; the reason rules; re-pause, the
//     unpause no-op and the proceed refusal (ac-12, ac-1, ac-2);
//   - latestPauseByDoc: one batched query for the paused documents, none for an
//     empty list (ac-13, std-39);
//   - hasPauseOverride: this user's proceed after the latest pause, and nobody
//     else's (dec-1's override scope);
//   - listDocs projects pausedAt.
//
// Fixtures follow std-37: a fresh Memex per file from the milestone fixtures (users
// with real org memberships), per-call unique Specs, bus subscriptions and spies
// released in `finally` / afterEach.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, specLifecycleEvents } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import type { PauseCtx } from "./spec-pause.js";
import { listDocs } from "./documents.js";
import { recordLifecycleEvent } from "./lifecycle-journal.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import {
  PAUSE_REASON_MAX_LENGTH,
  hasPauseOverride,
  latestPauseByDoc,
  pauseSpec,
  proceedPausedSpec,
  unpauseSpec,
} from "./spec-pause.js";
import { createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let actorCtx: PauseCtx;
let memberCtx: PauseCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("pause589");
  other = await seedMilestoneMemex("pause589b");
  actorCtx = { actorUserId: fx.actor.id, channel: "mcp" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function journal(docId: string) {
  return db
    .select()
    .from(specLifecycleEvents)
    .where(eq(specLifecycleEvents.briefId, docId))
    .orderBy(asc(specLifecycleEvents.createdAt));
}

async function pausedAtOf(docId: string): Promise<Date | null> {
  const [row] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, docId));
  return row?.pausedAt ?? null;
}

/** Run `fn` while capturing every bus event on `memexId`. */
async function capture<T>(memexId: string, fn: () => Promise<T>): Promise<{ out: T; events: ChangeEvent[] }> {
  const events: ChangeEvent[] = [];
  const off = bus.subscribe({ memexId }, (e) => events.push(e));
  try {
    const out = await fn();
    return { out, events };
  } finally {
    off();
  }
}

/** The thrown value, or null when `p` resolved. */
async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (err: unknown) => err,
  );
}

describe("spec-589 t-1 — the migration (ac-13)", () => {
  it("adds exactly one column to documents: paused_at, nullable timestamptz with no default", async () => {
    tagAc(AC(13));
    // Introspect what shipped, not the Drizzle model, which can drift from it.
    const cols = (await db.execute(sql`
      SELECT column_name, is_nullable, column_default, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'documents' AND column_name LIKE '%pause%'
    `)) as unknown as Array<{ column_name: string; is_nullable: string; column_default: string | null; data_type: string }>;
    expect(cols).toEqual([
      { column_name: "paused_at", is_nullable: "YES", column_default: null, data_type: "timestamp with time zone" },
    ]);
  });

  it("accepts the three new journal kinds behind a VALIDATED CHECK that still refuses an unknown kind", async () => {
    tagAc(AC(13));
    const spec = await seedSpec(fx.memexId);
    for (const kind of ["paused", "unpaused", "pause_overridden"] as const) {
      const row = await recordLifecycleEvent({
        memexId: fx.memexId,
        briefId: spec.id,
        kind,
        reason: `schema check: ${kind}`,
        channel: "server",
      });
      expect(row.kind).toBe(kind);
    }

    // Positive control: had the CHECK been dropped rather than widened, the inserts
    // above would pass for the wrong reason.
    const refusal = (await rejection(
      db.execute(sql`
        INSERT INTO spec_lifecycle_events (memex_id, brief_id, kind, reason, channel)
        VALUES (${fx.memexId}, ${spec.id}, 'not_a_kind', 'x', 'server')
      `),
    )) as { cause?: { constraint_name?: string } } | null;
    expect(refusal?.cause?.constraint_name).toBe("spec_lifecycle_events_kind_valid");

    // NOT VALID + VALIDATE: the constraint ends validated, so it covers every row.
    const [con] = (await db.execute(sql`
      SELECT convalidated FROM pg_constraint WHERE conname = 'spec_lifecycle_events_kind_valid'
    `)) as unknown as Array<{ convalidated: boolean }>;
    expect(con?.convalidated).toBe(true);
  });
});

describe("spec-589 t-1 — pauseSpec (ac-12, ac-1, ac-2)", () => {
  it("sets paused_at and writes an attributed 'paused' row in one act, emitting document/updated", async () => {
    tagAc(AC(12));
    tagAc(AC(2));
    const spec = await seedSpec(fx.memexId);

    const { out, events } = await capture(fx.memexId, () =>
      pauseSpec(fx.memexId, spec.id, "  Waiting on the hot fix to ship  ", actorCtx),
    );

    expect(out.doc.pausedAt).toBeInstanceOf(Date);
    expect(out.event).toMatchObject({
      kind: "paused",
      briefId: spec.id,
      memexId: fx.memexId,
      reason: "Waiting on the hot fix to ship",
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "mcp",
    });

    const rows = await journal(spec.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "paused", reason: "Waiting on the hot fix to ship", actorName: fx.actor.name });
    // One transaction: the column and the row carry the same transaction time, so the
    // first pause's paused_at IS its journal row's created_at.
    expect((await pausedAtOf(spec.id))?.getTime()).toBe(rows[0]!.createdAt.getTime());

    expect(events.filter((e) => e.docId === spec.id)).toEqual([
      expect.objectContaining({ entity: "document", action: "updated", channel: "mcp", narrative: `paused ${spec.handle}` }),
    ]);
  });

  it("pauses a Spec in any phase, and the phase never moves", async () => {
    tagAc(AC(1));
    for (const status of ["draft", "specify", "build", "verify", "done"]) {
      const spec = await seedSpec(fx.memexId, { status });
      const out = await pauseSpec(fx.memexId, spec.id, `parked while in ${status}`, actorCtx);
      expect(out.doc.pausedAt, status).toBeInstanceOf(Date);
      expect(out.doc.status, "a pause sits beside the phase and never moves it").toBe(status);
      expect(out.event?.kind).toBe("paused");
    }
  });

  it("re-pausing keeps the original paused_at and adds a row with the new reason", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "first reason", actorCtx);
    const first = await pausedAtOf(spec.id);

    const again = await pauseSpec(fx.memexId, spec.id, "second reason", memberCtx);
    expect(again.event?.kind).toBe("paused");
    expect((await pausedAtOf(spec.id))?.getTime()).toBe(first?.getTime());

    const rows = await journal(spec.id);
    expect(rows.map((r) => [r.kind, r.reason, r.actorName])).toEqual([
      ["paused", "first reason", fx.actor.name],
      ["paused", "second reason", fx.member.name],
    ]);
  });

  it("refuses a blank reason, or one over 280 characters, and writes nothing", async () => {
    tagAc(AC(12));
    tagAc(AC(1));
    const spec = await seedSpec(fx.memexId);
    const tooLong = "x".repeat(PAUSE_REASON_MAX_LENGTH + 1);
    for (const reason of ["", "   ", tooLong]) {
      const { out, events } = await capture(fx.memexId, () => rejection(pauseSpec(fx.memexId, spec.id, reason, actorCtx)));
      expect(out, JSON.stringify(reason.slice(0, 10))).toBeInstanceOf(ValidationError);
      expect(events).toEqual([]);
    }
    expect(await pausedAtOf(spec.id)).toBeNull();
    expect(await journal(spec.id)).toEqual([]);

    // The cap is inclusive, and counted after trimming.
    const atCap = await pauseSpec(fx.memexId, spec.id, ` ${"y".repeat(PAUSE_REASON_MAX_LENGTH)} `, actorCtx);
    expect(atCap.event?.reason).toHaveLength(PAUSE_REASON_MAX_LENGTH);
  });

  it("leaves paused_at unchanged when the journal insert fails", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    // A channel outside the std-32 set is refused by the journal's channel CHECK —
    // a REAL database failure, raised by the insert after the column write in the
    // same transaction. Nothing is mocked.
    const badCtx = { ...actorCtx, channel: "carrier_pigeon" } as unknown as PauseCtx;

    const { out, events } = await capture(fx.memexId, () =>
      rejection(pauseSpec(fx.memexId, spec.id, "will not be recorded", badCtx)),
    );
    expect(out).toBeInstanceOf(Error);
    expect(await pausedAtOf(spec.id)).toBeNull();
    expect(await journal(spec.id)).toEqual([]);
    expect(events, "a write that rolled back must not emit").toEqual([]);
  });

  it("raises NotFoundError for a Spec in another Memex, and writes nothing there", async () => {
    tagAc(AC(12));
    const foreign = await seedSpec(other.memexId);
    const err = await rejection(pauseSpec(fx.memexId, foreign.id, "cross-tenant", actorCtx));
    expect(err).toBeInstanceOf(NotFoundError);
    expect(await pausedAtOf(foreign.id)).toBeNull();
    expect(await journal(foreign.id)).toEqual([]);
  });

  it("refuses a milestone, in words that name no internal Spec (std-22)", async () => {
    tagAc(AC(12));
    const ms = await createMilestone(actorCtx, fx.memexId, {
      title: "pause refusal",
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `pause-refusal-${Date.now().toString(36)}` },
    });
    const err = await rejection(pauseSpec(fx.memexId, ms.id, "not here", actorCtx));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toMatch(/milestone/);
    // The message reaches agents in arbitrary codebases: no Spec handle [per std-22].
    expect((err as Error).message).not.toMatch(/\bspec-\d+/);
    expect(await pausedAtOf(ms.id)).toBeNull();
  });
});

describe("spec-589 t-1 — an archived Spec", () => {
  async function archive(docId: string) {
    await db.update(documents).set({ archivedAt: new Date(), archiveReason: "fixture" }).where(eq(documents.id, docId));
  }

  it("refuses pause and proceed (restore it first), writing nothing", async () => {
    tagAc(AC(12));
    const fresh = await seedSpec(fx.memexId);
    await archive(fresh.id);
    const pauseErr = await rejection(pauseSpec(fx.memexId, fresh.id, "parked", actorCtx));
    expect(pauseErr).toBeInstanceOf(ValidationError);
    expect((pauseErr as Error).message).toMatch(/restore it first/i);
    expect(await pausedAtOf(fresh.id)).toBeNull();
    expect(await journal(fresh.id)).toEqual([]);

    const paused = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, paused.id, "parked before the archive", actorCtx);
    await archive(paused.id);
    const proceedErr = await rejection(proceedPausedSpec(fx.memexId, paused.id, "carry on", actorCtx));
    expect(proceedErr).toBeInstanceOf(ValidationError);
    expect((proceedErr as Error).message).toMatch(/restore it first/i);
    expect((await journal(paused.id)).map((r) => r.kind)).toEqual(["paused"]);
  });

  it("still lets a paused, archived Spec be unpaused, so the flag can be cleared", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    await archive(spec.id);
    const out = await unpauseSpec(fx.memexId, spec.id, "clearing the flag on an archived Spec", actorCtx);
    expect(out.event?.kind).toBe("unpaused");
    expect(await pausedAtOf(spec.id)).toBeNull();
  });
});

describe("spec-589 t-1 — unpauseSpec (ac-12, ac-2)", () => {
  it("clears paused_at and writes an attributed 'unpaused' row, emitting document/updated", async () => {
    tagAc(AC(12));
    tagAc(AC(2));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);

    const { out, events } = await capture(fx.memexId, () =>
      unpauseSpec(fx.memexId, spec.id, "hot fix shipped, back on", memberCtx),
    );

    expect(out.doc.pausedAt).toBeNull();
    expect(out.event).toMatchObject({
      kind: "unpaused",
      reason: "hot fix shipped, back on",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
    expect(await pausedAtOf(spec.id)).toBeNull();
    expect((await journal(spec.id)).map((r) => r.kind)).toEqual(["paused", "unpaused"]);
    expect(events.filter((e) => e.docId === spec.id)).toEqual([
      expect.objectContaining({ entity: "document", action: "updated", narrative: `unpaused ${spec.handle}` }),
    ]);
  });

  it("is a no-op on a Spec that is not paused: no row, no column change, no event", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    const { out, events } = await capture(fx.memexId, () =>
      unpauseSpec(fx.memexId, spec.id, "nothing to undo", actorCtx),
    );
    expect(out.event).toBeNull();
    expect(out.doc.pausedAt).toBeNull();
    expect(await journal(spec.id)).toEqual([]);
    expect(events).toEqual([]);
  });

  it("refuses a blank or over-long reason, paused or not, and writes nothing", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    const pausedAt = await pausedAtOf(spec.id);
    for (const reason of ["", " \n ", "z".repeat(PAUSE_REASON_MAX_LENGTH + 1)]) {
      expect(await rejection(unpauseSpec(fx.memexId, spec.id, reason, actorCtx))).toBeInstanceOf(ValidationError);
    }
    expect((await pausedAtOf(spec.id))?.getTime()).toBe(pausedAt?.getTime());
    expect((await journal(spec.id)).map((r) => r.kind)).toEqual(["paused"]);
  });

  it("leaves the Spec paused when the journal insert fails", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    const pausedAt = await pausedAtOf(spec.id);
    const badCtx = { ...actorCtx, channel: "carrier_pigeon" } as unknown as PauseCtx;

    expect(await rejection(unpauseSpec(fx.memexId, spec.id, "will not be recorded", badCtx))).toBeInstanceOf(Error);
    expect((await pausedAtOf(spec.id))?.getTime()).toBe(pausedAt?.getTime());
    expect((await journal(spec.id)).map((r) => r.kind)).toEqual(["paused"]);
  });
});

describe("spec-589 t-1 — proceedPausedSpec (dec-1)", () => {
  it("writes a 'pause_overridden' row, leaves the pause in place, and emits document/updated", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    const pausedAt = await pausedAtOf(spec.id);

    const { out, events } = await capture(fx.memexId, () =>
      proceedPausedSpec(fx.memexId, spec.id, "the user asked me to finish the tests", memberCtx),
    );
    expect(out.event).toMatchObject({
      kind: "pause_overridden",
      reason: "the user asked me to finish the tests",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
    expect((await pausedAtOf(spec.id))?.getTime()).toBe(pausedAt?.getTime());
    expect(out.doc.pausedAt?.getTime()).toBe(pausedAt?.getTime());
    expect(events.filter((e) => e.docId === spec.id)).toEqual([
      expect.objectContaining({ entity: "document", action: "updated", narrative: `proceeded on paused ${spec.handle}` }),
    ]);
  });

  it("is refused on a Spec that is not paused, and writes nothing", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    const { out, events } = await capture(fx.memexId, () =>
      rejection(proceedPausedSpec(fx.memexId, spec.id, "carry on", actorCtx)),
    );
    expect(out).toBeInstanceOf(ValidationError);
    expect(await journal(spec.id)).toEqual([]);
    expect(events).toEqual([]);
  });

  it("refuses a blank reason", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    expect(await rejection(proceedPausedSpec(fx.memexId, spec.id, "  ", actorCtx))).toBeInstanceOf(ValidationError);
    expect((await journal(spec.id)).map((r) => r.kind)).toEqual(["paused"]);
  });
});

describe("spec-589 t-1 — hasPauseOverride (dec-1's override scope)", () => {
  it("is true only for the user who proceeded, and only until the Spec is paused again", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(false);

    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(false);

    await proceedPausedSpec(fx.memexId, spec.id, "carry on", actorCtx);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(true);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.member.id), "other people's agents still stop").toBe(false);
    expect(await hasPauseOverride(fx.memexId, spec.id, null)).toBe(false);

    // A fresh pause — even a re-pause with a new reason — asks again.
    await pauseSpec(fx.memexId, spec.id, "parked again", memberCtx);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(false);

    // And an unpause → pause cycle does too.
    await proceedPausedSpec(fx.memexId, spec.id, "carry on again", actorCtx);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(true);
    await unpauseSpec(fx.memexId, spec.id, "back on", actorCtx);
    await pauseSpec(fx.memexId, spec.id, "and off", actorCtx);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(false);
  });

  it("does not see another Memex's override for the same user", async () => {
    tagAc(AC(12));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);
    await proceedPausedSpec(fx.memexId, spec.id, "carry on", actorCtx);
    expect(await hasPauseOverride(other.memexId, spec.id, fx.actor.id)).toBe(false);
  });
});

describe("spec-589 t-1 — latestPauseByDoc (ac-13, std-39)", () => {
  function spyQueries() {
    return {
      distinctOn: vi.spyOn(db, "selectDistinctOn"),
      select: vi.spyOn(db, "select"),
      execute: vi.spyOn(db, "execute"),
      transaction: vi.spyOn(db, "transaction"),
    };
  }
  const total = (s: ReturnType<typeof spyQueries>) =>
    s.distinctOn.mock.calls.length + s.select.mock.calls.length + s.execute.mock.calls.length + s.transaction.mock.calls.length;

  it("runs no query at all for an empty id list", async () => {
    tagAc(AC(13));
    const spies = spyQueries();
    const out = await latestPauseByDoc(fx.memexId, []);
    expect(out.size).toBe(0);
    expect(total(spies), "an empty list must not reach the database").toBe(0);
  });

  it("returns the latest 'paused' row per document in ONE query, omitting documents never paused", async () => {
    tagAc(AC(13));
    const a = await seedSpec(fx.memexId);
    const b = await seedSpec(fx.memexId);
    const never = await seedSpec(fx.memexId);
    const foreign = await seedSpec(other.memexId);
    await pauseSpec(fx.memexId, a.id, "a: first", actorCtx);
    await pauseSpec(fx.memexId, a.id, "a: second", memberCtx);
    await proceedPausedSpec(fx.memexId, a.id, "a: a later proceed is not a pause", actorCtx);
    await pauseSpec(fx.memexId, b.id, "b: only", actorCtx);
    await pauseSpec(other.memexId, foreign.id, "foreign", { actorUserId: other.actor.id, channel: "mcp" });

    const spies = spyQueries();
    const out = await latestPauseByDoc(fx.memexId, [a.id, b.id, never.id, foreign.id, a.id]);
    const queries = total(spies);
    vi.restoreAllMocks();

    expect(queries, "one batched query for the whole set [std-39 cl-5]").toBe(1);
    expect([...out.keys()].sort()).toEqual([a.id, b.id].sort());
    expect(out.get(a.id)).toMatchObject({ byName: fx.member.name, reason: "a: second" });
    expect(out.get(b.id)).toMatchObject({ byName: fx.actor.name, reason: "b: only" });

    const [latestA] = await db
      .select({ at: specLifecycleEvents.createdAt })
      .from(specLifecycleEvents)
      .where(and(eq(specLifecycleEvents.briefId, a.id), eq(specLifecycleEvents.reason, "a: second")));
    expect(out.get(a.id)?.at.getTime()).toBe(latestA!.at.getTime());
  });

  it("works under the Memex's own tenant context", async () => {
    tagAc(AC(13));
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "in context", actorCtx);
    const out = await runWithMemexId(fx.memexId, () => latestPauseByDoc(fx.memexId, [spec.id]));
    expect(out.get(spec.id)?.reason).toBe("in context");
  });
});

describe("spec-589 t-1 — listDocs projects pausedAt", () => {
  it("carries paused_at on every row: a Date for a paused Spec, null otherwise", async () => {
    tagAc(AC(13));
    const paused = await seedSpec(fx.memexId);
    const live = await seedSpec(fx.memexId);
    const out = await pauseSpec(fx.memexId, paused.id, "parked", actorCtx);

    const rows = await listDocs(fx.memexId, { docType: "spec" });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(paused.id)?.pausedAt?.getTime()).toBe(out.doc.pausedAt?.getTime());
    expect(byId.get(live.id)?.pausedAt).toBeNull();
  });
});
