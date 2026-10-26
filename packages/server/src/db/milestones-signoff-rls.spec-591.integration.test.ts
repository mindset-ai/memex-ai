import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import {
  documents,
  memexes,
  milestoneAcEvidence,
  milestoneAcSpecs,
  milestoneAcs,
  milestones,
  tags,
} from "./schema.js";
import { RLS_TENANT_TABLES } from "./rls-tables.js";
import { makeTestMemex } from "../services/test-helpers.js";

// spec-591 t-1 — RLS on the two sign-off tables (std-36: ENABLE, never FORCE, the
// memex_id isolation policy, listed in RLS_TENANT_TABLES), modelled on
// milestones-rls.spec-590.integration.test.ts.
//
// `db` connects as the table owner, which bypasses RLS. So a second connection AS a
// NOSUPERUSER / NOBYPASSRLS role is opened to see the policies bite. Every identifier is
// worker-unique (std-37).

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-15";

const TABLES = ["milestone_ac_specs", "milestone_ac_evidence"] as const;
type SignoffTable = (typeof TABLES)[number];

const worker = process.env.VITEST_POOL_ID ?? "0";
const runId = `${worker}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
// Roles are CLUSTER-wide, and parallel worktrees share one cluster, so the name carries
// this run's id, not just the worker slot (std-37).
const RLS_ROLE = `ms_signoff_rls_${runId.replace(/[^a-z0-9]/g, "_")}`;
const RLS_PASS = "ms_signoff_rls_test_only";

let restrictedSql: postgres.Sql;
let restrictedUrl: string;
const memexIds: string[] = [];

/** One milestone AC with a covering Spec and an evidence note, all in `memexId`. */
async function seed(memexId: string): Promise<void> {
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle: "ms-1", title: "rls fixture", docType: "milestone" })
    .returning({ id: documents.id });
  const [spec] = await db
    .insert(documents)
    .values({ memexId, handle: "spec-1", title: "rls fixture spec", docType: "spec" })
    .returning({ id: documents.id });
  const [tag] = await db
    .insert(tags)
    .values({ memexId, scope: "milestone", value: `signoff-rls-${runId}` })
    .returning({ id: tags.id });
  await db.insert(milestones).values({ documentId: doc.id, memexId, tagId: tag.id, rankKey: "V" });
  const [ac] = await db
    .insert(milestoneAcs)
    .values({ memexId, milestoneId: doc.id, seq: 1, statement: "s", channel: "rest_ui" })
    .returning({ id: milestoneAcs.id });
  await db.insert(milestoneAcSpecs).values({ memexId, milestoneAcId: ac.id, specId: spec.id, channel: "rest_ui" });
  await db.insert(milestoneAcEvidence).values({ memexId, milestoneAcId: ac.id, body: "PR #1", channel: "rest_ui" });
}

/**
 * The memex_ids `table` shows the restricted role, with app.memex_id set (or not). The
 * no-tenant read runs on a FRESH connection, for the reason milestones-rls.spec-590
 * explains (a session that once set the GUC reads '' rather than NULL).
 */
async function visibleMemexIds(table: SignoffTable, guc: string | null): Promise<string[]> {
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

  const a = await makeTestMemex("ms-signoff-rls-a");
  const b = await makeTestMemex("ms-signoff-rls-b");
  memexIds.push(a, b);
  await seed(a);
  await seed(b);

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
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
});

describe.each(TABLES)("spec-591: RLS on %s", (table) => {
  it("is ENABLEd, never FORCEd, with the memex_id isolation policy", async () => {
    tagAc(AC_15);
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
    tagAc(AC_15);
    expect(RLS_TENANT_TABLES.has(table)).toBe(true);
  });

  it("is granted to memex_app", async () => {
    tagAc(AC_15);
    const grants = (await db.execute(sql`
      SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'memex_app' AND table_name = ${table}`)) as unknown as Array<{ privilege_type: string }>;
    expect(new Set(grants.map((g) => g.privilege_type))).toEqual(new Set(["SELECT", "INSERT", "UPDATE", "DELETE"]));
  });

  it("shows the restricted role nothing without a tenant, and only its own Memex's rows with one", async () => {
    tagAc(AC_15);
    const [a, b] = memexIds;
    expect(await visibleMemexIds(table, null)).toEqual([]);
    const asA = await visibleMemexIds(table, a);
    expect(asA.length).toBeGreaterThan(0);
    expect(new Set(asA)).toEqual(new Set([a]));
    expect(new Set(await visibleMemexIds(table, b))).toEqual(new Set([b]));
  });

  it("refuses a write into another Memex (WITH CHECK)", async () => {
    tagAc(AC_15);
    const [a, b] = memexIds;
    await expect(
      restrictedSql.begin(async (tx) => {
        await tx.unsafe("SELECT set_config('app.memex_id', $1, true)", [a]);
        await tx.unsafe(`UPDATE ${table} SET memex_id = $1 WHERE memex_id = $2`, [b, a]);
      }),
    ).rejects.toThrow(/row-level security/);
  });
});
