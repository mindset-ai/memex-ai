// spec-590 — what the milestone API tells a caller who should learn nothing, proved
// end to end: the real /mcp endpoint (an OAuth bearer through app.ts, JSON-RPC
// tools/call) and the real REST routes (a session bearer through memexResolver and the
// route's gates), against a real Postgres.
//
//   - std-7 / ac-37: an ms-N ref and a milestone AC ref into a Memex the caller cannot
//     read give the byte-identical refusal a ref that does not exist gets, over MCP AND
//     REST, for reads and writes alike. Since spec-590 dec-14 the MCP half holds
//     because the ref resolver checks read access before it resolves anything.
//   - ac-10, the missing end-to-end slice: the switched-off refusals were proved by
//     calling the MCP handlers directly (mcp/milestones-*.spec-590.integration) and the
//     REST routes in full (routes/milestones.spec-590.integration). Nothing yet drove
//     the switched-off MCP refusals through the HTTP endpoint an agent actually calls;
//     this file does, for list, get (milestone and milestone AC refs) and the
//     `milestone` verbs.
//
// Fixtures follow std-37: unique users, Orgs and Memexes per run, removed in afterAll.
// EMBEDDING_DISABLED keeps every search on its FTS arm (no network).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.OAUTH_ENABLED = "1";
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces, orgMemberships, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { signAccessToken } from "../services/oauth/access-tokens.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { createOrgForUser } from "../services/orgs.js";
import { MILESTONES_DISABLED_MESSAGE, addMilestoneAc, createMilestone } from "../services/milestones/index.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;
const run = crypto.randomUUID().slice(0, 8);
const SECRET = "Confidential launch milestone";

interface Person {
  id: string;
  session: string;
  oauth: string;
}
interface Tenant {
  ns: string;
  slug: string;
  memexId: string;
  /** `<ns>/<slug>` — the MCP `memex` argument and the ref prefix. */
  ref: string;
}
interface Seeded {
  handle: string;
  acHandle: string;
}

const createdUsers: string[] = [];
const createdNamespaces: string[] = [];

async function person(label: string): Promise<Person> {
  const [user] = await db
    .insert(users)
    .values({ email: `s590-boundary-${label}-${run}@example.com`, name: `Boundary ${label}`, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return {
    id: user.id,
    session: signSessionToken(user.id),
    oauth: signAccessToken({ userId: user.id, orgId: null, clientId: "spec-590-t-21", scopes: ["memex.full"] }),
  };
}

async function memexIn(namespaceId: string, ns: string, slug: string, enabled: boolean): Promise<Tenant> {
  const [memex] = await db.insert(memexes).values({ namespaceId, slug, name: slug, milestonesEnabled: enabled }).returning();
  return { ns, slug, memexId: memex.id, ref: `${ns}/${slug}` };
}

/** A milestone with one AC, made while the switch is on (whatever it is later). */
async function seedMilestone(t: Tenant, ownerId: string, tag: string): Promise<Seeded> {
  await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, t.memexId));
  const ctx = { actorUserId: ownerId, channel: "rest_ui" as const };
  const ms = await createMilestone(ctx, t.memexId, { title: SECRET, ownerUserId: ownerId, tag: { kind: "new", value: tag } });
  const ac = await addMilestoneAc(ctx, t.memexId, ms.handle, "Customers can buy the launch bundle");
  return { handle: ms.handle, acHandle: ac.handle };
}

/** One tools/call over the real /mcp endpoint; the whole result, as a comparable string. */
async function mcp(who: Person, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${who.oauth}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const raw = await res.text();
  const data = raw.split("\n").find((l) => l.startsWith("data: "));
  if (!data) throw new Error(`No SSE data (HTTP ${res.status}): ${raw}`);
  const body = JSON.parse(data.slice(6)) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
  const text = (body.result?.content ?? []).map((c) => c.text).join("\n");
  return `${res.status}|${body.result?.isError ? "error" : "ok"}|${text}`;
}

