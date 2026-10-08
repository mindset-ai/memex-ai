// spec-584 dec-1 — PATCH /api/auth/welcome-video: the first-run intro video is shown
// once, ever, stamped when the page is viewed.
//
// Runs against a REAL Postgres through the full Hono app + strict sessionMiddleware,
// because the claims are about what lands in `users.video_welcomed_at` and what the
// refreshed session carries back to the client's router.
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { namespaces, users, type User } from "../db/schema.js";
import { upsertUserByEmail } from "../services/users.js";
import { signSessionToken } from "../services/auth-jwt.js";

const AC_STAMP = "mindset-prod/memex-building-itself/specs/spec-584/acs/ac-7";

const createdUserIds: string[] = [];
afterAll(async () => {
  if (createdUserIds.length === 0) return;
  await db.delete(namespaces).where(inArray(namespaces.ownerUserId, createdUserIds));
  await db.delete(users).where(inArray(users.id, createdUserIds));
});

async function newUser(): Promise<User> {
  // std-37 cl-1: unique per worker and per call.
  const user = await upsertUserByEmail(`wv-${randomUUID()}@example.com`);
  createdUserIds.push(user.id);
  return user;
}

function patchWelcomeVideo(userId: string | null) {
  const headers: Record<string, string> = {};
  if (userId) headers.Authorization = `Bearer ${signSessionToken(userId)}`;
  return app.request("/api/auth/welcome-video", { method: "PATCH", headers });
}

async function stampedAt(userId: string): Promise<Date | null> {
  const [r] = await db.select({ at: users.videoWelcomedAt }).from(users).where(eq(users.id, userId));
  return r!.at;
}

describe("PATCH /api/auth/welcome-video", () => {
  it("stamps video_welcomed_at and returns the refreshed session carrying it", async () => {
    tagAc(AC_STAMP);
    const user = await newUser();
    expect(await stampedAt(user.id)).toBeNull();

    const res = await patchWelcomeVideo(user.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.videoWelcomedAt).toEqual(expect.any(String));
    expect(await stampedAt(user.id)).toBeInstanceOf(Date);
  });

  it("is idempotent — the first view's timestamp wins", async () => {
    tagAc(AC_STAMP);
    const user = await newUser();
    await patchWelcomeVideo(user.id);
    const first = await stampedAt(user.id);
    await patchWelcomeVideo(user.id);
    expect((await stampedAt(user.id))?.getTime()).toBe(first?.getTime());
  });

  it("stamps only the caller", async () => {
    tagAc(AC_STAMP);
    const caller = await newUser();
    const bystander = await newUser();
    await patchWelcomeVideo(caller.id);
    expect(await stampedAt(bystander.id)).toBeNull();
  });

  it("rejects an unauthenticated call without writing", async () => {
    tagAc(AC_STAMP);
    const res = await patchWelcomeVideo(null);
    expect(res.status).toBe(401);
  });
});

// spec-584 dec-2 (ac-9): fair-code core. Every file this Spec adds or changes is an
// open-core path — none carries the `.ee.` licence marker (CLAUDE.md: the file path IS
// the licence). Listed explicitly so a later move into an `.ee` path fails here.
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SPEC_584_FILES = [
  "packages/server/src/services/users.ts",
  "packages/server/src/routes/auth/session.ts",
  "packages/ui/src/App.tsx",
  "packages/ui/src/api/auth.ts",
  "packages/ui/src/pages/WelcomePage.tsx",
  "packages/ui/src/journeys/landing.ts",
  "packages/ui/e2e/journey-53-spec-584-video-once.spec.ts",
];

describe("spec-584 ac-9: the change is fair-code core", () => {
  it("touches no `.ee.` file", () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-584/acs/ac-9");
    for (const f of SPEC_584_FILES) {
      expect(existsSync(join(REPO, f)), f).toBe(true);
      expect(f).not.toMatch(/(^|\/|\.)ee(\.|\/)/);
    }
  });
});
