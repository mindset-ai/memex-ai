// spec-622 t-2 (ac-10, ac-5) — test_events and its partitions are owned by the NOLOGIN
// maintenance role `test_events_owner` (migration 0180), which can do the partition work and
// nothing else. Since review fix C1 (migration 0181) new partitions live in the schema
// `test_events_partitions`, and the role has no CREATE on `public`.
//
// Runs in the restricted project (vitest.rls.config.ts): the Drizzle singleton is
// `memex_app`, so the std-36 assertions about the request-path role are made AS that role.
// The rest needs an owner connection — only the owner can create the temporary LOGIN role
// standing in for the job's identity — so it uses MEMEX_TEST_OWNER_DATABASE_URL, the
// worker clone's owner URL recorded by vitest.rls.worker-db.setup.ts.
//
// THE JOB IDENTITY. A per-worker-unique LOGIN role (std-37: roles are cluster-wide, and
// every worker of every worktree shares this cluster), made a member of test_events_owner
// exactly as the job's Cloud SQL user will be (t-6). It is neither superuser nor the
// migration user, so only the role's own grants are in play. It acts the way the maintenance
// script does: `SET ROLE test_events_owner`, then DDL. It is dropped in afterAll.
//
// ⚠ WHAT "THE MIGRATION USER CAN STILL ALTER test_events" CAN AND CANNOT PROVE HERE. The
// local migration user is a superuser, so ALTER succeeds whatever 0180 did. The assertion
// that carries weight is therefore the membership row itself — INHERIT TRUE and SET TRUE
// granted to the migrating user — which is what lets Cloud SQL's non-superuser `postgres`
// keep ALTERing (and owner-bypassing RLS on) a table it no longer owns.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql as dsql } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-622";
const AC_10 = `${SPEC}/acs/ac-10`;
const AC_5 = `${SPEC}/acs/ac-5`;

const MAINTENANCE_ROLE = "test_events_owner";
const PART_SCHEMA = "test_events_partitions";
// A range no real partition will reach (the horizon is 60 days), so the member's partitions
// can never overlap one the migration or the maintenance script made.
const FAR_FROM = "2999-01-01T00:00:00Z";
const FAR_TO = "2999-01-02T00:00:00Z";
const FAR_ATTACH_FROM = "2999-01-02T00:00:00Z";
const FAR_ATTACH_TO = "2999-01-03T00:00:00Z";
const FAR_APP_FROM = "2999-01-03T00:00:00Z";
const FAR_APP_TO = "2999-01-04T00:00:00Z";
const FAR_PART = `${PART_SCHEMA}.test_events_s622_member`;
const FAR_ATTACHED = `${PART_SCHEMA}.test_events_s622_attached`;
const FAR_APP = `${PART_SCHEMA}.test_events_s622_app`;
const PUBLIC_PROBE = "public.test_events_s622_public_probe";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0181 = resolve(HERE, "../../drizzle/0181_spec622_partition_schema.sql");

const ownerUrl = process.env.MEMEX_TEST_OWNER_DATABASE_URL;
const memberRole = `s622_te_member_w${(process.env.VITEST_POOL_ID ?? "0").replace(/\D/g, "")}_${randomBytes(4).toString("hex")}`;
const memberPassword = randomBytes(16).toString("hex");

let owner: postgres.Sql;
let member: postgres.Sql;

