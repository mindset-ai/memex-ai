import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { MEMEX_FEATURE_SLUGS as SHARED_FEATURE_SLUGS, type MemexFeatureState } from "@memex/shared";
import { db } from "./connection.js";
import { MEMEX_FEATURE_SLUGS, USER_EXPERIENCES, memexes, users, type Memex } from "./schema.js";
import { makeTestMemex } from "../services/test-helpers.js";

// Migrations 0183 (users.experience) and 0184 (memexes.feature_state). The worker database
// is already migrated, so these read and write the real result. Reverts run in a
// transaction that always rolls back.

const DRIZZLE = resolve(dirname(fileURLToPath(import.meta.url)), "../../drizzle");
const EXPERIENCE = "0183_spec629_user_experience";
const FEATURE_STATE = "0184_spec630_memex_feature_state";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
class Rollback extends Error {}

function statements(relativePath: string): string[] {
  return readFileSync(resolve(DRIZZLE, relativePath), "utf8")
    .split("--> statement-breakpoint")
    .map((part) =>
      part
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter(Boolean);
}

async function columnInfo(tx: Pick<Tx, "execute">, table: string, column: string) {
  const rows = await tx.execute(sql`
    SELECT data_type, is_nullable, column_default
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}
  `);
  return rows[0] as { data_type: string; is_nullable: string; column_default: string | null } | undefined;
}

async function inRolledBackTx(body: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    })
    .catch((err: unknown) => {
      if (!(err instanceof Rollback)) throw err;
    });
}

describe("new-experience columns", () => {
  it("adds nullable columns with no default, so existing rows need no backfill", async () => {
    expect(await columnInfo(db, "users", "experience")).toEqual({
      data_type: "text",
      is_nullable: "YES",
      column_default: null,
    });
    expect(await columnInfo(db, "memexes", "feature_state")).toEqual({
      data_type: "jsonb",
      is_nullable: "YES",
      column_default: null,
    });
  });

  it("accepts each classification and NULL, and refuses anything else", async () => {
    const [user] = await db
      .insert(users)
      .values({ email: `spec629-${randomUUID()}@example.com` })
      .returning();
    expect(user.experience).toBeNull();

    for (const experience of USER_EXPERIENCES) {
      await db.update(users).set({ experience }).where(eq(users.id, user.id));
    }
    await db.update(users).set({ experience: null }).where(eq(users.id, user.id));

    const refused = await db
      .execute(sql`UPDATE users SET experience = 'existing' WHERE id = ${user.id}`)
      .then(
        () => null,
        (err: { cause?: { code?: string; constraint_name?: string } }) => err.cause,
      );
    expect(refused).toMatchObject({ code: "23514", constraint_name: "users_experience_valid" });
  });

  it("round-trips the shared feature state through memexes.feature_state", async () => {
    const memexId = await makeTestMemex("spec630");
    const [before] = await db.select().from(memexes).where(eq(memexes.id, memexId));
    expect(before.featureState).toBeNull();

    const state: MemexFeatureState = {
      features: { drift: { via: "used", at: "2026-11-18T00:00:00.000Z" } },
      firstAgentResultAt: "2026-11-18T00:00:00.000Z",
    };
    const stored: Memex["featureState"] = state;
    await db.update(memexes).set({ featureState: stored }).where(eq(memexes.id, memexId));

    const [after] = await db.select().from(memexes).where(eq(memexes.id, memexId));
    const read: MemexFeatureState | null = after.featureState;
    expect(read).toEqual(state);
  });

  it("keeps the schema's slug list identical to the shared definition", () => {
    expect(MEMEX_FEATURE_SLUGS).toEqual(SHARED_FEATURE_SLUGS);
  });
});

describe("new-experience migration files", () => {
  it.each([EXPERIENCE, FEATURE_STATE])("%s bounds its lock wait", (name) => {
    expect(statements(`${name}.sql`)[0]).toBe("SET LOCAL lock_timeout = '5s';");
    expect(statements(`reverts/${name}.revert.sql`)[0]).toBe("SET LOCAL lock_timeout = '5s';");
  });

  it("reverts and re-applies users.experience", async () => {
    await inRolledBackTx(async (tx) => {
      for (const statement of statements(`reverts/${EXPERIENCE}.revert.sql`)) {
        await tx.execute(sql.raw(statement));
      }
      expect(await columnInfo(tx, "users", "experience")).toBeUndefined();
      for (const statement of statements(`${EXPERIENCE}.sql`)) {
        await tx.execute(sql.raw(statement));
      }
      expect((await columnInfo(tx, "users", "experience"))?.data_type).toBe("text");
    });
  });

  it("reverts and re-applies memexes.feature_state", async () => {
    await inRolledBackTx(async (tx) => {
      for (const statement of statements(`reverts/${FEATURE_STATE}.revert.sql`)) {
        await tx.execute(sql.raw(statement));
      }
      expect(await columnInfo(tx, "memexes", "feature_state")).toBeUndefined();
      for (const statement of statements(`${FEATURE_STATE}.sql`)) {
        await tx.execute(sql.raw(statement));
      }
      expect((await columnInfo(tx, "memexes", "feature_state"))?.data_type).toBe("jsonb");
    });
  });
});
