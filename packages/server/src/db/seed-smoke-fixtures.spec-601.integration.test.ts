// spec-601 t-1 — the fixtures-only seed (db/seed-smoke-fixtures.ts), against a local
// database. It finds an EXISTING smoke user and Memex and hands them to
// seedSmokeMilestones; it never creates either, and it mints no credential.
//
// The island is built here in the shape seed-smoke.ts gives zzz-smoke on int and prod: a
// user-kind namespace owned by the smoke user, with a `main` Memex. Its identifiers are
// per-worker [per std-37] and passed in, because the CLI's defaults (smoke-probe@memex.ai,
// zzz-smoke/main) are one fixed row each that parallel workers would share. A drift check
// below pins those defaults to seed-smoke.ts's own constants.
//
// The three credential minters are replaced by spies that throw, so a credential minted
// on any path fails the test rather than passing unseen (a JWT leaves no row to count).
//
// dec-1 (by hand) is checked offline at the bottom: no executable line of the deploy
// workflow or deploy.sh runs a smoke seed.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { count, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "./connection.js";
import {
  activityLog,
  documentTags,
  documents,
  mcpTokens,
  memexEmissionKeys,
  memexes,
  milestoneAcs,
  milestoneEvents,
  milestones,
  namespaces,
  tags,
  users,
} from "./schema.js";
import { seedSmokeFixtures, type SmokeFixtureTarget } from "./seed-smoke-fixtures.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { mintEmissionKey } from "../services/emission-keys.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const { minted } = vi.hoisted(() => ({
  minted: (): never => {
    throw new Error("spec-601: the fixtures-only seed must mint no credential");
  },
}));
vi.mock("../services/auth-jwt.js", async (orig) => ({
  ...(await orig<typeof import("../services/auth-jwt.js")>()),
  signSessionToken: vi.fn(minted),
}));
vi.mock("../services/mcp-tokens.js", async (orig) => ({
  ...(await orig<typeof import("../services/mcp-tokens.js")>()),
  mintMcpToken: vi.fn(minted),
}));
vi.mock("../services/emission-keys.js", async (orig) => ({
  ...(await orig<typeof import("../services/emission-keys.js")>()),
  mintEmissionKey: vi.fn(minted),
}));

const SPEC = "mindset-prod/memex-building-itself/specs/spec-601/acs";
const AC3 = `${SPEC}/ac-3`;
const AC4 = `${SPEC}/ac-4`;
const AC5 = `${SPEC}/ac-5`;
const AC6 = `${SPEC}/ac-6`;

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;

interface Island {
  readonly userId: string;
  readonly namespaceId: string;
  readonly memexId: string;
  readonly target: SmokeFixtureTarget;
}

let island: Island;
let bystander: MilestoneFixtureMemex;

/** A smoke island in seed-smoke.ts's shape: the user owns a user-kind namespace with a `main` Memex. */
async function seedIsland(): Promise<Island> {
  const email = `smoke-probe-601-${runId}@example.com`;
  const namespaceSlug = `zzz-smoke-601-${runId}`;
  const [user] = await db
    .insert(users)
    .values({ email, name: "Smoke probe", emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning({ id: users.id });
  const [ns] = await db
    .insert(namespaces)
    .values({ slug: namespaceSlug, kind: "user", ownerUserId: user.id })
    .returning({ id: namespaces.id });
  await db.update(users).set({ namespaceId: ns.id }).where(eq(users.id, user.id));
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: ns.id, slug: "main", name: "Smoke" })
    .returning({ id: memexes.id });
  return { userId: user.id, namespaceId: ns.id, memexId: memex.id, target: { email, namespaceSlug, memexSlug: "main" } };
}

/** Every row the seed could write, counted per table, for one Memex and its acting user. */
async function rowCounts(memexId: string, userId: string): Promise<Record<string, number>> {
  const n = async (q: Promise<Array<{ n: number }>>) => (await q)[0].n;
  return {
    documents: await n(db.select({ n: count() }).from(documents).where(eq(documents.memexId, memexId))),
    milestones: await n(db.select({ n: count() }).from(milestones).where(eq(milestones.memexId, memexId))),
    milestoneAcs: await n(db.select({ n: count() }).from(milestoneAcs).where(eq(milestoneAcs.memexId, memexId))),
    milestoneEvents: await n(db.select({ n: count() }).from(milestoneEvents).where(eq(milestoneEvents.memexId, memexId))),
    tags: await n(db.select({ n: count() }).from(tags).where(eq(tags.memexId, memexId))),
    documentTags: await n(db.select({ n: count() }).from(documentTags).where(eq(documentTags.memexId, memexId))),
    activityLog: await n(db.select({ n: count() }).from(activityLog).where(eq(activityLog.memexId, memexId))),
    emissionKeys: await n(db.select({ n: count() }).from(memexEmissionKeys).where(eq(memexEmissionKeys.memexId, memexId))),
    mcpTokens: await n(db.select({ n: count() }).from(mcpTokens).where(eq(mcpTokens.userId, userId))),
  };
}

async function userRow(userId: string) {
  const [row] = await db.select().from(users).where(eq(users.id, userId));
  return row;
}

beforeAll(async () => {
  island = await seedIsland();
  bystander = await seedMilestoneMemex("bystand601");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, island.memexId)).catch(() => {});
  await db.update(users).set({ namespaceId: null }).where(eq(users.id, island.userId)).catch(() => {});
  await db.delete(namespaces).where(eq(namespaces.id, island.namespaceId)).catch(() => {});
  await db.delete(users).where(eq(users.id, island.userId)).catch(() => {});
  await cleanupMilestoneFixtures();
});

