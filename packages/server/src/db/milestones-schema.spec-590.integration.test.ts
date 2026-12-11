import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import {
  documents,
  memexes,
  milestoneAcs,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  tags,
  users,
  MILESTONE_AC_STATUSES,
  MILESTONE_EVENT_KINDS,
  MILESTONE_STAGES,
  type MilestoneEventInsert,
  type MilestoneOriginalPlan,
} from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { sweepActivityLog } from "../services/activity-log-sweep.js";

// spec-590 t-3 — the milestone schema: migration 0166 (milestones, milestone_assignees,
// milestone_acs, milestone_events) and 0167 (the two memexes settings), dec-9..dec-12.
//
// The worker DB is already migrated, so these tests read and write the real result.
// The revert is proven inside a transaction that is always rolled back, so the worker
// DB is left as it was. RLS isolation lives in milestones-rls.spec-590.integration.test.ts.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-590";
const AC_21 = `${SPEC}/acs/ac-21`;
const AC_22 = `${SPEC}/acs/ac-22`;
const AC_27 = `${SPEC}/acs/ac-27`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const DRIZZLE = resolve(__dirname, "../../drizzle");
const TABLES_MIGRATION = "0166_spec590_milestones.sql";
const TABLES_REVERT = "reverts/0166_spec590_milestones.revert.sql";
const SETTINGS_MIGRATION = "0167_spec590_memex_milestone_settings.sql";
const SETTINGS_REVERT = "reverts/0167_spec590_memex_milestone_settings.revert.sql";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type PgErr = { code?: string; constraint_name?: string };

/** The pg error behind a drizzle error (drizzle wraps it in `cause`). */
function pgError(err: unknown): PgErr {
  const e = err as { cause?: PgErr } & PgErr;
  return e?.cause ?? e;
}

