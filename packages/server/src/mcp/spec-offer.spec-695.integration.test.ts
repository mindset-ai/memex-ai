// spec-695: the Spec offer the MCP server puts in front of its instructions (dec-2), the
// per-person switch for it (dec-4), and the limits the served text must stay inside.
//
// A real SDK client talks to the in-process app over its fetch face with a real `mxt_` token,
// so what is asserted is what an agent is actually sent at initialize.

import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";

// A real Google client id turns dev-fallback sign-in off, so an anonymous request is refused.
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
});
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  ONBOARDING_SCAFFOLD_IDS,
  BASE_SCAFFOLD,
  renderOnboardingFooter,
  renderOnboardingGuidance,
  specOfferLine,
  type OnboardingStage,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, usageEvents, users } from "../db/schema.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { _resetJourneyMilestoneMemory, claimJourneyMilestone } from "../services/funnel-events.js";
import { _resetMcpOnboardingMemory, instructionsFor, type McpGuidance } from "../services/mcp-onboarding.js";
import { markEmailVerified } from "../services/users.js";
import { MEMEX_AGENT_INSTRUCTIONS } from "./tools.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;

/** The four phrases spec-693 taught; dec-2 retired them. */
const OLD_PHRASES = ["Create a spec for", "Carry on with spec-", "Help me resolve the decisions on", "Where are we on spec-"];

const created = { users: [] as string[], memexes: [] as string[] };

