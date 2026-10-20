// spec-596 t-2 (ac-3) — every mutating tenant route refuses a read-only caller.
//
// The route list is READ FROM THE APP'S ROUTER TABLE, not written by hand, so a
// route added tomorrow is covered without anyone remembering this file. Each
// POST/PUT/PATCH/DELETE under /api/:namespace/:memex/ is called as a read-only
// caller (a non-member on a featured public Memex) and must come back with the
// write gate's refusal — unless it is one of the read-semantics routes opted out
// with allowReadOnlyWrites (dec-3), which must NOT be refused by the gate.
//
// Limit (stated in ac-3): this guard cannot tell a read wrongly gated from a
// write correctly gated — both "refuse". The read-only browsing e2e journey
// (ac-6) is what catches a read-semantics POST that is missing its opt-out.
//
// Flat mounts (/api/docs/…, /api/tasks/…) carry no path Memex, so the gate does not
// see them: the reader's access level there is null. They rely instead on an
// invariant — a reader holds ≥2 memberships, so no Memex is auto-resolved and
// requireMemexId refuses. A flat handler that derived its Memex from the ENTITY
// instead would let a reader write past the gate. Both halves are pinned below:
// the refusal itself (real entity, valid body), and a source scan, tied to the
// router table, that every flat-mounted mutating handler uses requireMemexId(c).
// User-level roots (me, orgs, auth, …) are not Memex writes, and roots with their
// own auth (test-events, spec-checkout, webhooks, …) are out of scope.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { documents, memexes, namespaces, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "../mcp/auth.js";

const AC_GUARD = "mindset-prod/memex-building-itself/specs/spec-596/acs/ac-3";

const TENANT = "/api/:namespace/:memex/";
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// The routes a read-only caller may reach (dec-3). Adding one here is a
// deliberate act: it must match an `allowReadOnlyWrites` registration at the
// route's mount site, or a mount that is permissive by design (named below).
const READ_ONLY_OPT_OUTS: Array<(path: string) => boolean> = [
  (p) => p.startsWith(`${TENANT}llm/`),
  (p) => p === `${TENANT}presence`,
  (p) => p === `${TENANT}qa-reports/view`,
  (p) => p === `${TENANT}execution-plans/readiness`,
  // Not behind the strict session layer at all: the front-end engagement capture
  // (spec-244) is mounted on publicSessionMiddleware by design — anonymous no-ops
  // to 204 — and records an allowlisted usage event, never Memex content.
  (p) => p === `${TENANT}telemetry`,
];
const isOptedOut = (path: string) => READ_ONLY_OPT_OUTS.some((match) => match(path));

// The flat mounts of the tenant routers, minus the two that are opted out of the
// gate (the in-app agent and the plan-readiness read).
const FLAT_TENANT_ROOTS = ["docs", "comments", "tasks", "decisions", "issues", "acs"];

function mutatingFlatTenantRoutes(): Array<{ method: string; path: string }> {
  const seen = new Set<string>();
  const out: Array<{ method: string; path: string }> = [];
  for (const r of app.routes) {
    if (!MUTATING.has(r.method) || r.path.endsWith("*")) continue;
    const root = r.path.split("/")[2];
    if (!r.path.startsWith("/api/") || r.path.startsWith(TENANT) || !FLAT_TENANT_ROOTS.includes(root)) continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: r.method, path: r.path });
  }
  return out;
}

function mutatingTenantRoutes(): Array<{ method: string; path: string }> {
  const seen = new Set<string>();
  const out: Array<{ method: string; path: string }> = [];
  for (const r of app.routes) {
    // A trailing wildcard is a middleware registration, not an endpoint.
    if (!MUTATING.has(r.method) || !r.path.startsWith(TENANT) || r.path.endsWith("*")) continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: r.method, path: r.path });
  }
  return out;
}

const createdUserIds: string[] = [];
const createdNamespaceIds: string[] = [];

afterAll(async () => {
  if (createdUserIds.length) {
    await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  }
  if (createdNamespaceIds.length) {
    await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaceIds)).catch(() => {});
  }
});

async function seedUser(): Promise<{ userId: string; bearer: string }> {
  const [user] = await db
    .insert(users)
    .values({
      email: `routeguard-${crypto.randomUUID()}@example.com`,
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUserIds.push(user.id);
  return { userId: user.id, bearer: signSessionToken(user.id) };
}

function concretePath(pattern: string, nsSlug: string, memexSlug: string): string {
  return pattern
    .replace(":namespace", nsSlug)
    .replace(":memex", memexSlug)
    .replace(/:[A-Za-z_]+(\{[^}]*\})?/g, crypto.randomUUID());
}

async function call(
  method: string,
  path: string,
  bearer: string,
  body: unknown = {},
): Promise<{ status: number; error?: unknown }> {
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      Host: "memex.ai",
    },
    body: method === "DELETE" ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: unknown };
  return { status: res.status, error: json.error };
}