async function expectPgError(op: Promise<unknown>, expected: PgErr): Promise<void> {
  const err = await op.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected ${JSON.stringify(expected)}`).not.toBeNull();
  expect(pgError(err)).toMatchObject(expected);
}

class Rollback extends Error {}

async function inRolledBackTx(body: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    })
    .catch((err) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

const readDrizzle = (relPath: string) => readFileSync(resolve(DRIZZLE, relPath), "utf8").replace(/\r\n/g, "\n");

/** A file's statements, split the way apply-hand-migrations.mjs splits them. */
function statements(relPath: string): string[] {
  return readDrizzle(relPath)
    .split("--> statement-breakpoint")
    .map((s) =>
      s
        .split("\n")
        .filter((l) => !l.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

/** A revert file's body, without its BEGIN / COMMIT, to run inside a test transaction. */
const revertBody = (relPath: string) =>
  readDrizzle(relPath)
    .replace(/^\s*BEGIN\s*;/im, "")
    .replace(/COMMIT\s*;\s*$/im, "");

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
let seq = 0;
const memexIds: string[] = [];
const userIds: string[] = [];

async function newUser(label: string): Promise<string> {
  seq += 1;
  const [row] = await db
    .insert(users)
    .values({ email: `ms-schema-${label}-${runId}-${seq}@example.com`, name: `Fixture ${label}` })
    .returning({ id: users.id });
  userIds.push(row.id);
  return row.id;
}

async function newDoc(memexId: string, docType: "milestone" | "spec"): Promise<{ id: string; handle: string }> {
  seq += 1;
  const handle = `${docType === "spec" ? "spec" : "ms"}-${8000 + seq}`;
  const [row] = await db
    .insert(documents)
    .values({ memexId, handle, title: `fixture ${handle}`, docType })
    .returning({ id: documents.id, handle: documents.handle });
  return row;
}

async function newTag(memexId: string): Promise<string> {
  seq += 1;
  const [row] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `fixture-${runId}-${seq}` })
    .returning({ id: tags.id });
  return row.id;
}

/** A milestone in Plan: its documents row, a fresh tag, and the milestones row. */
async function newMilestone(memexId: string): Promise<{ id: string; handle: string; tagId: string }> {
  const doc = await newDoc(memexId, "milestone");
  const tagId = await newTag(memexId);
  await db.insert(milestones).values({ documentId: doc.id, memexId, tagId, rankKey: "V" });
  return { id: doc.id, handle: doc.handle, tagId };
}

/** A minimal valid milestone_events row for `m`, with overrides. */
function event(
  memexId: string,
  m: { id: string; handle: string },
  extra: Partial<MilestoneEventInsert> = {},
): MilestoneEventInsert {
  return { memexId, milestoneId: m.id, milestoneHandle: m.handle, kind: "created", channel: "server", ...extra };
}

const PLAN: MilestoneOriginalPlan = { targetDate: "2026-12-01", specs: [], acs: [] };

let memexId: string;
let otherMemexId: string;

beforeAll(async () => {
  memexId = await makeTestMemex("ms-schema");
  otherMemexId = await makeTestMemex("ms-schema-b");
  memexIds.push(memexId, otherMemexId);
});

afterAll(async () => {
  if (memexIds.length > 0) {
    await db.delete(milestoneEvents).where(inArray(milestoneEvents.memexId, memexIds)).catch(() => {});
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
  if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
});

// ── milestones (dec-11, dec-12) ───────────────────────────────────────────────

describe("spec-590 ac-27: milestones — 1:1 with documents, tag binding, stage, plan and target", () => {
  it("a milestone row defaults to stage plan with no plan, no target and an empty reference list", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const [row] = await db.select().from(milestones).where(eq(milestones.documentId, m.id));
    expect(row).toMatchObject({ stage: "plan", startedAt: null, originalPlan: null, targetDate: null, references: [] });
  });

  it("document_id is the primary key: a second row for the same document is refused", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const otherTag = await newTag(memexId);
    await expectPgError(
      db.insert(milestones).values({ documentId: m.id, memexId, tagId: otherTag, rankKey: "W" }),
      { code: "23505", constraint_name: "milestones_pkey" },
    );
  });

  it("a milestone's Memex must be its document's Memex", async () => {
    tagAc(AC_27);
    const doc = await newDoc(memexId, "milestone");
    const tagId = await newTag(otherMemexId);
    await expectPgError(
      db.insert(milestones).values({ documentId: doc.id, memexId: otherMemexId, tagId, rankKey: "V" }),
      { code: "23503", constraint_name: "milestones_document_id_memex_id_documents_fk" },
    );
  });

  it("tag_id is UNIQUE: two milestones cannot bind one tag", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const doc = await newDoc(memexId, "milestone");
    await expectPgError(
      db.insert(milestones).values({ documentId: doc.id, memexId, tagId: m.tagId, rankKey: "W" }),
      { code: "23505", constraint_name: "milestones_tag_id_unique" },
    );
  });

  it("deleting a bound tag is refused (ON DELETE RESTRICT); an unbound tag still deletes", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    // Postgres reports a RESTRICT refusal as foreign_key_violation (23503).
    await expectPgError(db.delete(tags).where(eq(tags.id, m.tagId)), {
      code: "23503",
      constraint_name: "milestones_tag_id_tags_id_fk",
    });
    // RESTRICT ('r'), not NO ACTION ('a').
    const [fk] = (await db.execute(sql`
      SELECT confdeltype FROM pg_constraint WHERE conname = 'milestones_tag_id_tags_id_fk'`)) as unknown as Array<{
      confdeltype: string;
    }>;
    expect(fk.confdeltype).toBe("r");
    const unbound = await newTag(memexId);
    await db.delete(tags).where(eq(tags.id, unbound));
    expect(await db.select().from(tags).where(eq(tags.id, unbound))).toHaveLength(0);
  });

  it("stage is a closed CHECK of plan | in_progress (spec-591's 0171 adds sign_off | done)", async () => {
    tagAc(AC_27);
    expect([...MILESTONE_STAGES]).toEqual(["plan", "in_progress", "sign_off", "done"]);
    const m = await newMilestone(memexId);
    await expectPgError(
      db.update(milestones).set({ stage: "shipped" as never }).where(eq(milestones.documentId, m.id)),
      { code: "23514", constraint_name: "milestones_stage_valid" },
    );
  });

  it("original_plan is set exactly when started_at is", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const where = eq(milestones.documentId, m.id);
    const check = { code: "23514", constraint_name: "milestones_original_plan_iff_started" };
    await expectPgError(
      db.update(milestones).set({ startedAt: new Date(), targetDate: "2026-12-01" }).where(where),
      check,
    );
    await expectPgError(db.update(milestones).set({ originalPlan: PLAN }).where(where), check);
  });

  it("a started milestone must have a target date; with one, Start's single write lands", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const where = eq(milestones.documentId, m.id);
    await expectPgError(
      db.update(milestones).set({ startedAt: new Date(), originalPlan: PLAN, stage: "in_progress" }).where(where),
      { code: "23514", constraint_name: "milestones_target_date_once_started" },
    );
    await db
      .update(milestones)
      .set({ startedAt: new Date(), originalPlan: PLAN, stage: "in_progress", targetDate: "2026-12-01" })
      .where(where);
    // Once started the target can change but not be cleared (dec-6).
    await db.update(milestones).set({ targetDate: "2027-01-15" }).where(where);
    await expectPgError(db.update(milestones).set({ targetDate: null }).where(where), {
      code: "23514",
      constraint_name: "milestones_target_date_once_started",
    });
    const [row] = await db.select().from(milestones).where(where);
    expect(row.targetDate).toBe("2027-01-15");
    expect(row.originalPlan).toEqual(PLAN);
  });

  it("rank_key is text COLLATE \"C\" in the board-key grammar, indexed with memex_id", async () => {
    tagAc(AC_27);
    const [col] = (await db.execute(sql`
      SELECT collation_name, is_nullable FROM information_schema.columns
       WHERE table_name = 'milestones' AND column_name = 'rank_key'`)) as unknown as Array<{
      collation_name: string;
      is_nullable: string;
    }>;
    expect(col).toEqual({ collation_name: "C", is_nullable: "NO" });
    const m = await newMilestone(memexId);
    await expectPgError(
      db.update(milestones).set({ rankKey: "V0" }).where(eq(milestones.documentId, m.id)),
      { code: "23514", constraint_name: "milestones_rank_key_valid" },
    );
    const [idx] = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'milestones_memex_id_rank_key_idx'`)) as unknown as Array<{
      indexdef: string;
    }>;
    expect(idx.indexdef).toMatch(/\(memex_id, rank_key\)/);
  });

  it("owner_user_id is SET NULL when the user is deleted", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const owner = await newUser("owner");
    await db.update(milestones).set({ ownerUserId: owner }).where(eq(milestones.documentId, m.id));
    await db.delete(users).where(eq(users.id, owner));
    const [row] = await db.select().from(milestones).where(eq(milestones.documentId, m.id));
    expect(row.ownerUserId).toBeNull();
  });

  it("deleting the documents row cascades to the milestone, its assignees and ACs; its events keep their row and tenant", async () => {
    tagAc(AC_27);
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    const assignee = await newUser("assignee");
    await db.insert(milestoneAssignees).values({ milestoneId: m.id, userId: assignee, memexId });
    await db.insert(milestoneAcs).values({ memexId, milestoneId: m.id, seq: 1, statement: "s", channel: "mcp" });
    const [ev] = await db.insert(milestoneEvents).values(event(memexId, m)).returning({ id: milestoneEvents.id });

    await db.delete(documents).where(eq(documents.id, m.id));

    expect(await db.select().from(milestones).where(eq(milestones.documentId, m.id))).toHaveLength(0);
    expect(await db.select().from(milestoneAssignees).where(eq(milestoneAssignees.milestoneId, m.id))).toHaveLength(0);
    expect(await db.select().from(milestoneAcs).where(eq(milestoneAcs.milestoneId, m.id))).toHaveLength(0);
    const [kept] = await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, ev.id));
    // SET NULL (milestone_id) only: the tenant and the handle snapshot survive.
    expect(kept).toMatchObject({ milestoneId: null, memexId, milestoneHandle: m.handle, kind: "created" });
  });
});

