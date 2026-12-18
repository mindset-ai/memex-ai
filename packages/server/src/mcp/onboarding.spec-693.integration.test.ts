// spec-693 t-3 / spec-695: the MCP server onboards a new person's agent (spec-693 dec-3,
// dec-4; spec-695 dec-2, dec-6).
//
// A real SDK client talks to the in-process app over its fetch face, with a real `mxt_`
// token, so the stage is decided exactly as it is in production: from the user row and the
// person's own rungs, both read on the session upsert's one statement.

import { readFileSync } from "node:fs";
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { renderOnboardingFooter, renderOnboardingGuidance, specOfferLine } from "@memex/shared";
import { db, sqlClient } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, usageEvents, users } from "../db/schema.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { claimJourneyMilestone, _resetJourneyMilestoneMemory } from "../services/funnel-events.js";
import { onboardingStageFor } from "../services/new-experience.js";
import {
  _resetMcpOnboardingMemory,
  instructionsFor,
  onboardingGuidanceFor,
  resolveMcpGuidance,
} from "../services/mcp-onboarding.js";
import { upsertSession } from "../services/mcp-telemetry.js";
import { FOOTER_DELIMITER } from "./footer-delimiter.js";
import { MEMEX_AGENT_INSTRUCTIONS, createMcpServer } from "./tools.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const AC695 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;

/** The four phrases spec-693 taught; spec-695 retired them (dec-2). */
const OLD_PHRASES = ["Create a spec for", "Carry on with spec-", "Help me resolve the decisions on", "Where are we on spec-"];

/** What a new or invited person's agent is told, offer on (their default). */
function served(variant: "full" | "invited", memexRef: string | null): string {
  return `${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}\n\n${renderOnboardingGuidance({ variant, memexRef, specOffer: true })}`;
}

// /mcp does not use sessionMiddleware, but the app mounts routes that do.
const originalClientId = process.env.GOOGLE_CLIENT_ID;
beforeAll(() => {
  delete process.env.GOOGLE_CLIENT_ID;
  vi.resetModules();
});

const created = { users: [] as string[], memexes: [] as string[] };

