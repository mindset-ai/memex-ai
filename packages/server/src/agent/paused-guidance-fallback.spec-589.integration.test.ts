// spec-589 t-5 review (dec-5, ac-15) — the paused line must not become invisible
// when something around it fails, and must cost nothing on a Spec that is not paused.
//
//   - M1: the lead's three parts (superseded, paused, replaces) are composed
//     independently. A failing predecessor lookup on a paused Spec still yields the
//     paused line, and the failure is logged with its error object (std-53, std-14).
//   - M3: when the journal cannot say who paused the Spec and why — no `paused`
//     row behind a set `paused_at`, or a lookup that rejects — the line still
//     renders, from `paused_at` alone, and the rejection is logged.
//   - std-39: a read of an unpaused Spec issues no pause lookup at all.
//
// The two services are wrapped (not replaced) so every other test path runs the
// real code; a per-test switch makes one call reject, and counters record calls.
//
// std-37: a fresh namespace / org / Memex / user per file; teardown deletes only
// this file's rows. TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { renderPausedHeaderLine } from "@memex/shared";
import { db } from "../db/connection.js";
import {
  users,
  namespaces,
  orgs,
  orgMemberships,
  memexes,
  documents,
  specLifecycleEvents,
} from "../db/schema.js";
import { createDocDraft } from "../services/documents.js";
import { supersedeSpec } from "../services/supersession.js";
import { latestPauseByDoc, pauseSpec } from "../services/spec-pause.js";
import { createMcpServer } from "../mcp/tools.js";

const control = vi.hoisted(() => ({
  failLatestPause: false,
  failPredecessors: false,
  latestPauseCalls: 0,
  overrideCalls: 0,
}));

vi.mock("../services/spec-pause.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/spec-pause.js")>();
  return {
    ...actual,
    latestPauseByDoc: (...args: Parameters<typeof actual.latestPauseByDoc>) => {
      control.latestPauseCalls += 1;
      return control.failLatestPause
        ? Promise.reject(new Error("journal unavailable"))
        : actual.latestPauseByDoc(...args);
    },
    hasPauseOverride: (...args: Parameters<typeof actual.hasPauseOverride>) => {
      control.overrideCalls += 1;
      return actual.hasPauseOverride(...args);
    },
  };
});

vi.mock("../services/supersession.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/supersession.js")>();
  return {
    ...actual,
    listPredecessors: (...args: Parameters<typeof actual.listPredecessors>) =>
      control.failPredecessors
        ? Promise.reject(new Error("predecessor lookup unavailable"))
        : actual.listPredecessors(...args),
  };
});

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const REASON = "Parked until the review lands";
const created = { users: [] as string[], memexes: [] as string[], docs: [] as string[] };
let memexId: string;
let nsSlug: string;
let userId: string;

interface ToolResult {
  content: Array<{ type: string; text: string }>;
}

async function callMcp(name: string, args: Record<string, unknown>): Promise<string> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<
        string,
        { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> | ToolResult }
      >;
    }
  )._registeredTools;
  const res = await registry[name].handler(args, {} as unknown);
  return res.content.map((c) => c.text).join("\n");
}

const firstLine = (out: string): string => out.split("\n")[0] ?? "";

async function makeSpec(title: string): Promise<{ id: string; ref: string }> {
  const doc = await createDocDraft(memexId, title, `Purpose of ${title}.`, "spec");
  created.docs.push(doc.id);
  await db.update(documents).set({ status: "build" }).where(eq(documents.id, doc.id));
  return { id: doc.id, ref: `${nsSlug}/main/specs/${doc.handle}` };
}