// ── tenant consistency of the child tables ────────────────────────────────────

describe("spec-590: a child row's Memex must be its milestone's Memex", () => {
  it("milestone_assignees, milestone_acs and milestone_events refuse a mismatched memex_id", async () => {
    tagAc(AC_27);
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    const u = await newUser("cross");
    await expectPgError(
      db.insert(milestoneAssignees).values({ milestoneId: m.id, userId: u, memexId: otherMemexId }),
      { code: "23503", constraint_name: "milestone_assignees_milestone_memex_fk" },
    );
    await expectPgError(
      db.insert(milestoneAcs).values({ memexId: otherMemexId, milestoneId: m.id, seq: 1, statement: "s", channel: "mcp" }),
      { code: "23503", constraint_name: "milestone_acs_milestone_memex_fk" },
    );
    await expectPgError(db.insert(milestoneEvents).values(event(otherMemexId, m)), {
      code: "23503",
      constraint_name: "milestone_events_milestone_memex_fk",
    });
  });
});

// ── milestone_assignees ──────────────────────────────────────────────────────

describe("spec-590 ac-27: milestone_assignees — one row per (milestone, user)", () => {
  it("a user is assigned to a milestone at most once; added_at defaults to now", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    const u = await newUser("assignee");
    await db.insert(milestoneAssignees).values({ milestoneId: m.id, userId: u, memexId });
    await expectPgError(db.insert(milestoneAssignees).values({ milestoneId: m.id, userId: u, memexId }), {
      code: "23505",
      constraint_name: "milestone_assignees_pkey",
    });
    const [row] = await db.select().from(milestoneAssignees).where(eq(milestoneAssignees.milestoneId, m.id));
    expect(row.addedAt).toBeInstanceOf(Date);
  });
});