/** The Postgres error code a statement fails with, or undefined if it succeeds. */
async function codeOf(conn: postgres.Sql, statement: string): Promise<string | undefined> {
  try {
    await conn.unsafe(statement);
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
}

/** Run `fn` as the maintenance role on the member connection, always resetting afterwards. */
async function asMaintenanceRole<T>(fn: () => Promise<T>): Promise<T> {
  await member.unsafe(`SET ROLE ${MAINTENANCE_ROLE}`);
  try {
    return await fn();
  } finally {
    await member.unsafe(`RESET ROLE`);
  }
}

beforeAll(async () => {
  if (!ownerUrl) throw new Error("MEMEX_TEST_OWNER_DATABASE_URL is not set — vitest.rls.worker-db.setup.ts records it");
  owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  // Identifier and password are generated above from hex only; CREATE ROLE cannot take
  // parameters.
  await owner.unsafe(`CREATE ROLE ${memberRole} LOGIN PASSWORD '${memberPassword}'`);
  await owner.unsafe(`GRANT ${MAINTENANCE_ROLE} TO ${memberRole}`);
  const url = new URL(ownerUrl);
  url.username = memberRole;
  url.password = memberPassword;
  member = postgres(url.toString(), { max: 1, onnotice: () => {} });
});

afterAll(async () => {
  await member?.end({ timeout: 5 });
  if (owner) {
    await owner.unsafe(`DROP TABLE IF EXISTS ${FAR_PART}, ${FAR_ATTACHED}, ${FAR_APP}, ${PUBLIC_PROBE}`);
    await owner.unsafe(`DROP FUNCTION IF EXISTS public.s622_public_probe()`);
    // DROP OWNED clears any privilege the role picked up in this database; the role itself
    // was only ever used here.
    await owner.unsafe(`DROP OWNED BY ${memberRole}`).catch(() => {});
    await owner.unsafe(`DROP ROLE IF EXISTS ${memberRole}`);
    await owner.end({ timeout: 5 });
  }
});

describe("spec-622 ac-10 — ownership after the migration", () => {
  it("is a NOLOGIN role with no elevated attributes", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const [role] = await owner`
      SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
      FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE}
    `;
    expect(role).toEqual({
      rolcanlogin: false,
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
    });
  });

  it("owns test_events and every partition, and no other table", async () => {
    tagAc(AC_10);
    const [{ parentOwner }] = await owner`
      SELECT relowner::regrole::text AS "parentOwner" FROM pg_class WHERE oid = 'public.test_events'::regclass
    `;
    expect(parentOwner).toBe(MAINTENANCE_ROLE);

    const partitions = await owner`
      SELECT c.relname::text AS name, c.relowner::regrole::text AS owner
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.test_events'::regclass
    `;
    // A scan of nothing would pass the ownership check below vacuously.
    expect(partitions.length).toBeGreaterThan(30);
    expect(partitions.filter((p) => p.owner !== MAINTENANCE_ROLE)).toEqual([]);

    const others = await owner`
      SELECT c.relname::text AS name
      FROM pg_class c
      WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND c.oid <> 'public.test_events'::regclass
        AND c.oid NOT IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = 'public.test_events'::regclass)
    `;
    expect(others).toEqual([]);
  });

  it("leaves the RLS posture and memex_app's grants on test_events as they were", async () => {
    tagAc(AC_10);
    const [rel] = await owner`
      SELECT relforcerowsecurity AS forced,
             has_table_privilege('memex_app', 'public.test_events', 'INSERT') AS ins,
             has_table_privilege('memex_app', 'public.test_events', 'SELECT') AS sel
      FROM pg_class WHERE oid = 'public.test_events'::regclass
    `;
    // ENABLE, never FORCE [per std-36]: FORCE would subject the owner — now the maintenance
    // role — to RLS, and every catalogue-driven DDL it runs would still work, but any read it
    // made of rows would silently see none.
    expect(rel).toEqual({ forced: false, ins: true, sel: true });
  });
});

