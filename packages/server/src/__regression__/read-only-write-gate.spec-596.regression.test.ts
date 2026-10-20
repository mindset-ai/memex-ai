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
// Scope: tenant-prefixed routes only. Flat /api/<root> routes carry no path Memex,
// so the caller's access level there is null and the gate does not apply.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces, users } from "../db/schema.js";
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

async function call(method: string, path: string, bearer: string): Promise<{ status: number; error?: unknown }> {
  const res = await app.request(path, {
    method,
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      Host: "memex.ai",
    },
    body: method === "DELETE" ? undefined : "{}",
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return { status: res.status, error: body.error };
}

const refusedByGate = (r: { status: number; error?: unknown }) =>
  r.status === 403 && r.error === READ_ONLY_PUBLIC_MESSAGE;

describe("every mutating tenant route refuses a read-only caller (spec-596 ac-3)", () => {
  let reader: { bearer: string };
  let nsSlug: string;
  let memexSlug: string;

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
});
