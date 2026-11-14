// spec-622 t-2 (ac-10, ac-5) — test_events and its partitions are owned by the NOLOGIN
// maintenance role `test_events_owner` (migration 0180), which can do the partition work and
// nothing else.
//
// Runs in the restricted project (vitest.rls.config.ts): the Drizzle singleton is
// `memex_app`, so the std-36 assertions about the request-path role are made AS that role.
// The rest needs an owner connection — only the owner can create the temporary LOGIN role
// standing in for the job's identity — so it uses MEMEX_TEST_OWNER_DATABASE_URL, the
// worker clone's owner URL recorded by vitest.rls.worker-db.setup.ts.
//
// THE JOB IDENTITY. A per-worker-unique LOGIN role (std-37: roles are cluster-wide, and
// every worker of every worktree shares this cluster), made a member of test_events_owner
// exactly as the job's Cloud SQL user will be (t-6). It acts the way the maintenance script
// does: `SET ROLE test_events_owner`, then DDL. It is dropped in afterAll.
//
// ⚠ WHAT "THE MIGRATION USER CAN STILL ALTER test_events" CAN AND CANNOT PROVE HERE. The
// local migration user is a superuser, so ALTER succeeds whatever 0180 did. The assertion
// that carries weight is therefore the membership row itself — INHERIT TRUE and SET TRUE
// granted to the migrating user — which is what lets Cloud SQL's non-superuser `postgres`
// keep ALTERing (and owner-bypassing RLS on) a table it no longer owns.

import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql as dsql } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-622";
const AC_10 = `${SPEC}/acs/ac-10`;
const AC_5 = `${SPEC}/acs/ac-5`;

const MAINTENANCE_ROLE = "test_events_owner";
// A range no real partition will reach (the horizon is 60 days), so the member's partition
// can never overlap one the migration or the maintenance script made.
const FAR_FROM = "2999-01-01T00:00:00Z";
const FAR_TO = "2999-01-02T00:00:00Z";
const FAR_ATTACH_FROM = "2999-01-02T00:00:00Z";
const FAR_ATTACH_TO = "2999-01-03T00:00:00Z";
const FAR_PART = "test_events_s622_member";
const FAR_ATTACHED = "test_events_s622_attached";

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
    await owner.unsafe(`DROP TABLE IF EXISTS ${FAR_PART}, ${FAR_ATTACHED}`);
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
      SELECT relowner::regrole::text AS "parentOwner" FROM pg_class WHERE oid = 'test_events'::regclass
    `;
    expect(parentOwner).toBe(MAINTENANCE_ROLE);

    const partitions = await owner`
      SELECT c.relname::text AS name, c.relowner::regrole::text AS owner
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'test_events'::regclass
    `;
    // A scan of nothing would pass the ownership check below vacuously.
    expect(partitions.length).toBeGreaterThan(30);
    expect(partitions.filter((p) => p.owner !== MAINTENANCE_ROLE)).toEqual([]);

    const others = await owner`
      SELECT c.relname::text AS name
      FROM pg_class c
      WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND c.oid <> 'test_events'::regclass
        AND c.oid NOT IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = 'test_events'::regclass)
    `;
    expect(others).toEqual([]);
  });

  it("leaves the RLS posture and memex_app's grants on test_events as they were", async () => {
    tagAc(AC_10);
    const [rel] = await owner`
      SELECT relforcerowsecurity AS forced,
             has_table_privilege('memex_app', 'test_events', 'INSERT') AS ins,
             has_table_privilege('memex_app', 'test_events', 'SELECT') AS sel
      FROM pg_class WHERE oid = 'test_events'::regclass
    `;
    // ENABLE, never FORCE [per std-36]: FORCE would subject the owner — now the maintenance
    // role — to RLS, and every catalogue-driven DDL it runs would still work, but any read it
    // made of rows would silently see none.
    expect(rel).toEqual({ forced: false, ins: true, sel: true });
  });
});

describe("spec-622 ac-10 / ac-5 — the job identity can do the partition work", () => {
  it("creates a partition (owned by the maintenance role), detaches it concurrently and drops it", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    await member.unsafe(`SET ROLE ${MAINTENANCE_ROLE}`);
    try {
      await member.unsafe(
        `CREATE TABLE ${FAR_PART} PARTITION OF test_events FOR VALUES FROM ('${FAR_FROM}') TO ('${FAR_TO}')`,
      );
      const [{ owner: partOwner }] = await member`
        SELECT relowner::regrole::text AS owner FROM pg_class WHERE relname = ${FAR_PART}
      `;
      expect(partOwner).toBe(MAINTENANCE_ROLE);

      // CONCURRENTLY is what the maintenance script runs; it cannot be inside a transaction,
      // and postgres.js unsafe() outside begin() autocommits.
      await member.unsafe(`ALTER TABLE test_events DETACH PARTITION ${FAR_PART} CONCURRENTLY`);
      await member.unsafe(`DROP TABLE ${FAR_PART}`);
      const gone = await member`SELECT 1 FROM pg_class WHERE relname = ${FAR_PART}`;
      expect(gone).toHaveLength(0);
    } finally {
      await member.unsafe(`RESET ROLE`);
    }
  });

  it("creates a partition the way the script does — a standalone table, then ATTACH", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    await member.unsafe(`SET ROLE ${MAINTENANCE_ROLE}`);
    try {
      await member.begin(async (tx) => {
        await tx.unsafe(`CREATE TABLE ${FAR_ATTACHED} (LIKE test_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
        await tx.unsafe(
          `ALTER TABLE test_events ATTACH PARTITION ${FAR_ATTACHED} FOR VALUES FROM ('${FAR_ATTACH_FROM}') TO ('${FAR_ATTACH_TO}')`,
        );
      });
      const attached = await member`
        SELECT 1 FROM pg_inherits WHERE inhrelid = ${FAR_ATTACHED}::regclass AND inhparent = 'test_events'::regclass
      `;
      expect(attached).toHaveLength(1);
      await member.unsafe(`ALTER TABLE test_events DETACH PARTITION ${FAR_ATTACHED} CONCURRENTLY`);
      await member.unsafe(`DROP TABLE ${FAR_ATTACHED}`);
    } finally {
      await member.unsafe(`RESET ROLE`);
    }
  });
});

