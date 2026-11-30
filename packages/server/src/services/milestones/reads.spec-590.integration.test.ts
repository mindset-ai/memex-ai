// spec-590 t-7 — milestone reads against a real database.
//
// The write service (t-6) does not exist yet, so every fixture here is a direct insert
// in the shape t-3's schema allows (std-37: per-file unique Memexes and handles, every
// timestamp pinned, nothing left behind). The reads are exercised as callers will use
// them: by Memex id, with an injected clock so the facts are deterministic.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray, sql } from "drizzle-orm";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { compareBoardOrder } from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../../db/connection.js";
import {
  docSections,
  documentTags,
  documents,
  milestoneAcs,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  tags,
  users,
  type MilestoneOriginalPlan,
} from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { makeTestMemex } from "../test-helpers.js";
import {
  MILESTONE_HISTORY_LATEST,
  MILESTONE_HISTORY_PAGE_SIZE_MAX,
  getMilestone,
  listMilestoneHistory,
  listMilestones,
  specCountedSql,
} from "./reads.js";
import { DONE_BEFORE_START_TEXT } from "./text.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-590";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

// The clock every read in this file runs at.
const NOW = new Date("2026-10-20T12:00:00Z");
const STARTED_AT = new Date("2026-10-10T09:00:00Z");
const before = (d: Date, days: number) => new Date(d.getTime() - days * 86_400_000);
const after = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);

let memexA: string;
let memexB: string;
let ownerId: string;
let assigneeIds: string[] = [];
const memexIds: string[] = [];

// ── fixtures ────────────────────────────────────────────────────────────────

let handleSeq = 0;
const nextHandle = (prefix: string) => `${prefix}-${++handleSeq}`;

async function insertSpec(
  memexId: string,
  opts: { status: string; boardKey: string; statusChangedAt?: Date; archived?: boolean; title?: string },
): Promise<{ id: string; handle: string }> {
  const handle = nextHandle("spec");
  const [row] = await db
    .insert(documents)
    .values({
      memexId,
      handle,
      title: opts.title ?? `reads fixture ${handle}`,
      docType: "spec",
      status: opts.status,
      statusChangedAt: opts.statusChangedAt ?? before(NOW, 30),
      boardKey: opts.boardKey,
      archivedAt: opts.archived ? before(NOW, 1) : null,
    })
    .returning({ id: documents.id, handle: documents.handle });
  return row!;
}

interface MilestoneFixture {
  id: string;
  handle: string;
  tagId: string;
}

