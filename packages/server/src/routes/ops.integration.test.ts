// spec-622 t-3 (ac-13) — GET /api/ops/test-events-partitions, the state source for the
// memex-canary `partitions` probe (dec-2 option c).
//
// Two halves:
//
//   1. VALUES, against partition sets this file builds itself. Seeding partitions on the
//      shared `test_events` would race every parallel worker (an overlapping CREATE fails,
//      a DETACH breaks a neighbour's inserts), so each case gets a private, per-worker
//      partitioned table and the router is pointed at it. The SQL and the summary are the
//      production ones; only the parent table differs. One partition is deliberately NOT
//      day-named and its name sorts on the wrong side, so a name-based answer fails.
//
//   2. MOUNT + AUTH, through the real `app`, against the real `test_events`. A router test
//      on a bare Hono cannot see tenant parsing swallow a flat subpath (spec-515), so the
//      404-without-credentials and 200-with-the-canary's-token cases go through app.ts.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { mcpTokens, namespaces, users } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { upsertUserByEmail } from "../services/users.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { PARTITION_HORIZON_DAYS, TEST_EVENTS_RETENTION_DAYS } from "../services/test-event-retention.js";
import { createOpsRouter } from "./ops.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-13";
const PATH = "/api/ops/test-events-partitions";
const DAY = 86_400_000;
const CONTRACT_KEYS = [
  "checkedAt",
  "daysAhead",
  "horizonDays",
  "integrity",
  "lastRun",
  "newest",
  "oldest",
  "orphans",
  "retentionDays",
];

// Per-worker unique prefix [per std-37]: parallel workers must not share a table name.
const WORKER = (process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? "0").replace(/\D/g, "");
const PREFIX = `spec622_ops_w${WORKER}_${Date.now().toString(36)}`;
const createdTables: string[] = [];
const createdUsers: string[] = [];
let token: string;
let jwt: string;
let todayUtc: number;

const iso = (ms: number) => new Date(ms).toISOString();
const ymd = (ms: number) => iso(ms).slice(0, 10).replace(/-/g, "");

async function makeParent(suffix: string): Promise<string> {
  const name = `${PREFIX}_${suffix}`;
  await db.execute(
    sql.raw(`CREATE TABLE ${name} (id bigint, created_at timestamptz NOT NULL, note text) PARTITION BY RANGE (created_at)`),
  );
  createdTables.push(name);
  return name;
}

async function addPartition(parent: string, name: string, fromMs: number, toMs: number): Promise<void> {
  await db.execute(
    sql.raw(`CREATE TABLE ${name} PARTITION OF ${parent} FOR VALUES FROM ('${iso(fromMs)}') TO ('${iso(toMs)}')`),
  );
}

/** Daily partitions [fromDay, toDay) relative to today's UTC midnight, day-named. */
async function addDays(parent: string, fromDay: number, toDay: number): Promise<void> {
  for (let d = fromDay; d < toDay; d++) {
    const from = todayUtc + d * DAY;
    await addPartition(parent, `${parent}_${ymd(from)}`, from, from + DAY);
  }
}

function opsApp(parent: string) {
  const local = new Hono();
  local.onError(errorHandler);
  local.route("/api/ops", createOpsRouter({ partitionParent: parent }));
  return local;
}

async function getState(parent: string) {
  const res = await opsApp(parent).request(PATH, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    retentionDays: number;
    horizonDays: number;
    oldest: { name: string; from: string; to: string } | null;
    newest: { name: string; from: string; to: string } | null;
    daysAhead: number;
    checkedAt: string;
  };
}

beforeAll(async () => {
  // Today's UTC midnight from the DATABASE clock — the endpoint's own reference.
  const [{ now_ms }] = (await db.execute(
    sql`SELECT (extract(epoch FROM now()) * 1000)::float8 AS now_ms`,
  )) as unknown as Array<{ now_ms: number }>;
  const now = new Date(now_ms);
  todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  const user = await upsertUserByEmail(`${PREFIX.replace(/_/g, "-")}@example.test`);
  createdUsers.push(user.id);
  await ensureUserNamespace(user.id);
  token = (await mintMcpToken(user.id, "spec-622 ops test")).raw;
  jwt = signSessionToken(user.id);
});