// ── milestone_acs (dec-10) ───────────────────────────────────────────────────

describe("spec-590: milestone_acs — per-milestone seq, closed status, std-32 columns", () => {
  it("seq is unique per milestone, not across milestones", async () => {
    tagAc(AC_27);
    const a = await newMilestone(memexId);
    const b = await newMilestone(memexId);
    await db.insert(milestoneAcs).values({ memexId, milestoneId: a.id, seq: 1, statement: "a1", channel: "rest_ui" });
    await db.insert(milestoneAcs).values({ memexId, milestoneId: b.id, seq: 1, statement: "b1", channel: "rest_ui" });
    await expectPgError(
      db.insert(milestoneAcs).values({ memexId, milestoneId: a.id, seq: 1, statement: "dup", channel: "rest_ui" }),
      { code: "23505", constraint_name: "milestone_acs_milestone_id_seq_unique" },
    );
  });

  it("status defaults to active and is a closed CHECK; acceptance columns start empty", async () => {
    tagAc(AC_27);
    // spec-608 dec-2 (0178) adds `removed`; its own schema test pins the removal shape.
    expect([...MILESTONE_AC_STATUSES]).toEqual(["active", "removed"]);
    const m = await newMilestone(memexId);
    const [row] = await db
      .insert(milestoneAcs)
      .values({ memexId, milestoneId: m.id, seq: 1, statement: "s", channel: "mcp" })
      .returning();
    expect(row).toMatchObject({ status: "active", acceptedBy: null, acceptedAt: null, note: null });
    await expectPgError(
      db.update(milestoneAcs).set({ status: "verified" as never }).where(eq(milestoneAcs.id, row.id)),
      { code: "23514", constraint_name: "milestone_acs_status_valid" },
    );
  });

  it("channel is NOT NULL and CHECKed against the std-32 vocabulary", async () => {
    tagAc(AC_27);
    const m = await newMilestone(memexId);
    await expectPgError(
      db.insert(milestoneAcs).values({ memexId, milestoneId: m.id, seq: 1, statement: "s", channel: "slack" }),
      { code: "23514", constraint_name: "milestone_acs_channel_valid" },
    );
    await expectPgError(
      db.execute(sql`INSERT INTO milestone_acs (memex_id, milestone_id, seq, statement)
                     VALUES (${memexId}, ${m.id}, 2, 's')`),
      { code: "23502" },
    );
  });
});

