// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-3 — Memex's own onboarding steps, sent to its Outcome events address by the
// forwarder's second destination. Real Postgres, and a fake endpoint on a real local HTTP
// server that speaks the shared contract and counts one event id once, as the real one does
// (the real endpoint is t-2's and is not on this branch).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, inArray, isNull, notInArray, sql } from "drizzle-orm";
import {
  OUTCOME_EVENTS_BATCH_PATH,
  OUTCOME_FORWARDED_USAGE_EVENT_NAMES,
  type OutcomeEventBatchItemResult,
  type OutcomeEventBatchRequest,
} from "@memex/shared";
import { db } from "../../../db/connection.js";
import { usageEvents, users, type UsageEvent } from "../../../db/schema.js";
import type { AnalyticsSink } from "../../analytics-sink.js";
import { drainOnce, startUsageForwarder, stopUsageForwarder } from "../../usage-forwarder.js";
import {
  drainOutcomeOnce,
  OUTCOME_DESTINATION,
  OUTCOME_FORWARD_CANDIDATE_SQL,
  OutcomeEventsSink,
  readOutcomeSinkConfig,
  replayOutcomeEvents,
  startOutcomeForwarder,
  stopOutcomeForwarder,
  type OutcomeSinkConfig,
} from "./forwarder-sink.js";
import { outcomeSubjectHash } from "./subject-hash.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-692/acs";
const AC_17 = `${AC}/ac-17`;
const AC_18 = `${AC}/ac-18`;
const AC_7 = `${AC}/ac-7`;

const SENDING_KEY = "outcome-test-sending-key";
const HASH_KEY = "outcome-test-hash-key";

// ── A fake Outcome events endpoint ──────────────────────────────────────────────────────

type Mode = "ok" | "500" | "429" | "401" | "400" | "refuse-all";

class FakeEndpoint {
  server!: Server;
  baseUrl = "";
  mode: Mode = "ok";
  readonly requests: Array<{ path: string; auth: string | undefined; raw: string }> = [];
  /** event_id → what was counted, the first time it arrived. */
  readonly counted = new Map<string, { key: string; subject: string; occurredAt: string }>();

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", () => r()));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }

  reset(): void {
    this.mode = "ok";
    this.requests.length = 0;
    this.counted.clear();
  }

  /** Distinct subjects per event key, over the given event ids. */
  counts(ids: readonly string[]): Record<string, number> {
    const per = new Map<string, Set<string>>();
    for (const id of ids) {
      const c = this.counted.get(id);
      if (!c) continue;
      if (!per.has(c.key)) per.set(c.key, new Set());
      per.get(c.key)!.add(c.subject);
    }
    return Object.fromEntries([...per].map(([k, s]) => [k, s.size]));
  }

  sentIds(): string[] {
    return this.requests.flatMap((r) => (JSON.parse(r.raw) as OutcomeEventBatchRequest).events.map((e) => e.event_id));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    this.requests.push({ path: req.url ?? "", auth: req.headers.authorization, raw });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url !== OUTCOME_EVENTS_BATCH_PATH) return json(404, { error: "not found" });
    if (req.headers.authorization !== `Bearer ${SENDING_KEY}`)
      return json(401, { error: "Unknown key.", reason: "unknown_key" });
    if (this.mode === "500") return json(500, { error: "boom" });
    if (this.mode === "429") return json(429, { error: "Send again later.", reason: "rate_limited" });
    if (this.mode === "401") return json(401, { error: "Unknown key.", reason: "unknown_key" });
    if (this.mode === "400") return json(400, { error: "Bad body.", reason: "invalid_body" });
    const body = JSON.parse(raw) as OutcomeEventBatchRequest;
    const results: OutcomeEventBatchItemResult[] = body.events.map((e, index) => {
      if (this.mode === "refuse-all") return { index, status: "refused", reason: "unknown_event_key" };
      if (this.counted.has(e.event_id)) return { index, status: "duplicate" };
      this.counted.set(e.event_id, { key: e.event_key, subject: e.subject, occurredAt: e.occurred_at });
      return { index, status: "accepted" };
    });
    json(200, {
      accepted: results.filter((r) => r.status === "accepted").length,
      duplicates: results.filter((r) => r.status === "duplicate").length,
      refused: results.filter((r) => r.status === "refused").length,
      results,
    });
  }
}

