// spec-656 ac-6 — a scripted MCP session that builds a Spec, measured.
//
// Drives the REAL MCP server (createMcpServer → the choke point → the guidance
// seat) through one Spec's draft → specify → build loop, twice: once with an MCP
// session id (the cadence key) and once without one. Everything after the
// FOOTER_DELIMITER is guidance; the test sums it per run.
//
// Without a session id the seat cannot ration anything, so that run is the
// "every response carries the whole steer" shape this Spec removes; with one,
// the rationed lines (phase essence, untested-AC nag, standards readout,
// "Replaces") are said once. The figures are logged so they can be recorded on
// the Spec (ac-6), and the session run must come in materially smaller.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  memexes,
  namespaces,
  orgs,
  orgMemberships,
  documents,
  users,
} from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { splitToolResult } from "../mcp/footer-delimiter.js";

const AC6 = "mindset-prod/memex-building-itself/specs/spec-656/acs/ac-6";

const created = { users: [] as string[], memexes: [] as string[], sessions: [] as string[] };

afterAll(async () => {
  if (created.sessions.length) {
    await db
      .execute(
        sql`DELETE FROM agent_session_claims WHERE session_id IN (${sql.join(
          created.sessions.map((k) => sql`${k}`),
          sql`, `,
        )})`,
      )
      .catch(() => {});
  }
  if (created.memexes.length) {
    await db.delete(documents).where(inArray(documents.memexId, created.memexes)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  }
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

async function setupActor(prefix: string) {
  const sub = `${prefix}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [a] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: `Test ${sub}` }).returning();
  created.memexes.push(a.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  return { userId: u.id as string, memex: `${ns.slug}/main` };
}

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

interface RunFigures {
  calls: number;
  totalChars: number;
  guidanceChars: number;
}

/** Run the scripted session and return what it cost. */
async function scriptedSession(sessionId: string | undefined): Promise<RunFigures> {
  const actor = await setupActor("s656bytes");
  const server = createMcpServer(actor.userId, undefined, sessionId);
  const registry = (
    server as unknown as {
      _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
    }
  )._registeredTools;
  const figures: RunFigures = { calls: 0, totalChars: 0, guidanceChars: 0 };
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const res = await registry[name].handler(args, {} as unknown);
    const text = res.content.map((c) => c.text).join("\n");
    if (res.isError) throw new Error(`${name} failed: ${text}`);
    figures.calls++;
    figures.totalChars += text.length;
    figures.guidanceChars += (splitToolResult(text).footer ?? "").length;
    return text;
  };
  const none = { none: true, verdict: {} };

  const createdText = await call("create_doc", {
    memex: actor.memex,
    title: "Scripted session",
    purpose: "A Spec built end to end by a scripted MCP session.",
  });
  const handle = createdText.match(/specs\/(spec-\d+)/)?.[1];
  if (!handle) throw new Error(`no spec handle in: ${createdText}`);
  const ref = `${actor.memex}/specs/${handle}`;

  for (const statement of ["Scope one.", "Scope two.", "Scope three."]) {
    await call("ac", { verb: "create", ref, kind: "scope", statement });
  }
  await call("get_doc", { ref });
  await call("spec", { verb: "update", ref, status: "specify" });
  await call("get_doc", { ref });
  const decRefs: string[] = [];
  for (const title of ["Which store?", "Which wire format?"]) {
    const out = await call("decision", { verb: "create", ref, title, facetBallot: none });
    const m = out.match(/decisions\/(dec-\d+)/);
    if (m) decRefs.push(`${ref}/decisions/${m[1]}`);
  }
  await call("get_doc", { ref });
  for (const decRef of decRefs) {
    await call("decision", { verb: "resolve", ref: decRef, resolution: "The first option, because it is simplest." });
    await call("ac", {
      verb: "create",
      ref,
      kind: "implementation",
      parent_decision_ref: decRef,
      statement: "The chosen option is what the code does.",
    });
  }
  await call("get_doc", { ref });
  await call("list", { of: "acs", ref });
  await call("spec", { verb: "update", ref, status: "build" });
  const taskRefs: string[] = [];
  for (const title of ["Build the store", "Build the wire format"]) {
    const out = await call("task", { verb: "create", ref, title, description: "Do it.", facetBallot: none });
    const m = out.match(/tasks\/(t-\d+)/);
    if (m) taskRefs.push(`${ref}/tasks/${m[1]}`);
  }
  for (const taskRef of taskRefs) {
    await call("get_doc", { ref });
    await call("task", { verb: "update", ref: taskRef, status: "in_progress" });
    await call("get", { ref: taskRef });
    await call("task", { verb: "update", ref: taskRef, status: "complete" });
  }
  await call("get_doc", { ref });
  await call("list", { of: "acs", ref });
  await call("get", { ref: decRefs[0] });
  return figures;
}

describe("spec-656 ac-6 — a scripted session's guidance bytes", () => {
  let withSession: RunFigures;
  let withoutSession: RunFigures;

  beforeAll(async () => {
    const sessionId = `s656-bytes-${process.pid}-${Date.now()}`;
    created.sessions.push(sessionId);
    withSession = await scriptedSession(sessionId);
    withoutSession = await scriptedSession(undefined);
    // eslint-disable-next-line no-console
    console.log(
      `[spec-656 ac-6] scripted session: ${withSession.calls} calls · guidance ${withSession.guidanceChars} chars ` +
        `(of ${withSession.totalChars} total) with a session id; ` +
        `${withoutSession.guidanceChars} chars (of ${withoutSession.totalChars}) without one`,
    );
  }, 120_000);

  it("a session that keeps its id receives materially less guidance than one that cannot be rationed", () => {
    tagAc(AC6);
    expect(withSession.calls).toBe(withoutSession.calls);
    expect(withSession.guidanceChars).toBeLessThan(withoutSession.guidanceChars * 0.75);
  });
});
