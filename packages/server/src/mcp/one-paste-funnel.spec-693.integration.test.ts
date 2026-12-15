// spec-693 ac-2 and ac-7, through the real app and real Postgres.
//
// ac-2 (one paste): the command Getting Started's Copy returns is the whole hand-off. This
// test mints it as a new person, takes the server address and token out of the command
// itself, connects a real MCP SDK client with exactly that header, and checks the agent is
// given the onboarding guidance and that the command goes on to start the agent with the
// setup line. It cannot run the `claude` CLI, so "pasted into a terminal" is as close as a
// test gets: everything the paste needs is in the one string, and nothing else is copied.
//
// ac-7 (the funnel): for a new person, each step the team counts lands where it can be
// counted: the Copy click (`connect.install_action` through /telemetry, plus the server's
// `getting_started.setup_token_minted`), the first connection, the guidance being served
// and the first agent result, each a once-per-person rung with its event.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
});

import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  SETUP_COMMAND_PATH,
  getUsageEventDef,
  renderOnboardingGuidance,
  specOfferLine,
  setupLine,
  type SetupCommandResponse,
} from "@memex/shared";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, usageEvents, users } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { _resetJourneyMilestoneMemory } from "../services/funnel-events.js";
import { _resetMcpOnboardingMemory } from "../services/mcp-onboarding.js";
import { _stopUsageBackendSink, startUsageBackendSink } from "../services/usage-backend-sink.js";
import { markEmailVerified, upsertUserByEmail } from "../services/users.js";
import { MEMEX_AGENT_INSTRUCTIONS } from "./tools.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;

const created = { users: [] as string[], memexes: [] as string[] };

afterAll(async () => {
  _stopUsageBackendSink();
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

/** A verified new person who administers one org with one Memex. */
async function newPerson(): Promise<{ id: string; memexRef: string; memexId: string }> {
  const slug = uniqueSlug("s693p");
  const user = await upsertUserByEmail(`spec693-paste-${randomUUID().slice(0, 8)}@outside.test`, {
    experience: "new",
  });
  created.users.push(user.id);
  await markEmailVerified(user.id);

  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${slug}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: slug, slug: "main", namespaceId: ns.id, featureState: {} } as typeof memexes.$inferInsert)
    .returning();
  created.memexes.push(mx.id);
  await db.insert(orgMemberships).values({ userId: user.id, orgId: org.id, role: "administrator" });
  return { id: user.id, memexRef: `${slug}/main`, memexId: mx.id };
}

const session = (userId: string) => ({ Authorization: `Bearer ${signSessionToken(userId)}` });

/** Clicks Copy on Getting Started: the one POST that mints the setup token. */
async function copyCommand(userId: string): Promise<SetupCommandResponse> {
  const res = await app.request(SETUP_COMMAND_PATH, { method: "POST", headers: session(userId) });
  expect(res.status).toBe(200);
  return (await res.json()) as SetupCommandResponse;
}

/** Connects a real MCP client the way the pasted `claude mcp add` does: this URL, this header. */
async function connect(url: string, authorization: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: (u, init) => Promise.resolve(app.request(new Request(u, init))),
    requestInit: { headers: { Authorization: authorization } },
  });
  const client = new Client({ name: "claude-code", version: "1.0.0" }, { versionNegotiation: { mode: "legacy" } });
  await client.connect(transport);
  return client;
}

async function poll<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  let value = await read();
  for (let i = 0; i < 80 && !done(value); i++) {
    await new Promise((r) => setTimeout(r, 25));
    value = await read();
  }
  return value;
}

const eventsNamed = (userId: string, name: string) =>
  db
    .select({ props: usageEvents.props, source: usageEvents.source })
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, name)));

async function rungsOf(userId: string): Promise<string[]> {
  const rows = await db.execute(
    sql`SELECT milestone FROM user_journey_milestones WHERE user_id = ${userId} ORDER BY milestone`,
  );
  return (rows as unknown as Array<{ milestone: string }>).map((r) => r.milestone);
}

// The shape the route builds (claudeCodeSetupCommand): add the server, then start the agent.
// spec-695 dec-3: older entries are removed first, and Memex is added for every project.
const COMMAND_RE =
  /^claude mcp remove --scope local memex; claude mcp remove --scope user memex; claude mcp add --scope user --transport http memex (\S+) --header "Authorization: (Bearer mxt_[A-Za-z0-9_-]+)" && claude "([^"]+)"$/;