describe("spec-622 ac-10 / ac-5 — the job identity can do the partition work, in its own schema", () => {
  it("creates a partition in test_events_partitions (owned by the maintenance role), detaches it concurrently and drops it", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    await asMaintenanceRole(async () => {
      await member.unsafe(
        `CREATE TABLE ${FAR_PART} PARTITION OF public.test_events FOR VALUES FROM ('${FAR_FROM}') TO ('${FAR_TO}')`,
      );
      const [{ owner: partOwner, schema }] = await member`
        SELECT c.relowner::regrole::text AS owner, n.nspname::text AS schema
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid = ${FAR_PART}::regclass
      `;
      expect({ partOwner, schema }).toEqual({ partOwner: MAINTENANCE_ROLE, schema: PART_SCHEMA });

      // CONCURRENTLY is what the maintenance script runs; it cannot be inside a transaction,
      // and postgres.js unsafe() outside begin() autocommits.
      await member.unsafe(`ALTER TABLE public.test_events DETACH PARTITION ${FAR_PART} CONCURRENTLY`);
      await member.unsafe(`DROP TABLE ${FAR_PART}`);
      const gone = await member`SELECT to_regclass(${FAR_PART}) AS r`;
      expect(gone[0].r).toBeNull();
    });
  });

  it("creates a partition the way the script does — a standalone table in test_events_partitions, then ATTACH", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    await asMaintenanceRole(async () => {
      await member.begin(async (tx) => {
        await tx.unsafe(`CREATE TABLE ${FAR_ATTACHED} (LIKE public.test_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
        await tx.unsafe(
          `ALTER TABLE public.test_events ATTACH PARTITION ${FAR_ATTACHED} FOR VALUES FROM ('${FAR_ATTACH_FROM}') TO ('${FAR_ATTACH_TO}')`,
        );
      });
      const attached = await member`
        SELECT 1 FROM pg_inherits WHERE inhrelid = ${FAR_ATTACHED}::regclass AND inhparent = 'public.test_events'::regclass
      `;
      expect(attached).toHaveLength(1);
      await member.unsafe(`ALTER TABLE public.test_events DETACH PARTITION ${FAR_ATTACHED} CONCURRENTLY`);
      await member.unsafe(`DROP TABLE ${FAR_ATTACHED}`);
    });
  });

  it("memex_app inserts and reads through the parent when the row lands in a test_events_partitions partition", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    await asMaintenanceRole(() =>
      member.unsafe(
        `CREATE TABLE ${FAR_APP} PARTITION OF public.test_events FOR VALUES FROM ('${FAR_APP_FROM}') TO ('${FAR_APP_TO}')`,
      ),
    );
    try {
      // memex_app holds nothing on the schema (asserted below); privileges are checked on the
      // parent, so the emission path is unaffected by where the partition lives.
      const [row] = (await db.execute(dsql`
        INSERT INTO public.test_events (subject_ref, memex_id, status, created_at)
        VALUES ('s622/rls-app', gen_random_uuid(), 'pass', '2999-01-03T12:00:00Z')
        RETURNING tableoid::regclass::text AS landed
      `)) as unknown as Array<{ landed: string }>;
      expect(row.landed).toBe(FAR_APP);
      const read = (await db.execute(dsql`
        SELECT count(*)::int AS n FROM public.test_events
        WHERE subject_ref = 's622/rls-app' AND created_at >= '2999-01-03T00:00:00Z' AND created_at < '2999-01-04T00:00:00Z'
      `)) as unknown as Array<{ n: number }>;
      expect(read[0].n).toBe(1);
      const [priv] = (await db.execute(dsql`
        SELECT has_schema_privilege('memex_app', ${PART_SCHEMA}, 'USAGE') AS usage,
               has_schema_privilege('memex_app', ${PART_SCHEMA}, 'CREATE') AS "create"
      `)) as unknown as Array<{ usage: boolean; create: boolean }>;
      expect(priv).toEqual({ usage: false, create: false });
    } finally {
      await asMaintenanceRole(async () => {
        await member.unsafe(`ALTER TABLE public.test_events DETACH PARTITION ${FAR_APP} CONCURRENTLY`);
        await member.unsafe(`DROP TABLE ${FAR_APP}`);
      });
    }
  });
});

describe("spec-622 ac-10 / ac-5 — the schema privileges the role holds, and no more (review fix C1)", () => {
  it("can no longer CREATE anything in public — neither a table nor a function", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    await asMaintenanceRole(async () => {
      expect(await codeOf(member, `CREATE TABLE ${PUBLIC_PROBE} (LIKE public.test_events)`)).toBe("42501");
      expect(
        await codeOf(member, `CREATE FUNCTION public.s622_public_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'`),
      ).toBe("42501");
    });
  });

  it("needs CREATE on test_events_partitions to make a partition — refused without it, even owning the parent", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    // Schema ACLs are per-database: this changes only this worker's clone, and the grant is
    // put back in `finally`.
    await owner.unsafe(`REVOKE CREATE ON SCHEMA ${PART_SCHEMA} FROM ${MAINTENANCE_ROLE}`);
    try {
      await asMaintenanceRole(async () => {
        expect(
          await codeOf(
            member,
            `CREATE TABLE ${FAR_PART} PARTITION OF public.test_events FOR VALUES FROM ('${FAR_FROM}') TO ('${FAR_TO}')`,
          ),
        ).toBe("42501"); // permission denied for schema test_events_partitions
        expect(await codeOf(member, `CREATE TABLE ${FAR_ATTACHED} (LIKE public.test_events)`)).toBe("42501");
      });
    } finally {
      await owner.unsafe(`GRANT CREATE ON SCHEMA ${PART_SCHEMA} TO ${MAINTENANCE_ROLE}`);
    }
  });

  it("holds exactly USAGE and CREATE on test_events_partitions, nothing on public, and no database privilege", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const grants = await owner`
      SELECT n.nspname::text AS schema, a.privilege_type AS priv
      FROM pg_namespace n, aclexplode(n.nspacl) a
      WHERE n.nspname IN ('public', ${PART_SCHEMA})
        AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
      ORDER BY 1, 2
    `;
    expect(grants.map((g) => `${g.schema}:${g.priv}`)).toEqual([`${PART_SCHEMA}:CREATE`, `${PART_SCHEMA}:USAGE`]);
    const [{ n }] = await owner`
      SELECT count(*)::int AS n
      FROM pg_database d, aclexplode(d.datacl) a
      WHERE d.datname = current_database()
        AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
    `;
    expect(n).toBe(0);
  });

  it("test_events_partitions is owned by the migration user and closed to PUBLIC", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const [schema] = await owner`
      SELECT nspowner::regrole::text AS owner,
             EXISTS (SELECT 1 FROM aclexplode(nspacl) a WHERE a.grantee = 0) AS "publicHasAny"
      FROM pg_namespace WHERE nspname = ${PART_SCHEMA}
    `;
    const [{ me }] = await owner`SELECT current_user::text AS me`;
    expect(schema).toEqual({ owner: me, publicHasAny: false });
  });
});

