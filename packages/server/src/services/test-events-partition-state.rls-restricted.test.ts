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
  });
});