// ── Fixtures ────────────────────────────────────────────────────────────────────────────

const endpoint = new FakeEndpoint();
let config: OutcomeSinkConfig;
const myUserIds: string[] = [];
const myRowIds: string[] = [];
const tag = `${process.pid}-${Date.now()}`;

async function makeUser(email: string, status: "active" | "disabled" = "active"): Promise<{ id: string; email: string; name: string }> {
  const name = `Outcome Person ${email.split("@")[0]}`;
  const [u] = await db.insert(users).values({ email, name, status }).returning({ id: users.id });
  myUserIds.push(u!.id);
  return { id: u!.id, email, name };
}

async function addRow(
  name: string,
  actorUserId: string | null,
  opts: { props?: Record<string, unknown>; createdAt?: string; occurredAt?: Date } = {},
): Promise<UsageEvent> {
  const [row] = await db
    .insert(usageEvents)
    .values({
      memexId: null,
      actorUserId,
      name,
      source: "backend",
      props: opts.props ?? null,
      env: "test",
      ...(opts.occurredAt ? { occurredAt: opts.occurredAt } : {}),
      ...(opts.createdAt ? { createdAt: new Date(opts.createdAt) } : {}),
    })
    .returning();
  myRowIds.push(row!.id);
  return row!;
}

async function cursor(): Promise<{ created_at: string; id: string } | undefined> {
  const rows = (await db.execute(
    sql`SELECT after_created_at::text AS created_at, after_id::text AS id FROM outcome_forwarder_cursors WHERE destination = ${OUTCOME_DESTINATION}`,
  )) as unknown as Array<{ created_at: string; id: string }>;
  return rows[0];
}

/** Start this destination's cursor at now(), so only rows made by the test that follows count. */
async function resetCursorToNow(): Promise<void> {
  await db.execute(sql`DELETE FROM outcome_forwarder_cursors WHERE destination = ${OUTCOME_DESTINATION}`);
  await db.execute(
    sql`INSERT INTO outcome_forwarder_cursors (destination, after_created_at, after_id) VALUES (${OUTCOME_DESTINATION}, now(), '00000000-0000-0000-0000-000000000000')`,
  );
}

beforeAll(async () => {
  await endpoint.start();
  config = { baseUrl: endpoint.baseUrl, sendingKey: SENDING_KEY, hashKey: HASH_KEY };
});

beforeEach(async () => {
  endpoint.reset();
  await resetCursorToNow();
});

afterEach(() => {
  stopOutcomeForwarder();
  stopUsageForwarder();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await endpoint.stop();
  if (myRowIds.length) await db.delete(usageEvents).where(inArray(usageEvents.id, myRowIds));
  if (myUserIds.length) await db.delete(users).where(inArray(users.id, myUserIds));
  await db.execute(sql`DELETE FROM outcome_forwarder_cursors WHERE destination = ${OUTCOME_DESTINATION}`);
});

// ── ac-18: what is sent, and what is not ────────────────────────────────────────────────

