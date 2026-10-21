import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import postgres from "postgres";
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
} from "./schema.js";
import { RLS_TENANT_TABLES } from "./rls-tables.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-590 t-3 — RLS on the four milestone tables (std-36: ENABLE, never FORCE, the
// memex_id isolation policy, listed in RLS_TENANT_TABLES).
//
// `db` connects as the table owner, which bypasses RLS. So, as the spec-448 RLS test
// does, a second connection AS a NOSUPERUSER / NOBYPASSRLS role is opened to see the
// policies bite. Every identifier is worker-unique (std-37).

const SPEC = "mindset-prod/memex-building-itself/specs/spec-590";
const AC_22 = `${SPEC}/acs/ac-22`;
const AC_27 = `${SPEC}/acs/ac-27`;

const TABLES = ["milestones", "milestone_assignees", "milestone_acs", "milestone_events"] as const;
type MilestoneTable = (typeof TABLES)[number];
const acsFor = (table: MilestoneTable) => (table === "milestone_events" ? [AC_22] : [AC_27]);

const worker = process.env.VITEST_POOL_ID ?? "0";
const runId = `${worker}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
// Roles are CLUSTER-wide, and parallel worktrees share one cluster, so the name carries
// this run's id, not just the worker slot (std-37).
const RLS_ROLE = `ms_rls_${runId.replace(/[^a-z0-9]/g, "_")}`;
const RLS_PASS = "ms_rls_test_only";

let restrictedSql: postgres.Sql;
let restrictedUrl: string;
const memexIds: string[] = [];
let userId: string;

/** One milestone with an assignee, an AC and an event, all in `memexId`. */
async function seedMilestone(memexId: string, n: number): Promise<void> {
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle: `ms-${n}`, title: `rls fixture ${n}`, docType: "milestone" })
    .returning({ id: documents.id });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `rls-${runId}-${n}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc.id, memexId, tagId: tag.id, rankKey: "V" });
  await db.insert(milestoneAssignees).values({ milestoneId: doc.id, userId, memexId });
  await db.insert(milestoneAcs).values({ memexId, milestoneId: doc.id, seq: 1, statement: "s", channel: "rest_ui" });
  await db
    .insert(milestoneEvents)
    .values({ memexId, milestoneId: doc.id, milestoneHandle: `ms-${n}`, kind: "created", channel: "rest_ui" });
}

/**
 * The memex_ids `table` shows the restricted role, with app.memex_id set (or not).
 *
 * The no-tenant read runs on a FRESH connection. Once a session has set the GUC, a
 * later read without it sees '' rather than NULL, and the planner may evaluate the
 * policy's `::uuid` cast before its nullif guard (quals are ordered by cost), raising
 * 22P02 instead of denying. Every *_memex_isolation policy shares that shape (0149);
 * this test proves isolation, not that edge, so it starts each no-tenant read clean.
 */
async function visibleMemexIds(table: MilestoneTable, guc: string | null): Promise<string[]> {
  const read = async (client: postgres.Sql) =>
    (await client.begin(async (tx) => {
      if (guc) await tx.unsafe("SELECT set_config('app.memex_id', $1, true)", [guc]);
      return tx.unsafe(`SELECT memex_id::text AS memex_id FROM ${table}`);
    })) as unknown as Array<{ memex_id: string }>;
  if (guc) return (await read(restrictedSql)).map((r) => r.memex_id);
  const fresh = postgres(restrictedUrl, { max: 1, onnotice: () => {} });
  try {
    return (await read(fresh)).map((r) => r.memex_id);
  } finally {
    await fresh.end({ timeout: 5 });
  }
}

beforeAll(async () => {
  await db.execute(sql.raw(`DROP OWNED BY ${RLS_ROLE} CASCADE`)).catch(() => {});
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${RLS_ROLE}`));
  await db.execute(
    sql.raw(
      `CREATE ROLE ${RLS_ROLE} LOGIN PASSWORD '${RLS_PASS}'` +
        ` NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    ),
  );
  await db.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${RLS_ROLE}`));
  await db.execute(sql.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${RLS_ROLE}`));

  const a = await makeTestMemex("ms-rls-a");
  const b = await makeTestMemex("ms-rls-b");
  memexIds.push(a, b);
  const [u] = await db
    .insert(users)
    .values({ email: `ms-rls-${runId}@example.com` })
    .returning({ id: users.id });
  userId = u.id;
  await seedMilestone(a, 1);
  await seedMilestone(b, 1);

  const url = new URL(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/memex");
  url.username = RLS_ROLE;
  url.password = RLS_PASS;
  restrictedUrl = url.toString();
  restrictedSql = postgres(restrictedUrl, { max: 1, onnotice: () => {} });
});

afterAll(async () => {
  await restrictedSql?.end({ timeout: 5 });
  await db.execute(sql.raw(`DROP OWNED BY ${RLS_ROLE} CASCADE`)).catch(() => {});
  await db.execute(sql.raw(`DROP ROLE IF EXISTS ${RLS_ROLE}`)).catch(() => {});
  if (memexIds.length > 0) {
    await db.delete(milestoneEvents).where(inArray(milestoneEvents.memexId, memexIds)).catch(() => {});
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
  if (userId) await db.execute(sql`DELETE FROM users WHERE id = ${userId}`).catch(() => {});
});

describe.each(TABLES)("spec-590: RLS on %s", (table) => {
  it("is ENABLEd, never FORCEd, with the memex_id isolation policy", async () => {
    acsFor(table).forEach((ac) => tagAc(ac));
    const [rel] = (await db.execute(sql`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname = ${table} AND relnamespace = 'public'::regnamespace`)) as unknown as Array<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>;
    expect(rel).toEqual({ relrowsecurity: true, relforcerowsecurity: false });
    const policies = (await db.execute(sql`
      SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE tablename = ${table}`)) as unknown as Array<{
      policyname: string;
      cmd: string;
      qual: string;
      with_check: string;
    }>;
    expect(policies).toHaveLength(1);
    expect(policies[0].policyname).toBe(`${table}_memex_isolation`);
    expect(policies[0].cmd).toBe("ALL");
    expect(policies[0].qual).toContain("app.memex_id");
    expect(policies[0].with_check).toContain("app.memex_id");
  });

  it("is listed in RLS_TENANT_TABLES", () => {
    acsFor(table).forEach((ac) => tagAc(ac));
    expect(RLS_TENANT_TABLES.has(table)).toBe(true);
  });

  it("shows the restricted role nothing without a tenant, and only its own Memex's rows with one", async () => {
    acsFor(table).forEach((ac) => tagAc(ac));
    const [a, b] = memexIds;
    expect(await visibleMemexIds(table, null)).toEqual([]);
    const asA = await visibleMemexIds(table, a);
    expect(asA.length).toBeGreaterThan(0);
    expect(new Set(asA)).toEqual(new Set([a]));
    const asB = await visibleMemexIds(table, b);
    expect(new Set(asB)).toEqual(new Set([b]));
  });

  it("refuses a write into another Memex (WITH CHECK)", async () => {
    acsFor(table).forEach((ac) => tagAc(ac));
    const [a, b] = memexIds;
    // A row-moving UPDATE is the write every table supports with no other fixtures:
    // as tenant A, try to relabel A's rows as B's.
    await expect(
      restrictedSql.begin(async (tx) => {
        await tx.unsafe("SELECT set_config('app.memex_id', $1, true)", [a]);
        await tx.unsafe(`UPDATE ${table} SET memex_id = $1 WHERE memex_id = $2`, [b, a]);
      }),
    ).rejects.toThrow(/row-level security/);
  });
});
