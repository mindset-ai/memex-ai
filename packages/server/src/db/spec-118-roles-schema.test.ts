import { describe, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "./connection.js";
import { tagAc } from "@memex-ai-ac/vitest";

// spec-118 t-1 — data-model foundation for assignment (per-Spec roles were removed
// by spec-651, migration 0214).
//
// Introspects the live local Postgres schema to assert the doc_assignees table
// shape and its cascade + uniqueness contracts, and that doc_members is gone. Each
// test tags the AC it empirically proves.

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-118/acs/ac-${n}`;

// Stand up an isolated namespace + memex + Spec + two users inside a tx, run the
// body, then roll back so the suite leaves no residue. Mirrors the spec-112
// schema-test fixtures.
async function withFixture(
  body: (tx: any, ids: { memexId: string; docId: string; userA: string; userB: string }) => Promise<void>,
) {
  await db
    .transaction(async (tx) => {
      const ns = (await tx.execute(
        sql`insert into namespaces (slug, kind) values ('spec118-ns', 'user') returning id`,
      )) as unknown as Array<{ id: string }>;
      const mx = (await tx.execute(
        sql`insert into memexes (namespace_id, slug, name)
            values (${ns[0]!.id}, 'spec118-mx', 'roles') returning id`,
      )) as unknown as Array<{ id: string }>;
      const memexId = mx[0]!.id;
      const doc = (await tx.execute(
        sql`insert into documents (memex_id, handle, title, doc_type)
            values (${memexId}, 'spec-roles-1', 'Roles Spec', 'spec') returning id`,
      )) as unknown as Array<{ id: string }>;
      const ua = (await tx.execute(
        sql`insert into users (email) values ('spec118-a@example.com') returning id`,
      )) as unknown as Array<{ id: string }>;
      const ub = (await tx.execute(
        sql`insert into users (email) values ('spec118-b@example.com') returning id`,
      )) as unknown as Array<{ id: string }>;
      await body(tx, { memexId, docId: doc[0]!.id, userA: ua[0]!.id, userB: ub[0]!.id });
      tx.rollback();
    })
    .catch((e) => {
      // db.transaction throws on tx.rollback() by design — swallow only that.
      if (!(e instanceof Error && e.message.includes("Rollback"))) throw e;
    });
}

// spec-651 ac-6: the doc_members table is gone (migration 0214) — one permission
// level, so no per-Spec role is stored anywhere. Its spec-118 shape tests (ac-7, ac-8)
// were deleted with it; assignment (below) is unchanged.
describe("spec-651: doc_members is dropped", () => {
  it("no doc_members table exists after migration", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-6");
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-4");
    const rows = (await db.execute(
      sql`select to_regclass('public.doc_members') as t`,
    )) as unknown as Array<{ t: string | null }>;
    expect(rows[0]!.t, "doc_members must be dropped").toBeNull();
  });
});

describe("spec-118 schema: doc_assignees table", () => {
  it("doc_assignees exists with CASCADE FKs, UNIQUE(doc_id,user_id), and allows multiple assignees per Spec (ac-11)", async () => {
    tagAc(AC(11));

    const cols = (await db.execute(
      sql`select column_name, data_type, is_nullable
          from information_schema.columns
          where table_schema = 'public' and table_name = 'doc_assignees'`,
    )) as unknown as Array<{ column_name: string; data_type: string; is_nullable: string }>;
    expect(cols.length, "doc_assignees table missing").toBeGreaterThan(0);
    const byName = new Map(cols.map((c) => [c.column_name, c]));
    expect(byName.get("memex_id")?.is_nullable).toBe("NO");
    expect(byName.get("doc_id")?.is_nullable).toBe("NO");
    expect(byName.get("user_id")?.is_nullable).toBe("NO");
    // assigned_by is nullable (ON DELETE SET NULL keeps the assignment when the actor is removed).
    expect(byName.get("assigned_by")?.is_nullable).toBe("YES");

    const fks = (await db.execute(
      sql`select pg_get_constraintdef(c.oid) as def
          from pg_constraint c
          where c.conrelid = 'doc_assignees'::regclass and c.contype = 'f'`,
    )) as unknown as Array<{ def: string }>;
    expect(
      fks.some((r) => r.def.includes("(doc_id)") && r.def.includes("REFERENCES documents") && r.def.includes("ON DELETE CASCADE")),
      "doc_id → documents CASCADE FK missing",
    ).toBe(true);
    expect(
      fks.some((r) => r.def.includes("(user_id)") && r.def.includes("REFERENCES users") && r.def.includes("ON DELETE CASCADE")),
      "user_id → users CASCADE FK missing",
    ).toBe(true);
    expect(
      fks.some((r) => r.def.includes("(assigned_by)") && r.def.includes("ON DELETE SET NULL")),
      "assigned_by → users SET NULL FK missing",
    ).toBe(true);

    const uniq = (await db.execute(
      sql`select pg_get_constraintdef(c.oid) as def
          from pg_constraint c
          where c.conrelid = 'doc_assignees'::regclass and c.contype = 'u'`,
    )) as unknown as Array<{ def: string }>;
    expect(uniq.some((r) => r.def.includes("(doc_id, user_id)")), "UNIQUE(doc_id,user_id) missing").toBe(true);

    await withFixture(async (tx, { memexId, docId, userA, userB }) => {
      // Two DIFFERENT users assigned to the same Spec — one-or-more assignees.
      await tx.execute(
        sql`insert into doc_assignees (memex_id, doc_id, user_id) values (${memexId}, ${docId}, ${userA})`,
      );
      await tx.execute(
        sql`insert into doc_assignees (memex_id, doc_id, user_id) values (${memexId}, ${docId}, ${userB})`,
      );
      const n = (await tx.execute(
        sql`select count(*)::int as n from doc_assignees where doc_id = ${docId}`,
      )) as unknown as Array<{ n: number }>;
      expect(n[0]!.n, "a Spec must support multiple assignees").toBe(2);

      // The SAME user assigned twice collides on UNIQUE(doc_id,user_id).
      await expect(
        tx.execute(
          sql`insert into doc_assignees (memex_id, doc_id, user_id) values (${memexId}, ${docId}, ${userA})`,
        ),
      ).rejects.toThrow();
    });
  });
});

describe("spec-118: no visibility table (ac-10)", () => {
  it("introduces NO per-Memex / per-Spec visibility table (std-4's forbidden thing) (ac-10)", async () => {
    tagAc(AC(10));
    // std-4: the only access gate is org-level (org_memberships); a per-Memex/per-Spec
    // visibility table is forbidden until the future additive memex_grants overlay,
    // which this Spec does NOT build. Assert none of those table names exist.
    const tables = (await db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    )) as unknown as Array<{ table_name: string }>;
    const names = new Set(tables.map((t) => t.table_name));
    for (const forbidden of ["memex_grants", "doc_visibility", "doc_access", "spec_visibility", "doc_acl"]) {
      expect(names.has(forbidden), `spec-118 must not introduce a visibility table (${forbidden})`).toBe(false);
    }
    // The org-level access table is still the gate — and since spec-651 the only one.
    expect(names.has("org_memberships"), "org-level access gate must remain").toBe(true);
  });
});