describe("spec-622 ac-10 / ac-5 — the schema privilege the role needs, and no more", () => {
  it("needs CREATE on schema public to make a partition — refused without it, even owning the parent", async () => {
    tagAc(AC_10);
    tagAc(AC_5);
    // The member is neither superuser nor the migration user, so nothing but the role's own
    // grants is in play. Schema ACLs are per-database: this changes only this worker's clone,
    // and the grant is put back in `finally`.
    await owner.unsafe(`REVOKE CREATE ON SCHEMA public FROM ${MAINTENANCE_ROLE}`);
    try {
      await member.unsafe(`SET ROLE ${MAINTENANCE_ROLE}`);
      try {
        expect(
          await codeOf(
            member,
            `CREATE TABLE ${FAR_PART} PARTITION OF test_events FOR VALUES FROM ('${FAR_FROM}') TO ('${FAR_TO}')`,
          ),
        ).toBe("42501"); // permission denied for schema public
        expect(await codeOf(member, `CREATE TABLE ${FAR_ATTACHED} (LIKE test_events)`)).toBe("42501");
      } finally {
        await member.unsafe(`RESET ROLE`);
      }
    } finally {
      await owner.unsafe(`GRANT CREATE ON SCHEMA public TO ${MAINTENANCE_ROLE}`);
    }
  });

  it("holds exactly CREATE on schema public from 0180 — nothing broader", async () => {
    tagAc(AC_10);
    const grants = await owner`
      SELECT a.privilege_type AS priv
      FROM pg_namespace n, aclexplode(n.nspacl) a
      WHERE n.nspname = 'public'
        AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
    `;
    expect(grants.map((g) => g.priv)).toEqual(["CREATE"]);
    // ...and no database-level privilege of its own (CONNECT et al. come only via PUBLIC).
    const [{ n }] = await owner`
      SELECT count(*)::int AS n
      FROM pg_database d, aclexplode(d.datacl) a
      WHERE d.datname = current_database()
        AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
    `;
    expect(n).toBe(0);
  });
});

describe("spec-622 ac-10 / ac-5 — the job identity can change nothing else", () => {
  // Every statement below is refused at the privilege check (42501), before any row is
  // considered, so `WHERE false` keeps a wrongly-permitted statement from changing data
  // while still proving the right was there.
  const REFUSED = [
    ["ALTER another table", `ALTER TABLE documents ADD COLUMN s622_probe integer`],
    ["DROP another table", `DROP TABLE memexes`],
    ["INSERT into another table", `INSERT INTO memexes SELECT * FROM memexes WHERE false`],
    ["UPDATE another table", `UPDATE documents SET title = title WHERE false`],
    ["DELETE from another table", `DELETE FROM namespaces WHERE false`],
    ["READ another table", `SELECT 1 FROM documents LIMIT 1`],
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
    expect(await codeOf(owner, `ALTER TABLE test_events ALTER COLUMN actor SET STATISTICS -1`)).toBeUndefined();
  });
});