describe("spec-693 ac-2: one paste connects the agent and starts it on setup", () => {
  it("the copied command alone carries the server, the token and the setup line, and connecting with it gets the onboarding guidance", async () => {
    tagAc(AC(2));
    const p = await newPerson();
    const { command } = await copyCommand(p.id);

    // Everything the paste needs is inside the one string: nothing else to copy.
    const match = COMMAND_RE.exec(command);
    expect(match, `unexpected command shape: ${command}`).not.toBeNull();
    const [, url, authorization, line] = match!;
    expect(url).toMatch(/^https?:\/\/\S+\/mcp$/);
    expect(line).toBe(setupLine());
    expect(command.endsWith(`claude "Set me up in Memex"`)).toBe(true);

    // The `claude mcp add` half: a client using only what the command carries connects...
    const client = await connect(url, authorization);
    // ...and the `claude "…"` half starts an agent that is told to set the person up.
    expect(client.getInstructions()).toBe(
      `${specOfferLine()}\n\n${MEMEX_AGENT_INSTRUCTIONS}\n\n${renderOnboardingGuidance({ variant: "full", memexRef: p.memexRef, specOffer: true })}`,
    );
    const listed = await client.callTool({ name: "list_memexes", arguments: {} });
    expect(listed.isError).toBeFalsy();
    expect((listed.content as Array<{ text: string }>)[0].text).toContain(p.memexRef);
    await client.close();
  });
});

describe("spec-693 ac-7: the team can count copied, connected, guidance served and first result", () => {
  it("each funnel step for a new person is registered and lands once, where it can be counted", async () => {
    tagAc(AC(7));

    // Registered so the funnel reads them; the Copy click is a frontend event on the journey.
    expect(getUsageEventDef("connect.install_action")).toMatchObject({
      source: "frontend",
      journey: { stage: "connect", step: "Install action" },
    });
    for (const name of [
      "getting_started.setup_token_minted",
      "mcp.connected",
      "onboarding.guidance_served",
      "activation.first_agent_result",
    ]) {
      expect(getUsageEventDef(name)?.source, name).toBe("backend");
    }

    // The first agent result is read off the document bus, by the sink the server starts at boot.
    startUsageBackendSink();
    const p = await newPerson();

    // Copied: the page's Copy click is recorded through /telemetry, and the mint behind it
    // is recorded by the server.
    const click = await app.request(`/api/${p.memexRef}/telemetry`, {
      method: "POST",
      headers: { ...session(p.id), "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "connect.install_action",
        props: { client: "claude-code", action: "copy_command", surface: "home" },
      }),
    });
    expect(click.status).toBe(204);
    const { command } = await copyCommand(p.id);
    const [, url, authorization] = COMMAND_RE.exec(command)!;

    // Connected, then served the guidance on its first call, then a first result.
    const client = await connect(url, authorization);
    await client.callTool({ name: "list_memexes", arguments: {} });
    const made = await client.callTool({
      name: "create_doc",
      arguments: { memex: p.memexRef, title: "First Spec", purpose: "The person's first piece of work" },
    });
    expect(made.isError, JSON.stringify(made.content)).toBeFalsy();
    await client.close();

    const rungs = await poll(
      () => rungsOf(p.id),
      (r) => ["first_connection", "onboarding_guidance_served", "first_agent_result"].every((m) => r.includes(m)),
    );
    expect(rungs).toEqual(
      expect.arrayContaining(["first_connection", "onboarding_guidance_served", "first_agent_result"]),
    );

    const installs = await eventsNamed(p.id, "connect.install_action");
    expect(installs).toHaveLength(1);
    expect(installs[0]).toMatchObject({ source: "frontend", props: { action: "copy_command", client: "claude-code" } });
    expect(await eventsNamed(p.id, "getting_started.setup_token_minted")).toHaveLength(1);

    const connected = await eventsNamed(p.id, "mcp.connected");
    expect(connected.filter((e) => (e.props as { first_connection?: boolean }).first_connection)).toHaveLength(1);

    const served = await eventsNamed(p.id, "onboarding.guidance_served");
    expect(served).toHaveLength(1);
    expect(served[0].props).toEqual({ experience: "new", variant: "full" });

    const first = await poll(
      () => eventsNamed(p.id, "activation.first_agent_result"),
      (r) => r.length > 0,
    );
    expect(first).toHaveLength(1);
  });
});