describe("the Outcome destination sends only listed steps by external people (ac-18)", () => {
  it("sends a listed name for an external actor, and skips internal, test, disabled, unlisted and actorless rows", async () => {
    tagAc(AC_18);
    tagAc(AC_7);
    const ext = await makeUser(`ext-${tag}@acme-widgets.io`);
    const internal = await makeUser(`int-${tag}@memex.ai`);
    const test = await makeUser(`tst-${tag}@example.com`);
    const disabled = await makeUser(`off-${tag}@acme-widgets.io`, "disabled");

    const sent = await addRow("account.created", ext.id);
    await addRow("account.created", internal.id);
    await addRow("account.created", test.id);
    await addRow("account.created", disabled.id);
    await addRow("cta.clicked", ext.id); // not on the list
    await addRow("account.created", null); // no actor

    const r = await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    expect(r.leased).toBe(true);
    const mine = endpoint.sentIds().filter((id) => myRowIds.includes(id));
    expect(mine).toEqual([sent.id]);
  });

  it("sends every one of the eight listed names", async () => {
    tagAc(AC_18);
    const ext = await makeUser(`all-${tag}@acme-widgets.io`);
    const ids: string[] = [];
    for (const name of OUTCOME_FORWARDED_USAGE_EVENT_NAMES) {
      const props =
        name === "mcp.tool_called"
          ? { props: { tool_name: "get", first_tool_call: true } }
          : name === "mcp.connected"
            ? { props: { first_connection: true } }
            : {};
      const row = await addRow(name, ext.id, props);
      ids.push(row.id);
    }
    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    expect(endpoint.sentIds().filter((id) => ids.includes(id)).sort()).toEqual([...ids].sort());
  });

  it("for mcp.tool_called sends only the row flagged as the person's first call", async () => {
    tagAc(AC_18);
    const ext = await makeUser(`mcp-${tag}@acme-widgets.io`);
    const first = await addRow("mcp.tool_called", ext.id, { props: { tool_name: "get", first_tool_call: true } });
    await addRow("mcp.tool_called", ext.id, { props: { tool_name: "get" } });
    await addRow("mcp.tool_called", ext.id, { props: { tool_name: "list", first_tool_call: false } });

    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    expect(endpoint.sentIds().filter((id) => myRowIds.includes(id))).toEqual([first.id]);
  });

  it("for mcp.connected sends only the row flagged as the person's first connection (spec-695 t-6)", async () => {
    tagAc(AC_18);
    const ext = await makeUser(`conn-${tag}@acme-widgets.io`);
    const first = await addRow("mcp.connected", ext.id, { props: { first_connection: true } });
    await addRow("mcp.connected", ext.id, { props: {} });
    await addRow("mcp.connected", ext.id, { props: { first_connection: false } });
    await addRow("mcp.connected", ext.id);

    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    expect(endpoint.sentIds().filter((id) => myRowIds.includes(id))).toEqual([first.id]);
  });

  it("each event is exactly the row id, the name, the keyed hash of the user id and occurred_at — no email, name or raw user id", async () => {
    tagAc(AC_18);
    const ext = await makeUser(`body-${tag}@acme-widgets.io`);
    const occurredAt = new Date("2026-12-01T09:30:15.123Z");
    const row = await addRow("setup.completed", ext.id, { occurredAt });

    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    const request = endpoint.requests.find((r) => r.raw.includes(row.id))!;
    expect(request.path).toBe(OUTCOME_EVENTS_BATCH_PATH);
    expect(request.auth).toBe(`Bearer ${SENDING_KEY}`);

    const event = (JSON.parse(request.raw) as OutcomeEventBatchRequest).events.find((e) => e.event_id === row.id)!;
    expect(event).toEqual({
      event_id: row.id,
      event_key: "setup.completed",
      subject: outcomeSubjectHash(ext.id, HASH_KEY),
      occurred_at: occurredAt.toISOString(),
    });
    // Keyed: the hash depends on the key, and is not the id.
    expect(event.subject).not.toBe(outcomeSubjectHash(ext.id, "another-key"));
    expect(event.subject).toMatch(/^[0-9a-f]{64}$/);
    // Nothing that identifies the person, anywhere in the body.
    for (const forbidden of [ext.id, ext.email, ext.email.split("@")[0]!, ext.name, "acme-widgets"]) {
      expect(request.raw).not.toContain(forbidden);
    }
  });
});

// ── ac-17: its own cursor ───────────────────────────────────────────────────────────────

class FailingMixpanel implements AnalyticsSink {
  readonly name = "mixpanel-down";
  async send(): Promise<void> {
    throw new Error("mixpanel down");
  }
}
class WorkingMixpanel implements AnalyticsSink {
  readonly name = "mixpanel-up";
  readonly received: UsageEvent[] = [];
  async send(events: readonly UsageEvent[]): Promise<void> {
    this.received.push(...events);
  }
}

