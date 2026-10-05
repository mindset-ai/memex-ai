// spec-510 issue-5 / t-17 (ac-33): `agent_session_claims` is reaped.
//
// One row per agent session, and nothing deleted them — ~150k rows a year at
// today's volume, monotonic. The sweep deletes rows idle past a horizon. The
// horizon is a correctness choice, not housekeeping: deleting a LIVE session's
// row re-grants every claim it held, so the agent is re-sent guidance it already
// has. Benign (it is what a brand-new session gets) but it must be rare, hence
// days, not hours — the handoff's own idle backstop is 30 minutes.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { CLAIMS_IDLE_HORIZON_DAYS, sweepSessionClaims } from "./session-claims-sweep.js";

const AC33 = "mindset-prod/memex-building-itself/specs/spec-510/acs/ac-33";

const created: string[] = [];

/** Worker-unique [per std-37]: per-worker DB clones, but the same file runs on each. */
function sessionId(label: string): string {
  const id = `sweep-${label}-w${process.env.VITEST_POOL_ID ?? "0"}-${randomUUID()}`;
  created.push(id);
  return id;
}

/** A claims row last touched `daysAgo` days ago — computed in-DB, like the sweep. */
async function rowIdleFor(label: string, daysAgo: number): Promise<string> {
  const id = sessionId(label);
  await db.execute(sql`
    INSERT INTO agent_session_claims (session_id, guidance_bytes, claims, updated_at)
    VALUES (${id}, 0, '{}'::jsonb, now() - (${daysAgo} * INTERVAL '1 day'))
  `);
  return id;
}

async function exists(id: string): Promise<boolean> {
  const r = (await db.execute(
    sql`SELECT 1 FROM agent_session_claims WHERE session_id = ${id}`,
  )) as unknown as unknown[];
  return r.length > 0;
}

afterEach(async () => {
  if (created.length) {
    await db.execute(
      sql`DELETE FROM agent_session_claims WHERE session_id IN (${sql.join(
        created.map((c) => sql`${c}`),
        sql`, `,
      )})`,
    );
    created.length = 0;
  }
});

describe("spec-510 issue-5 — idle session-claim rows are reaped", () => {
  it("deletes a row idle past the horizon and keeps one inside it", async () => {
    tagAc(AC33);
    const stale = await rowIdleFor("stale", CLAIMS_IDLE_HORIZON_DAYS + 1);
    const recent = await rowIdleFor("recent", CLAIMS_IDLE_HORIZON_DAYS - 1);
    const fresh = await rowIdleFor("fresh", 0);

    const deleted = await sweepSessionClaims();

    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await exists(stale), "a row idle past the horizon survived the sweep").toBe(false);
    // The dangerous direction: a live session losing its row is re-sent guidance.
    expect(await exists(recent), "a row INSIDE the horizon was deleted").toBe(true);
    expect(await exists(fresh)).toBe(true);
  });

  it("the horizon is days, not hours — well past the handoff's 30-minute backstop", () => {
    tagAc(AC33);
    // A horizon under a day would reap sessions that are merely between bursts
    // of work. Pinned so a "tidy-up" to hours is a visible, reviewed change.
    expect(CLAIMS_IDLE_HORIZON_DAYS).toBeGreaterThanOrEqual(1);
    expect(CLAIMS_IDLE_HORIZON_DAYS).toBe(7);
  });

  it("caps each pass, so a backlog drains incrementally rather than in one long delete", async () => {
    tagAc(AC33);
    // Drain anything already stale in this worker's clone first, so the cap is
    // measured against exactly the three rows below [per std-37].
    await sweepSessionClaims();
    const ids = await Promise.all(
      [1, 2, 3].map((i) => rowIdleFor(`cap-${i}`, CLAIMS_IDLE_HORIZON_DAYS + 2)),
    );

    const first = await sweepSessionClaims(CLAIMS_IDLE_HORIZON_DAYS, 2);
    expect(first).toBe(2);
    const survivors = (await Promise.all(ids.map(exists))).filter(Boolean);
    expect(survivors).toHaveLength(1);

    const second = await sweepSessionClaims(CLAIMS_IDLE_HORIZON_DAYS, 2);
    expect(second).toBeGreaterThanOrEqual(1);
    expect((await Promise.all(ids.map(exists))).some(Boolean)).toBe(false);
  });

  it("is wired into the server's startup, not merely defined", () => {
    tagAc(AC33);
    // A sweeper that is built and tested but never scheduled reaps nothing, and
    // nothing fails. The other sweeps are registered in src/index.ts.
    const index = readFileSync(join(__dirname, "..", "index.ts"), "utf8");
    expect(index).toMatch(/startSessionClaimsSweep\(\)\.unref\(\)/);
  });
});