afterAll(async () => {
  for (const t of [...createdTables].reverse()) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${t} CASCADE`)).catch(() => {});
  }
  if (createdUsers.length) {
    await db.delete(mcpTokens).where(inArray(mcpTokens.userId, createdUsers)).catch(() => {});
    await db.delete(namespaces).where(inArray(namespaces.ownerUserId, createdUsers)).catch(() => {});
    await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
  }
});

describe("spec-622 ac-13: partition state values come from catalogue bounds", () => {
  it("reports oldest/newest by bounds, not names, and counts contiguous days ahead", async () => {
    tagAc(AC);
    const parent = await makeParent("main");
    // A non-day-named partition holding the OLDEST range. Its name sorts LAST among
    // the children ("z…" > "2…"), so picking by name would miss it.
    await addPartition(parent, `${parent}_zz_legacy`, todayUtc - 10 * DAY, todayUtc - 3 * DAY);
    await addDays(parent, -3, 50);
    // The NEWEST range under a name that sorts FIRST.
    await addPartition(parent, `${parent}_00_tail`, todayUtc + 50 * DAY, todayUtc + 52 * DAY);

    const body = await getState(parent);

    expect(Object.keys(body).sort()).toEqual(CONTRACT_KEYS);
    expect(body.oldest).toEqual({
      name: `${parent}_zz_legacy`,
      from: iso(todayUtc - 10 * DAY),
      to: iso(todayUtc - 3 * DAY),
    });
    expect(body.newest).toEqual({
      name: `${parent}_00_tail`,
      from: iso(todayUtc + 50 * DAY),
      to: iso(todayUtc + 52 * DAY),
    });
    // Today's midnight through today+52d, unbroken.
    expect(body.daysAhead).toBe(52);
    expect(body.retentionDays).toBe(TEST_EVENTS_RETENTION_DAYS);
    expect(body.horizonDays).toBe(PARTITION_HORIZON_DAYS);
    expect(body.horizonDays).toBe(60);
    // ISO-8601 UTC, read from the database clock (same day as the reference midnight).
    expect(body.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const checked = Date.parse(body.checkedAt);
    expect(checked).toBeGreaterThanOrEqual(todayUtc);
    expect(checked).toBeLessThan(todayUtc + DAY + 60_000);
  });

  it("stops counting days ahead at the first gap in coverage", async () => {
    tagAc(AC);
    const parent = await makeParent("gap");
    await addDays(parent, -1, 5); // covers today .. today+5
    await addDays(parent, 6, 20); // day 5 is missing
    const body = await getState(parent);
    expect(body.daysAhead).toBe(5);
    expect(body.newest?.to).toBe(iso(todayUtc + 20 * DAY));
  });

  it("reports 0 days ahead when today itself has no partition", async () => {
    tagAc(AC);
    const parent = await makeParent("future");
    await addDays(parent, 1, 10);
    const body = await getState(parent);
    expect(body.daysAhead).toBe(0);
    expect(body.oldest?.from).toBe(iso(todayUtc + DAY));
  });

  it("reports null bounds and 0 days for a table with no partitions", async () => {
    tagAc(AC);
    const parent = await makeParent("empty");
    const body = await getState(parent);
    expect(body.oldest).toBeNull();
    expect(body.newest).toBeNull();
    expect(body.daysAhead).toBe(0);
    expect(Date.parse(body.checkedAt)).toBeGreaterThan(0);
  });

  it("returns no row data — a row's content never reaches the response", async () => {
    tagAc(AC);
    const parent = await makeParent("rows");
    await addDays(parent, -1, 2);
    const marker = `tenant-secret-${PREFIX}`;
    await db.execute(sql.raw(`INSERT INTO ${parent} (id, created_at, note) VALUES (4242, now(), '${marker}')`));

    const res = await opsApp(parent).request(PATH, { headers: { Authorization: `Bearer ${token}` } });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(marker);
    expect(text).not.toContain("4242");
    const body = JSON.parse(text);
    expect(Object.keys(body).sort()).toEqual(CONTRACT_KEYS);
    expect(Object.keys(body.oldest).sort()).toEqual(["from", "name", "to"]);
    expect(Object.keys(body.newest).sort()).toEqual(["from", "name", "to"]);
  });
});

describe("spec-622 ac-13: mounted at /api/ops, 404 to anyone without credentials [per std-7]", () => {
  it("serves the real test_events state to the canary's mxt_ token", async () => {
    tagAc(AC);
    const res = await app.request(PATH, { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(CONTRACT_KEYS);
    // The migrated test_events is partitioned with a horizon, so both ends exist.
    expect(body.oldest).not.toBeNull();
    expect(body.newest).not.toBeNull();
    expect(body.retentionDays).toBe(TEST_EVENTS_RETENTION_DAYS);
    expect(body.horizonDays).toBe(60);
    expect(Number.isInteger(body.daysAhead)).toBe(true);
  });

  it("serves a web-session JWT the same way", async () => {
    tagAc(AC);
    const res = await app.request(PATH, { headers: { Authorization: `Bearer ${jwt}` } });
    expect(res.status).toBe(200);
  });

  it("404s a request with no credentials", async () => {
    tagAc(AC);
    const res = await app.request(PATH);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("retentionDays");
  });

  it("404s a bad mxt_ token, a malformed bearer and a revoked token", async () => {
    tagAc(AC);
    const revoked = await mintMcpToken(createdUsers[0]!, "spec-622 revoked");
    await db.update(mcpTokens).set({ revokedAt: new Date() }).where(eq(mcpTokens.id, revoked.row.id));

    for (const auth of [
      "Bearer mxt_not-a-real-token",
      "Bearer not-a-jwt",
      `Bearer ${revoked.raw}`,
      "Basic Zm9vOmJhcg==",
    ]) {
      const res = await app.request(PATH, { headers: { Authorization: auth } });
      expect(res.status, auth).toBe(404);
      expect(await res.text(), auth).not.toContain("retentionDays");
    }
  });

  it("does not answer other verbs", async () => {
    tagAc(AC);
    const res = await app.request(PATH, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(404);
  });
});