describe("the Outcome destination keeps its own cursor (ac-17)", () => {
  beforeEach(async () => {
    // drainOnce takes the oldest unforwarded rows in the whole table; park everyone else's.
    await db
      .update(usageEvents)
      .set({ forwardedAt: new Date() })
      .where(and(isNull(usageEvents.forwardedAt), notInArray(usageEvents.id, [...myRowIds, "00000000-0000-0000-0000-000000000000"])));
  });

  it("with Mixpanel failing, the Outcome destination still sends and advances", async () => {
    tagAc(AC_17);
    const ext = await makeUser(`mpdown-${tag}@acme-widgets.io`);
    const row = await addRow("task.created", ext.id);
    const before = await cursor();

    await expect(drainOnce(new FailingMixpanel(), 200)).rejects.toThrow("mixpanel down");
    const [still] = await db.select().from(usageEvents).where(inArray(usageEvents.id, [row.id]));
    expect(still!.forwardedAt).toBeNull();

    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    expect(endpoint.sentIds()).toContain(row.id);
    const after = await cursor();
    expect(after!.id).toBe(row.id);
    expect(after).not.toEqual(before);
  });

  it("with the Outcome endpoint failing, Mixpanel still forwards, and the Outcome cursor holds until it recovers", async () => {
    tagAc(AC_17);
    const ext = await makeUser(`ocdown-${tag}@acme-widgets.io`);
    const row = await addRow("mcp.connected", ext.id, { props: { first_connection: true } });
    const before = await cursor();

    endpoint.mode = "500";
    await expect(drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 })).rejects.toThrow(/500/);
    expect(await cursor()).toEqual(before);

    const mixpanel = new WorkingMixpanel();
    await drainOnce(mixpanel, 200);
    expect(mixpanel.received.map((r) => r.id)).toContain(row.id);
    const [stamped] = await db.select().from(usageEvents).where(inArray(usageEvents.id, [row.id]));
    expect(stamped!.forwardedAt).not.toBeNull();

    // The endpoint recovers: the same row is read again and sent.
    endpoint.mode = "ok";
    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0 });
    expect(endpoint.counted.has(row.id)).toBe(true);
    expect((await cursor())!.id).toBe(row.id);
  });

  it("a 429 or a 401 holds the cursor; refused events in an accepted batch, and a call refused as malformed, are logged and passed", async () => {
    tagAc(AC_17);
    const ext = await makeUser(`refuse-${tag}@acme-widgets.io`);
    const sink = new OutcomeEventsSink(config);
    const before = await cursor();
    const row = await addRow("auth.email_verified", ext.id);

    for (const mode of ["429", "401"] as const) {
      endpoint.mode = mode;
      await expect(drainOutcomeOnce(sink, { lagMs: 0 })).rejects.toThrow(new RegExp(mode));
      expect(await cursor()).toEqual(before);
    }

    endpoint.mode = "refuse-all";
    const refused = await drainOutcomeOnce(sink, { lagMs: 0 });
    expect(refused.refused).toBeGreaterThanOrEqual(1);
    expect((await cursor())!.id).toBe(row.id);

    const row2 = await addRow("auth.email_verified", ext.id);
    endpoint.mode = "400";
    const malformed = await drainOutcomeOnce(sink, { lagMs: 0 });
    expect(malformed.refused).toBeGreaterThanOrEqual(1);
    expect((await cursor())!.id).toBe(row2.id);
  });

  it("one instance drains at a time: a second holder finds the lease taken and does nothing", async () => {
    tagAc(AC_17);
    await db.execute(
      sql`UPDATE outcome_forwarder_cursors SET lease_until = now() + interval '1 minute', lease_holder = 'someone-else' WHERE destination = ${OUTCOME_DESTINATION}`,
    );
    const ext = await makeUser(`lease-${tag}@acme-widgets.io`);
    await addRow("account.created", ext.id);
    const r = await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 0, holder: "me" });
    expect(r.leased).toBe(false);
    expect(endpoint.requests).toHaveLength(0);
  });

  it("the live reader stays a lag behind now(), so a row just written is left for a later tick", async () => {
    tagAc(AC_17);
    const ext = await makeUser(`lag-${tag}@acme-widgets.io`);
    const row = await addRow("account.created", ext.id);
    await drainOutcomeOnce(new OutcomeEventsSink(config), { lagMs: 60_000 });
    expect(endpoint.sentIds()).not.toContain(row.id);
  });
});