// ── milestone_events (dec-9) ─────────────────────────────────────────────────

describe("spec-590 ac-22: milestone_events — the durable history contract", () => {
  it("carries the std-32 contract columns and both handle snapshots", async () => {
    tagAc(AC_22);
    const cols = (await db.execute(sql`
      SELECT column_name, is_nullable FROM information_schema.columns
       WHERE table_name = 'milestone_events'`)) as unknown as Array<{ column_name: string; is_nullable: string }>;
    const byName = new Map(cols.map((c) => [c.column_name, c.is_nullable]));
    for (const c of [
      "actor_user_id",
      "actor_name",
      "channel",
      "created_at",
      "milestone_id",
      "milestone_handle",
      "spec_id",
      "spec_handle",
      "from_value",
      "to_value",
      "reason",
    ]) {
      expect(byName.has(c), c).toBe(true);
    }
    expect(byName.get("channel")).toBe("NO");
    expect(byName.get("created_at")).toBe("NO");
    expect(byName.get("milestone_handle")).toBe("NO");
    expect(byName.get("milestone_id")).toBe("YES");
    expect(byName.get("reason")).toBe("YES");
  });

  it("kind is a closed CHECK of the ten day-one kinds (spec-591's 0171 appends five, spec-592's 0175 three, spec-608 / spec-599's 0178 three)", async () => {
    tagAc(AC_22);
    expect([...MILESTONE_EVENT_KINDS].slice(0, 10)).toEqual([
      "created",
      "started",
      "stage_changed",
      "spec_joined",
      "spec_left",
      "rank_changed",
      "target_changed",
      "owner_changed",
      "assignees_changed",
      "archived",
    ]);
    const m = await newMilestone(memexId);
    await db
      .insert(milestoneEvents)
      // A reason on every row: spec-592's 0175 refuses a reasonless paused / unpaused row.
      .values(MILESTONE_EVENT_KINDS.map((kind) => event(memexId, m, { kind, specHandle: "spec-1", reason: "fixture" })));
    await expectPgError(db.insert(milestoneEvents).values(event(memexId, m, { kind: "spec_wont_do" as never })), {
      code: "23514",
      constraint_name: "milestone_events_kind_valid",
    });
    // The CHECK in the database is the TS list, value for value.
    const [def] = (await db.execute(sql`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname = 'milestone_events_kind_valid'`)) as unknown as Array<{ def: string }>;
    const inDb = [...def.def.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort();
    expect(inDb).toEqual([...MILESTONE_EVENT_KINDS].sort());
  });

  it("a scope change names its Spec; other kinds need not", async () => {
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    for (const kind of ["spec_joined", "spec_left"] as const) {
      await expectPgError(db.insert(milestoneEvents).values(event(memexId, m, { kind })), {
        code: "23514",
        constraint_name: "milestone_events_scope_change_names_its_spec",
      });
    }
    await db.insert(milestoneEvents).values(event(memexId, m, { kind: "rank_changed" }));
  });

  it("reason is NULL or non-blank", async () => {
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    await expectPgError(db.insert(milestoneEvents).values(event(memexId, m, { reason: "   " })), {
      code: "23514",
      constraint_name: "milestone_events_reason_not_blank",
    });
    await db.insert(milestoneEvents).values(event(memexId, m, { reason: null }));
  });

  it("milestone_handle is NOT NULL", async () => {
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    await expectPgError(
      db.execute(sql`INSERT INTO milestone_events (memex_id, milestone_id, kind, channel)
                     VALUES (${memexId}, ${m.id}, 'created', 'server')`),
      { code: "23502" },
    );
  });

  it("channel is CHECKed against the std-32 vocabulary", async () => {
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    await expectPgError(db.insert(milestoneEvents).values(event(memexId, m, { channel: "email" })), {
      code: "23514",
      constraint_name: "milestone_events_channel_valid",
    });
  });

  it("spec_id and actor_user_id are SET NULL; the handle and name snapshots still read", async () => {
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    const spec = await newDoc(memexId, "spec");
    const actor = await newUser("actor");
    const [ev] = await db
      .insert(milestoneEvents)
      .values(
        event(memexId, m, {
          specId: spec.id,
          specHandle: spec.handle,
          kind: "spec_joined",
          actorUserId: actor,
          actorName: "Fixture actor",
          channel: "mcp",
          reason: "fits the need",
          toValue: { position: 3 },
        }),
      )
      .returning({ id: milestoneEvents.id });

    await db.delete(documents).where(eq(documents.id, spec.id));
    await db.delete(users).where(eq(users.id, actor));

    const [row] = await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, ev.id));
    expect(row).toMatchObject({
      milestoneId: m.id,
      specId: null,
      specHandle: spec.handle,
      actorUserId: null,
      actorName: "Fixture actor",
      reason: "fits the need",
      toValue: { position: 3 },
    });
  });

  it("is indexed on (milestone_id, created_at) and on (memex_id, created_at)", async () => {
    tagAc(AC_22);
    const idx = (await db.execute(sql`
      SELECT indexname, indexdef FROM pg_indexes
       WHERE indexname IN ('milestone_events_milestone_id_created_at_idx', 'milestone_events_memex_id_created_at_idx')
       ORDER BY indexname`)) as unknown as Array<{ indexname: string; indexdef: string }>;
    expect(idx).toHaveLength(2);
    expect(idx[0].indexdef).toMatch(/\(memex_id, created_at\)/);
    expect(idx[1].indexdef).toMatch(/\(milestone_id, created_at\)/);
  });

  it("is not touched by the activity_log retention sweep", async () => {
    tagAc(AC_22);
    const m = await newMilestone(memexId);
    const old = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    const [ev] = await db
      .insert(milestoneEvents)
      .values(event(memexId, m, { createdAt: old }))
      .returning({ id: milestoneEvents.id });

    await sweepActivityLog(30);

    expect(await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, ev.id))).toHaveLength(1);
    // And by construction: the sweep's only DELETE targets activity_log.
    const source = readFileSync(resolve(__dirname, "../services/activity-log-sweep.ts"), "utf8");
    const targets = [...source.matchAll(/DELETE FROM\s+([a-z_]+)/gi)].map((x) => x[1]);
    expect(targets.length).toBeGreaterThan(0);
    expect(new Set(targets)).toEqual(new Set(["activity_log"]));
  });
});