const refusedByGate = (r: { status: number; error?: unknown }) =>
  r.status === 403 && r.error === READ_ONLY_PUBLIC_MESSAGE;

describe("every mutating tenant route refuses a read-only caller (spec-596 ac-3)", () => {
  let reader: { bearer: string };
  let nsSlug: string;
  let memexSlug: string;
  let docId: string;

  beforeAll(async () => {
    const owner = await seedUser();
    const created = await createOrgForUser({
      slug: `rg-${crypto.randomUUID().slice(0, 8)}`,
      name: "Route Guard Co",
      userId: owner.userId,
    });
    createdNamespaceIds.push(created.namespace.id);
    const [memex] = await db
      .insert(memexes)
      .values({
        namespaceId: created.namespace.id,
        slug: "main",
        name: "Route Guard",
        visibility: "public",
        isFeaturedDemo: true,
      })
      .returning();
    nsSlug = created.namespace.slug;
    memexSlug = memex.slug;
    reader = await seedUser();

    const [doc] = await db
      .insert(documents)
      .values({ memexId: memex.id, handle: "spec-1", title: "Original title", docType: "spec" })
      .returning();
    docId = doc.id;
  });

  it("the router table yields the mutating tenant routes (sanity: the walk is not empty)", () => {
    tagAc(AC_GUARD);
    expect(mutatingTenantRoutes().length).toBeGreaterThan(50);
  });

  it("each one is refused by the gate, or is a declared read-semantics opt-out the gate lets through", async () => {
    tagAc(AC_GUARD);

    const wronglyOpen: string[] = [];
    const optOutsRefused: string[] = [];
    for (const { method, path } of mutatingTenantRoutes()) {
      const result = await call(method, concretePath(path, nsSlug, memexSlug), reader.bearer);
      const label = `${method} ${path} → ${result.status}`;
      if (isOptedOut(path)) {
        if (refusedByGate(result)) optOutsRefused.push(label);
      } else if (!refusedByGate(result)) {
        wronglyOpen.push(label);
      }
    }

    expect(wronglyOpen, "mutating routes a read-only caller reached past the gate").toEqual([]);
    expect(optOutsRefused, "declared opt-outs the gate still refused").toEqual([]);
  });

  it("every declared opt-out still matches a route in the table (no stale entries)", () => {
    tagAc(AC_GUARD);
    const paths = mutatingTenantRoutes().map((r) => r.path);
    for (const [i, match] of READ_ONLY_OPT_OUTS.entries()) {
      expect(paths.some(match), `opt-out #${i} matches no route`).toBe(true);
    }
  });

  // A generic flat walk cannot prove this: every handler 400s on the walk's `{}`
  // body before it would write (measured — 47/47), so a handler deriving its Memex
  // from the entity would stay green. The flat surface is pinned by the two things
  // that actually protect it instead.
  it("flat mounts: a reader with a REAL entity id and a VALID body gets no Memex context, and nothing is written", async () => {
    tagAc(AC_GUARD);

    const { status, error } = await call("POST", `/api/docs/${docId}/title`, reader.bearer, { title: "Rewritten flat" });
    expect(status).toBe(400);
    expect(String(error)).toMatch(/Memex context required/);
    const [row] = await db.select({ title: documents.title }).from(documents).where(eq(documents.id, docId));
    expect(row.title).toBe("Original title");
  });

  it("flat mounts: every mutating handler of a flat-mounted tenant router takes its Memex from requireMemexId(c), never from the entity", async () => {
    tagAc(AC_GUARD);

    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fileFor: Record<string, string> = { docs: "documents.ts" };
    for (const root of FLAT_TENANT_ROOTS) {
      const src = readFileSync(join(__dirname, "../routes", fileFor[root] ?? `${root}.ts`), "utf-8");
      const blocks = src.split(/\n(?=[a-zA-Z]+\.(?:get|post|put|patch|delete|on|use)\()/);
      const handlers = blocks.filter((b) => /^[a-zA-Z]+\.(post|put|patch|delete)\("/.test(b));
      // Tie the scan to the router table, so a handler the scan misses is a red test.
      const tableCount = mutatingFlatTenantRoutes().filter((r) => r.path.split("/")[2] === root).length;
      expect(handlers.length, `${root}: scanned handlers vs router table`).toBe(tableCount);
      for (const b of handlers) {
        const label = b.slice(0, b.indexOf("\n"));
        expect(b.slice(0, 800), `${label} must take its Memex from requireMemexId(c)`).toMatch(/requireMemexId\(c\)/);
      }
    }
  });
});
