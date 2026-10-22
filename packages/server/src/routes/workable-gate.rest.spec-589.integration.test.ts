// spec-589 t-4 (dec-1, ac-9) — people in the web app are never stopped by a pause.
//
// The workable gate binds agents only: it lives at the agent tool seam
// (runToolWithSpecTraffic) and REST never consults it. Pinned two ways:
//   - behaviourally, over HTTP through the fully assembled app against Postgres: on a
//     PAUSED Spec a member starts a task and moves the Spec forward into verify — the
//     two calls the gate stops for an agent — and both succeed, the pause untouched;
//   - structurally: the only production importer of the gate module is the seam.
//
// Fixture-isolated per std-37: a unique org + memex per file run.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray } from "drizzle-orm";

// AUTH-mode session middleware so the Bearer token is honoured (in dev mode every
// request resolves to dev@memex.ai). Mirrors documents.pause.spec-589.integration.test.ts.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  return undefined;
});

import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, tasks, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { createTask } from "../services/tasks.js";
import { pauseSpec } from "../services/spec-pause.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

let ownerId: string;
let bearer: string;
let nsSlug: string;
let memexId: string;

afterAll(async () => {
  if (createdNamespaceIds.length) {
    // Cascades to org / memex / membership / docs / tasks / journal rows.
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

beforeAll(async () => {
  const [user] = await db
    .insert(users)
    .values({
      email: `s589-gate-rest-${crypto.randomUUID()}@example.com`,
      name: "Gate Rest Tester",
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  ownerId = user.id;
  bearer = signSessionToken(user.id);
  const created = await createOrgForUser({ slug: `s589gate-${user.id.slice(0, 8)}`, name: "Gate Co", userId: user.id });
  createdNamespaceIds.push(created.namespace.id);
  nsSlug = created.namespace.slug;
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "main", name: "Main" })
    .returning();
  memexId = memex.id;
});

function post(path: string, body: unknown): Promise<Response> {
  const headers = new Headers({
    Authorization: `Bearer ${bearer}`,
    "Content-Type": "application/json",
    Host: "memex.ai",
  });
  return Promise.resolve(
    app.request(`/api/${nsSlug}/main${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
  );
}

describe("REST never consults the workable gate (ac-9)", () => {
  it("on a paused Spec, a member starts a task and moves the Spec into verify", async () => {
    tagAc(AC(9));
    const doc = await createDocDraft(memexId, "Paused but people carry on", "purpose", "spec");
    await db.update(documents).set({ status: "build" }).where(eq(documents.id, doc.id));
    const task = await createTask(memexId, doc.id, "A task", "Started from the board.");
    await pauseSpec(memexId, doc.id, "Parked for the review", { actorUserId: ownerId, channel: "rest_ui" });

    const started = await post(`/tasks/${task.id}/status`, { status: "in_progress" });
    expect(started.status, await started.clone().text()).toBe(200);
    const [taskRow] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(taskRow!.status).toBe("in_progress");

    const moved = await post(`/docs/${doc.id}/status`, { status: "verify" });
    expect(moved.status, await moved.clone().text()).toBe(200);
    const [docRow] = await db.select().from(documents).where(eq(documents.id, doc.id));
    expect(docRow!.status).toBe("verify");
    // The pause is untouched: people see it, they are not stopped by it.
    expect(docRow!.pausedAt).toBeInstanceOf(Date);
  });

  it("the only production importer of the gate is the agent tool seam", () => {
    tagAc(AC(9));
    const srcRoot = fileURLToPath(new URL("..", import.meta.url));
    const sources = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path);
        return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
      });
    const importers = sources(srcRoot)
      // Static `from` imports and dynamic `import(...)` alike.
      .filter((path) =>
        /(?:from\s+|import\(\s*)["'][^"']*workable-gate(?:\.js)?["']/.test(readFileSync(path, "utf8")),
      )
      .map((path) => relative(srcRoot, path).split(sep).join("/"));
    expect(importers).toEqual(["services/spec-traffic.ts"]);
  });
});