describe("with no sending key configured, the destination makes no HTTP request (ac-17, ac-7)", () => {
  it("is off when any one of the URL, sending key or hash key is missing", () => {
    tagAc(AC_17);
    tagAc(AC_7);
    const full = { OUTCOME_EVENTS_URL: "https://memex.ai", OUTCOME_EVENTS_SENDING_KEY: "k", OUTCOME_EVENTS_SUBJECT_HASH_KEY: "h" };
    expect(readOutcomeSinkConfig(full as NodeJS.ProcessEnv)).toEqual({ baseUrl: "https://memex.ai", sendingKey: "k", hashKey: "h" });
    for (const k of Object.keys(full)) {
      expect(readOutcomeSinkConfig({ ...full, [k]: "" } as NodeJS.ProcessEnv)).toBeNull();
      expect(readOutcomeSinkConfig({ ...full, [k]: "   " } as NodeJS.ProcessEnv)).toBeNull();
    }
    expect(readOutcomeSinkConfig({} as NodeJS.ProcessEnv)).toBeNull();
    expect(readOutcomeSinkConfig({ ...full, OUTCOME_EVENTS_URL: "memex.ai" } as NodeJS.ProcessEnv)).toBeNull();
  });

  it("a self-hosted server with nothing configured starts no loop and never calls fetch, while rows wait", async () => {
    tagAc(AC_17);
    tagAc(AC_7);
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const ext = await makeUser(`selfhost-${tag}@acme-widgets.io`);
    await addRow("account.created", ext.id);

    expect(startOutcomeForwarder({ env: { MIXPANEL_TOKEN: "x" } as NodeJS.ProcessEnv, intervalMs: 5, fetchImpl: fetchSpy as unknown as typeof fetch })).toBe(false);
    // The real entry point, with this test process's environment (no Outcome values) and no Mixpanel.
    for (const k of ["OUTCOME_EVENTS_URL", "OUTCOME_EVENTS_SENDING_KEY", "OUTCOME_EVENTS_SUBJECT_HASH_KEY"]) {
      expect(process.env[k]).toBeFalsy();
    }
    startUsageForwarder({ sink: null, intervalMs: 5 });
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(endpoint.requests).toHaveLength(0);
  });

  it("when configured, the loop runs out of band on its own timer and sends", async () => {
    tagAc(AC_17);
    const ext = await makeUser(`loop-${tag}@acme-widgets.io`);
    // The live loop uses the default lag; place the row before it.
    const row = await addRow("account.created", ext.id, {});
    await db.execute(sql`UPDATE usage_events SET created_at = now() - interval '10 minutes' WHERE id = ${row.id}::uuid`);
    await db.execute(
      sql`UPDATE outcome_forwarder_cursors SET after_created_at = now() - interval '11 minutes' WHERE destination = ${OUTCOME_DESTINATION}`,
    );
    const started = startOutcomeForwarder({
      env: { OUTCOME_EVENTS_URL: endpoint.baseUrl, OUTCOME_EVENTS_SENDING_KEY: SENDING_KEY, OUTCOME_EVENTS_SUBJECT_HASH_KEY: HASH_KEY } as NodeJS.ProcessEnv,
      intervalMs: 10,
    });
    expect(started).toBe(true);
    await vi.waitFor(() => expect(endpoint.counted.has(row.id)).toBe(true), { timeout: 3000 });
  });
});

// ── ac-17: the replay ───────────────────────────────────────────────────────────────────