// ── memexes settings (dec-11) ────────────────────────────────────────────────

describe("spec-590 ac-27: memexes.milestones_enabled and milestone_tag_group", () => {
  it("a new Memex has Milestones off and the tag group 'milestone'", async () => {
    tagAc(AC_27);
    const [row] = await db
      .select({ enabled: memexes.milestonesEnabled, group: memexes.milestoneTagGroup })
      .from(memexes)
      .where(eq(memexes.id, memexId));
    expect(row).toEqual({ enabled: false, group: "milestone" });
  });

  it("both columns are NOT NULL with constant defaults", async () => {
    tagAc(AC_27);
    const cols = (await db.execute(sql`
      SELECT column_name, is_nullable, column_default FROM information_schema.columns
       WHERE table_name = 'memexes' AND column_name IN ('milestones_enabled', 'milestone_tag_group')
       ORDER BY column_name`)) as unknown as Array<{ column_name: string; is_nullable: string; column_default: string }>;
    expect(cols).toEqual([
      { column_name: "milestone_tag_group", is_nullable: "NO", column_default: "'milestone'::text" },
      { column_name: "milestones_enabled", is_nullable: "NO", column_default: "false" },
    ]);
  });
});

// ── the migration files and their reverts (std-39) ────────────────────────────

describe("spec-590: migrations 0166 + 0167 and their reverts", () => {
  it("each file bounds its lock waits before its first statement, as does each revert", () => {
    tagAc(AC_27);
    for (const file of [TABLES_MIGRATION, SETTINGS_MIGRATION]) {
      expect(statements(file)[0], file).toMatch(/^SET LOCAL lock_timeout = '5s';$/);
      expect(readDrizzle(file), file).toMatch(/STD-39, LOCK PROFILE/);
    }
    for (const file of [TABLES_REVERT, SETTINGS_REVERT]) {
      expect(readDrizzle(file), file).toMatch(/BEGIN;\n+SET LOCAL lock_timeout = '5s';/);
    }
  });

  it("the ACCESS EXCLUSIVE on memexes is in a file that holds no other lock", () => {
    tagAc(AC_27);
    // 0166 never alters memexes (it only references it), and 0167 alters nothing else.
    expect(statements(TABLES_MIGRATION).filter((s) => /ALTER TABLE\s+"?memexes"?/i.test(s))).toEqual([]);
    const settings = statements(SETTINGS_MIGRATION).slice(1);
    expect(settings).toHaveLength(2);
    for (const s of settings) expect(s).toMatch(/^ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS/);
  });

  it("revert 0167 then 0166 removes both columns and all four tables, and the migrations then re-apply cleanly", async () => {
    tagAc(AC_27);
    tagAc(AC_22);
    const tables = sql`
      SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('milestones', 'milestone_assignees', 'milestone_acs', 'milestone_events')`;
    const columns = sql`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'memexes' AND column_name IN ('milestones_enabled', 'milestone_tag_group')`;
    await inRolledBackTx(async (tx) => {
      // spec-591's 0171 / 0172 sit on top (0171's tables reference milestone_acs), so their
      // reverts run first, newest first, as an operator would.
      // spec-692's 0225 sits on top of those (its count tables reference milestone_acs).
      await tx.execute(sql.raw(revertBody("reverts/0225_spec692_outcome_events.revert.sql")));
      await tx.execute(sql.raw(revertBody("reverts/0172_spec591_issue_resolution_reason.revert.sql")));
      await tx.execute(sql.raw(revertBody("reverts/0171_spec591_milestone_signoff.revert.sql")));
      await tx.execute(sql.raw(revertBody(SETTINGS_REVERT)));
      await tx.execute(sql.raw(revertBody(TABLES_REVERT)));
      expect(await tx.execute(tables)).toHaveLength(0);
      expect(await tx.execute(columns)).toHaveLength(0);
      for (const file of [TABLES_MIGRATION, SETTINGS_MIGRATION]) {
        for (const stmt of statements(file)) await tx.execute(sql.raw(stmt));
      }
      expect(await tx.execute(tables)).toHaveLength(4);
      expect(await tx.execute(columns)).toHaveLength(2);
      const policies = (await tx.execute(sql`
        SELECT tablename FROM pg_policies WHERE policyname LIKE 'milestone%\\_memex\\_isolation'`)) as unknown as unknown[];
      expect(policies).toHaveLength(4);
    });
  });
});

// ── licence (std-25, dec-8) ──────────────────────────────────────────────────

describe("spec-590 ac-21: no file t-3 adds or changes carries the .ee. marker", () => {
  it("the migrations, reverts, schema, RLS list and tests are all fair-code paths", () => {
    tagAc(AC_21);
    const files = [
      `packages/server/drizzle/${TABLES_MIGRATION}`,
      `packages/server/drizzle/${TABLES_REVERT}`,
      `packages/server/drizzle/${SETTINGS_MIGRATION}`,
      `packages/server/drizzle/${SETTINGS_REVERT}`,
      "packages/server/src/db/schema.ts",
      "packages/server/src/db/rls-tables.ts",
      "packages/server/src/db/milestones-schema.spec-590.integration.test.ts",
      "packages/server/src/db/milestones-rls.spec-590.integration.test.ts",
    ];
    const repoRoot = resolve(__dirname, "../../../..");
    for (const f of files) {
      expect(f, f).not.toMatch(/(^|[/.])ee([/.]|$)/);
      expect(() => readFileSync(resolve(repoRoot, f)), `${f} exists`).not.toThrow();
    }
  });
});