describe("spec-622 ac-10 / ac-5 — the job identity can change nothing else", () => {
  // Every statement below is refused at the privilege check (42501), before any row is
  // considered, so `WHERE false` keeps a wrongly-permitted statement from changing data
  // while still proving the right was there.
  const REFUSED = [
    ["ALTER another table", `ALTER TABLE public.documents ADD COLUMN s622_probe integer`],
    ["DROP another table", `DROP TABLE public.memexes`],
    ["INSERT into another table", `INSERT INTO public.memexes SELECT * FROM public.memexes WHERE false`],
    ["UPDATE another table", `UPDATE public.documents SET title = title WHERE false`],
    ["DELETE from another table", `DELETE FROM public.namespaces WHERE false`],
    ["READ another table", `SELECT 1 FROM public.documents LIMIT 1`],
  ] as const;

  for (const asRole of [MAINTENANCE_ROLE, null] as const) {
    const who = asRole ? "after SET ROLE test_events_owner" : "as its own login";
    for (const [label, statement] of REFUSED) {
      it(`refuses: ${label} (${who})`, async () => {
        tagAc(AC_10);
        tagAc(AC_5);
        if (asRole) await member.unsafe(`SET ROLE ${asRole}`);
        try {
          expect(await codeOf(member, statement)).toBe("42501");
        } finally {
          await member.unsafe(`RESET ROLE`);
        }
      });
    }
  }
});

