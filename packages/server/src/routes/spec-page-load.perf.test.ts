// The Spec page's reads, measured in database round trips rather than milliseconds.
//
// On prod every query the tenant-scoped reads issue is its own BEGIN / set_config /
// query / COMMIT micro-transaction (db/connection.ts), and each of those is a network
// round trip to Cloud SQL. So the server time of a read is roughly
//
//     (the longest chain of queries that wait on each other) × (one micro-transaction)
//
// and on a local database, where a round trip costs nothing, that cost is invisible:
// every read here answers in a few ms whatever its shape. This file makes it visible
// by holding every tenant micro-transaction for DELAY_MS before it runs, the way the
// network does, with the pool at prod's size (4). Elapsed time divided by DELAY_MS is
// then the number of waves a read waits through: queries that run one after another
// count once each, queries that run side by side count once together (as far as the
// pool lets them).
//
// Measured when this was written (2026-12-01): the doc read 19 waves → 7; the criteria
// read 8 → 4 (one of those is now the handle lookup); the page's first paint 28 waves
// (the doc, then the other four by its UUID) → 13 (all five at once, by handle). Past
// ~10 the four-connection pool, not the chain, is the bound: the five reads issue ~40
// queries between them. The budgets below leave headroom for a loaded CI machine and
// still go red on the old shape. The journey-state read (useMcpToolCalled, after paint)
// went 11 → 4.
//
// It pins two things:
//   1. The page can ask for everything at once. The doc's criteria, issues, assets and
//      comments are readable by the Spec's handle (spec-N), so the page no longer needs
//      the doc's UUID first, and all five reads complete in the time of the slowest.
//   2. No single read waits through a long chain: the reads that do not depend on each
//      other are issued together.
//
// Seeded through the services and bulk inserts like src/__perf__/queries.perf.test.ts,
// in a Memex of its own (std-37).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { inArray } from "drizzle-orm";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  // Prod's pool size (std-9): parallel reads queue behind four connections, as there.
  process.env.DB_POOL_MAX = "4";
  return undefined;
});

/** Milliseconds each tenant micro-transaction is held, standing in for the network. */
const DELAY_MS = 40;
const latency = vi.hoisted(() => ({ on: false, xacts: 0 }));

