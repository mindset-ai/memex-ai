// spec-632: the new-user journey against a real database and the real auth routes.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "";
  process.env.AUTH_JWT_SECRET = "x".repeat(48);
});

const conversions = vi.hoisted(() => ({ fireAllConversions: vi.fn() }));
vi.mock("./conversion-apis.js", () => conversions);

import { Hono } from "hono";
import { db } from "../db/connection.js";
import {
  acFirstVerified,
  activityLog,
  authTokens,
  journeyBaselineMarks,
  journeyReconciliationRuns,
  mcpSessions,
  mcpToolCalls,
  memexEmissionKeys,
  usageEvents,
  userAttributions,
  userJourneyMilestones,
  users,
} from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { auth } from "../routes/auth.js";
import { resetRateLimits } from "./auth-rate-limit.js";
import { handleSsoLogin } from "./auth.js";
import { bus } from "./bus.js";
import { setEmailSender, type EmailMessage, type EmailSender } from "./email/sender.js";
import { externalUserCondition } from "./external-users.js";
import {
  _resetJourneyMilestoneMemory,
  claimJourneyMilestone,
  recordFeatureEnabled,
  recordFirstAcVerified,
  recordMcpConnected,
  recordMcpToolCalled,
  recordReturningStarted,
  recordSetupCompleted,
} from "./funnel-events.js";
import { BASELINE_KNOWN_GAPS, MAX_REPORT_DAYS, buildBaselineReport } from "./journey-baseline.js";
import { runJourneyReconciliation, slackNotifier } from "./journey-reconciliation.js";
import { toMixpanelEvent } from "./mixpanel-sink.js";
import { _stopUsageBackendSink, startUsageBackendSink } from "./usage-backend-sink.js";
import { recordUsageEvent } from "./usage-events.js";
import { markEmailVerified, upsertUserByEmail, upsertUserWithOutcome } from "./users.js";
import { makeTestMemex } from "./test-helpers.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-632/acs";
const SPEC38_AC3 = "mindset-prod/memex-website/specs/spec-38/acs/ac-3";

class Sender implements EmailSender {
  sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }
}
let sender: Sender;

const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth", auth);