describe("spec-622 ac-10 / ac-5 — the request-path role is untouched [per std-36]", () => {
  it("runs this suite as memex_app", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const [row] = (await db.execute(dsql`SELECT current_user::text AS who`)) as unknown as Array<{ who: string }>;
    expect(row.who).toBe("memex_app");
  });

  it("memex_app is not a member of the maintenance role and cannot SET ROLE to it", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const [row] = (await db.execute(dsql`
      SELECT pg_has_role('memex_app', ${MAINTENANCE_ROLE}, 'MEMBER') AS member
    `)) as unknown as Array<{ member: boolean }>;
    expect(row.member).toBe(false);

    let code: string | undefined;
    try {
      await db.execute(dsql.raw(`SET ROLE ${MAINTENANCE_ROLE}`));
    } catch (err) {
      code = (err as { cause?: { code?: string } }).cause?.code;
    }
    expect(code).toBe("42501");
  });

  it("memex_app owns no tables", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const [row] = (await db.execute(dsql`
      SELECT count(*)::int AS n FROM pg_class
      WHERE relowner = 'memex_app'::regrole AND relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    `)) as unknown as Array<{ n: number }>;
    expect(row.n).toBe(0);
  });
});

describe("spec-622 ac-10 / ac-5 — 0181's role-graph guard (review fix M-2)", () => {
  // The guard block, exactly as the migration runs it — extracted between its markers so the
  // test can never drift from the file.
  const migration = readFileSync(MIGRATION_0181, "utf8");
  const guard = /-- spec-622-m2-guard:begin\r?\n([\s\S]*?)\r?\n-- spec-622-m2-guard:end/.exec(migration)?.[1];

  /** Run the guard inside a transaction after `setup`, then roll everything back. */
  async function guardOutcome(setup?: string): Promise<{ code?: string; message?: string }> {
    let outcome: { code?: string; message?: string } = {};
    await owner
      .begin(async (tx) => {
        if (setup) await tx.unsafe(setup);
        await tx.unsafe(guard as string).catch((err: { code?: string; message?: string }) => {
          outcome = { code: err.code, message: err.message };
        });
        throw new Error("rollback");
      })
      .catch(() => {});
    return outcome;
  }

  it("finds its own block in the migration (a guard that extracts nothing proves nothing)", () => {
    tagAc(AC_10);
    expect(guard).toMatch(/DO \$\$/);
    expect(guard).toMatch(/RAISE EXCEPTION/);
  });

  it("passes on the role graph 0180 built: test_events_owner is a member of no role", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const rows = await owner`
      SELECT 1 FROM pg_auth_members
      WHERE member = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
    `;
    expect(rows).toHaveLength(0);
    expect(await guardOutcome()).toEqual({});
  });

  it("raises when test_events_owner has been made a member of another role", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const outcome = await guardOutcome(`GRANT pg_read_all_data TO ${MAINTENANCE_ROLE}`);
    expect(outcome.code).toBe("P0001");
    expect(outcome.message).toMatch(/test_events_owner is a member of other roles \(pg_read_all_data\)/);
  });

  it("raises when memex_app has been made a member of test_events_owner", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    const outcome = await guardOutcome(`GRANT ${MAINTENANCE_ROLE} TO memex_app`);
    expect(outcome.code).toBe("P0001");
    expect(outcome.message).toMatch(/memex_app is a member of test_events_owner/);
  });
});

describe("spec-622 ac-10 — the migration user can still ALTER test_events", () => {
  it("holds the maintenance role WITH INHERIT TRUE, SET TRUE", async () => {
    tagAc(AC_10);
    const rows = await owner`
      SELECT m.inherit_option, m.set_option
      FROM pg_auth_members m
      WHERE m.roleid = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
        AND m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)
    `;
    expect(rows.some((r) => r.inherit_option === true && r.set_option === true)).toBe(true);
  });

  it("runs an ALTER TABLE on test_events", async () => {
    tagAc(AC_10);
    // A no-op ALTER (resets the per-column statistics target to the default). See the header:
    // locally this passes on superuser alone; the membership test above is the load-bearing one.
    expect(await codeOf(owner, `ALTER TABLE public.test_events ALTER COLUMN actor SET STATISTICS -1`)).toBeUndefined();
  });
});