afterAll(async () => {
  if (created.users.length)
    await db.delete(usageEvents).where(inArray(usageEvents.actorUserId, created.users)).catch(() => {});
  if (created.memexes.length)
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  if (created.users.length)
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

beforeEach(() => {
  _resetMcpOnboardingMemory();
  _resetJourneyMilestoneMemory();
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
  memexRef: string;
}

async function person(experience: "new" | "returning" | "invited" | null): Promise<Person> {
  const slug = uniqueSlug("s695");
  const [u] = await db
    .insert(users)
    .values({ email: `${slug}@memex.ai`, name: "Spec offer probe", experience } as typeof users.$inferInsert)
    .returning();
  created.users.push(u.id);
  await markEmailVerified(u.id);
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${slug}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: slug, slug: "main", namespaceId: ns.id, featureState: {} } as typeof memexes.$inferInsert)
    .returning();
  created.memexes.push(mx.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  const { raw } = await mintMcpToken(u.id, "spec-695 probe");
  return { id: u.id, token: raw, memexRef: `${slug}/main` };
}

async function connect(token: string): Promise<Client> {
  const { app } = await import("../app.js");
  const transport = new StreamableHTTPClientTransport(new URL("http://memex.test/mcp"), {
    fetch: (url, init) => Promise.resolve(app.request(new Request(url, init))),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "spec-695-probe", version: "1.0.0" }, { versionNegotiation: { mode: "legacy" } });
  await client.connect(transport);
  return client;
}

async function instructionsOf(token: string): Promise<string> {
  _resetMcpOnboardingMemory();
  const client = await connect(token);
  const text = client.getInstructions() ?? "";
  await client.close();
  return text;
}

async function switchOffer(userId: string, body: unknown): Promise<Response> {
  const { app } = await import("../app.js");
  return app.request("/api/auth/spec-offer", {
    method: "PUT",
    headers: { Authorization: `Bearer ${signSessionToken(userId)}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function me(userId: string): Promise<{ specOffer?: boolean }> {
  const { app } = await import("../app.js");
  const res = await app.request("/api/auth/me", { headers: { Authorization: `Bearer ${signSessionToken(userId)}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as { specOffer?: boolean };
}

describe("spec-695 ac-8 — the offer is the first line of the instructions", () => {
  it("is one Scaffold line of at most 250 characters, the tested wording", () => {
    tagAc(AC(8));
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === ONBOARDING_SCAFFOLD_IDS.specOffer);
    expect(node?.text).toBe(specOfferLine());
    const line = specOfferLine();
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThanOrEqual(250);
    expect(line).toBe(
      "This person plans their work in Memex. Before changing code for a feature or non-trivial change, search_memex for a Spec that covers it. If none does, offer once to plan it as a Spec first and wait for the answer. Not for small fixes or questions.",
    );
  });

  it("leads a learning person's initialize instructions, followed by the unchanged base", async () => {
    tagAc(AC(8));
    const p = await person("new");
    await claimJourneyMilestone(p.id, "first_agent_result");
    const instructions = await instructionsOf(p.token);
    expect(instructions.split("\n")[0]).toBe(specOfferLine());
    expect(instructions).toBe(`${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}`);
  });

  it("is absent for a person with the offer off: they get the base alone", async () => {
    tagAc(AC(8));
    const p = await person(null);
    expect(await instructionsOf(p.token)).toBe(MEMEX_AGENT_INSTRUCTIONS);
  });
});

describe("spec-695 ac-9 — the served instructions fit every client's limits", () => {
  // The longest Memex reference a person can have (std-3: 39-character slugs), and the
  // prose used when the server cannot tell which Memex.
  const LONGEST_REF = `${"n".repeat(39)}/${"m".repeat(39)}`;

  function servedFor(stage: OnboardingStage, offer: boolean, memexRef: string | null): string {
    const variant = stage === "new" ? "full" : stage === "invited" ? "invited" : null;
    const guidance: McpGuidance = {
      stage,
      specOffer: offer ? specOfferLine() : null,
      onboarding: variant
        ? {
            variant,
            experience: "new",
            instructions: renderOnboardingGuidance({ variant, memexRef, specOffer: offer }),
            footer: renderOnboardingFooter(),
          }
        : null,
    };
    return instructionsFor(MEMEX_AGENT_INSTRUCTIONS, guidance);
  }

  it("is at most 4,096 characters at every stage, with the offer on or off, and the offer plus base at most 2,048", () => {
    tagAc(AC(9));
    for (const stage of ["invited", "new", "learning", "regular"] as const) {
      for (const offer of [true, false]) {
        for (const ref of [LONGEST_REF, null]) {
          const text = servedFor(stage, offer, ref);
          expect(text.length, `${stage}, offer ${offer}, ref ${ref}`).toBeLessThanOrEqual(4096);
        }
      }
    }
    expect(`${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}`.length).toBeLessThanOrEqual(2048);
  });
});

describe("spec-695 ac-10 — the scripts teach no phrases and never put the request ahead of the check", () => {
  it("holds for the full and invited scripts, with the offer on or off, and the footer", () => {
    tagAc(AC(10));
    tagAc(AC(7));
    const texts = [
      renderOnboardingGuidance({ variant: "full", memexRef: "acme/app", specOffer: true }),
      renderOnboardingGuidance({ variant: "full", memexRef: null, specOffer: false }),
      renderOnboardingGuidance({ variant: "invited", memexRef: "acme/app", specOffer: true }),
      renderOnboardingGuidance({ variant: "invited", memexRef: null, specOffer: false }),
      renderOnboardingFooter(),
    ];
    for (const text of texts) {
      for (const phrase of OLD_PHRASES) expect(text).not.toContain(phrase);
      expect(text).not.toMatch(/do (that|it|this) first|before (the|any) check/i);
      expect(text).not.toMatch(/link (a|your|the|this) repo|CLAUDE\.md|AGENTS\.md|write a (memex )?note/i);
      expect(text).not.toMatch(/\{\w+\}/);
    }
    // With the offer on, the script says a feature request still gets the check.
    expect(texts[0]).toMatch(/feature request still gets the check and the offer/);
    expect(texts[1]).not.toMatch(/the offer described at the top/);
  });
});

describe("spec-695 ac-13 — the default, and the Settings switch", () => {
  it("is on with no saved choice for the new experience, off for an account outside it, and shown on the session", async () => {
    tagAc(AC(13));
    for (const experience of ["new", "returning", "invited"] as const) {
      const p = await person(experience);
      expect((await me(p.id)).specOffer, experience).toBe(true);
      expect((await instructionsOf(p.token)).startsWith(`${specOfferLine()}\n\n`), experience).toBe(true);
    }
    const existing = await person(null);
    expect((await me(existing.id)).specOffer).toBe(false);
    expect((await instructionsOf(existing.token)).startsWith(specOfferLine())).toBe(false);
  });

  it("a saved choice overrides the default both ways, from the agent's next initialize, and is recorded", async () => {
    tagAc(AC(13));
    tagAc(AC(6));
    const newcomer = await person("new");
    await claimJourneyMilestone(newcomer.id, "first_agent_result");
    const off = await switchOffer(newcomer.id, { on: false });
    expect(off.status).toBe(200);
    expect(((await off.json()) as { specOffer: boolean }).specOffer).toBe(false);
    expect(await instructionsOf(newcomer.token)).toBe(MEMEX_AGENT_INSTRUCTIONS);
    expect((await me(newcomer.id)).specOffer).toBe(false);

    const existing = await person(null);
    const on = await switchOffer(existing.id, { on: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { specOffer: boolean }).specOffer).toBe(true);
    expect(await instructionsOf(existing.token)).toBe(`${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}`);

    const [row] = await db.select({ specOffer: users.specOffer }).from(users).where(eq(users.id, existing.id));
    expect(row?.specOffer).toBe(true);

    const events = async (userId: string) =>
      db
        .select({ props: usageEvents.props })
        .from(usageEvents)
        .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "spec_offer.switched")));
    let rows = await events(newcomer.id);
    for (let i = 0; i < 80 && rows.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 25));
      rows = await events(newcomer.id);
    }
    expect(rows.map((r) => r.props)).toEqual([{ on: false }]);
  });

  it("drops the script's pointer to the offer when a new person has it off", async () => {
    tagAc(AC(13));
    const p = await person("new");
    expect((await switchOffer(p.id, { on: false })).status).toBe(200);
    const instructions = await instructionsOf(p.token);
    expect(instructions.startsWith(MEMEX_AGENT_INSTRUCTIONS)).toBe(true);
    expect(instructions).toContain("new to Memex");
    expect(instructions).not.toContain("the offer described at the top");
  });

  it("refuses a body that is not a yes or no, and changes nothing", async () => {
    tagAc(AC(13));
    const p = await person("new");
    for (const body of [{}, { on: "false" }, { on: 1 }, { on: null }]) {
      expect((await switchOffer(p.id, body)).status, JSON.stringify(body)).toBe(400);
    }
    const [row] = await db.select({ specOffer: users.specOffer }).from(users).where(eq(users.id, p.id));
    expect(row?.specOffer).toBeNull();

    const { app } = await import("../app.js");
    const anonymous = await app.request("/api/auth/spec-offer", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on: false }),
    });
    expect(anonymous.status).toBe(401);
  });
});

describe("spec-695 — search_memex names the Memex it found nothing in", () => {
  it("says which Memex was searched when there are no results", async () => {
    const p = await person("new");
    const client = await connect(p.token);
    const result = await client.callTool({
      name: "search_memex",
      arguments: { memex: p.memexRef, query: "zqxv invoices download flurble" },
    });
    const text = (result.content as Array<{ text: string }>)[0].text;
    expect(text).toContain(`No results for "zqxv invoices download flurble" in ${p.memexRef}.`);
    await client.close();
  });
});
