// spec-538 t-16 — the cadence-aware reserve and the seat's ceiling gate, on the
// real read path (formatState → formatFullDocState) and the real seat
// (composeGuidanceEnvelope), against the real claim store.
//
// Unit tests already pin the estimator arithmetic and the gate in isolation.
// What only an integration test can show is the WIRING: that formatState
// actually peeks the session the seat will claim against, that the peek writes
// nothing, and that the choke point's body length reaches the seat's gate.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { BASE_SCAFFOLD, toNudgeBlocks } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes, documents, decisions, docSections, users } from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { createDocDraft } from "../services/documents.js";
import { composeCadencedGuidance } from "../services/guidance-cadence.js";
import { readSessionClaims } from "../services/session-claims.js";
import { runToolWithSpecTraffic } from "../services/spec-traffic.js";
import { FOOTER_DELIMITER } from "../mcp/footer-delimiter.js";
import {
  DECLARED_CLIENT_RESULT_CEILING_CHARS,
  SEAT_CEILING_MARGIN_CHARS,
} from "../mcp/response-budget.js";
import { fullDocState, formatState } from "./handlers/doc-state.js";
import { composeGuidanceEnvelope, type ToolCtx } from "./tool-specs.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-538/acs/ac-${n}`;

// Lives only in the suppressible phase blocks, never in the dynamic half (the
// same marker spec-510's cadence tests rely on).
const STATIC_MARKER = "Tasks are first-class";
const SHOWN_EARLIER = "guidance shown earlier this session";
// dec-12 A's own line: the seat held the guidance back for size.
const HELD_BACK = "held back for room";

const cleanup = { memexes: [] as string[], docs: [] as string[], users: [] as string[], keys: [] as string[] };

let memexId: string;
let docId: string;
let userId: string;
let keySeq = 0;

function freshKey(): string {
  const key = `cadence-reserve-538-${process.pid}-${Date.now()}-${keySeq++}`;
  cleanup.keys.push(key);
  return key;
}

function ctxFor(key: string, extra: Partial<ToolCtx> = {}): ToolCtx {
  return {
    userId,
    verbose: true,
    workspaceUrl: async () => "https://test.example",
    footerSlot: {},
    cadenceKey: async () => key,
    ...extra,
  } as unknown as ToolCtx;
}

/** Claim every phase block the estimator reserves for, as the seat would have. */
async function seeAllBlocks(key: string): Promise<void> {
  const blocks = toNudgeBlocks({ dataset: BASE_SCAFFOLD, phase: "build", grounding: "not_grounded" });
  await composeCadencedGuidance(key, blocks, "build");
}

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({ email: `s538reserve-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@memex.ai` } as never)
    .returning();
  userId = u.id;
  cleanup.users.push(u.id);
  memexId = await makeTestMemex("s538reserve");
  cleanup.memexes.push(memexId);
  const doc = await createDocDraft(memexId, "Fifty decisions", "P".repeat(8_000), "spec");
  docId = doc.id;
  cleanup.docs.push(doc.id);
  await db.update(documents).set({ status: "build" }).where(eq(documents.id, doc.id));
  // Budget-bound at tier 2: fifty resolved decisions whose resolutions cannot
  // all fit, so freed space shows up as excerpt length.
  await db.insert(decisions).values(
    Array.from({ length: 50 }, (_, i) => ({
      memexId,
      docId: doc.id,
      seq: i + 1,
      title: `Decision ${i + 1}`,
      status: "resolved",
      resolution: "R".repeat(5_000),
    })) as never,
  );
});

