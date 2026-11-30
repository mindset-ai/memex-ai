// spec-634 issue-12 / issue-13: who has Getting Started, and hiding it.
//
// The session says which Getting Started a person has; POST /api/auth/getting-started/hide
// stores their choice on their own user row, so it follows them to another device and never
// changes a teammate's.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { usageEvents, users, type UserExperience } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { _resetJourneyMilestoneMemory, claimJourneyMilestone } from "../services/funnel-events.js";
import { upsertUserByEmail } from "../services/users.js";
import { auth } from "./auth.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth", auth);

const created: string[] = [];

async function person(experience: UserExperience | null) {
  const user = await upsertUserByEmail(`spec634-gs-${randomUUID().slice(0, 8)}@example.com`);
  created.push(user.id);
  await db.update(users).set({ experience }).where(eq(users.id, user.id));
  return { id: user.id, token: signSessionToken(user.id) };
}

const me = async (token: string) => {
  const res = await app.request("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as { gettingStarted: string | null };
};
const hide = (token: string) =>
  app.request("/api/auth/getting-started/hide", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
const hiddenEvents = async (userId: string) =>
  db
    .select({ props: usageEvents.props })
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "home.hidden")));

beforeEach(() => {
  _resetJourneyMilestoneMemory();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  if (created.length > 0) await db.delete(users).where(inArray(users.id, created.splice(0)));
});

describe("spec-634 issue-12: Getting Started stays until the person hides it", () => {
  it("gives new and returning users the full Getting Started", async () => {
    tagAc(AC(26));
    for (const experience of ["new", "returning"] as const) {
      const { token } = await person(experience);
      expect((await me(token)).gettingStarted).toBe("full");
    }
  });

  it("hides it for that person only, across sessions, and records home.hidden once", async () => {
    tagAc(AC(26));
    tagAc(AC(24));
    const owner = await person("new");
    const teammate = await person("new");

    const res = await hide(owner.token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { gettingStarted: string }).gettingStarted).toBe("hidden");

    // A new token stands in for signing in on another device.
    expect((await me(signSessionToken(owner.id))).gettingStarted).toBe("hidden");
    expect((await me(teammate.token)).gettingStarted).toBe("full");

    const [row] = await db
      .select({ at: users.gettingStartedHiddenAt })
      .from(users)
      .where(eq(users.id, owner.id));
    expect(row?.at).toBeInstanceOf(Date);

    // Hiding again writes nothing new and records nothing new.
    expect((await hide(owner.token)).status).toBe(200);
    const [again] = await db
      .select({ at: users.gettingStartedHiddenAt })
      .from(users)
      .where(eq(users.id, owner.id));
    expect(again?.at?.getTime()).toBe(row?.at?.getTime());
    const events = await hiddenEvents(owner.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.props).toEqual({ experience: "new" });
    expect(await hiddenEvents(teammate.id)).toHaveLength(0);
  });

  it("changes nothing for existing users or with the switch off", async () => {
    tagAc(AC(26));
    const existing = await person(null);
    expect((await me(existing.token)).gettingStarted).toBeNull();
    expect((await hide(existing.token)).status).toBe(404);

    const [row] = await db
      .select({ at: users.gettingStartedHiddenAt })
      .from(users)
      .where(inArray(users.id, [existing.id]));
    expect(row?.at ?? null).toBeNull();
    expect(await hiddenEvents(existing.id)).toHaveLength(0);
  });
});

describe("spec-634 issue-13: invited users get connect-first Getting Started", () => {
  it("offers the connect Getting Started, and keeps it after a bare connect", async () => {
    tagAc(AC(26));
    tagAc(AC(25));
    const invited = await person("invited");
    expect((await me(invited.token)).gettingStarted).toBe("connect");

    expect(await claimJourneyMilestone(invited.id, "first_connection")).toBe(true);
    expect((await me(invited.token)).gettingStarted).toBe("connect");
  });

  it("takes it away once their agent has made a tool call", async () => {
    tagAc(AC(26));
    const invited = await person("invited");
    expect(await claimJourneyMilestone(invited.id, "first_tool_call")).toBe(true);
    expect((await me(invited.token)).gettingStarted).toBeNull();

    // A new or returning user's agent acting changes nothing: theirs stays until hidden.
    const fresh = await person("new");
    await claimJourneyMilestone(fresh.id, "first_tool_call");
    expect((await me(fresh.token)).gettingStarted).toBe("full");
  });

  it("reads usage_events for an invited account older than the ladder rungs", async () => {
    tagAc(AC(26));
    const older = await person("invited");
    await db.update(users).set({ createdAt: new Date("2026-11-01T00:00:00Z") }).where(eq(users.id, older.id));
    // An untracked account never claims the rung.
    expect(await claimJourneyMilestone(older.id, "first_tool_call")).toBe(false);
    expect((await me(older.token)).gettingStarted).toBe("connect");

    await db.insert(usageEvents).values({
      actorUserId: older.id,
      name: "mcp.tool_called",
      source: "backend",
      env: "test",
      props: { tool_name: "list_memexes" },
    });
    expect((await me(older.token)).gettingStarted).toBeNull();
  });

  it("lets an invited person hide it, with or without an agent", async () => {
    tagAc(AC(26));
    tagAc(AC(25));
    const withoutAgent = await person("invited");
    const res = await hide(withoutAgent.token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { gettingStarted: string }).gettingStarted).toBe("hidden");
    expect((await hiddenEvents(withoutAgent.id))[0]?.props).toEqual({ experience: "invited" });

    const connected = await person("invited");
    await claimJourneyMilestone(connected.id, "first_connection");
    expect((await me(connected.token)).gettingStarted).toBe("connect");
    expect((await hide(connected.token)).status).toBe(200);
    expect((await me(connected.token)).gettingStarted).toBe("hidden");
  });
});