describe("spec-601 seed-smoke-fixtures refuses when the smoke island is missing", () => {
  it("names the missing smoke user and says to run db:seed-smoke first, writing nothing", async () => {
    tagAc(AC5);
    const before = await rowCounts(island.memexId, island.userId);
    const missing = { ...island.target, email: `nobody-601-${runId}@example.com` };
    await expect(seedSmokeFixtures(missing)).rejects.toThrow(
      `The smoke user ${missing.email} does not exist: run db:seed-smoke first.`,
    );
    expect(await rowCounts(island.memexId, island.userId)).toEqual(before);
  });

  it("names the missing smoke Memex and says to run db:seed-smoke first, writing nothing", async () => {
    tagAc(AC5);
    const before = await rowCounts(island.memexId, island.userId);
    const missing = { ...island.target, memexSlug: "no-such-memex-601" };
    await expect(seedSmokeFixtures(missing)).rejects.toThrow(
      `The smoke Memex ${island.target.namespaceSlug}/no-such-memex-601 does not exist: run db:seed-smoke first.`,
    );
    expect(await rowCounts(island.memexId, island.userId)).toEqual(before);
  });

  it("refuses a smoke user who is not a member of the smoke Memex, before any write", async () => {
    tagAc(AC5);
    const before = await rowCounts(island.memexId, island.userId);
    const [outsider] = await db.select({ email: users.email }).from(users).where(eq(users.id, bystander.outsider.id));
    await expect(seedSmokeFixtures({ ...island.target, email: outsider.email })).rejects.toThrow(
      `The smoke user ${outsider.email} is not a member of ${island.target.namespaceSlug}/main: run db:seed-smoke first.`,
    );
    expect(await rowCounts(island.memexId, island.userId)).toEqual(before);
  });

  it("refuses any namespace that is not a smoke namespace", async () => {
    tagAc(AC5);
    tagAc(AC3);
    await expect(seedSmokeFixtures({ ...island.target, namespaceSlug: "mindset-prod" })).rejects.toThrow(
      "Refusing to seed mindset-prod/main: the smoke fixture only goes into a smoke namespace.",
    );
  });
});

describe("spec-601 seed-smoke-fixtures seeds the milestone fixture and mints nothing", () => {
  it("seeds with AUTH_JWT_SECRET unset; a second run inserts no row and returns the same handles", async () => {
    tagAc(AC6);
    tagAc(AC3);
    vi.stubEnv("AUTH_JWT_SECRET", undefined);
    const empty = await rowCounts(island.memexId, island.userId);
    const userBefore = await userRow(island.userId);
    const bystanderBefore = await rowCounts(bystander.memexId, bystander.actor.id);

    const first = await seedSmokeFixtures(island.target);
    expect(first.live.handle).toMatch(/^ms-\d+$/);
    expect(first.done.handle).toMatch(/^ms-\d+$/);
    expect(first.started.handle).toMatch(/^ms-\d+$/);
    const seeded = await rowCounts(island.memexId, island.userId);
    // Plan, started and Done (spec-601), plus spec-599 t-6's archived fixture the archive
    // smoke reads: four milestones.
    expect(seeded.milestones).toBe(empty.milestones + 4);
    // No credential: no PAT, no session JWT, no emission key, by any path.
    expect(vi.mocked(signSessionToken)).not.toHaveBeenCalled();
    expect(vi.mocked(mintMcpToken)).not.toHaveBeenCalled();
    expect(vi.mocked(mintEmissionKey)).not.toHaveBeenCalled();
    expect(seeded.mcpTokens).toBe(empty.mcpTokens);
    expect(seeded.emissionKeys).toBe(empty.emissionKeys);
    // ac-3: nothing outside the smoke Memex moved, the smoke user's own row included.
    expect(await userRow(island.userId)).toEqual(userBefore);
    expect(await rowCounts(bystander.memexId, bystander.actor.id)).toEqual(bystanderBefore);

    const again = await seedSmokeFixtures(island.target);
    expect(again).toEqual(first);
    expect(await rowCounts(island.memexId, island.userId)).toEqual(seeded);
  });

  it("defaults to the island seed-smoke.ts provisions (its constants, read from its source)", () => {
    tagAc(AC5);
    const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");
    const seedSmoke = read("packages/server/src/db/seed-smoke.ts");
    const fixtures = read("packages/server/src/db/seed-smoke-fixtures.ts");
    for (const [name, key] of [
      ["SMOKE_EMAIL", "email"],
      ["SMOKE_NAMESPACE_SLUG", "namespaceSlug"],
      ["SMOKE_MEMEX_SLUG", "memexSlug"],
    ]) {
      const value = seedSmoke.match(new RegExp(`const ${name} = "([^"]+)"`))?.[1];
      expect(value, `${name} in seed-smoke.ts`).toBeTruthy();
      expect(fixtures, `seed-smoke-fixtures.ts's default ${key}`).toContain(`${key}: "${value}"`);
    }
  });
});

describe("spec-601 dec-1: the fixture is seeded by hand, never at the deploy tail", () => {
  it("no executable line of deploy.yml or deploy.sh runs a smoke seed", () => {
    tagAc(AC4);
    const executable = (rel: string) =>
      readFileSync(join(REPO_ROOT, rel), "utf8")
        .split(/\r?\n/)
        .filter((line) => !/^\s*#/.test(line));
    for (const rel of [".github/workflows/deploy.yml", "packages/server/deploy.sh"]) {
      expect(executable(rel).filter((line) => /seed-smoke/.test(line)), rel).toEqual([]);
    }
  });

  it("the by-hand step is a package script that runs the fixtures-only entry point", () => {
    tagAc(AC4);
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "packages/server/package.json"), "utf8"));
    expect(pkg.scripts["db:seed-smoke-fixtures"]).toBe("tsx src/db/seed-smoke-fixtures.ts");
  });
});
