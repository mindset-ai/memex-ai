// spec-538 t-16 — the read-only cadence peek (dec-11) and the seat's
// fit-or-defer gate (dec-12 A).
//
// The peek predicts, for a session, which guidance blocks the seat will replace
// with the pointer, so the response budget reserves what will actually be
// emitted. It must (a) agree with the seat's own rule, (b) err toward reserving
// whenever it cannot know, and (c) never write. The gate is what makes a WRONG
// prediction safe: when the full blocks do not fit, the seat claims nothing and
// emits the pointer, so the blocks stay due rather than being marked as seen.
//
// Service tier, against the real claim store: the claim rule lives in SQL
// (`claimOnce`), so the only honest check that the TypeScript prediction mirrors
// it is to put both in front of the same row.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { sql } from "drizzle-orm";
import { cadenceDeferPointer, type GuidanceBlock } from "@memex/shared";
import { db } from "../db/connection.js";
import {
  CADENCE_REFRESH_BYTES,
  composeCadencedGuidance,
  peekCadence,
  recordCadenceBytes,
} from "./guidance-cadence.js";
import { claimOnce, readSessionClaims } from "./session-claims.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-538/acs/ac-${n}`;

function block(id: string, text: string): GuidanceBlock {
  return {
    kind: "guidance_block",
    id,
    source: "base",
    target: {},
    text,
    enabled: true,
    order: 1,
    rationale: "spec-538 peek fixture",
  };
}

const ALPHA = block("peek-alpha", "ALPHA GUIDANCE BODY ".repeat(20));
const BETA = block("peek-beta", "BETA GUIDANCE BODY ".repeat(20));
const FULL_LENGTH = [ALPHA, BETA].map((b) => b.text).join("\n\n").length;

let key: string;
let keySeq = 0;

beforeEach(() => {
  // Per-test unique key [per std-37]: the claims row is keyed by session alone.
  key = `peek-538-${process.pid}-${Date.now()}-${keySeq++}`;
});

afterEach(async () => {
  await db.execute(sql`DELETE FROM agent_session_claims WHERE session_id = ${key}`);
});

async function rowSnapshot(sessionId: string): Promise<string> {
  return JSON.stringify(await readSessionClaims(sessionId));
}

describe("the peek predicts what the seat will suppress (dec-11)", () => {
  it("a block the session holds fresh is predicted suppressed; an unseen one is predicted emitted", async () => {
    tagAc(AC(35));
    await composeCadencedGuidance(key, [ALPHA], "build"); // ALPHA claimed, BETA never seen

    const prediction = await peekCadence(key, [ALPHA, BETA]);
    expect(prediction).toBeDefined();
    expect([...prediction!.suppressedIds]).toEqual([ALPHA.id]);
  });

  it("agrees with the seat at the exact refresh boundary: CADENCE_REFRESH_BYTES since the claim is still fresh", async () => {
    tagAc(AC(35));
    await composeCadencedGuidance(key, [ALPHA], "build");
    await recordCadenceBytes(key, CADENCE_REFRESH_BYTES); // exactly at, not past

    const prediction = await peekCadence(key, [ALPHA]);
    const granted = await claimOnce(key, `block:${ALPHA.id}`, { bytes: CADENCE_REFRESH_BYTES });

    expect(granted).toBe(false);
    expect(prediction!.suppressedIds.has(ALPHA.id)).toBe(true);
  });

  it("agrees with the seat's own SQL rule on every state: unseen, fresh, and past the refresh threshold", async () => {
    tagAc(AC(35));
    tagAc(AC(37));
    await composeCadencedGuidance(key, [ALPHA], "build");
    // Push ALPHA past its refresh threshold, then see BETA for the first time
    // (BETA's marker is taken AFTER the bytes, so it stays fresh).
    await recordCadenceBytes(key, CADENCE_REFRESH_BYTES + 1);
    await composeCadencedGuidance(key, [BETA], "build");

    const prediction = await peekCadence(key, [ALPHA, BETA]);
    // What the seat actually does on the same row:
    const alphaGranted = await claimOnce(key, `block:${ALPHA.id}`, { bytes: CADENCE_REFRESH_BYTES });
    const betaGranted = await claimOnce(key, `block:${BETA.id}`, { bytes: CADENCE_REFRESH_BYTES });

    expect(prediction!.suppressedIds.has(ALPHA.id)).toBe(!alphaGranted);
    expect(prediction!.suppressedIds.has(BETA.id)).toBe(!betaGranted);
    expect(alphaGranted).toBe(true);
    expect(betaGranted).toBe(false);
  });
});

