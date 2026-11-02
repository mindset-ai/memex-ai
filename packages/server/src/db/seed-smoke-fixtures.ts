// spec-601 dec-2 — seed the post-deploy smoke's milestone fixture, and nothing else.
//
// Usage (against a live env's Cloud SQL via cloud-sql-proxy, as the owner role):
//   DATABASE_URL=postgresql://… pnpm --filter @memex/server db:seed-smoke-fixtures
//
// It finds the EXISTING smoke user and smoke Memex (made by seed-smoke.ts) and hands them
// to seedSmokeMilestones, which is idempotent by title. It never creates the user or the
// Memex: when either is missing, or the user is not a member of the Memex, it refuses
// before writing anything. It mints no PAT, signs no session JWT, creates no emission key
// and never reads AUTH_JWT_SECRET, so it runs under the plain deploy grant and prints no
// secret. Credential rotation stays seed-smoke.ts's job.
//
// Export DATABASE_URL explicitly: dotenv falls back to packages/server/.env otherwise, and
// the seed would land in your local database. The first line printed names the target.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { closeDb, db } from "./connection.js";
import { users } from "./schema.js";
import { resolveMemexId } from "../mcp/refs.js";
import { memberIdsByEmail } from "../services/milestones/index.js";
import { ValidationError } from "../types/errors.js";
import { seedSmokeMilestones, type SmokeMilestonesSeeded } from "./seed-smoke-milestones.js";

export interface SmokeFixtureTarget {
  readonly email: string;
  readonly namespaceSlug: string;
  readonly memexSlug: string;
}

/** The island seed-smoke.ts provisions: the smoke user and its throwaway Memex. */
const SMOKE_ISLAND: SmokeFixtureTarget = {
  email: "smoke-probe@memex.ai",
  namespaceSlug: "zzz-smoke",
  memexSlug: "main",
};

/** Seed the milestone fixture into the existing smoke Memex, as the existing smoke user. */
export async function seedSmokeFixtures(target: SmokeFixtureTarget = SMOKE_ISLAND): Promise<SmokeMilestonesSeeded> {
  const island = `${target.namespaceSlug}/${target.memexSlug}`;
  // The same guard the smoke tier keeps (SMOKE_NAMESPACE): never write into a real tenant.
  if (!target.namespaceSlug.includes("smoke")) {
    throw new Error(`Refusing to seed ${island}: the smoke fixture only goes into a smoke namespace.`);
  }
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, target.email));
  if (!user) {
    throw new Error(`The smoke user ${target.email} does not exist: run db:seed-smoke first.`);
  }
  const memexId = await resolveMemexId(target.namespaceSlug, target.memexSlug);
  if (!memexId) {
    throw new Error(`The smoke Memex ${island} does not exist: run db:seed-smoke first.`);
  }
  // The fixture's milestones are owned by this user, so it must be a member; checked here,
  // before the seed's first write, rather than discovered halfway through it.
  await memberIdsByEmail(memexId, [target.email]).catch((err: unknown) => {
    if (!(err instanceof ValidationError)) throw err;
    throw new Error(`The smoke user ${target.email} is not a member of ${island}: run db:seed-smoke first.`);
  });
  return seedSmokeMilestones(memexId, user.id);
}

/** Host, port and database of DATABASE_URL, without its credentials. */
function targetDatabase(): string {
  try {
    const url = new URL(process.env.DATABASE_URL ?? "");
    return `${url.host}${url.pathname}`;
  } catch {
    return "(DATABASE_URL does not parse as a URL)";
  }
}

// Run only when invoked directly, never when imported. Node realpaths
// import.meta.url but leaves argv[1] as typed, so both sides are resolved: a
// bare path compare misses a run through a symlink or junction, and the script
// would do nothing and exit 0.
function invokedDirectly(): boolean {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  console.log(`Seeding the milestone smoke fixture into ${targetDatabase()}`);
  seedSmokeFixtures()
    .then((seeded) => {
      console.log(
        `Milestone fixture: ${seeded.live.handle} (Plan), ${seeded.done.handle} (Done), ${seeded.started.handle} (In progress)`,
      );
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