afterAll(async () => {
  if (originalClientId !== undefined) process.env.GOOGLE_CLIENT_ID = originalClientId;
  if (created.memexes.length)
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  if (created.users.length)
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

beforeEach(() => {
  _resetMcpOnboardingMemory();
  _resetJourneyMilestoneMemory();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Per-worker-unique slug [per std-37 cl-1]. */
function uniqueSlug(prefix: string): string {
  return `${prefix}-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`.toLowerCase();
}

interface Person {
  id: string;
  token: string;
  memexId: string;
  memexRef: string;
}

/** A person in one org with one Memex, whose state starts as a first-run Memex's. */
async function person(experience: "new" | "returning" | "invited" | null): Promise<Person> {
  const sub = uniqueSlug("s693");
  const [u] = await db
    .insert(users)
    .values({ email: `${sub}@memex.ai`, name: "Onboarding probe", experience } as typeof users.$inferInsert)
    .returning();
  created.users.push(u.id);
  const memexId = await addMemex(u.id, sub, {});
  const { raw } = await mintMcpToken(u.id, "spec-693 onboarding probe");
  return { id: u.id, token: raw, memexId, memexRef: `${sub}/main` };
}

async function addMemex(userId: string, slug: string, featureState: object | null): Promise<string> {
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${slug}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: slug, slug: "main", namespaceId: ns.id, featureState } as typeof memexes.$inferInsert)
    .returning();
  created.memexes.push(mx.id);
  await db.insert(orgMemberships).values({ userId, orgId: org.id, role: "administrator" });
  return mx.id;
}

async function connect(token: string): Promise<Client> {
  const { app } = await import("../app.js");
  const transport = new StreamableHTTPClientTransport(new URL("http://memex.test/mcp"), {
    fetch: (url, init) => Promise.resolve(app.request(new Request(url, init))),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client(
    { name: "spec-693-probe", version: "1.0.0" },
    { versionNegotiation: { mode: "legacy" } },
  );
  await client.connect(transport);
  return client;
}

async function listMemexesText(client: Client): Promise<string> {
  const result = await client.callTool({ name: "list_memexes", arguments: {} });
  const content = result.content as Array<{ type: string; text: string }>;
  return content[0].text;
}

/** The onboarding block, as the platform footer carries it. */
function footerOf(text: string): string | null {
  const at = text.indexOf(FOOTER_DELIMITER);
  return at === -1 ? null : text.slice(at + FOOTER_DELIMITER.length);
}

describe("spec-695 ac-14 — the stage", () => {
  it("is invited, new, learning or regular, first match in that order, from the person's own facts", () => {
    tagAc(AC695(14));
    tagAc(AC695(6));
    const hidden = new Date();
    const none = { agentHasActed: false, agentHasMadeDocument: false };
    const acted = { agentHasActed: true, agentHasMadeDocument: false };
    const made = { agentHasActed: true, agentHasMadeDocument: true };
    expect(onboardingStageFor({ experience: "invited" }, none)).toBe("invited");
    expect(onboardingStageFor({ experience: "invited" }, acted)).toBe("learning");
    expect(onboardingStageFor({ experience: "new" }, none)).toBe("new");
    expect(onboardingStageFor({ experience: "new" }, acted)).toBe("new");
    expect(onboardingStageFor({ experience: "returning" }, none)).toBe("new");
    expect(onboardingStageFor({ experience: "new" }, made)).toBe("learning");
    expect(onboardingStageFor({ experience: "returning" }, made)).toBe("learning");
    expect(onboardingStageFor({ experience: null }, none)).toBe("regular");
    expect(onboardingStageFor({ experience: null }, made)).toBe("regular");
    expect(onboardingStageFor({ experience: "new", gettingStartedHiddenAt: hidden }, none)).toBe("regular");
    expect(onboardingStageFor({ experience: "invited", gettingStartedHiddenAt: hidden }, none)).toBe("regular");
  });

  it("is decided from the database: their own first document, hiding Getting Started, or no classification move them on", async () => {
    tagAc(AC695(14));
    tagAc(AC695(6));
    const caller = async (id: string) => {
      _resetMcpOnboardingMemory();
      return resolveMcpGuidance(await upsertSession({
        sessionId: uniqueSlug("sess"), userId: id, userAgent: null, clientInfo: null, ipAddress: null,
      }));
    };
    const fresh = await person("new");
    expect((await caller(fresh.id))?.stage).toBe("new");
    expect((await caller(fresh.id))?.onboarding?.variant).toBe("full");

    // The Memex's own first result is not this person's: the stage stays new.
    await db
      .update(memexes)
      .set({ featureState: { firstAgentResultAt: new Date().toISOString() } } as never)
      .where(eq(memexes.id, fresh.memexId));
    expect((await caller(fresh.id))?.stage).toBe("new");

    await claimJourneyMilestone(fresh.id, "first_agent_result");
    const learning = await caller(fresh.id);
    expect(learning?.stage).toBe("learning");
    expect(learning?.onboarding).toBeNull();
    expect(learning?.specOffer).toBe(specOfferLine());

    const hiding = await person("returning");
    expect((await caller(hiding.id))?.stage).toBe("new");
    await db.update(users).set({ gettingStartedHiddenAt: new Date() }).where(eq(users.id, hiding.id));
    expect((await caller(hiding.id))?.stage).toBe("regular");

    const existing = await person(null);
    const regular = await caller(existing.id);
    expect(regular).toEqual({ stage: "regular", specOffer: null, onboarding: null });

    const invited = await person("invited");
    expect((await caller(invited.id))?.stage).toBe("invited");
    await claimJourneyMilestone(invited.id, "first_tool_call");
    expect((await caller(invited.id))?.stage).toBe("learning");
  });

  it("is never moved by a colleague's agent in the same Memex", async () => {
    tagAc(AC695(14));
    const me = await person("new");
    const [colleague] = await db
      .insert(users)
      .values({ email: `${uniqueSlug("s695c")}@memex.ai`, name: "Colleague", experience: "new" } as typeof users.$inferInsert)
      .returning();
    created.users.push(colleague.id);
    const [{ orgId }] = await db
      .select({ orgId: orgMemberships.orgId })
      .from(orgMemberships)
      .where(eq(orgMemberships.userId, me.id));
    await db.insert(orgMemberships).values({ userId: colleague.id, orgId, role: "member" });
    await claimJourneyMilestone(colleague.id, "first_tool_call");
    await claimJourneyMilestone(colleague.id, "first_agent_result");

    const caller = await upsertSession({
      sessionId: uniqueSlug("sess"), userId: me.id, userAgent: null, clientInfo: null, ipAddress: null,
    });
    expect(caller?.agentHasActed).toBe(false);
    expect(caller?.agentHasMadeDocument).toBe(false);
    expect((await resolveMcpGuidance(caller))?.stage).toBe("new");
  });
});

describe("spec-693 ac-3 / spec-695 ac-10 — a new person's agent is told they are new and given the setup steps", () => {
  it("on first connecting, the instructions say the person is new and carry each step, in order, with no phrases", async () => {
    tagAc(AC(3));
    tagAc(AC695(10));
    const p = await person("new");
    const client = await connect(p.token);
    const instructions = client.getInstructions() ?? "";
    const guidance = instructions.slice(`${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}`.length);

    expect(guidance).toMatch(/new to Memex/);
    const steps = [
      "Confirm Memex is connected",
      `\`${p.memexRef}\``,
      "what they plan to build next",
      "offer to plan it with them as their first Spec, and create it once they say yes",
      "A feature request still gets the check and the offer",
    ];
    let from = 0;
    for (const step of steps) {
      const at = guidance.indexOf(step, from);
      expect(at, step).toBeGreaterThanOrEqual(from);
      from = at;
    }
    for (const phrase of OLD_PHRASES) expect(instructions).not.toContain(phrase);
    expect(instructions).not.toMatch(/do that first/i);
    await client.close();
  });
});

describe("spec-693 ac-11 — instructions addendum and footer block for a new or invited person", () => {
  it("leads with the offer, keeps the base, adds the script, and ends every tool response's footer with the block", async () => {
    tagAc(AC(11));
    tagAc(AC695(8));
    const p = await person("new");
    const client = await connect(p.token);

    const instructions = client.getInstructions() ?? "";
    expect(instructions).toBe(served("full", p.memexRef));
    expect(instructions).toContain(`\`${p.memexRef}\``);

    const text = await listMemexesText(client);
    const footer = footerOf(text);
    expect(footer, "the tool response carries a platform footer").not.toBeNull();
    expect(footer!.trimEnd().endsWith(renderOnboardingFooter())).toBe(true);
    for (const phrase of OLD_PHRASES) expect(footer).not.toContain(phrase);
    expect(text.split(FOOTER_DELIMITER)).toHaveLength(2);
    await client.close();
  });

  it("gives an invited person the shorter variant", async () => {
    tagAc(AC(11));
    const p = await person("invited");
    const client = await connect(p.token);
    expect(client.getInstructions()).toBe(served("invited", p.memexRef));
    await client.close();
  });

  it("names no Memex when the person works in several, and tells the agent to ask (std-5)", async () => {
    tagAc(AC(11));
    const p = await person("new");
    await addMemex(p.id, uniqueSlug("s693b"), {});
    const client = await connect(p.token);
    expect(client.getInstructions()).toBe(served("full", null));
    await client.close();
  });

  it("serves an existing person the unchanged instructions and no onboarding block", async () => {
    tagAc(AC(11));
    tagAc(AC(4));
    const p = await person(null);
    const client = await connect(p.token);
    expect(client.getInstructions()).toBe(MEMEX_AGENT_INSTRUCTIONS);
    const text = await listMemexesText(client);
    expect(text).not.toContain(renderOnboardingFooter());
    await client.close();
  });

  it("stops the script within the same session once their own agent has made a document, and keeps the offer", async () => {
    tagAc(AC695(14));
    tagAc(AC(4));
    const p = await person("new");
    const client = await connect(p.token);
    expect(await listMemexesText(client)).toContain(renderOnboardingFooter());

    await claimJourneyMilestone(p.id, "first_agent_result");

    expect(await listMemexesText(client)).not.toContain(renderOnboardingFooter());
    await client.close();
    const again = await connect(p.token);
    expect(again.getInstructions()).toBe(`${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}`);
    await again.close();
  });

  it("reads the guidance from the Scaffold, not from text in the server", () => {
    tagAc(AC(11));
    tagAc(AC695(8));
    for (const file of ["./tools.ts", "../services/mcp-onboarding.ts", "../app.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).not.toContain("new to Memex");
      expect(source, file).not.toContain("This person plans their work in Memex");
    }
  });

  it("records onboarding.guidance_served once per person, with experience and variant only", async () => {
    tagAc(AC(11));
    const p = await person("returning");
    const client = await connect(p.token);
    await listMemexesText(client);
    await listMemexesText(client);
    await client.close();

    const read = () =>
      db
        .select({ props: usageEvents.props })
        .from(usageEvents)
        .where(and(eq(usageEvents.actorUserId, p.id), eq(usageEvents.name, "onboarding.guidance_served")));
    let rows = await read();
    for (let i = 0; i < 80 && rows.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
      rows = await read();
    }
    await new Promise((r) => setTimeout(r, 100));
    rows = await read();
    expect(rows).toHaveLength(1);
    expect(rows[0].props).toEqual({ experience: "returning", variant: "full" });
  });
});

describe("spec-693 ac-13 / spec-695 ac-14 — no query for a person who gets no script", () => {
  /** Every statement the app sends goes through the postgres client's unsafe or begin. */
  function countStatements(): () => number {
    const unsafe = vi.spyOn(sqlClient, "unsafe");
    const begin = vi.spyOn(sqlClient, "begin");
    return () => unsafe.mock.calls.length + begin.mock.calls.length;
  }

  it("reads everything on the session upsert's one statement, and decides a regular or learning person with no query", async () => {
    tagAc(AC(13));
    tagAc(AC695(14));
    const existing = await person(null);
    const hidden = await person("new");
    await db.update(users).set({ gettingStartedHiddenAt: new Date() }).where(eq(users.id, hidden.id));
    const learning = await person("new");
    await claimJourneyMilestone(learning.id, "first_agent_result");
    const offOverride = await person("new");
    await db.update(users).set({ specOffer: false }).where(eq(users.id, offOverride.id));
    await claimJourneyMilestone(offOverride.id, "first_agent_result");

    for (const [p, stage] of [
      [existing, "regular"],
      [hidden, "regular"],
      [learning, "learning"],
      [offOverride, "learning"],
    ] as const) {
      const statements = countStatements();
      const caller = await upsertSession({
        sessionId: uniqueSlug("sess"), userId: p.id, userAgent: null, clientInfo: null, ipAddress: null,
      });
      expect(statements(), "the session upsert stays one statement").toBe(1);
      expect(caller?.id).toBe(p.id);

      const before = statements();
      const guidance = await resolveMcpGuidance(caller);
      expect(guidance?.stage).toBe(stage);
      expect(guidance?.onboarding).toBeNull();
      expect(statements() - before, "deciding the stage added a query").toBe(0);
      vi.restoreAllMocks();
    }
  });
});

describe("spec-693 ac-18 — the stage and the guidance are separate, exposed seams", () => {
  it("lets a later Spec choose its own guidance for a caller without recomputing the stage", async () => {
    tagAc(AC(18));
    const p = await person("new");
    const stage = onboardingStageFor({ experience: "new" }, { agentHasActed: false, agentHasMadeDocument: false });
    expect(stage).toBe("new");

    const base = onboardingGuidanceFor({ variant: "full", memexRef: p.memexRef, specOffer: true });
    const extended = {
      stage,
      specOffer: specOfferLine(),
      onboarding: {
        variant: "full" as const,
        experience: "new",
        instructions: `${base.instructions}\n\nA later Spec's per-phase note.`,
        footer: `${base.footer} A later Spec's footer note.`,
      },
    };
    const server = createMcpServer(p.id, undefined, undefined, undefined, "legacy", extended);
    const instructions = (server.server as unknown as { _instructions?: string })._instructions;
    expect(instructions).toBe(instructionsFor(MEMEX_AGENT_INSTRUCTIONS, extended));
    expect(instructions).toBe(
      `${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}\n\n${extended.onboarding.instructions}`,
    );
  });
});