describe("the prediction errs toward reserving (ac-37)", () => {
  it("no claims row: nothing is predicted suppressed", async () => {
    tagAc(AC(37));
    const prediction = await peekCadence(key, [ALPHA, BETA]);
    expect(prediction?.suppressedIds.size ?? 0).toBe(0);
  });

  it("no cadence key: no prediction at all, so the caller reserves in full", async () => {
    tagAc(AC(37));
    expect(await peekCadence(undefined, [ALPHA, BETA])).toBeUndefined();
  });
});

describe("the peek is read-only (ac-38)", () => {
  it("leaves the claims row byte-identical", async () => {
    tagAc(AC(38));
    await composeCadencedGuidance(key, [ALPHA], "build");
    await recordCadenceBytes(key, 1234);
    const before = await rowSnapshot(key);

    await peekCadence(key, [ALPHA, BETA]);
    await peekCadence(key, [ALPHA, BETA]);

    expect(await rowSnapshot(key)).toBe(before);
  });

  it("creates no row for a session that has none", async () => {
    tagAc(AC(38));
    await peekCadence(key, [ALPHA, BETA]);
    const rows = (await db.execute(
      sql`SELECT 1 FROM agent_session_claims WHERE session_id = ${key}`,
    )) as unknown as unknown[];
    expect(rows.length).toBe(0);
  });
});

describe("fit-or-defer at the seat (dec-12 A, ac-36, ac-19)", () => {
  it("when the full blocks do not fit the room, emits the pointer and claims NOTHING", async () => {
    tagAc(AC(36));
    tagAc(AC(19));
    const out = await composeCadencedGuidance(key, [ALPHA, BETA], "build", FULL_LENGTH - 1);

    // The DEFER line, not "shown earlier": this session never saw these blocks.
    expect(out?.text).toBe(cadenceDeferPointer("build"));
    expect(out?.suppressed).toBe(2);
    // No claim consumed: the safety net is delayed, never cancelled.
    expect((await readSessionClaims(key)).claims).toEqual({});
  });

  it("the deferred blocks re-emit in full on the next call that has room", async () => {
    tagAc(AC(19));
    await composeCadencedGuidance(key, [ALPHA, BETA], "build", 10);
    const next = await composeCadencedGuidance(key, [ALPHA, BETA], "build", FULL_LENGTH);

    expect(next?.suppressed).toBe(0);
    expect(next?.text).toContain(ALPHA.text);
    expect(next?.text).toContain(BETA.text);
  });

  it("a deferral does not cancel a due refresh either", async () => {
    tagAc(AC(19));
    await composeCadencedGuidance(key, [ALPHA], "build");
    await recordCadenceBytes(key, CADENCE_REFRESH_BYTES + 1);
    const before = await rowSnapshot(key);

    await composeCadencedGuidance(key, [ALPHA], "build", 10); // no room: deferred
    expect(await rowSnapshot(key)).toBe(before);

    const later = await composeCadencedGuidance(key, [ALPHA], "build", FULL_LENGTH);
    expect(later?.text).toContain(ALPHA.text);
  });

  it("an undefined room keeps today's behaviour", async () => {
    tagAc(AC(36));
    const out = await composeCadencedGuidance(key, [ALPHA, BETA], "build");
    expect(out?.suppressed).toBe(0);
  });
});