describe("the replay from 2026-11-18 (ac-17, ac-7)", () => {
  it("sends the rows since the date up to the live cursor, and running it twice leaves every count as it was", async () => {
    tagAc(AC_17);
    tagAc(AC_7);
    const a = await makeUser(`ra-${tag}@acme-widgets.io`);
    const b = await makeUser(`rb-${tag}@acme-widgets.io`);
    const tooEarly = await addRow("account.created", a.id, { createdAt: "2026-11-10T12:00:00Z" });
    const r1 = await addRow("account.created", a.id, { createdAt: "2026-11-18T00:00:00Z" }); // the bound is inclusive
    const r2 = await addRow("account.created", b.id, { createdAt: "2026-11-20T08:00:00Z" });
    const r3 = await addRow("setup.completed", a.id, { createdAt: "2026-11-25T10:00:00Z" });
    const r4 = await addRow("mcp.tool_called", b.id, { createdAt: "2026-11-26T10:00:00Z", props: { tool_name: "get", first_tool_call: true } });
    await addRow("mcp.tool_called", b.id, { createdAt: "2026-11-26T11:00:00Z", props: { tool_name: "get" } });
    const live = await addRow("task.created", a.id, { createdAt: "2026-12-05T10:00:00Z" }); // after the cursor: live's

    // The live cursor sits at 1 Dec.
    await db.execute(
      sql`UPDATE outcome_forwarder_cursors SET after_created_at = '2026-12-01T00:00:00Z' WHERE destination = ${OUTCOME_DESTINATION}`,
    );
    const cursorBefore = await cursor();

    const sink = new OutcomeEventsSink(config);
    const first = await replayOutcomeEvents(sink, { since: "2026-11-18T00:00:00Z", batchSize: 2, pauseMs: 0 });
    const mine = [r1.id, r2.id, r3.id, r4.id];
    const firstSent = endpoint.sentIds().filter((id) => myRowIds.includes(id));
    expect(firstSent.sort()).toEqual([...mine].sort());
    expect(firstSent).not.toContain(tooEarly.id);
    expect(firstSent).not.toContain(live.id);
    const countsAfterFirst = endpoint.counts(myRowIds);
    expect(countsAfterFirst).toEqual({ "account.created": 2, "setup.completed": 1, "mcp.tool_called": 1 });
    expect(first.batches).toBeGreaterThan(1); // walked in more than one batch

    endpoint.requests.length = 0;
    const second = await replayOutcomeEvents(sink, { since: "2026-11-18T00:00:00Z", batchSize: 2, pauseMs: 0 });
    expect(endpoint.sentIds().filter((id) => myRowIds.includes(id)).sort()).toEqual([...mine].sort());
    expect(endpoint.counts(myRowIds)).toEqual(countsAfterFirst);
    expect(second.accepted).toBe(0);
    expect(second.duplicates).toBeGreaterThanOrEqual(mine.length);

    // The replay never moved the live cursor, so the live loop still sends the row after it, once.
    expect(await cursor()).toEqual(cursorBefore);
    endpoint.requests.length = 0;
    await drainOutcomeOnce(sink, { lagMs: 0, batchSize: 500 });
    expect(endpoint.counted.has(live.id)).toBe(true);
    expect(endpoint.sentIds()).not.toContain(r1.id);
  });

  it("a retryable failure part-way waits and resends the same batch, skipping nothing", async () => {
    tagAc(AC_17);
    const a = await makeUser(`rr-${tag}@acme-widgets.io`);
    const rows = [
      await addRow("account.created", a.id, { createdAt: "2026-11-21T00:00:00Z" }),
      await addRow("auth.email_verified", a.id, { createdAt: "2026-11-21T00:01:00Z" }),
    ];
    await db.execute(
      sql`UPDATE outcome_forwarder_cursors SET after_created_at = '2026-11-22T00:00:00Z' WHERE destination = ${OUTCOME_DESTINATION}`,
    );
    endpoint.mode = "429";
    const sleeps: number[] = [];
    const replay = replayOutcomeEvents(new OutcomeEventsSink(config), {
      since: "2026-11-21T00:00:00Z",
      pauseMs: 0,
      retryWaitMs: 7,
      sleep: async (ms) => {
        sleeps.push(ms);
        endpoint.mode = "ok"; // the endpoint recovers while we wait
      },
    });
    await replay;
    expect(sleeps).toEqual([7]);
    for (const r of rows) expect(endpoint.counted.has(r.id)).toBe(true);
  });
});

// ── std-39: the read is an index range scan ─────────────────────────────────────────────