const created: string[] = [];
// spec-635 dec-5: .test is a reserved test domain, so an external fixture needs a real-shaped one.
function email(prefix: string, domain = "outside-fixture.com"): string {
  const value = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@${domain}`;
  created.push(value);
  return value;
}

function post(path: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": `10.1.${Math.floor(Math.random() * 250)}.1` },
      body: JSON.stringify(body),
    }),
  );
}

async function userIdFor(address: string): Promise<string> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, address));
  return row!.id;
}

function eventsFor(userId: string, name: string) {
  return db
    .select()
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, name)));
}

async function waitForEvents(userId: string, name: string, count: number) {
  await vi.waitFor(async () => expect(await eventsFor(userId, name)).toHaveLength(count), { timeout: 4000 });
  return eventsFor(userId, name);
}

// Long enough for a stray duplicate from a fire-and-forget write to have landed.
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

function tokenFrom(message: EmailMessage): string {
  const match = /token=([A-Za-z0-9_%-]+)/.exec(`${message.text ?? ""} ${message.html ?? ""}`);
  return decodeURIComponent(match![1]!);
}

beforeEach(() => {
  sender = new Sender();
  setEmailSender(sender);
  resetRateLimits();
  conversions.fireAllConversions.mockClear();
  _resetJourneyMilestoneMemory();
});

afterAll(async () => {
  _stopUsageBackendSink();
  if (created.length > 0) await db.delete(users).where(inArray(users.email, created));
});

describe("account.created", () => {
  it("records password signup once, with its method", async () => {
    tagAc(`${AC}/ac-1`);
    tagAc(`${AC}/ac-14`);
    const address = email("password");
    const res = await post("/signup", { email: address, password: "correct-horse-battery-9" });
    expect(res.status).toBe(201);
    const rows = await waitForEvents(await userIdFor(address), "account.created", 1);
    expect(rows[0]!.props).toEqual({ method: "password" });
  });

  it("records a magic-link signup once, and not on the next sign-in", async () => {
    tagAc(`${AC}/ac-1`);
    tagAc(`${AC}/ac-14`);
    const address = email("magic");
    for (let i = 0; i < 2; i++) {
      await post("/magic-link", { email: address });
      const res = await post("/magic-link/consume", { token: tokenFrom(sender.sent.at(-1)!) });
      expect(res.status).toBe(200);
    }
    await settle();
    const rows = await waitForEvents(await userIdFor(address), "account.created", 1);
    expect(rows[0]!.props).toEqual({ method: "magic_link" });
  });

  it("records a Google signup once, and not on the next sign-in", async () => {
    tagAc(`${AC}/ac-1`);
    tagAc(`${AC}/ac-14`);
    const address = email("google");
    await handleSsoLogin({ email: address });
    await handleSsoLogin({ email: address });
    await settle();
    const rows = await waitForEvents(await userIdFor(address), "account.created", 1);
    expect(rows[0]!.props).toEqual({ method: "google" });
  });

  it("concurrent first requests create one account and one event", async () => {
    tagAc(`${AC}/ac-14`);
    tagAc(`${AC}/ac-1`);
    const address = email("race");
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => upsertUserWithOutcome(address, "magic_link")),
    );
    expect(outcomes.filter((o) => o.created)).toHaveLength(1);
    expect(new Set(outcomes.map((o) => o.user.id)).size).toBe(1);
    await settle();
    await waitForEvents(outcomes[0]!.user.id, "account.created", 1);
  });
});

describe("verification events", () => {
  it("records sent, then one verified event, and a failed link without a user", async () => {
    tagAc(`${AC}/ac-13`);
    const address = email("verify");
    await post("/signup", { email: address, password: "correct-horse-battery-9" });
    const userId = await userIdFor(address);
    await waitForEvents(userId, "auth.verification_sent", 1);
    await vi.waitFor(() => expect(sender.sent.length).toBeGreaterThan(0));
    const res = await post("/verify-email", { token: tokenFrom(sender.sent[0]!) });
    expect(res.status).toBe(200);
    await Promise.all([markEmailVerified(userId, "system"), markEmailVerified(userId, "system")]);
    await settle();
    const rows = await waitForEvents(userId, "auth.email_verified", 1);
    expect(rows[0]!.props).toEqual({ method: "email_link" });

    const bad = await post("/verify-email", { token: `missing-${Date.now()}` });
    expect(bad.status).toBe(400);
    await vi.waitFor(async () => {
      const failed = await db
        .select()
        .from(usageEvents)
        .where(eq(usageEvents.name, "auth.verification_failed"))
        .orderBy(desc(usageEvents.occurredAt))
        .limit(1);
      expect(failed[0]?.props).toEqual({ reason: "unknown" });
      expect(failed[0]?.actorUserId).toBeNull();
    });
  });

  it("racing first verifications count once", async () => {
    tagAc(`${AC}/ac-13`);
    const user = await upsertUserByEmail(email("verify-race"));
    await Promise.all(Array.from({ length: 6 }, () => markEmailVerified(user.id, "magic_link")));
    await settle();
    await waitForEvents(user.id, "auth.email_verified", 1);
  });
});

describe("signup source", () => {
  const source = { utm_source: "newsletter", utm_campaign: "launch", gclid: "click-id" };

  async function savedSource(address: string) {
    const rows = await db
      .select()
      .from(userAttributions)
      .where(eq(userAttributions.userId, await userIdFor(address)));
    return rows;
  }

  it("survives password signup, without a conversion call", async () => {
    tagAc(`${AC}/ac-12`);
    tagAc(`${AC}/ac-3`);
    const address = email("source-password");
    await post("/signup", { email: address, password: "correct-horse-battery-9", source });
    const [row] = await savedSource(address);
    expect(row).toMatchObject({ utmSource: "newsletter", utmCampaign: "launch", gclid: null, capturedVia: "signup_link" });
    expect(conversions.fireAllConversions).not.toHaveBeenCalled();
    const [captured] = await waitForEvents(await userIdFor(address), "signup.source_captured", 1);
    // spec-38: the campaign labels ride on the event so Mixpanel can break sign-ups
    // down by campaign; the click id is never carried.
    expect(captured.props).toEqual({ has_campaign: true, utm_source: "newsletter", utm_campaign: "launch" });
  });

  it("carries campaign labels with spaces, + and ~, up to 100 characters, to the recorded event (spec-38)", async () => {
    tagAc(SPEC38_AC3);
    const address = email("source-labels");
    const long = "a".repeat(100);
    await post("/signup", {
      email: address,
      password: "correct-horse-battery-9",
      source: { utm_source: "linkedin", utm_campaign: "Spring Sale 2026", utm_content: "brand+generic~v2", utm_term: long },
    });
    expect((await savedSource(address))[0]).toMatchObject({ utmCampaign: "Spring Sale 2026", utmTerm: long });
    const [captured] = await waitForEvents(await userIdFor(address), "signup.source_captured", 1);
    expect(captured.props).toEqual({
      has_campaign: true,
      utm_source: "linkedin",
      utm_campaign: "Spring Sale 2026",
      utm_content: "brand+generic~v2",
      utm_term: long,
    });
  });

  // spec-38 ac-3: the sign-up event Mixpanel receives can be traced back to the UTMs of
  // the link that brought the user in; click ids stay out (spec-632 dec-3).
  it("sends the sign-up's UTMs, and no click id, to Mixpanel (spec-38 ac-3)", async () => {
    tagAc(SPEC38_AC3);
    const address = email("source-mixpanel");
    await post("/signup", {
      email: address,
      password: "correct-horse-battery-9",
      source: {
        utm_source: "linkedin",
        utm_medium: "paid_social",
        utm_campaign: "launch",
        utm_content: "video-a",
        utm_term: "spec tools",
        gclid: "google-click-id",
        li_fat_id: "linkedin-click-id",
      },
    });
    const userId = await userIdFor(address);
    const [captured] = await waitForEvents(userId, "signup.source_captured", 1);
    const { event, properties } = toMixpanelEvent(captured, "test-token");
    expect(event).toBe("signup.source_captured");
    expect(properties).toMatchObject({
      distinct_id: userId,
      has_campaign: true,
      utm_source: "linkedin",
      utm_medium: "paid_social",
      utm_campaign: "launch",
      utm_content: "video-a",
      utm_term: "spec tools",
    });
    expect(properties).not.toHaveProperty("gclid");
    expect(properties).not.toHaveProperty("li_fat_id");
  });

  it("drops a value the signup rule rejects (an email address, markup) before it is stored or sent", async () => {
    const address = email("source-rejected");
    await post("/signup", {
      email: address,
      password: "correct-horse-battery-9",
      source: { utm_source: "newsletter", utm_campaign: "someone@acme.io", utm_content: "<b>sale</b>" },
    });
    expect((await savedSource(address))[0]).toMatchObject({ utmSource: "newsletter", utmCampaign: null, utmContent: null });
    const [captured] = await waitForEvents(await userIdFor(address), "signup.source_captured", 1);
    expect(captured.props).toEqual({ has_campaign: false, utm_source: "newsletter" });
  });

  it("survives Google signup, without a conversion call", async () => {
    tagAc(`${AC}/ac-12`);
    tagAc(`${AC}/ac-3`);
    const address = email("source-google");
    await handleSsoLogin({ email: address, signupSource: source });
    expect((await savedSource(address))[0]).toMatchObject({ utmSource: "newsletter" });
    expect(conversions.fireAllConversions).not.toHaveBeenCalled();
  });

  it("survives a magic link opened in another browser, with no cookie", async () => {
    tagAc(`${AC}/ac-12`);
    tagAc(`${AC}/ac-3`);
    const address = email("source-magic");
    await post("/magic-link", { email: address, source });
    const token = tokenFrom(sender.sent.at(-1)!);
    const res = await post("/magic-link/consume", { token });
    expect(res.status).toBe(200);
    expect((await savedSource(address))[0]).toMatchObject({ utmCampaign: "launch" });
    expect(conversions.fireAllConversions).not.toHaveBeenCalled();
  });

  it("stores only validated values with the token", async () => {
    tagAc(`${AC}/ac-12`);
    const address = email("source-bounded");
    await post("/magic-link", {
      email: address,
      source: { utm_source: "ok", utm_term: "x".repeat(500), utm_content: "person@example.com", other: "no" },
    });
    const [row] = await db.select().from(authTokens).where(eq(authTokens.email, address));
    expect(row!.signupSource).toEqual({ utm_source: "ok" });
  });

  it("ignores a source on an existing account's sign-in", async () => {
    tagAc(`${AC}/ac-12`);
    const address = email("source-existing");
    await handleSsoLogin({ email: address });
    await handleSsoLogin({ email: address, signupSource: source });
    expect(await savedSource(address)).toHaveLength(0);
  });
});

describe("the central writer", () => {
  it("stamps the group from the user and ignores client attempts to set it", async () => {
    tagAc(`${AC}/ac-10`);
    tagAc(`${AC}/ac-8`);
    const groups: Array<[string | null, string]> = [
      ["new", "new"],
      ["returning", "returning"],
      ["invited", "existing"],
      [null, "existing"],
    ];
    for (const [experience, expected] of groups) {
      const user = await upsertUserByEmail(email("group"));
      await db.update(users).set({ experience: experience as never }).where(eq(users.id, user.id));
      const row = await recordUsageEvent({
        memexId: null,
        actorUserId: user.id,
        name: "signup.cta_clicked",
        source: "frontend",
        props: { method: "password", experience_group: "new", distinct_id: "spoofed", $user_id: "spoofed" },
      });
      expect(row!.experienceGroup).toBe(expected);
      expect(row!.props).toEqual({ method: "password" });
    }
  });

  it("refuses unregistered names and a source that does not match", async () => {
    tagAc(`${AC}/ac-10`);
    expect(await recordUsageEvent({ memexId: null, name: "made.up", source: "backend" })).toBeNull();
    expect(await recordUsageEvent({ memexId: null, name: "account.created", source: "frontend" })).toBeNull();
  });

  it("normalises a route from an older client before storing it", async () => {
    tagAc(`${AC}/ac-10`);
    tagAc(`${AC}/ac-4`);
    const row = await recordUsageEvent({
      memexId: null,
      name: "nav.route_changed",
      source: "frontend",
      props: { route: "/acme/private-project/specs/spec-3" },
    });
    expect(row!.props).toEqual({ route: "/specs/:id" });
  });

  it("the forwarded copy keeps reserved fields and carries no tenant value", async () => {
    tagAc(`${AC}/ac-10`);
    tagAc(`${AC}/ac-4`);
    const user = await upsertUserByEmail(email("sink"));
    const row = await recordUsageEvent({
      memexId: null,
      actorUserId: user.id,
      name: "skill.used",
      source: "backend",
      props: {
        skill_handle: "skill-1",
        skill_ref: "acme/private/skills/skill-1",
        working_spec_ref: "acme/private/specs/spec-2",
      },
    });
    const legacy = { ...row!, props: { ...(row!.props as object), token: "bad", distinct_id: "bad", env: "bad" } };
    const { properties } = toMixpanelEvent(legacy, "real-token");
    expect(properties).toMatchObject({
      token: "real-token",
      distinct_id: user.id,
      env: row!.env,
      experience_group: "existing",
      skill_handle: "skill-1",
    });
    expect(JSON.stringify(properties)).not.toContain("acme");
    expect(JSON.stringify(properties)).not.toContain(user.email);
  });
});

describe("the activation ladder", () => {
  async function trackedUser(prefix: string): Promise<string> {
    return (await upsertUserByEmail(email(prefix))).id;
  }

  it("a milestone has one winner under concurrency", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await trackedUser("claim");
    const wins = await Promise.all(
      Array.from({ length: 8 }, () => claimJourneyMilestone(userId, "first_connection")),
    );
    expect(wins.filter(Boolean)).toHaveLength(1);
  });

  it("an account from before tracking never claims a first", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await trackedUser("old");
    await db.update(users).set({ createdAt: new Date("2024-01-01") }).where(eq(users.id, userId));
    expect(await claimJourneyMilestone(userId, "first_connection")).toBe(false);
    _resetJourneyMilestoneMemory();
    await db.update(users).set({ experience: "returning" }).where(eq(users.id, userId));
    expect(await claimJourneyMilestone(userId, "first_connection")).toBe(true);
  });

  it("marks only the first connection and first tool call, keeping every repeat", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await trackedUser("connect");
    await Promise.all([
      recordMcpConnected(userId, { name: "Claude Code" }),
      recordMcpConnected(userId, { name: "Claude Code" }),
    ]);
    await recordMcpToolCalled(userId, "get_doc", null);
    await recordMcpToolCalled(userId, "get_doc", null);
    const connected = await eventsFor(userId, "mcp.connected");
    expect(connected).toHaveLength(2);
    expect(connected.filter((r) => (r.props as Record<string, unknown>).first_connection)).toHaveLength(1);
    expect(connected[0]!.props).toMatchObject({ client: "claude-code" });
    const calls = await eventsFor(userId, "mcp.tool_called");
    expect(calls.filter((r) => (r.props as Record<string, unknown>).first_tool_call)).toHaveLength(1);
  });

  it("first MCP result and first manual Spec come from the document bus event, once", async () => {
    tagAc(`${AC}/ac-13`);
    tagAc(`${AC}/ac-15`);
    const userId = await trackedUser("result");
    const memexId = await makeTestMemex("journey-result");
    startUsageBackendSink();
    const emit = (source: string) =>
      bus.emit({
        memexId,
        entity: "document",
        action: "created",
        actorUserId: userId,
        payload: { doc_id: crypto.randomUUID(), doc_type: "spec", source },
      } as never);
    emit("mcp");
    emit("mcp");
    emit("rest_ui");
    emit("rest_ui");
    emit("server");
    await settle();
    await waitForEvents(userId, "activation.first_agent_result", 1);
    await waitForEvents(userId, "activation.first_spec_without_agent", 1);
    const [doc] = await waitForEvents(userId, "activation.first_agent_result", 1);
    expect(doc!.props).toEqual({ doc_type: "spec" });
  });

  it("first verified criterion and setup fire once; an unowned key records nothing", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await trackedUser("ac");
    const memexId = await makeTestMemex("journey-ac");
    await Promise.all([recordFirstAcVerified(userId, memexId), recordFirstAcVerified(userId, memexId)]);
    await Promise.all([recordSetupCompleted(userId, memexId), recordSetupCompleted(userId, memexId)]);
    expect(await recordFirstAcVerified(null, memexId)).toBeNull();
    expect(await eventsFor(userId, "activation.first_ac_verified")).toHaveLength(1);
    expect(await eventsFor(userId, "setup.completed")).toHaveLength(1);
    expect(
      await db.select().from(userJourneyMilestones).where(eq(userJourneyMilestones.userId, userId)),
    ).toHaveLength(2);
  });
});

describe("baseline and reconciliation", () => {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

  async function cohortUser(prefix: string, experience: "new" | "returning" | null, domain?: string) {
    const user = await upsertUserByEmail(email(prefix, domain));
    await db
      .update(users)
      .set({ experience, createdAt: hoursAgo(3), emailVerifiedAt: hoursAgo(2) })
      .where(eq(users.id, user.id));
    await vi.waitFor(async () => expect(await eventsFor(user.id, "account.created")).toHaveLength(1));
    await db
      .update(usageEvents)
      .set({ occurredAt: hoursAgo(3) })
      .where(and(eq(usageEvents.actorUserId, user.id), eq(usageEvents.name, "account.created")));
    return user.id;
  }

  it("the external-user rule excludes internal and reserved domains", async () => {
    tagAc(`${AC}/ac-11`);
    const inside = await upsertUserByEmail(email("staff", "mindset.ai"));
    const outside = await upsertUserByEmail(email("customer"));
    const rows = (await db.execute(sql`
      SELECT u.id FROM users u WHERE u.id IN (${inside.id}, ${outside.id}) AND ${externalUserCondition("u")}
    `)) as unknown as { id: string }[];
    expect(rows.map((r) => r.id)).toEqual([outside.id]);
  });

  it("reports the funnel by experience group from the database alone", async () => {
    tagAc(`${AC}/ac-11`);
    tagAc(`${AC}/ac-8`);
    const window = { from: hoursAgo(4), to: hoursAgo(1) };
    const before = await buildBaselineReport(window);
    const newUser = await cohortUser("baseline-new", "new");
    const returning = await cohortUser("baseline-returning", "returning");
    await cohortUser("baseline-staff", "new", "mindset.ai");
    const memexId = await makeTestMemex("journey-baseline");
    await recordUsageEvent({
      memexId: null,
      actorUserId: newUser,
      name: "home.goal_selected",
      source: "frontend",
      props: { goal_category: "custom" },
    });
    await recordFeatureEnabled({ userId: newUser, memexId, feature: "milestones", how: "manual" });
    await recordReturningStarted(returning, "email_link");

    const report = await buildBaselineReport(window);
    const group = (name: string) => report.groups.find((g) => g.group === name)!;
    const delta = (name: string) =>
      group(name).accounts - before.groups.find((g) => g.group === name)!.accounts;
    expect(delta("new")).toBe(1);
    expect(delta("returning")).toBe(1);
    expect(group("new").verifiedAccounts).toBeGreaterThan(0);
    expect(group("new").steps.find((s) => s.event === "account.created")!.users).toBeGreaterThan(0);
    expect(report.breakdowns.goalCategory).toContainEqual(
      expect.objectContaining({ group: "new", value: "custom" }),
    );
    expect(report.breakdowns.featureEnabledHow).toContainEqual(
      expect.objectContaining({ group: "new", value: "manual" }),
    );
    expect(report.breakdowns.returningTrigger).toContainEqual(
      expect.objectContaining({ group: "returning", value: "email_link" }),
    );
    expect(report.knownGaps).toEqual(BASELINE_KNOWN_GAPS);
    expect(JSON.stringify(report)).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("runs inside a read-only transaction, as the capture command does", async () => {
    tagAc(`${AC}/ac-11`);
    const report = await db.transaction((tx) => buildBaselineReport({ from: hoursAgo(4), to: hoursAgo(1) }, tx), {
      accessMode: "read only",
    });
    expect(report.groups).toHaveLength(3);
    await expect(buildBaselineReport({ from: hoursAgo(24 * (MAX_REPORT_DAYS + 1)), to: now })).rejects.toThrow(
      /window/,
    );
  });

  it("alerts on a gap, keeps the result, and does not start the baseline", async () => {
    const userId = await cohortUser("reconcile-gap", "new");
    await db
      .delete(usageEvents)
      .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "account.created")));
    await db.delete(journeyBaselineMarks).where(eq(journeyBaselineMarks.env, "local"));
    const notify = vi.fn(async (_message: string) => undefined);
    const result = await runJourneyReconciliation({ now, windowDays: 1, threshold: 1, notify, env: "local" });
    const step = result.results.find((r) => r.event === "account.created")!;
    expect(step.status).toBe("gap");
    expect(step.withEvent).toBeLessThan(step.withRecord);
    expect(result.passing).toBe(false);
    expect(result.baselineValidFrom).toBeNull();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain("account.created");
    expect(notify.mock.calls[0]![0]).not.toContain("@");
    const [run] = await db
      .select()
      .from(journeyReconciliationRuns)
      .where(eq(journeyReconciliationRuns.env, "local"))
      .orderBy(desc(journeyReconciliationRuns.createdAt))
      .limit(1);
    expect(run!.passing).toBe(false);
    await db.delete(users).where(eq(users.id, userId));
  });

  it("leaves not-yet-built steps out of the verdict", async () => {
    const result = await runJourneyReconciliation({ now, windowDays: 1, threshold: 0, env: "local" });
    const statuses = Object.fromEntries(result.results.map((r) => [r.event, r.status]));
    expect(statuses["setup.completed"]).toBe("not_built");
    expect(statuses["feature.enabled"]).toBe("not_built");
    expect(statuses["experience.returning_started"]).toBe("not_built");
  });

  it("records the baseline start once every built step passes, and only once", async () => {
    await db.delete(journeyBaselineMarks).where(eq(journeyBaselineMarks.env, "local"));
    // One user with every unconditional record, so no step lacks data.
    const userId = await cohortUser("reconcile-ok", "new");
    const memexId = await makeTestMemex("journey-reconcile");
    const sessionId = `journey-${userId}`;
    const at = hoursAgo(2);
    await db.insert(mcpSessions).values({ sessionId, userId, startedAt: at });
    await db.insert(mcpToolCalls).values({
      sessionId,
      userId,
      toolName: "get_doc",
      argsJson: {},
      durationMs: 1,
      createdAt: at,
    });
    await db.insert(activityLog).values({
      memexId,
      actorUserId: userId,
      actorName: "journey test",
      actorKind: "mcp_agent",
      narrative: "created",
      channel: "mcp",
      entity: "document",
      action: "created",
      createdAt: at,
    } as never);
    await db.insert(memexEmissionKeys).values({
      memexId,
      name: `journey-${userId}`,
      hashedKey: `journey-${userId}`,
      prefix: "mxk_test",
      createdByUserId: userId,
    } as never);
    await db.insert(acFirstVerified).values({
      subjectRef: `journey/${userId}/specs/spec-1/acs/ac-1`,
      firstVerifiedAt: at,
      memexId,
    });

    const first = await runJourneyReconciliation({ now, windowDays: 1, threshold: 0, env: "local" });
    const unconditionalWithoutData = first.results.filter(
      (r) => r.status === "no_data" && !["signup.source_captured", "auth.verification_sent", "mcp.auth_completed"].includes(r.event),
    );
    expect(unconditionalWithoutData).toEqual([]);
    expect(first.baselineValidFrom?.getTime()).toBe(now.getTime());

    const second = await runJourneyReconciliation({
      now: new Date(now.getTime() + 60_000),
      windowDays: 1,
      threshold: 0,
      env: "local",
    });
    expect(second.baselineValidFrom?.getTime()).toBe(now.getTime());
    const marks = await db.select().from(journeyBaselineMarks).where(eq(journeyBaselineMarks.env, "local"));
    expect(marks.filter((m) => m.kind === "baseline_start")).toHaveLength(1);
  });

  it("posts the alert to Slack and reports a failed post", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));
    await slackNotifier("https://hooks.invalid/x", fetchImpl as never)("hello");
    expect(JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({
      text: "hello",
    });
    const failing = slackNotifier("https://hooks.invalid/x", (async () => new Response("", { status: 500 })) as never);
    await expect(failing("hello")).rejects.toThrow(/500/);
  });

  it("per-user event reads use the new index", async () => {
    tagAc(`${AC}/ac-11`);
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      return (await tx.execute(sql`
        EXPLAIN SELECT 1 FROM usage_events
        WHERE actor_user_id = '00000000-0000-4000-8000-000000000000'
          AND occurred_at >= now() - interval '1 day'
      `)) as unknown as Record<string, string>[];
    });
    expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toContain("usage_events_actor_occurred_idx");
  });
});

