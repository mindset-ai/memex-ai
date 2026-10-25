// spec-593 t-3 (ac-12) — the milestone REST reads, under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS and would pass these for the wrong reason). Driven through the full Hono
// app, it proves each read the page makes sees its own Memex's rows: the list's and the
// detail's pendingReasonCount, the per-event `pending` (readPendingReasons, read before the
// page's transaction), `specLinkable` (a probe of this Memex's own documents rows, which a
// context-less read would silently answer "false" for) and the needsReason page; and that a
// handle from another Memex is the plain 404 on all three routes (std-7).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

import { db } from "../db/connection.js";
import { app } from "../app.js";
import { memexes, namespaces } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import type { RequestCtx } from "../services/mutate.js";
import { removeTagFromDoc } from "../services/tags.js";
import { createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

interface Tenant {
  fx: MilestoneFixtureMemex;
  path: string;
  bearer: string;
}

interface WireEvent {
  id: string;
  kind: string;
  specHandle: string | null;
  pending: boolean;
  specLinkable: boolean;
  reasonAddedChannel: string | null;
}

let a: Tenant;
let b: Tenant;
let own: { handle: string; leaver: FixtureSpec };
let foreign: { handle: string };

async function tenant(prefix: string): Promise<Tenant> {
  const fx = await seedMilestoneMemex(prefix);
  await ensureUserNamespace(fx.actor.id);
  const [row] = await db
    .select({ ns: namespaces.slug, slug: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, fx.memexId));
  return { fx, path: `/api/${row.ns}/${row.slug}`, bearer: signSessionToken(fx.actor.id) };
}

/** A started milestone of `t` with one member untagged after Start: one pending spec_left. */
async function withPendingLeave(t: Tenant, value: string, extraMilestones = 0) {
  const ctx: RequestCtx = { actorUserId: t.fx.actor.id, channel: "rest_ui" };
  const make = (v: string) =>
    createMilestone(ctx, t.fx.memexId, { title: v, ownerUserId: t.fx.actor.id, targetDate: "2027-03-01", tag: { kind: "new", value: v } });
  // Numbers the milestone past the other tenant's, so its handle names nothing there.
  for (let i = 0; i < extraMilestones; i += 1) await make(`${value}-pad-${i}`);
  const ms = await make(value);
  const leaver = await seedSpec(t.fx.memexId);
  const stays = await seedSpec(t.fx.memexId);
  await linkTag(t.fx.memexId, ms.tag.id, [leaver.id, stays.id]);
  await startMilestone(ctx, t.fx.memexId, ms.handle);
  await removeTagFromDoc(ctx, t.fx.memexId, leaver.id, ms.tag.id);
  return { handle: ms.handle, leaver };
}

function get(t: Tenant, path: string): Promise<Response> {
  const headers = new Headers({ Host: "memex.ai", Authorization: `Bearer ${t.bearer}` });
  return Promise.resolve(app.request(`${t.path}${path}`, { method: "GET", headers }));
}

async function body(t: Tenant, path: string): Promise<Record<string, unknown>> {
  const res = await get(t, path);
  expect(res.status, path).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

beforeAll(async () => {
  a = await tenant("s593restrlsa");
  b = await tenant("s593restrlsb");
  own = await withPendingLeave(a, `rest-rls-own-${Date.now().toString(36)}`);
  foreign = await withPendingLeave(b, `rest-rls-foreign-${Date.now().toString(36)}`, 1);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-593 t-3 REST reads under memex_app", () => {
  it("the list and the detail count their own Memex's pending change", async () => {
    tagAc(AC(12));
    const items = (await body(a, "/milestones")).milestones as Array<{ handle: string; pendingReasonCount: number }>;
    expect(items.find((m) => m.handle === own.handle)?.pendingReasonCount).toBe(1);
    const detail = await body(a, `/milestones/${own.handle}`);
    expect(detail.pendingReasonCount).toBe(1);
    expect(detail).not.toHaveProperty("pendingReasons");
    const latest = (detail.history as { events: WireEvent[] }).events;
    expect(latest.filter((e) => e.pending).map((e) => [e.kind, e.specHandle])).toEqual([["spec_left", own.leaver.handle]]);
  });

  it("a history page flags the pending change and links the Specs still in this Memex", async () => {
    tagAc(AC(12));
    const page = (await body(a, `/milestones/${own.handle}/history`)).events as WireEvent[];
    const leave = page.find((e) => e.kind === "spec_left")!;
    expect(leave).toMatchObject({ pending: true, specLinkable: true, specHandle: own.leaver.handle, reasonAddedChannel: null });
    const filtered = await body(a, `/milestones/${own.handle}/history?needsReason=true`);
    expect(filtered).toMatchObject({ total: 1, pageCount: 1, hasMore: false });
    expect((filtered.events as WireEvent[]).map((e) => e.id)).toEqual([leave.id]);
  });

  it("another Memex's milestone is the plain 404 on all three routes", async () => {
    tagAc(AC(12));
    for (const path of [`/milestones/${foreign.handle}`, `/milestones/${foreign.handle}/history`, `/milestones/${foreign.handle}/history?needsReason=true`]) {
      const res = await get(a, path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: `Milestone ${foreign.handle} not found` });
    }
    const items = (await body(a, "/milestones")).milestones as Array<{ handle: string }>;
    expect(items.map((m) => m.handle)).not.toContain(foreign.handle);
  });
});