vi.mock("postgres", async (importOriginal) => {
  const mod = await importOriginal<{ default: typeof import("postgres") }>();
  const real = mod.default;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wrapped = ((...args: Parameters<typeof real>) => {
    const sql = real(...args);
    return new Proxy(sql, {
      get(target, prop, receiver) {
        if (prop === "begin") {
          return (cb: (tx: unknown) => Promise<unknown>) =>
            target.begin(async (tx: unknown) => {
              if (latency.on) {
                latency.xacts++;
                await sleep(DELAY_MS);
              }
              return cb(tx);
            });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }) as unknown as typeof real;
  Object.assign(wrapped, real);
  return { ...mod, default: wrapped };
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import {
  namespaces,
  memexes,
  users,
  docSections,
  decisions,
  tasks,
  taskDeps,
  acs,
  acParentLinks,
  docComments,
  issues,
} from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { createDocDraft } from "../services/documents.js";
import { seedTestEvent } from "../services/test-helpers.js";

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

let bearer = "";
let base = "";
let handle = "";

beforeAll(async () => {
  const email = `spl-${crypto.randomUUID()}@example.com`;
  const [user] = await db
    .insert(users)
    .values({ email, name: "Page Load", emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  createdUserIds.push(user.id);
  await ensureUserNamespace(user.id);
  bearer = signSessionToken(user.id);

  const created = await createOrgForUser({
    slug: `spl-${user.id.slice(0, 8)}`,
    name: "Page Load Co",
    userId: user.id,
  });
  createdNamespaceIds.push(created.namespace.id);
  const [memex] = await db
    .insert(memexes)
    .values({ namespaceId: created.namespace.id, slug: "big", name: "Big" })
    .returning();
  base = `/api/${created.namespace.slug}/${memex.slug}`;

  // One Spec the size of a real one: ten sections, eight decisions, twelve tasks with
  // dependencies, fifteen criteria with test evidence, comments and issues.
  const doc = await createDocDraft(memex.id, "A big Spec", "Purpose", "spec");
  handle = doc.handle;
  await db.insert(docSections).values(
    Array.from({ length: 9 }, (_, i) => ({
      docId: doc.id,
      memexId: memex.id,
      sectionType: `custom-${i + 2}`,
      title: `Section ${i + 2}`,
      content: "Body text. ".repeat(50),
      seq: i + 2,
      position: i + 2,
    })),
  );
  const decs = await db
    .insert(decisions)
    .values(Array.from({ length: 8 }, (_, i) => ({ docId: doc.id, memexId: memex.id, seq: i + 1, title: `Decision ${i + 1}` })))
    .returning({ id: decisions.id });
  const taskRows = await db
    .insert(tasks)
    .values(
      Array.from({ length: 12 }, (_, i) => ({
        docId: doc.id,
        memexId: memex.id,
        seq: i + 1,
        title: `Task ${i + 1}`,
        description: "Do it.",
      })),
    )
    .returning({ id: tasks.id });
  await db
    .insert(taskDeps)
    .values(taskRows.slice(1).map((t, i) => ({ taskId: t.id, dependsOnId: taskRows[i].id })));
  const acRows = await db
    .insert(acs)
    .values(
      Array.from({ length: 15 }, (_, i) => ({
        memexId: memex.id,
        briefId: doc.id,
        seq: i + 1,
        kind: i % 3 === 0 ? "scope" : "implementation",
        statement: `Criterion ${i + 1}`,
      })),
    )
    .returning({ id: acs.id, seq: acs.seq });
  await db
    .insert(acParentLinks)
    .values(acRows.map((a, i) => ({ acId: a.id, parentKind: "decision", parentId: decs[i % decs.length].id })));
  for (const a of acRows) {
    await seedTestEvent({
      subjectRef: `${created.namespace.slug}/${memex.slug}/specs/${handle}/acs/ac-${a.seq}`,
      status: "pass",
      testIdentifier: "t",
    });
  }
  const [firstSection] = await db
    .select({ id: docSections.id })
    .from(docSections)
    .where(inArray(docSections.docId, [doc.id]))
    .limit(1);
  await db.insert(docComments).values(
    Array.from({ length: 6 }, (_, i) => ({
      memexId: memex.id,
      docId: doc.id,
      sectionId: firstSection.id,
      seq: i + 1,
      authorName: "Page Load",
      authorUserId: user.id,
      content: `Comment ${i + 1}`,
    })),
  );
  await db.insert(issues).values(
    Array.from({ length: 3 }, (_, i) => ({
      memexId: memex.id,
      docId: doc.id,
      seq: i + 1,
      title: `Issue ${i + 1}`,
      body: "Broken.",
      type: "bug",
    })),
  );
}, 60_000);

afterAll(async () => {
  latency.on = false;
  if (createdNamespaceIds.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
});

function get(path: string): Promise<Response> {
  return Promise.resolve(
    app.request(`${base}${path}`, { headers: { Authorization: `Bearer ${bearer}`, Host: "memex.ai" } }),
  );
}

/** Run `fn` with the stand-in network on; return its result and the waves it waited through. */
async function waves<T>(fn: () => Promise<T>): Promise<{ result: T; waves: number; xacts: number }> {
  await fn(); // warm: prepared statements, the session's first-read writes
  latency.on = true;
  latency.xacts = 0;
  const t0 = performance.now();
  try {
    const result = await fn();
    return { result, waves: Math.round((performance.now() - t0) / DELAY_MS), xacts: latency.xacts };
  } finally {
    latency.on = false;
  }
}

describe("Spec page load — database round trips", () => {
  it("the criteria, issues, assets and comments are readable by the Spec's handle", async () => {
    for (const path of [`/acs/doc/${handle}`, `/issues/doc/${handle}`, `/assets/doc/${handle}`, `/comments/doc/${handle}`]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
    }
    const acsBody = (await (await get(`/acs/doc/${handle}`)).json()) as unknown[];
    expect(acsBody).toHaveLength(15);
    const issuesBody = (await (await get(`/issues/doc/${handle}`)).json()) as unknown[];
    expect(issuesBody).toHaveLength(3);
  });

  it("an unknown handle is a 404 on every per-Spec read (std-7)", async () => {
    for (const path of ["/acs/doc/spec-99999", "/issues/doc/spec-99999", "/assets/doc/spec-99999", "/comments/doc/spec-99999"]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
    }
  });

  it("the doc read waits through at most 9 waves (it was 19: its 17 queries one after another)", async () => {
    const { result, waves: n, xacts } = await waves(() => get(`/docs/${handle}`));
    expect(result.status).toBe(200);
    console.log(`[spec-page-load] GET /docs/${handle}: ${n} waves, ${xacts} queries`);
    expect(n).toBeLessThanOrEqual(9);
  });

  it("the criteria read waits through at most 6 waves (it was 8)", async () => {
    const { result, waves: n, xacts } = await waves(() => get(`/acs/doc/${handle}`));
    expect(result.status).toBe(200);
    console.log(`[spec-page-load] GET /acs/doc/${handle}: ${n} waves, ${xacts} queries`);
    expect(n).toBeLessThanOrEqual(6);
  });

  it("the first paint — all five reads at once, by handle — waits through at most 17 waves (it was 28: the doc, then the rest)", async () => {
    const { result, waves: n, xacts } = await waves(() =>
      Promise.all([
        get(`/docs/${handle}`),
        get(`/acs/doc/${handle}`),
        get(`/issues/doc/${handle}`),
        get(`/assets/doc/${handle}`),
        get(`/comments/doc/${handle}`),
      ]),
    );
    expect(result.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    console.log(`[spec-page-load] first paint (5 reads in parallel): ${n} waves, ${xacts} queries`);
    expect(n).toBeLessThanOrEqual(17);
  });

  it("the journey-state read the page makes after paint waits through at most 6 waves (it was 11)", async () => {
    const { result, waves: n, xacts } = await waves(() =>
      Promise.resolve(app.request("/api/me/journey-state", { headers: { Authorization: `Bearer ${bearer}`, Host: "memex.ai" } })),
    );
    expect(result.status).toBe(200);
    console.log(`[spec-page-load] GET /api/me/journey-state: ${n} waves, ${xacts} queries`);
    expect(n).toBeLessThanOrEqual(6);
  });
});
