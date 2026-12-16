// spec-693 t-3: the MCP server onboards a new person's agent (dec-3, dec-4).
//
// A real SDK client talks to the in-process app over its fetch face, with a real `mxt_`
// token, so the window is decided exactly as it is in production: from the user row the
// session upsert returns, then the Memex's first agent result.

import { readFileSync } from "node:fs";
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { AGENT_PHRASES, renderOnboardingFooter, renderOnboardingGuidance } from "@memex/shared";
import { db, sqlClient } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, usageEvents, users } from "../db/schema.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { claimJourneyMilestone, _resetJourneyMilestoneMemory } from "../services/funnel-events.js";
import { onboardingVariantFor } from "../services/new-experience.js";
import {
  _resetMcpOnboardingMemory,
  onboardingGuidanceFor,
  resolveMcpOnboarding,
} from "../services/mcp-onboarding.js";
import { upsertSession } from "../services/mcp-telemetry.js";
import { FOOTER_DELIMITER } from "./footer-delimiter.js";
import { MEMEX_AGENT_INSTRUCTIONS, createMcpServer } from "./tools.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;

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

describe("spec-693 ac-12 — the onboarding window", () => {
  it("is open for new and returning people until the first agent result, shorter for invited people, and closed otherwise", () => {
    tagAc(AC(12));
    const hidden = new Date();
    expect(onboardingVariantFor({ experience: "new" }, { memexHasFirstAgentResult: false })).toBe("full");
    expect(onboardingVariantFor({ experience: "returning" }, { memexHasFirstAgentResult: false })).toBe("full");
    expect(onboardingVariantFor({ experience: "invited" }, { agentHasActed: false })).toBe("invited");

    expect(onboardingVariantFor({ experience: null }, {})).toBeNull();
    expect(onboardingVariantFor({ experience: "new" }, { memexHasFirstAgentResult: true })).toBeNull();
    expect(onboardingVariantFor({ experience: "returning" }, { memexHasFirstAgentResult: true })).toBeNull();
    expect(onboardingVariantFor({ experience: "new", gettingStartedHiddenAt: hidden })).toBeNull();
    expect(onboardingVariantFor({ experience: "invited", gettingStartedHiddenAt: hidden })).toBeNull();
    expect(onboardingVariantFor({ experience: "invited" }, { agentHasActed: true })).toBeNull();
  });

  it("is decided from the database: open for a new person's empty Memex, closed by its first agent result, by hiding Getting Started, or with no classification", async () => {
    tagAc(AC(12));
    tagAc(AC(4));
    const fresh = await person("new");
    const caller = async (id: string) => {
      _resetMcpOnboardingMemory();
      return resolveMcpOnboarding(await upsertSession({
        sessionId: uniqueSlug("sess"), userId: id, userAgent: null, clientInfo: null, ipAddress: null,
      }));
    };
    expect((await caller(fresh.id))?.variant).toBe("full");

    await db
      .update(memexes)
      .set({ featureState: { firstAgentResultAt: new Date().toISOString() } } as never)
      .where(eq(memexes.id, fresh.memexId));
    expect(await caller(fresh.id)).toBeNull();

    const hiding = await person("returning");
    expect((await caller(hiding.id))?.variant).toBe("full");
    await db.update(users).set({ gettingStartedHiddenAt: new Date() }).where(eq(users.id, hiding.id));
    expect(await caller(hiding.id)).toBeNull();

    const existing = await person(null);
    expect(await caller(existing.id)).toBeNull();

    const invited = await person("invited");
    expect((await caller(invited.id))?.variant).toBe("invited");
    await claimJourneyMilestone(invited.id, "first_tool_call");
    expect(await caller(invited.id)).toBeNull();
  });
});

describe("spec-693 ac-3 — a new person's agent is told they are new and given the onboarding steps", () => {
  it("on first connecting, the instructions say the person is new and carry each step, in order", async () => {
    tagAc(AC(3));
    const p = await person("new");
    const client = await connect(p.token);
    const instructions = client.getInstructions() ?? "";
    const guidance = instructions.slice(MEMEX_AGENT_INSTRUCTIONS.length);

    expect(guidance).toMatch(/new to Memex/);
    // The steps, in the agreed order: confirm the connection and the Memex, teach the
    // phrases beginning with "Create a spec for …", ask what they want, create nothing yet.
    const steps = [
      "Confirm Memex is connected",
      `\`${p.memexRef}\``,
      `"${AGENT_PHRASES[0]}"`,
      "Ask what they would like to do",
      "Create nothing in Memex until they answer",
    ];
    let from = 0;
    for (const step of steps) {
      const at = guidance.indexOf(step, from);
      expect(at, step).toBeGreaterThanOrEqual(from);
      from = at;
    }
    for (const phrase of AGENT_PHRASES) expect(guidance).toContain(`"${phrase}"`);
    expect(AGENT_PHRASES[0]).toMatch(/^Create a spec for/);
    await client.close();
  });
});