afterAll(async () => {
  if (cleanup.keys.length) {
    await db.execute(sql`DELETE FROM agent_session_claims WHERE session_id IN (${sql.join(cleanup.keys.map((k) => sql`${k}`), sql`, `)})`);
  }
  if (cleanup.docs.length) {
    await db.delete(decisions).where(inArray(decisions.docId, cleanup.docs)).catch(() => {});
    await db.delete(docSections).where(inArray(docSections.docId, cleanup.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, cleanup.docs)).catch(() => {});
  }
  for (const id of cleanup.memexes) await db.delete(memexes).where(eq(memexes.id, id)).catch(() => {});
  for (const id of cleanup.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

const excerptChars = (out: string) => (out.match(/R/g) ?? []).length;

describe("formatState reserves what the seat will emit for THIS session (ac-35)", () => {
  it("a session that has seen every block gets longer decision excerpts than one that has not", async () => {
    tagAc(AC(35));
    const state = await fullDocState(memexId, docId);
    const firstSight = await formatState("https://test.example", state, ctxFor(freshKey()));

    const seen = freshKey();
    await seeAllBlocks(seen);
    const suppressed = await formatState("https://test.example", state, ctxFor(seen));

    expect(
      excerptChars(suppressed),
      `excerpts: ${excerptChars(firstSight)} on first sight, ${excerptChars(suppressed)} once every block is held`,
    ).toBeGreaterThan(excerptChars(firstSight));
  });

  it("a terse call does not peek, so it keeps today's reservation", async () => {
    tagAc(AC(37));
    const seen = freshKey();
    await seeAllBlocks(seen);
    const state = await fullDocState(memexId, docId);
    const terse = await formatState("https://test.example", state, ctxFor(seen, { verbose: false }));
    const noCtx = await formatState("https://test.example", state);
    expect(terse).toBe(noCtx);
  });
});

describe("the peek on the read path writes nothing (ac-38)", () => {
  it("rendering leaves the claims row unchanged, and creates none where there was none", async () => {
    tagAc(AC(38));
    const state = await fullDocState(memexId, docId);

    const seen = freshKey();
    await seeAllBlocks(seen);
    const before = JSON.stringify(await readSessionClaims(seen));
    await formatState("https://test.example", state, ctxFor(seen));
    expect(JSON.stringify(await readSessionClaims(seen))).toBe(before);

    const unseen = freshKey();
    await formatState("https://test.example", state, ctxFor(unseen));
    const rows = (await db.execute(
      sql`SELECT 1 FROM agent_session_claims WHERE session_id = ${unseen}`,
    )) as unknown as unknown[];
    expect(rows.length).toBe(0);
  });

  it("a handler that throws after rendering consumes no claim", async () => {
    tagAc(AC(38));
    const key = freshKey();
    const handler = async (_input: Record<string, unknown>, ctx: ToolCtx) => {
      await formatState("https://test.example", await fullDocState(memexId, docId), ctx);
      throw new Error("handler failed after the peek (test)");
    };
    await expect(
      runToolWithSpecTraffic({ name: "get_doc", handler }, {}, ctxFor(key)),
    ).rejects.toThrow(/after the peek/);
    expect((await readSessionClaims(key)).claims).toEqual({});
  });
});

describe("the seat holds the ceiling when the prediction was wrong (dec-12 A, ac-36, ac-19)", () => {
  it("a body that leaves no room for the full blocks gets the pointer, and no block is claimed", async () => {
    tagAc(AC(36));
    tagAc(AC(19));
    // A session the peek would have read as fresh but the seat would grant in
    // full (here: no row at all, the reaped-row case), behind a body the budget
    // sized for the pointer.
    const key = freshKey();
    const bodyChars = 60_000;
    const { header, footer } = await composeGuidanceEnvelope(
      memexId,
      docId,
      ctxFor(key, { responseBodyChars: bodyChars }),
    );

    expect(footer).toContain(HELD_BACK);
    // Never claims the agent saw guidance it was never shown.
    expect(footer).not.toContain(SHOWN_EARLIER);
    expect(footer).not.toContain(STATIC_MARKER);
    const total = bodyChars + (header?.length ?? 0) + (footer?.length ?? 0);
    expect(total).toBeLessThanOrEqual(DECLARED_CLIENT_RESULT_CEILING_CHARS - SEAT_CEILING_MARGIN_CHARS);
    const blockClaims = Object.keys((await readSessionClaims(key)).claims).filter((k) => k.startsWith("block:"));
    expect(blockClaims).toEqual([]);
  });

  it("the deferred blocks arrive in full on the next call with room", async () => {
    tagAc(AC(19));
    const key = freshKey();
    await composeGuidanceEnvelope(memexId, docId, ctxFor(key, { responseBodyChars: 60_000 }));
    const next = await composeGuidanceEnvelope(memexId, docId, ctxFor(key, { responseBodyChars: 5_000 }));
    expect(next.footer).toContain(STATIC_MARKER);
  });

  it("through the real choke point: the body's length reaches the gate (no hand-set responseBodyChars)", async () => {
    tagAc(AC(36));
    tagAc(AC(19));
    // A session with NO claims row, so the seat would grant every block in
    // full, behind a ~60k body. Only `runToolWithSpecTraffic` knows the body's
    // length; if it stops handing it to the seat, the gate never fires and the
    // full blocks push this response over the ceiling.
    const key = freshKey();
    const handler = async (_input: Record<string, unknown>, ctx: ToolCtx) => {
      ctx.recordCreatedDoc?.(memexId, docId);
      return "B".repeat(60_000);
    };
    const out = await runToolWithSpecTraffic({ name: "get_doc", handler }, {}, ctxFor(key));

    const footer = out.split(FOOTER_DELIMITER)[1] ?? "";
    expect(footer, "the seat composed no footer at all").not.toBe("");
    expect(footer).toContain(HELD_BACK);
    expect(footer).not.toContain(STATIC_MARKER);
    const blockClaims = Object.keys((await readSessionClaims(key)).claims).filter((k) => k.startsWith("block:"));
    expect(blockClaims).toEqual([]);
    expect(out.length).toBeLessThanOrEqual(DECLARED_CLIENT_RESULT_CEILING_CHARS - SEAT_CEILING_MARGIN_CHARS);
  });
});