beforeAll(async () => {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const [u] = await db
    .insert(users)
    .values({ email: `pgf589-${tag}@memex.ai`, name: "Fallback Tester" } as typeof users.$inferInsert)
    .returning();
  userId = u.id;
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: `pgf589-${tag}`, kind: "org" }).returning();
  nsSlug = ns.slug;
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `T ${tag}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [m] = await db
    .insert(memexes)
    .values({ namespaceId: ns.id, slug: "main", name: `T ${tag}` })
    .returning();
  memexId = m.id;
  created.memexes.push(m.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
});

afterEach(() => {
  control.failLatestPause = false;
  control.failPredecessors = false;
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (created.docs.length) {
    await db.update(documents).set({ supersededByDocId: null }).where(inArray(documents.id, created.docs));
    await db.delete(specLifecycleEvents).where(inArray(specLifecycleEvents.briefId, created.docs));
    await db.delete(documents).where(inArray(documents.id, created.docs));
  }
  if (created.memexes.length) await db.delete(memexes).where(inArray(memexes.id, created.memexes));
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users));
});

describe("M1 — the paused line survives a failing neighbour in the lead (ac-15)", () => {
  it("a failing predecessor lookup on a paused, superseded Spec still yields the supersession and paused lines, and is logged", async () => {
    tagAc(AC(15));
    tagAc(AC(5));
    const spec = await makeSpec("Paused with a failing neighbour");
    const successor = await makeSpec("Its successor");
    await supersedeSpec(memexId, spec.id, successor.id, "absorbed", { actorUserId: userId, channel: "rest_ui" });
    await pauseSpec(memexId, spec.id, REASON, { actorUserId: userId, channel: "rest_ui" });
    const info = (await latestPauseByDoc(memexId, [spec.id])).get(spec.id);
    if (!info) throw new Error("no paused row");
    const header = renderPausedHeaderLine({ by: info.byName, at: info.at, reason: info.reason });

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    control.failPredecessors = true;
    const lines = (await callMcp("get_doc", { ref: spec.ref })).split("\n");

    expect(lines[0]).toContain("SUPERSEDED BY");
    expect(lines[2]).toBe(header);
    const errors = logged.mock.calls.flat();
    expect(errors.some((a) => a instanceof Error && a.message === "predecessor lookup unavailable")).toBe(true);
  });
});

describe("M3 — the paused line renders from paused_at when the journal cannot say more (ac-15)", () => {
  it("paused_at set with no journal row: the line has no name and no reason, dated from paused_at", async () => {
    tagAc(AC(15));
    const spec = await makeSpec("Flag without a journal row");
    const pausedAt = new Date("2026-10-20T08:00:00Z");
    await db.update(documents).set({ pausedAt }).where(eq(documents.id, spec.id));

    const out = await callMcp("get_doc", { ref: spec.ref });
    expect(firstLine(out)).toBe(renderPausedHeaderLine({ by: null, at: pausedAt, reason: "" }));
  });

  it("a rejected journal lookup renders the same fallback and logs the error object", async () => {
    tagAc(AC(15));
    const spec = await makeSpec("Journal lookup rejects");
    await pauseSpec(memexId, spec.id, REASON, { actorUserId: userId, channel: "rest_ui" });
    const [row] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, spec.id));
    if (!row?.pausedAt) throw new Error("not paused");

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    control.failLatestPause = true;
    const out = await callMcp("get_doc", { ref: spec.ref });

    expect(firstLine(out)).toBe(renderPausedHeaderLine({ by: null, at: row.pausedAt, reason: "" }));
    const call = logged.mock.calls.find((c) => String(c[0]).includes("paused header lookup failed"));
    expect(call, "the rejection must be logged").toBeDefined();
    expect(call?.some((a) => a instanceof Error && a.message === "journal unavailable")).toBe(true);
  });
});

describe("std-39 — an unpaused read pays for no pause lookup (ac-15)", () => {
  it("get_doc on an unpaused Spec issues no latestPauseByDoc and no hasPauseOverride; a paused one issues a bounded few", async () => {
    tagAc(AC(15));
    const plain = await makeSpec("Never paused");
    control.latestPauseCalls = 0;
    control.overrideCalls = 0;
    await callMcp("get_doc", { ref: plain.ref });
    await callMcp("get_doc", { ref: plain.ref, verbose: true });
    expect(control.latestPauseCalls).toBe(0);
    expect(control.overrideCalls).toBe(0);

    const parked = await makeSpec("Paused once");
    await pauseSpec(memexId, parked.id, REASON, { actorUserId: userId, channel: "rest_ui" });
    control.latestPauseCalls = 0;
    control.overrideCalls = 0;
    await callMcp("get_doc", { ref: parked.ref });
    // Two latest-pause reads on a PAUSED Spec only: getDoc derives the doc's own
    // pause fields (t-7, the same read the web pages use) and the guidance seat
    // reads the pause for its header line (t-5). Each is one indexed query on
    // the paused path; the unpaused path above pays for neither [per std-39].
    expect(control.latestPauseCalls).toBe(2);
    expect(control.overrideCalls).toBe(1);
  });
});