async function insertMilestone(
  memexId: string,
  opts: {
    rankKey: string;
    stage?: "plan" | "in_progress";
    targetDate?: string | null;
    startedAt?: Date | null;
    originalPlan?: MilestoneOriginalPlan | null;
    archived?: boolean;
    ownerUserId?: string | null;
    references?: Array<{ kind: string; label: string; url: string; note?: string }>;
    id?: string;
  },
): Promise<MilestoneFixture> {
  const handle = nextHandle("ms");
  const [doc] = await db
    .insert(documents)
    .values({
      ...(opts.id ? { id: opts.id } : {}),
      memexId,
      handle,
      title: `Milestone ${handle}`,
      docType: "milestone",
      archivedAt: opts.archived ? before(NOW, 1) : null,
    })
    .returning({ id: documents.id });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `m-${handle}-${memexId.slice(0, 6)}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({
    documentId: doc!.id,
    memexId,
    tagId: tag!.id,
    ownerUserId: opts.ownerUserId ?? null,
    targetDate: opts.targetDate ?? null,
    stage: opts.stage ?? "plan",
    rankKey: opts.rankKey,
    startedAt: opts.startedAt ?? null,
    originalPlan: opts.originalPlan ?? null,
    references: opts.references ?? [],
  });
  return { id: doc!.id, handle, tagId: tag!.id };
}

async function tagSpecs(memexId: string, tagId: string, specIds: string[]): Promise<void> {
  if (specIds.length === 0) return;
  await db.insert(documentTags).values(specIds.map((docId) => ({ memexId, docId, tagId })));
}

async function insertEvents(
  memexId: string,
  ms: MilestoneFixture,
  n: number,
  start: Date,
): Promise<void> {
  await db.insert(milestoneEvents).values(
    Array.from({ length: n }, (_, i) => ({
      memexId,
      milestoneId: ms.id,
      milestoneHandle: ms.handle,
      kind: "target_changed" as const,
      fromValue: { targetDate: null },
      toValue: { seq: i + 1 },
      actorName: "Fixture Person",
      channel: "rest_ui",
      createdAt: new Date(start.getTime() + i * 60_000),
    })),
  );
}

// Counts what reaches Postgres, at the driver. Every statement leaves postgres-js either
// as sqlClient.unsafe (no tenant context) or inside sqlClient.begin — the RLS seam's
// per-query micro-transaction, or a db.transaction — where it runs as txSql.unsafe. So
// `checkouts` is pool connections taken and `statements` is statements run. The seam's
// own `SELECT set_config(...)` is tenant plumbing, not the read's work, and is not counted.
async function countStatements<T>(fn: () => Promise<T>) {
  let statements = 0;
  let checkouts = 0;
  // The seam's tenant plumbing, and postgres-js opening its own transaction (sql.begin
  // issues `begin` through the top-level unsafe), are not the read's statements.
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) => {
    checkouts++;
    return originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements++;
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    });
  }) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) {
      checkouts++;
      statements++;
    }
    return originalUnsafe(...args);
  }) as never);
  try {
    const result = await fn();
    return { result, statements, checkouts };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

beforeAll(async () => {
  memexA = await makeTestMemex("msrda");
  memexB = await makeTestMemex("msrdb");
  memexIds.push(memexA, memexB);
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const people = await db
    .insert(users)
    .values([
      { email: `ms-owner-${suffix}@example.test`, name: "Owner Fixture", avatarLabel: "OF" },
      { email: `ms-asg1-${suffix}@example.test`, name: "Assignee One" },
      { email: `ms-asg2-${suffix}@example.test`, name: "Assignee Two" },
    ])
    .returning({ id: users.id });
  ownerId = people[0]!.id;
  assigneeIds = [people[1]!.id, people[2]!.id];
});

afterAll(async () => {
  for (const memexId of memexIds) {
    await runWithMemexId(memexId, async () => {
      await db.delete(milestones).where(sql`${milestones.memexId} = ${memexId}`);
      await db.delete(milestoneEvents).where(sql`${milestoneEvents.memexId} = ${memexId}`);
      await db.delete(documentTags).where(sql`${documentTags.memexId} = ${memexId}`);
      await db.delete(tags).where(sql`${tags.memexId} = ${memexId}`);
      await db.delete(documents).where(sql`${documents.memexId} = ${memexId}`);
    }).catch(() => {});
  }
  await db.delete(users).where(inArray(users.id, [ownerId, ...assigneeIds])).catch(() => {});
});

// ── the ranked list ─────────────────────────────────────────────────────────

describe("listMilestones — the ranked list (S13)", () => {
  let first: MilestoneFixture;
  let second: MilestoneFixture;
  let third: MilestoneFixture;

  beforeAll(async () => {
    // Rank keys chosen so byte order and linguistic order disagree: "Z" < "a" in bytes.
    // `second` and `tieB` share a key, so the id breaks the tie.
    third = await insertMilestone(memexA, { rankKey: "a", stage: "plan", targetDate: null });
    first = await insertMilestone(memexA, {
      rankKey: "V",
      stage: "in_progress",
      targetDate: "2026-10-30",
      startedAt: STARTED_AT,
      originalPlan: { targetDate: "2026-10-30", specs: [], acs: [] },
      ownerUserId: ownerId,
    });
    second = await insertMilestone(memexA, { rankKey: "Z", stage: "plan", targetDate: "2026-11-15" });
    await insertMilestone(memexA, { rankKey: "W", archived: true });
    await db.insert(milestoneAssignees).values([
      { milestoneId: first.id, userId: assigneeIds[0]!, memexId: memexA, addedAt: before(NOW, 5) },
      { milestoneId: first.id, userId: assigneeIds[1]!, memexId: memexA, addedAt: before(NOW, 4) },
    ]);

    // first: 1 specify, 1 build, 1 verify, 1 done after start, 1 done before start,
    // plus an archived Spec and a non-Spec document that carry the tag and must not count.
    const specs = [
      await insertSpec(memexA, { status: "specify", boardKey: "V100V" }),
      await insertSpec(memexA, { status: "build", boardKey: "V101V" }),
      await insertSpec(memexA, { status: "verify", boardKey: "V102V" }),
      await insertSpec(memexA, { status: "done", boardKey: "V103V", statusChangedAt: after(STARTED_AT, 2) }),
      await insertSpec(memexA, { status: "done", boardKey: "V104V", statusChangedAt: before(STARTED_AT, 2) }),
      await insertSpec(memexA, { status: "build", boardKey: "V105V", archived: true }),
    ];
    const [doc] = await db
      .insert(documents)
      .values({ memexId: memexA, handle: nextHandle("doc"), title: "a plain doc", docType: "document" })
      .returning({ id: documents.id });
    await tagSpecs(memexA, first.tagId, [...specs.map((s) => s.id), doc!.id]);

    // second (Plan, target set): one build Spec → Ready to start.
    const s2 = await insertSpec(memexA, { status: "build", boardKey: "V200V" });
    await tagSpecs(memexA, second.tagId, [s2.id]);
    // third (Plan, no target): a Done Spec only. Done in Plan is "done earlier, not
    // counted", so it has no counted Spec: "No Specs yet" wins over the missing target.
    const s3 = await insertSpec(memexA, { status: "done", boardKey: "V300V" });
    await tagSpecs(memexA, third.tagId, [s3.id]);

    // Another Memex's milestone never appears.
    await insertMilestone(memexB, { rankKey: "0V" });
  });

  it("orders by rank_key in byte order, then id, and leaves out archived milestones and other Memexes", async () => {
    tagAc(AC(7));
    tagAc(AC(28));
    const rows = await listMilestones(memexA, { now: NOW });
    expect(rows.map((r) => r.handle)).toEqual([first.handle, second.handle, third.handle]);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3]);
  });

  it("breaks a rank_key tie on id", async () => {
    tagAc(AC(7));
    const memexId = await makeTestMemex("msrdt");
    memexIds.push(memexId);
    const hi = await insertMilestone(memexId, { rankKey: "V", id: "ffffffff-0000-4000-8000-000000000000" });
    const lo = await insertMilestone(memexId, { rankKey: "V", id: "00000000-0000-4000-8000-000000000000" });
    const rows = await listMilestones(memexId, { now: NOW });
    expect(rows.map((r) => r.id)).toEqual([lo.id, hi.id]);
  });

  it("carries stage, target, owner, assignees, tag, Spec counts by phase and the status text", async () => {
    tagAc(AC(7));
    tagAc(AC(19));
    tagAc(AC(14));
    const rows = await listMilestones(memexA, { now: NOW });
    const row = rows.find((r) => r.id === first.id)!;
    expect(row.stage).toBe("in_progress");
    expect(row.targetDate).toBe("2026-10-30");
    expect(row.targetLabel).toBe("Due 30 Oct");
    expect(row.statusText).toBe("10 days to target");
    expect(row.owner).toMatchObject({ userId: ownerId, name: "Owner Fixture", avatarLabel: "OF" });
    expect(row.assignees.map((a) => a.name)).toEqual(["Assignee One", "Assignee Two"]);
    expect(row.tag).toMatchObject({ id: first.tagId, scope: "milestone" });
    // spec-664: no draft count — draft is a flag, so a draft Spec counts in its phase.
    expect(row.specCounts).toEqual({ specify: 1, build: 1, verify: 1, done: 2, total: 5 });
    // Specs done excludes the Spec Done before started_at, from both sides of n/N.
    expect(row.specsDone).toEqual({ done: 1, total: 4, doneEarlier: 1 });

    const plan = rows.find((r) => r.id === second.id)!;
    expect(plan.statusText).toBe("Ready to start");
    expect(plan.owner).toBeNull();
    expect(plan.assignees).toEqual([]);

    const empty = rows.find((r) => r.id === third.id)!;
    expect(empty.targetLabel).toBe("No date");
    expect(empty.specsDone).toEqual({ done: 0, total: 0, doneEarlier: 1 });
    expect(empty.statusText).toBe("No Specs yet");
  });

  it("is ONE query, and stays one query from 1 milestone to 20 (std-39 cl-5)", async () => {
    tagAc(AC(28));
    const one = await makeTestMemex("msrq1");
    const twenty = await makeTestMemex("msrq20");
    memexIds.push(one, twenty);
    const seedWithSpecs = async (memexId: string, n: number) => {
      for (let i = 0; i < n; i++) {
        const ms = await insertMilestone(memexId, { rankKey: `V${String.fromCharCode(65 + i)}` });
        const spec = await insertSpec(memexId, { status: "build", boardKey: `V${i}0V` });
        await tagSpecs(memexId, ms.tagId, [spec.id]);
        await db.insert(milestoneAssignees).values({ milestoneId: ms.id, userId: ownerId, memexId });
      }
    };
    await seedWithSpecs(one, 1);
    await seedWithSpecs(twenty, 20);

    const counted = await countStatements(() => listMilestones(one, { now: NOW }));
    expect({ rows: counted.result.length, statements: counted.statements }).toEqual({ rows: 1, statements: 1 });
    const counted20 = await countStatements(() => listMilestones(twenty, { now: NOW }));
    expect({ rows: counted20.result.length, statements: counted20.statements }).toEqual({
      rows: 20,
      statements: 1,
    });
  });

  it("reaches the Spec links through document_tags (memex_id, tag_id) at a realistic shape", async () => {
    tagAc(AC(28));
    // A Memex shaped like a real one: a few milestones among many tagged Specs (2,000
    // links over 100 tags), with statistics gathered so the planner sees that shape
    // rather than an empty table's defaults. The plan must reach the links through the
    // (memex_id, tag_id) index from the milestones' tags, not by scanning every link.
    const memexId = await makeTestMemex("msrex");
    memexIds.push(memexId);
    const noiseTags = await db
      .insert(tags)
      .values(Array.from({ length: 100 }, (_, i) => ({ memexId, scope: "area", value: `area-${i}` })))
      .returning({ id: tags.id });
    const noiseSpecs = await db
      .insert(documents)
      .values(
        Array.from({ length: 2000 }, (_, i) => ({
          memexId,
          handle: `spec-x${i}`,
          title: `noise ${i}`,
          docType: "spec",
          status: "build",
          boardKey: `W${String(i).padStart(4, "1")}V`,
        })),
      )
      .returning({ id: documents.id });
    await db
      .insert(documentTags)
      .values(noiseSpecs.map((s, i) => ({ memexId, docId: s.id, tagId: noiseTags[i % 100]!.id })));
    for (let i = 0; i < 3; i++) {
      const ms = await insertMilestone(memexId, { rankKey: `V${i + 1}` });
      await tagSpecs(memexId, ms.tagId, noiseSpecs.slice(i * 5, i * 5 + 5).map((s) => s.id));
    }
    for (const table of ["documents", "document_tags", "tags", "milestones", "milestone_assignees"]) {
      await db.execute(sql.raw(`ANALYZE ${table}`));
    }

    const spy = vi.spyOn(db, "execute");
    let statement: unknown;
    try {
      expect(await listMilestones(memexId, { now: NOW })).toHaveLength(3);
      statement = spy.mock.calls[0]![0];
    } finally {
      spy.mockRestore();
    }
    const rows = (await db.execute(
      sql`EXPLAIN (FORMAT TEXT) ${statement as ReturnType<typeof sql>}`,
    )) as unknown as Array<Record<string, string>>;
    const plan = rows.map((r) => Object.values(r)[0]).join("\n");
    // Both index shapes the planner may pick (the spec-578 precedent): "Index [Only] Scan
    // using X" and "Bitmap Index Scan on X". What must never appear is a scan of every link.
    expect(plan).toMatch(
      /Index (Only )?Scan using document_tags_memex_tag_idx on document_tags|Bitmap Index Scan on document_tags_memex_tag_idx/,
    );
    expect(plan).not.toMatch(/Seq Scan on document_tags/);
  });
});

// ── one milestone ───────────────────────────────────────────────────────────

describe("getMilestone — one milestone with progress facts (S12)", () => {
  let started: MilestoneFixture;
  let planned: MilestoneFixture;
  const startedSpecs: Record<string, { id: string; handle: string }> = {};

  beforeAll(async () => {
    const memexId = memexA;
    started = await insertMilestone(memexId, {
      rankKey: "x",
      stage: "in_progress",
      targetDate: "2026-10-18",
      startedAt: STARTED_AT,
      // Replaced below once the Specs and ACs it snapshots exist.
      originalPlan: { targetDate: "2026-10-30", specs: [], acs: [] },
      ownerUserId: ownerId,
      references: [{ kind: "link", label: "Prototype", url: "https://example.test/p", note: "v3" }],
    });
    // Board keys deliberately out of insertion order, with a tie broken by id.
    startedSpecs.build = await insertSpec(memexId, { status: "build", boardKey: "X3" });
    startedSpecs.verify = await insertSpec(memexId, { status: "verify", boardKey: "X1" });
    startedSpecs.doneAfter = await insertSpec(memexId, {
      status: "done",
      boardKey: "X2",
      statusChangedAt: after(STARTED_AT, 1),
    });
    startedSpecs.doneBefore = await insertSpec(memexId, {
      status: "done",
      boardKey: "X05",
      statusChangedAt: before(STARTED_AT, 1),
    });
    startedSpecs.joinedLater = await insertSpec(memexId, { status: "specify", boardKey: "X3" });
    const left = await insertSpec(memexId, { status: "build", boardKey: "X9" }); // in the plan, untagged since
    await tagSpecs(
      memexId,
      started.tagId,
      ["build", "verify", "doneAfter", "doneBefore", "joinedLater"].map((k) => startedSpecs[k]!.id),
    );
    // The plan as Start recorded it: build, verify, doneAfter and `left` (not the Spec
    // that was already Done, per dec-2), the one AC and the target.
    const acRows = await db
      .insert(milestoneAcs)
      .values([
        { memexId, milestoneId: started.id, seq: 1, statement: "Owners can see progress", channel: "rest_ui" },
        {
          memexId,
          milestoneId: started.id,
          seq: 2,
          statement: "Agents can read the plan",
          channel: "mcp",
          acceptedBy: "Owner Fixture",
          acceptedAt: after(STARTED_AT, 3),
        },
      ])
      .returning({ id: milestoneAcs.id, statement: milestoneAcs.statement });
    const originalPlan: MilestoneOriginalPlan = {
      targetDate: "2026-10-30",
      specs: [startedSpecs.build!, startedSpecs.verify!, startedSpecs.doneAfter!, left],
      acs: [acRows[0]!],
    };
    await db
      .update(milestones)
      .set({ originalPlan })
      .where(sql`${milestones.documentId} = ${started.id}`);
    await db.insert(milestoneAssignees).values({ milestoneId: started.id, userId: assigneeIds[0]!, memexId });
    await db.insert(docSections).values([
      { memexId, docId: started.id, sectionType: "goals", title: "Design goals", content: "second", seq: 1, position: 2 },
      { memexId, docId: started.id, sectionType: "problem", title: "Problem space", content: "first", seq: 2, position: 1 },
      {
        memexId,
        docId: started.id,
        sectionType: "use-cases",
        title: "Gone",
        content: "deleted",
        seq: 3,
        position: 3,
        status: "deleted",
      },
    ]);
    await insertEvents(memexId, started, 13, before(NOW, 2));

    planned = await insertMilestone(memexId, { rankKey: "y", stage: "plan", targetDate: "2026-11-01" });
    const p = [
      await insertSpec(memexId, { status: "build", boardKey: "Y1" }),
      await insertSpec(memexId, { status: "verify", boardKey: "Y2" }),
      await insertSpec(memexId, { status: "specify", boardKey: "Y3" }),
      await insertSpec(memexId, { status: "done", boardKey: "Y4", statusChangedAt: before(NOW, 1) }),
    ];
    await tagSpecs(memexId, planned.tagId, p.map((s) => s.id));
    await insertEvents(memexId, planned, 4, before(NOW, 1));
  });

  it("returns the need: sections in display order without deleted ones, and the references", async () => {
    tagAc(AC(6));
    const m = (await getMilestone(memexA, started.id, { now: NOW }))!;
    expect(m.handle).toBe(started.handle);
    expect(m.sections.map((s) => s.title)).toEqual(["Problem space", "Design goals"]);
    expect(m.references).toEqual([
      { kind: "link", label: "Prototype", url: "https://example.test/p", note: "v3" },
    ]);
    expect(m.owner).toMatchObject({ userId: ownerId, name: "Owner Fixture" });
    expect(m.assignees.map((a) => a.userId)).toEqual([assigneeIds[0]]);
    expect(m.tag.id).toBe(started.tagId);
  });

  it("returns the milestone ACs in seq order with their ac-N handles and acceptance", async () => {
    tagAc(AC(6));
    const m = (await getMilestone(memexA, started.id, { now: NOW }))!;
    expect(m.acs.map((a) => [a.handle, a.statement, a.acceptedAt !== null])).toEqual([
      ["ac-1", "Owners can see progress", false],
      ["ac-2", "Agents can read the plan", true],
    ]);
  });

  it("returns the member Specs in board order (board_key bytes, then id) — compareBoardOrder's order", async () => {
    tagAc(AC(6));
    tagAc(AC(14));
    const m = (await getMilestone(memexA, started.id, { now: NOW }))!;
    const expected = [...m.specs].sort(compareBoardOrder).map((s) => s.handle);
    expect(m.specs.map((s) => s.handle)).toEqual(expected);
    expect(m.specs[0]!.handle).toBe(startedSpecs.doneBefore!.handle);
    expect(m.specs.map((s) => s.phase)).toEqual(["done", "verify", "done", expect.any(String), expect.any(String)]);
    const flagged = m.specs.filter((s) => s.doneBeforeStart);
    expect(flagged.map((s) => s.handle)).toEqual([startedSpecs.doneBefore!.handle]);
    expect(flagged[0]!.note).toBe(DONE_BEFORE_START_TEXT);
    expect(m.specs.filter((s) => !s.doneBeforeStart).every((s) => s.note === null)).toBe(true);
  });

  it("computes the facts: Specs done without the done-before-start Spec, ACs accepted, scope and target", async () => {
    tagAc(AC(6));
    tagAc(AC(14));
    tagAc(AC(19));
    const m = (await getMilestone(memexA, started.id, { now: NOW }))!;
    expect(m.facts.specsDone).toEqual({
      done: 1,
      total: 4,
      doneEarlier: 1,
      inVerify: 1,
      inBuild: 1,
      notStarted: 1,
      text: "1/4",
      breakdown: "1 in Verify · 1 in Build · 1 not started · 1 done earlier, not counted",
    });
    expect(m.facts.acsAccepted).toEqual({ accepted: 1, total: 2, text: "1/2" });
    // Counted members now: build, verify, doneAfter, joinedLater. The plan held build,
    // verify, doneAfter and `left`: one joined, one left.
    expect(m.facts.scope).toEqual({
      specCount: 4,
      joined: 1,
      left: 1,
      text: "+1 / −1 against the original plan",
    });
    expect(m.facts.target).toEqual({
      targetDate: "2026-10-18",
      daysToTarget: -2,
      daysText: "Overdue by 2 days",
      label: "Due 18 Oct",
    });
    expect(m.statusText).toBe("Overdue by 2 days");
    expect(m.planWarning).toBeNull();
    expect(m.startBlockers).toEqual([]);
  });

  it("returns the original plan with its recorded date, Spec count, AC count and target — never bare", async () => {
    tagAc(AC(6));
    const m = (await getMilestone(memexA, started.id, { now: NOW }))!;
    expect(m.originalPlan).toMatchObject({
      recordedAt: STARTED_AT,
      specCount: 4,
      acCount: 1,
      targetDate: "2026-10-30",
      text: "Original plan · recorded 10 Oct 2026, when the milestone started · 4 Specs · 1 AC · target 30 Oct 2026",
    });
    expect(m.originalPlan!.specs.map((s) => s.handle)).toContain(startedSpecs.build!.handle);
  });

  it("in Plan: the warning counts Specs in Build or Verify, Done Specs are flagged, there is no plan or scope yet", async () => {
    tagAc(AC(13));
    tagAc(AC(14));
    const m = (await getMilestone(memexA, planned.id, { now: NOW }))!;
    expect(m.stage).toBe("plan");
    expect(m.planWarning).toEqual({
      count: 2,
      text: "2 Specs are already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.",
    });
    // In Plan every Done Spec is Done before the milestone started.
    expect(m.specs.filter((s) => s.doneBeforeStart).map((s) => s.phase)).toEqual(["done"]);
    expect(m.facts.specsDone).toMatchObject({ done: 0, total: 3, doneEarlier: 1 });
    expect(m.originalPlan).toBeNull();
    expect(m.facts.scope).toBeNull();
    expect(m.statusText).toBe("Ready to start");
    expect(m.startBlockers).toEqual([]);
    expect(m.facts.target.daysText).toBe("12 days to target");
  });

  it("renders the same status text as the list for the same milestone at the same moment", async () => {
    tagAc(AC(19));
    for (const at of [NOW, new Date("2026-10-18T23:59:00Z"), new Date("2026-10-19T00:00:30Z")]) {
      const row = (await listMilestones(memexA, { now: at })).find((r) => r.id === started.id)!;
      const one = (await getMilestone(memexA, started.id, { now: at }))!;
      expect(one.statusText).toBe(row.statusText);
      expect(one.facts.target.label).toBe(row.targetLabel);
    }
  });

  it("returns the latest 10 history events, newest first, and how many more there are", async () => {
    tagAc(AC(25));
    const m = (await getMilestone(memexA, started.id, { now: NOW }))!;
    expect(MILESTONE_HISTORY_LATEST).toBe(10);
    expect(m.history.events).toHaveLength(10);
    expect(m.history.events.map((e) => (e.toValue as { seq: number }).seq)).toEqual([
      13, 12, 11, 10, 9, 8, 7, 6, 5, 4,
    ]);
    expect(m.history.total).toBe(13);
    expect(m.history.remaining).toBe(3);
    const small = (await getMilestone(memexA, planned.id, { now: NOW }))!;
    expect(small.history).toMatchObject({ total: 4, remaining: 0 });
    expect(small.history.events).toHaveLength(4);
  });

  it("is null for an unknown id, an id that is not a UUID, and another Memex's milestone (std-7)", async () => {
    tagAc(AC(6));
    expect(await getMilestone(memexA, "00000000-0000-4000-8000-0000000000aa", { now: NOW })).toBeNull();
    expect(await getMilestone(memexB, started.id, { now: NOW })).toBeNull();
    // Not a 22P02 from the uuid cast: a malformed id is simply not a milestone.
    for (const bad of ["ms-1", "", "not-a-uuid", `${started.id}x`]) {
      expect(await getMilestone(memexA, bad, { now: NOW })).toBeNull();
    }
  });

  it("reads the whole page on ONE pooled connection, in a fixed number of statements", async () => {
    tagAc(AC(6));
    // A page read must not take the pool: its reads run one after another on one
    // connection, and how many there are does not depend on the milestone's size.
    const big = await countStatements(() => getMilestone(memexA, started.id, { now: NOW }));
    const small = await countStatements(() => getMilestone(memexA, planned.id, { now: NOW }));
    expect(big.result).not.toBeNull();
    expect(big.checkouts).toBe(1);
    expect(small.checkouts).toBe(1);
    expect(big.statements).toBe(small.statements);
    expect(big.statements).toBeLessThanOrEqual(6);
  });

  it("decides done-before-start at database precision, identically on the list and the page", async () => {
    tagAc(AC(14));
    tagAc(AC(19));
    // Done 200 µs before Start, inside the same millisecond: a JS Date comparison sees the
    // two as equal and would count the Spec; the database sees it as earlier. One SQL
    // predicate decides it for both reads, so they cannot disagree.
    const ms = await insertMilestone(memexA, {
      rankKey: "w",
      stage: "in_progress",
      targetDate: "2026-11-30",
      startedAt: new Date("2026-10-10T09:00:00.000Z"),
      originalPlan: { targetDate: "2026-11-30", specs: [], acs: [] },
    });
    await db
      .update(milestones)
      .set({ startedAt: sql`'2026-10-10 09:00:00.000400+00'::timestamptz` })
      .where(sql`${milestones.documentId} = ${ms.id}`);
    const spec = await insertSpec(memexA, { status: "done", boardKey: "WW1" });
    await db
      .update(documents)
      .set({ statusChangedAt: sql`'2026-10-10 09:00:00.000200+00'::timestamptz` })
      .where(sql`${documents.id} = ${spec.id}`);
    await tagSpecs(memexA, ms.tagId, [spec.id]);

    const row = (await listMilestones(memexA, { now: NOW })).find((r) => r.id === ms.id)!;
    const one = (await getMilestone(memexA, ms.id, { now: NOW }))!;
    expect(row.specsDone).toEqual({ done: 0, total: 0, doneEarlier: 1 });
    expect(one.specs[0]!.doneBeforeStart).toBe(true);
    expect(one.facts.specsDone).toMatchObject({ done: 0, total: 0, doneEarlier: 1 });

    // The exported predicate t-6's Start builds the original plan with: the same Spec is
    // not counted at a Start 200 µs after it was Done, and is counted (Done during the
    // milestone) at a Start 100 µs before.
    const countedAt = async (startedAt: string) => {
      const [r] = await db
        .select({ counted: specCountedSql(documents, sql`${startedAt}::timestamptz`) })
        .from(documents)
        .where(sql`${documents.id} = ${spec.id}`);
      return r!.counted;
    };
    expect(await countedAt("2026-10-10 09:00:00.000400+00")).toBe(false);
    expect(await countedAt("2026-10-10 09:00:00.000100+00")).toBe(true);
  });

  it("names what Start still needs, Spec first", async () => {
    tagAc(AC(6));
    const bare = await insertMilestone(memexA, { rankKey: "z" });
    const m = (await getMilestone(memexA, bare.id, { now: NOW }))!;
    expect(m.startBlockers).toEqual(["Add at least one Spec", "Set a target date"]);
    expect(m.statusText).toBe("No Specs yet");
    expect(m.facts.target).toEqual({ targetDate: null, daysToTarget: null, daysText: null, label: "No date" });
  });
});

// ── history paging ──────────────────────────────────────────────────────────

describe("listMilestoneHistory — newest first, paged, bounded (dec-9 point 5)", () => {
  let ms: MilestoneFixture;

  beforeAll(async () => {
    ms = await insertMilestone(memexA, { rankKey: "zz" });
    await insertEvents(memexA, ms, 23, before(NOW, 3));
  });

  const seqs = (events: Array<{ toValue: unknown }>) =>
    events.map((e) => (e.toValue as { seq: number }).seq);

  it("pages newest first with no gap or overlap between pages", async () => {
    tagAc(AC(25));
    const p1 = await listMilestoneHistory(memexA, ms.id, { page: 1, pageSize: 10 });
    const p2 = await listMilestoneHistory(memexA, ms.id, { page: 2, pageSize: 10 });
    const p3 = await listMilestoneHistory(memexA, ms.id, { page: 3, pageSize: 10 });
    expect(seqs(p1.events)).toEqual([23, 22, 21, 20, 19, 18, 17, 16, 15, 14]);
    expect(seqs(p2.events)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(seqs(p3.events)).toEqual([3, 2, 1]);
    expect(p1).toMatchObject({ page: 1, pageSize: 10, total: 23, pageCount: 3, hasMore: true });
    expect(p3).toMatchObject({ page: 3, hasMore: false });
    const past = await listMilestoneHistory(memexA, ms.id, { page: 4, pageSize: 10 });
    expect(past.events).toEqual([]);
    expect(past.total).toBe(23);
  });

  it("carries who, when and how on every event", async () => {
    tagAc(AC(25));
    const p = await listMilestoneHistory(memexA, ms.id);
    expect(p.events[0]).toMatchObject({
      kind: "target_changed",
      milestoneHandle: ms.handle,
      actorName: "Fixture Person",
      channel: "rest_ui",
      reason: null,
    });
    expect(p.events[0]!.createdAt).toBeInstanceOf(Date);
  });

  it("bounds the page size and refuses a page that is not a positive integer", async () => {
    tagAc(AC(25));
    const big = await listMilestoneHistory(memexA, ms.id, { page: 1, pageSize: 10_000 });
    expect(big.pageSize).toBe(MILESTONE_HISTORY_PAGE_SIZE_MAX);
    expect(big.events).toHaveLength(23);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) {
      await expect(listMilestoneHistory(memexA, ms.id, { page: bad })).rejects.toBeInstanceOf(ValidationError);
      await expect(listMilestoneHistory(memexA, ms.id, { pageSize: bad })).rejects.toBeInstanceOf(ValidationError);
    }
  });

  it("caps the page so its OFFSET can never overflow, and reads a far page as empty", async () => {
    tagAc(AC(25));
    const far = await listMilestoneHistory(memexA, ms.id, {
      page: Number.MAX_SAFE_INTEGER,
      pageSize: MILESTONE_HISTORY_PAGE_SIZE_MAX,
    });
    expect(far.events).toEqual([]);
    expect(far.total).toBe(23);
    expect(far.hasMore).toBe(false);
    expect(Number.isSafeInteger((far.page - 1) * far.pageSize)).toBe(true);
    expect(far.page).toBeLessThan(Number.MAX_SAFE_INTEGER);
  });

  it("returns an empty page, not an error, for a milestone id that is not a UUID", async () => {
    tagAc(AC(25));
    for (const bad of ["ms-1", "", "not-a-uuid"]) {
      expect(await listMilestoneHistory(memexA, bad)).toMatchObject({ events: [], total: 0, hasMore: false });
    }
  });

  it("returns nothing for another Memex's milestone", async () => {
    tagAc(AC(25));
    const p = await listMilestoneHistory(memexB, ms.id);
    expect(p).toMatchObject({ events: [], total: 0, hasMore: false });
  });
});