/** One REST call; status and the raw body bytes. */
async function rest(who: Person, method: string, path: string, body?: unknown): Promise<string> {
  const headers = new Headers({ "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${who.session}` });
  const res = await app.request(`/api${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return `${res.status}|${await res.text()}`;
}

let owner: Person; // org X: owns the Memexes below
let stranger: Person; // org Y only: cannot read org X's private Memex
let x: Tenant; // org X, private, Milestones on
let dark: Tenant; // org X, private, Milestones OFF (holds a milestone made while on)
let seeded: Seeded;
let hidden: Seeded;

beforeAll(async () => {
  owner = await person("owner");
  stranger = await person("stranger");
  const orgX = await createOrgForUser({ slug: `s590bx-${run}`, name: "Boundary X", userId: owner.id });
  const orgY = await createOrgForUser({ slug: `s590by-${run}`, name: "Boundary Y", userId: stranger.id });
  createdNamespaces.push(orgX.namespace.id, orgY.namespace.id);
  x = await memexIn(orgX.namespace.id, orgX.namespace.slug, "main", true);
  dark = await memexIn(orgX.namespace.id, orgX.namespace.slug, "dark", false);
  seeded = await seedMilestone(x, owner.id, `boundary-${run}`);
  hidden = await seedMilestone(dark, owner.id, `hidden-${run}`);
  await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, dark.memexId));
  // Guards the fixture: the stranger really is outside org X.
  const rows = await db.select().from(orgMemberships).where(inArray(orgMemberships.userId, [stranger.id]));
  expect(rows.map((r) => r.orgId)).toEqual([orgY.org.id]);
});

afterAll(async () => {
  await db.delete(namespaces).where(inArray(namespaces.id, createdNamespaces)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

describe("std-7 / ac-37: an unreadable Memex reveals nothing about its milestones", () => {
  it("over MCP, every milestone read and write on a present ref is refused exactly as on an absent one", async () => {
    tagAc(AC(37));
    const ms = (h: string) => `${x.ref}/milestones/${h}`;
    const present = { ms: ms(seeded.handle), ac: `${ms(seeded.handle)}/acs/${seeded.acHandle}` };
    const absent = { ms: ms("ms-99999"), ac: `${ms(seeded.handle)}/acs/ac-9999`, acOfAbsent: `${ms("ms-99999")}/acs/ac-1` };
    const shapes: Array<[string, (ref: string) => Record<string, unknown>]> = [
      ["get", (ref) => ({ ref })],
      ["get", (ref) => ({ ref, view: "history" })],
      ["milestone", (ref) => ({ verb: "update", ref, title: "x" })],
      ["milestone", (ref) => ({ verb: "ac", ref, statement: "x" })],
      ["milestone", (ref) => ({ verb: "archive", ref })],
    ];
    for (const [tool, args] of shapes) {
      const expected = await mcp(stranger, tool, args(present.ms));
      expect(expected, `${tool} ${JSON.stringify(args(present.ms))}`).toMatch(/^200\|error\|/);
      expect(expected).not.toContain(SECRET);
      expect(await mcp(stranger, tool, args(absent.ms)), `${tool} absent ms`).toBe(expected);
    }
    // The milestone AC ref, read and edited: one refusal for the present AC, an absent
    // AC of the present milestone, and an AC of an absent milestone.
    const acShapes: Array<[string, (ref: string) => Record<string, unknown>]> = [
      ["get", (ref) => ({ ref })],
      ["milestone", (ref) => ({ verb: "ac", ref, statement: "x" })],
    ];
    for (const [tool, args] of acShapes) {
      const expected = await mcp(stranger, tool, args(present.ac));
      expect(expected).toMatch(/^200\|error\|/);
      for (const ref of [absent.ac, absent.acOfAbsent]) {
        expect(await mcp(stranger, tool, args(ref)), `${tool} ${ref}`).toBe(expected);
      }
    }
    // And the stranger's refusal is the one a whole Memex gets: it names no milestone.
    expect(await mcp(stranger, "list", { of: "milestones", memex: x.ref })).toMatch(/^200\|error\|/);
  });

  it("over REST, every milestone route on a present handle is the byte-identical 404 an absent one gets", async () => {
    tagAc(AC(37));
    const base = `/${x.ns}/${x.slug}/milestones`;
    const routes: Array<[string, (h: string, ac: string) => string, unknown]> = [
      ["GET", (h) => `${base}/${h}`, undefined],
      ["GET", (h) => `${base}/${h}/history`, undefined],
      ["PATCH", (h) => `${base}/${h}`, { title: "x" }],
      ["POST", (h) => `${base}/${h}/acs`, { statement: "x" }],
      ["PATCH", (h, ac) => `${base}/${h}/acs/${ac}`, { statement: "x" }],
      ["POST", (h) => `${base}/${h}/archive`, {}],
    ];
    for (const [method, path, body] of routes) {
      const expected = await rest(stranger, method, path(seeded.handle, seeded.acHandle), body);
      expect(expected, `${method} ${path(seeded.handle, seeded.acHandle)}`).toMatch(/^404\|/);
      expect(expected).not.toContain(SECRET);
      expect(await rest(stranger, method, path("ms-99999", "ac-1"), body), `${method} absent`).toBe(expected);
      expect(await rest(stranger, method, path(seeded.handle, "ac-9999"), body), `${method} absent AC`).toBe(expected);
    }
  });

  it("positive control: the owner reaches the same milestone and AC, so the refusals above are about access", async () => {
    tagAc(AC(37));
    const read = await mcp(owner, "get", { ref: `${x.ref}/milestones/${seeded.handle}/acs/${seeded.acHandle}` });
    expect(read).toMatch(/^200\|ok\|/);
    expect(await rest(owner, "GET", `/${x.ns}/${x.slug}/milestones/${seeded.handle}`)).toMatch(/^200\|/);
  });
});

describe("ac-10: with Milestones off, the real /mcp endpoint refuses as if milestones did not exist", () => {
  const fixed = `200|error|Not found: ${MILESTONES_DISABLED_MESSAGE}`;

  it("list({ of: 'milestones' }) and every `milestone` verb return the one fixed refusal, naming nothing", async () => {
    tagAc(AC(10));
    tagAc(AC(38));
    const ref = `${dark.ref}/milestones/${hidden.handle}`;
    const calls: Array<[string, Record<string, unknown>]> = [
      ["list", { of: "milestones", memex: dark.ref }],
      ["milestone", { verb: "create", memex: dark.ref, title: "x", owner: "nobody@example.com", tag: { kind: "new", value: "x" } }],
      ["milestone", { verb: "update", ref, title: "x" }],
      ["milestone", { verb: "ac", ref, statement: "x" }],
      ["milestone", { verb: "rank", ref, top: true }],
      ["milestone", { verb: "archive", ref }],
    ];
    for (const [tool, args] of calls) {
      const got = await mcp(owner, tool, args);
      expect(got, `${tool} ${JSON.stringify(args)}`).toBe(fixed);
    }
  });

  it("get on a hidden milestone or its AC is the identical not-found an absent ref gets", async () => {
    tagAc(AC(10));
    tagAc(AC(38));
    const ms = (h: string) => `${dark.ref}/milestones/${h}`;
    const norm = (s: string, ref: string) => s.split(ref).join("<REF>").replace(/ms-\d+/g, "ms-N");
    const pairs: Array<[string, string]> = [
      [ms(hidden.handle), ms("ms-99999")],
      [`${ms(hidden.handle)}/acs/${hidden.acHandle}`, `${ms("ms-99999")}/acs/${hidden.acHandle}`],
    ];
    for (const [present, absent] of pairs) {
      const got = await mcp(owner, "get", { ref: present });
      expect(got).toMatch(/^200\|error\|Not found: /);
      expect(got).not.toContain(SECRET);
      // The messages echo the caller's own ref; with that normalised they are the same.
      expect(norm(got, present)).toBe(norm(await mcp(owner, "get", { ref: absent }), absent));
    }
  });

  it("positive control: the same calls succeed once the switch is on", async () => {
    tagAc(AC(10));
    await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, dark.memexId));
    try {
      const listed = await mcp(owner, "list", { of: "milestones", memex: dark.ref });
      expect(listed).toMatch(/^200\|ok\|/);
      expect(listed).toContain(SECRET);
    } finally {
      await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, dark.memexId));
    }
  });
});