describe("the reader goes through the narrow partial index [per std-39]", () => {
  const drizzleDir = join(import.meta.dirname, "..", "..", "..", "..", "drizzle");

  it("the index predicate in the migration and its out-of-band prep is the code's predicate, verbatim", () => {
    tagAc(AC_17);
    for (const f of ["0228_spec692_outcome_forwarder_cursor.sql", "out-of-band/0228_spec692_outcome_forward_index_prep.sql"]) {
      expect(readFileSync(join(drizzleDir, f), "utf8")).toContain(`WHERE ${OUTCOME_FORWARD_CANDIDATE_SQL};`);
    }
  });

  it("the planner can serve the candidate read from usage_events_outcome_forward_idx", async () => {
    tagAc(AC_17);
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const rows = (await tx.execute(sql`
        EXPLAIN SELECT id FROM usage_events
        WHERE ${sql.raw(OUTCOME_FORWARD_CANDIDATE_SQL)}
          AND (created_at, id) > ('2026-11-18T00:00:00Z'::timestamptz, '00000000-0000-0000-0000-000000000000'::uuid)
          AND created_at < now()
        ORDER BY created_at, id LIMIT 200`)) as unknown as Array<{ "QUERY PLAN": string }>;
      return rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("usage_events_outcome_forward_idx");
  });
});

// ── ac-18: nothing in the onboarding, install, Scaffold or email paths ──────────────────

describe("no file of this unit's forwarding is under the onboarding, install, Scaffold or email paths (ac-18, ac-7)", () => {
  const repo = join(import.meta.dirname, "..", "..", "..", "..", "..", "..");

  // Every file t-3 adds or changes. The scan below proves the list is complete for the code
  // path: every importer of the sink is on it.
  const T3_FILES = [
    "packages/server/src/services/.ee/outcomes/forwarder-sink.ts",
    "packages/server/src/services/.ee/outcomes/forwarder-sink.integration.test.ts",
    "packages/server/src/services/.ee/outcomes/forwarder-deploy-wiring.test.ts",
    "packages/server/src/services/.ee/outcomes/subject-hash.ts",
    "packages/server/scripts/.ee/outcomes/replay-usage-events.ts",
    "packages/server/src/services/usage-forwarder.ts",
    "packages/server/src/services/analytics-sink.ts",
    "packages/server/drizzle/0228_spec692_outcome_forwarder_cursor.sql",
    "packages/server/drizzle/out-of-band/0228_spec692_outcome_forward_index_prep.sql",
    "packages/server/drizzle/reverts/0228_spec692_outcome_forwarder_cursor.revert.sql",
    "packages/server/deploy.sh",
    "scripts/deploy-config.sh",
    "packages/server/.env.example",
  ];
  const FORBIDDEN = [/onboarding/i, /FirstRunHome/, /mcp-install/, /scaffold/i, /new-experience/, /email/i, /funnel-events/, /usage-events-registry/];

  it("the unit's files exist and none sits on a forbidden path", () => {
    tagAc(AC_18);
    tagAc(AC_7);
    for (const f of T3_FILES) {
      expect(() => readFileSync(join(repo, f)), f).not.toThrow();
      for (const p of FORBIDDEN) expect(f, `${f} matches ${p}`).not.toMatch(p);
    }
  });

  it("only the forwarder imports the sink, and the onboarding files do not mention it", () => {
    tagAc(AC_18);
    tagAc(AC_7);
    const sources = execGitLsFiles(repo).filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes("node_modules"));
    expect(sources.length).toBeGreaterThan(100); // proof the scan looked
    const importers = sources.filter((f) => /from "[^"]*\.ee\/outcomes\/forwarder-sink\.js"/.test(readFileSync(join(repo, f), "utf8")));
    expect(importers.length).toBeGreaterThan(0);
    for (const f of importers) expect(T3_FILES, `${f} imports the sink but is not one of t-3's files`).toContain(f);

    const onboarding = [
      "packages/ui/src/pages/FirstRunHome.tsx",
      "packages/shared/src/mcp-install.ts",
      "packages/shared/src/scaffold-data.ts",
      "packages/server/src/services/new-experience.ts",
      "packages/server/src/services/funnel-events.ts",
      "packages/shared/src/usage-events-registry.ts",
    ];
    for (const f of onboarding) {
      const text = readFileSync(join(repo, f), "utf8");
      expect(text, f).not.toMatch(/forwarder-sink|OUTCOME_EVENTS|outcome_forwarder/);
    }
  });
});

function execGitLsFiles(repo: string): string[] {
  const tracked = execFileSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" }).split("\n");
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: repo, encoding: "utf8" }).split("\n");
  return [...tracked, ...untracked].filter(Boolean);
}
