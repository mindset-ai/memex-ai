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
  // spec-585: the Mindset agents' tool surface (its own canWriteMemex gate, as /llm)
  // and the caller's own conversation pointer.
  (p) => p.startsWith(`${TENANT}agent-tools/`),
  (p) => p === `${TENANT}mindset/conversation`,
  (p) => p === `${TENANT}presence`,
  (p) => p === `${TENANT}execution-plans/readiness`,
  // Not behind the strict session layer at all: the front-end engagement capture
  // (spec-244) is mounted on publicSessionMiddleware by design — anonymous no-ops
  // to 204 — and records an allowlisted usage event, never Memex content.
  (p) => p === `${TENANT}telemetry`,
];
const isOptedOut = (path: string) => READ_ONLY_OPT_OUTS.some((match) => match(path));

// Flat /api/<root>/ roots with mutating routes that are NOT a tenant router's flat
// mount, grouped by why. Every other flat root is DERIVED from the router table and
// treated as a tenant flat mount — so a new mountFlatApi of a tenant router is
// scanned without anyone adding it here. An entry that matches no root is stale.
const FLAT_EXCLUSIONS: Record<string, string[]> = {
  // Writes to the caller's own account / org / platform, not to a Memex.
  // spec-693: "getting-started" mints the caller's own setup token (user-scoped mcp_tokens).
  userLevel: ["me", "orgs", "namespaces", "invites", "hook-keys", "backstage", "consent", "waitlist", "getting-started"],
  // Authenticated by something other than a web session (token, key, signature).
  // spec-660: "storage" is the local StorageProvider's signed upload/read (an HMAC token
  // is the auth; never mounted on prod).
  // spec-692 t-2: "outcome-events" is authenticated by an Outcome events sending key.
  ownAuth: ["auth", "test-events", "outcome-events", "spec-checkout", "internal", "email", "postmark", "stripe", "mcp", "cli", "share", "storage"],
  // Opted out of the gate on purpose (dec-3) — reads in substance.
  optedOut: ["llm", "execution-plans", "telemetry"],
};
// Mounted only under an env flag (OAUTH_ENABLED, MEMEX_ANTHROPIC_FAKE, dev tools), so
// present in some runs and absent in others: excluded from the scan AND from the
// staleness check, or the suite's verdict would depend on who runs it.
const CONDITIONAL_ROOTS = ["oauth", "__test__", "__dev__"];
const EXCLUDED_ROOTS = new Set([...Object.values(FLAT_EXCLUSIONS).flat(), ...CONDITIONAL_ROOTS]);

function mutatingFlatRoutes(): Array<{ method: string; path: string; root: string }> {
  const seen = new Set<string>();
  const out: Array<{ method: string; path: string; root: string }> = [];
  for (const r of app.routes) {
    if (!MUTATING.has(r.method) || r.path.endsWith("*")) continue;
    if (!r.path.startsWith("/api/") || r.path.startsWith(TENANT)) continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ method: r.method, path: r.path, root: r.path.split("/")[2] });
  }
  return out;
}

const flatTenantRoots = () =>
  [...new Set(mutatingFlatRoutes().map((r) => r.root))].filter((root) => !EXCLUDED_ROOTS.has(root));

// Router file per flat root. Defaults to routes/<root>.ts; a root whose router
// lives elsewhere must be named here, or the scan fails asking for it.
const ROUTER_FILE: Record<string, string> = { docs: "documents.ts" };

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

  it("flat mounts: every mutating handler of every flat-mounted tenant router calls requireMemexId(c)", async () => {
    tagAc(AC_GUARD);

    const { readFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const roots = flatTenantRoots();
    expect(roots.length, "derived flat tenant roots").toBeGreaterThanOrEqual(6);
    for (const root of roots) {
      const file = join(__dirname, "../routes", ROUTER_FILE[root] ?? `${root}.ts`);
      expect(existsSync(file), `flat root "${root}": name its router file in ROUTER_FILE, or exclude it with a reason`).toBe(true);
      // Comments stripped, so a comment mentioning requireMemexId(c) cannot satisfy the scan.
      const src = readFileSync(file, "utf-8").replace(/^\s*\/\*[\s\S]*?\*\//gm, "").replace(/^\s*\/\/.*$/gm, "");
      const blocks = src.split(/\n(?=[a-zA-Z]+\.(?:get|post|put|patch|delete|on|use)\()/);
      const handlers = blocks.filter((b) => /^[a-zA-Z]+\.(post|put|patch|delete)\("/.test(b));
      // Tie the scan to the router table, so a handler the scan misses is a red test.
      const tableCount = mutatingFlatRoutes().filter((r) => r.root === root).length;
      expect(handlers.length, `${root}: scanned handlers vs router table`).toBe(tableCount);
      for (const b of handlers) {
        const label = b.slice(0, b.indexOf("\n"));
        expect(b.slice(0, 800), `${label} must call requireMemexId(c)`).toMatch(/requireMemexId\(c\)/);
      }
    }
  });

  it("flat mounts: every exclusion still names a flat root in the table (no stale entries)", () => {
    tagAc(AC_GUARD);
    const roots = new Set(mutatingFlatRoutes().map((r) => r.root));
    for (const [why, list] of Object.entries(FLAT_EXCLUSIONS)) {
      for (const root of list) expect(roots.has(root), `${why} exclusion "${root}" matches no flat root`).toBe(true);
    }
  });
});