describe("spec-693 ac-11 — instructions addendum and footer block for a person in the window", () => {
  it("adds the guidance to the instructions and the block to every tool response's footer, naming their one Memex", async () => {
    tagAc(AC(11));
    const p = await person("new");
    const client = await connect(p.token);

    const instructions = client.getInstructions() ?? "";
    const guidance = renderOnboardingGuidance({ variant: "full", memexRef: p.memexRef });
    expect(instructions).toBe(`${MEMEX_AGENT_INSTRUCTIONS}\n\n${guidance}`);
    expect(instructions).toContain(`\`${p.memexRef}\``);

    const text = await listMemexesText(client);
    const footer = footerOf(text);
    expect(footer, "the tool response carries a platform footer").not.toBeNull();
    expect(footer!.trimEnd().endsWith(renderOnboardingFooter({}))).toBe(true);
    expect(text.split(FOOTER_DELIMITER)).toHaveLength(2);
    await client.close();
  });

  it("gives an invited person the shorter variant", async () => {
    tagAc(AC(11));
    const p = await person("invited");
    const client = await connect(p.token);
    expect(client.getInstructions()).toBe(
      `${MEMEX_AGENT_INSTRUCTIONS}\n\n${renderOnboardingGuidance({ variant: "invited", memexRef: p.memexRef })}`,
    );
    await client.close();
  });

  it("names no Memex when the person works in several, and tells the agent to ask (std-5)", async () => {
    tagAc(AC(11));
    const p = await person("new");
    await addMemex(p.id, uniqueSlug("s693b"), {});
    const client = await connect(p.token);
    expect(client.getInstructions()).toBe(
      `${MEMEX_AGENT_INSTRUCTIONS}\n\n${renderOnboardingGuidance({ variant: "full", memexRef: null })}`,
    );
    await client.close();
  });

  it("serves an existing person the unchanged instructions and no onboarding block", async () => {
    tagAc(AC(11));
    tagAc(AC(4));
    const p = await person(null);
    const client = await connect(p.token);
    expect(client.getInstructions()).toBe(MEMEX_AGENT_INSTRUCTIONS);
    const text = await listMemexesText(client);
    expect(text).not.toContain(renderOnboardingFooter({}));
    await client.close();
  });

  it("stops within the same session once the Memex has its first agent result", async () => {
    tagAc(AC(11));
    tagAc(AC(4));
    const p = await person("new");
    const client = await connect(p.token);
    expect(await listMemexesText(client)).toContain(renderOnboardingFooter({}));

    // The agent's first result lands (recorded on the Memex as content commits).
    await db
      .update(memexes)
      .set({ featureState: { firstAgentResultAt: new Date().toISOString() } } as never)
      .where(eq(memexes.id, p.memexId));

    expect(await listMemexesText(client)).not.toContain(renderOnboardingFooter({}));
    await client.close();
    const again = await connect(p.token);
    expect(again.getInstructions()).toBe(MEMEX_AGENT_INSTRUCTIONS);
    await again.close();
  });

  it("reads the guidance from the Scaffold, not from text in the server", () => {
    tagAc(AC(11));
    for (const file of ["./tools.ts", "../services/mcp-onboarding.ts", "../app.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const phrase of AGENT_PHRASES) expect(source, file).not.toContain(phrase);
      expect(source, file).not.toContain("new to Memex");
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

describe("spec-693 ac-13 — no query for a person outside the new experience", () => {
  /** Every statement the app sends goes through the postgres client's unsafe or begin. */
  function countStatements(): () => number {
    const unsafe = vi.spyOn(sqlClient, "unsafe");
    const begin = vi.spyOn(sqlClient, "begin");
    return () => unsafe.mock.calls.length + begin.mock.calls.length;
  }

  it("reads the classification on the session upsert's one statement, and decides an unclassified or hidden person with no query", async () => {
    tagAc(AC(13));
    const existing = await person(null);
    const hidden = await person("new");
    await db.update(users).set({ gettingStartedHiddenAt: new Date() }).where(eq(users.id, hidden.id));

    for (const p of [existing, hidden]) {
      const statements = countStatements();
      const caller = await upsertSession({
        sessionId: uniqueSlug("sess"), userId: p.id, userAgent: null, clientInfo: null, ipAddress: null,
      });
      expect(statements(), "the session upsert stays one statement").toBe(1);
      expect(caller?.id).toBe(p.id);

      const before = statements();
      expect(await resolveMcpOnboarding(caller)).toBeNull();
      expect(statements() - before, "deciding the window added a query").toBe(0);
      vi.restoreAllMocks();
    }
  });
});

describe("spec-693 ac-18 — the window and the guidance are separate, exposed seams", () => {
  it("lets a later Spec choose its own guidance for a caller in the window without recomputing the window", async () => {
    tagAc(AC(18));
    const p = await person("new");
    const variant = onboardingVariantFor({ experience: "new" }, { memexHasFirstAgentResult: false });
    expect(variant).toBe("full");

    const base = onboardingGuidanceFor({ variant: variant!, memexRef: p.memexRef });
    const extended = {
      variant: variant!,
      experience: "new",
      instructions: `${base.instructions}\n\nA later Spec's per-phase note.`,
      footer: `${base.footer} A later Spec's footer note.`,
    };
    const server = createMcpServer(p.id, undefined, undefined, undefined, "legacy", extended);
    const instructions = (server.server as unknown as { _instructions?: string })._instructions;
    expect(instructions).toBe(`${MEMEX_AGENT_INSTRUCTIONS}\n\n${extended.instructions}`);
  });
});
