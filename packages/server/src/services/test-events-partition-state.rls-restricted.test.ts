// spec-622 t-3 (ac-13) — the partition-state read is served by the REQUEST-PATH role.
//
// ac-13: "It is served by the request-path role, which reads only the catalogue." The route
// tests run as the test database's owner, so they cannot show that a non-owner can read the
// state. This file runs under the restricted `memex_app` role (only vitest.rls.config.ts
// includes *.rls-restricted.test.ts) — the role that owns no tables [per std-36] — and reads
// the real test_events through the same function the endpoint calls.

import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { readTestEventsPartitionState } from "./test-events-partition-state.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-622/acs/ac-13";

describe("spec-622 ac-13 — the restricted role reads partition state from the catalogue", () => {
  it("is connected as memex_app, which owns no tables", async () => {
    tagAc(AC);
    const [row] = (await db.execute(sql`
      SELECT current_user::text AS who,
             (SELECT count(*)::int FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                AND c.relkind IN ('r', 'p') AND n.nspname = 'public') AS owned
    `)) as unknown as Array<{ who: string; owned: number }>;
    expect(row.who).toBe("memex_app");
    expect(row.owned).toBe(0);
  });

  it("reads oldest, newest and days ahead of the real test_events without owning it", async () => {
    tagAc(AC);
    const state = await readTestEventsPartitionState();
    expect(state.oldest).not.toBeNull();
    expect(state.newest).not.toBeNull();
    expect(Date.parse(state.oldest!.to)).toBeGreaterThan(Date.parse(state.oldest!.from));
    expect(Date.parse(state.newest!.to)).toBeGreaterThanOrEqual(Date.parse(state.oldest!.to));
    expect(Number.isInteger(state.daysAhead)).toBe(true);
    expect(Number.isFinite(Date.parse(state.checkedAt))).toBe(true);
    // Review fixes C2–C4: the integrity, orphan and run-record reads are catalogue reads
    // too, so the restricted role serves them without error.
    expect(typeof state.integrity.clean).toBe("boolean");
    expect(Array.isArray(state.integrity.findings)).toBe(true);
    expect(Number.isInteger(state.orphans.count)).toBe(true);
    expect(state.orphans.bytes).not.toBeNull();
    expect(Number.isInteger(state.orphans.insideWindow)).toBe(true);
    expect(Number.isInteger(state.orphans.undatable)).toBe(true);
    expect(state.lastRun === null || typeof state.lastRun.retentionDays === "number").toBe(true);
  });

  it("judges the real test_events CLEAN as memex_app — every catalogue the allow-list reads is readable to it (R1)", async () => {
    tagAc(AC);
    tagAc("mindset-prod/memex-building-itself/specs/spec-622/acs/ac-5");
    tagAc("mindset-prod/memex-building-itself/specs/spec-622/acs/ac-10");
    // The shared module reads pg_policy, pg_auth_members, pg_attrdef, pg_index and the rest.
    // A catalogue the request-path role could not read would surface here as an error, or —
    // worse — as rows silently missing and a false CLEAN; the role graph's memex_app check in
    // particular must see the real membership. A fresh migrated database is clean.
    const state = await readTestEventsPartitionState();
    expect(state.integrity).toEqual({ clean: true, findings: [] });
  });

  it("can size a relation it holds no privilege on (orphan bytes, contract C3)", async () => {
    tagAc(AC);
    // An orphan is owned by the maintenance role and granted to nobody. pg_total_relation_size
    // must still answer for memex_app, or orphan bytes would have to be reported as null.
    // memex_app holds grants on test_events' partitions, so the probe target is any table it
    // holds NO privilege on at all — pg_authid is one in every cluster.
    const [row] = (await db.execute(sql`
      SELECT c.oid::regclass::text AS rel,
             has_table_privilege(current_user, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any_priv,
             pg_total_relation_size(c.oid)::float8 AS bytes
      FROM pg_class c
      WHERE c.relkind = 'r'
        AND NOT has_table_privilege(current_user, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        AND pg_relation_size(c.oid) > 0
      ORDER BY (c.relname = 'pg_authid') DESC, c.relname
      LIMIT 1
    `)) as unknown as Array<{ rel: string; any_priv: boolean; bytes: number }>;
    expect(row, "a relation memex_app holds no privilege on").toBeDefined();
    expect(row.any_priv, `${row.rel} must be a relation memex_app has no privilege on`).toBe(false);
    expect(row.bytes).toBeGreaterThan(0);
  });
});
