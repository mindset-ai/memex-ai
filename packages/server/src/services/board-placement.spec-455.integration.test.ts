// spec-455 t-3 — placeSpecs, the one placement write behind a board drag and `spec place`.
//
// Every test builds its own Memex (makeTestMemex's per-worker-unique slug, std-37) and
// seeds Spec rows with EXPLICIT board keys, so each case controls the exact gap it
// places into — ties, long keys, archived neighbours — rather than inheriting whatever
// the bottom-key trigger would assign. The board order is always read back from the
// database as `ORDER BY board_key, id`, the order the board itself uses.

import { describe, it, expect, afterAll } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { compareBoardOrder } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, memexes, users } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { upsertUserByEmail } from "./users.js";
import { updateDocStatus } from "./documents.js";
import { bus, type ChangeEvent } from "./bus.js";
import { placeSpecs } from "./board-placement.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

const memexIds: string[] = [];
const userIds: string[] = [];

afterAll(async () => {
  if (memexIds.length > 0) {
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
  if (userIds.length > 0) {
    await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
  }
});

async function newMemex(): Promise<string> {
  const id = await makeTestMemex("s455pl");
  memexIds.push(id);
  return id;
}

let placer: { id: string; name: string } | null = null;
/** A real user with a display name, so attribution resolves the name from `users`. */
async function placerUser(): Promise<{ id: string; name: string }> {
  if (placer) return placer;
  const tail = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const u = await upsertUserByEmail(`s455-placer-${tail}@example.com`);
  userIds.push(u.id);
  const name = `Placer ${tail}`;
  await db.update(users).set({ name }).where(eq(users.id, u.id));
  placer = { id: u.id, name };
  return placer;
}

async function ctxFor(channel: RequestCtx["channel"] = "rest_ui"): Promise<RequestCtx> {
  const u = await placerUser();
  return { actorUserId: u.id, channel };
}

interface SeedSpec {
  readonly handle: string;
  readonly key: string;
  readonly archived?: boolean;
  readonly docType?: string;
  readonly placedByName?: string;
  readonly id?: string;
}

/** Insert Spec rows with explicit keys; returns handle → id. */
async function seed(memexId: string, specs: readonly SeedSpec[]): Promise<Record<string, string>> {
  const rows = await db
    .insert(documents)
    .values(
      specs.map((s) => ({
        ...(s.id ? { id: s.id } : {}),
        memexId,
        handle: s.handle,
        title: `placement fixture ${s.handle}`,
        docType: s.docType ?? "spec",
        boardKey: s.key,
        ...(s.archived ? { archivedAt: new Date() } : {}),
        ...(s.placedByName
          ? {
              placedByName: s.placedByName,
              placedChannel: "mcp",
              placedAt: new Date(Date.UTC(2026, 0, 1)),
            }
          : {}),
      })),
    )
    .returning({ id: documents.id, handle: documents.handle });
  return Object.fromEntries(rows.map((r) => [r.handle, r.id]));
}

/** The board order: handles sorted by `board_key, id` in the database. */
async function order(memexId: string): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT handle FROM documents
     WHERE memex_id = ${memexId}::uuid AND doc_type = 'spec'
     ORDER BY board_key, id`)) as unknown as Array<{ handle: string }>;
  return rows.map((r) => r.handle);
}

async function keys(memexId: string): Promise<Record<string, string>> {
  const rows = await db
    .select({ handle: documents.handle, k: documents.boardKey })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return Object.fromEntries(rows.map((r) => [r.handle, r.k as string]));
}

async function rowOf(memexId: string, handle: string) {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.handle, handle)));
  return row;
}

/** Collect the bus events a call emits on one Memex. */
async function captured<T>(memexId: string, fn: () => Promise<T>): Promise<ChangeEvent[]> {
  const seen: ChangeEvent[] = [];
  const unsub = bus.subscribe({ memexId }, (e) => seen.push(e));
  try {
    await fn();
  } finally {
    unsub();
  }
  return seen;
}

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (err) {
    return err as Error;
  }
  throw new Error("expected the placement to be refused");
}

// Two uuids whose byte order is known, for deterministic ties.
const LOW_ID = "00000000-0000-4000-8000-000000000001";
const MID_ID = "00000000-0000-4000-8000-000000000002";
const HIGH_ID = "00000000-0000-4000-8000-000000000003";
function uniqueIds(): [string, string, string] {
  // Same leading byte order as LOW/MID/HIGH, unique per call so parallel workers
  // and repeated runs never collide on the primary key (std-37).
  const tail = Math.random().toString(16).slice(2, 14).padEnd(12, "0");
  return [LOW_ID, MID_ID, HIGH_ID].map((id) => id.slice(0, 24) + tail.slice(0, 11) + id.slice(-1)) as [
    string,
    string,
    string,
  ];
}

// ── ac-14: total order, id tiebreak, placing between equal keys ──────────────

describe("spec-455 ac-14: the board order is total; a drop between equal keys lands between them", () => {
  it("orders equal keys by id, the order compareBoardOrder defines", async () => {
    tagAc(AC(14));
    const memexId = await newMemex();
    const [lowId, , highId] = uniqueIds();
    await seed(memexId, [
      { handle: "spec-2", key: "V001V", id: highId },
      { handle: "spec-1", key: "V001V", id: lowId },
      { handle: "spec-3", key: "V000V" },
    ]);
    expect(await order(memexId)).toEqual(["spec-3", "spec-1", "spec-2"]);
    const rows = await db
      .select({ id: documents.id, handle: documents.handle, boardKey: documents.boardKey })
      .from(documents)
      .where(eq(documents.memexId, memexId));
    const js = rows
      .map((r) => ({ ...r, boardKey: r.boardKey as string }))
      .sort(compareBoardOrder)
      .map((r) => r.handle);
    expect(js).toEqual(await order(memexId));
  });

  it("places a Spec between two Specs that share a key", async () => {
    tagAc(AC(14));
    const memexId = await newMemex();
    const [lowId, , highId] = uniqueIds();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V", id: lowId },
      { handle: "spec-2", key: "V001V", id: highId },
      { handle: "spec-3", key: "V003V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-3"], { after: "spec-1" });
    expect(await order(memexId)).toEqual(["spec-1", "spec-3", "spec-2"]);
  });
});

// ── ac-13: one row per placed Spec, nothing else moves ───────────────────────

describe("spec-455 ac-13: a normal placement writes only the placed Specs' rows", () => {
  it("changes only the placed Spec's key", async () => {
    tagAc(AC(13));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
      { handle: "spec-4", key: "V004V" },
    ]);
    const before = await keys(memexId);
    const result = await placeSpecs(await ctxFor(), memexId, ["spec-4"], { after: "spec-1" });
    const after = await keys(memexId);

    expect(await order(memexId)).toEqual(["spec-1", "spec-4", "spec-2", "spec-3"]);
    for (const h of ["spec-1", "spec-2", "spec-3"]) expect(after[h]).toBe(before[h]);
    expect(after["spec-4"]).not.toBe(before["spec-4"]);
    expect(result.placed).toEqual([{ handle: "spec-4", boardKey: after["spec-4"] }]);
  });

  it("writes one row per Spec of a group, and no neighbour", async () => {
    tagAc(AC(13));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
      { handle: "spec-4", key: "V004V" },
      { handle: "spec-5", key: "V005V" },
    ]);
    const before = await keys(memexId);
    await placeSpecs(await ctxFor(), memexId, ["spec-5", "spec-4"], { before: "spec-2" });
    const after = await keys(memexId);
    expect(await order(memexId)).toEqual(["spec-1", "spec-5", "spec-4", "spec-2", "spec-3"]);
    for (const h of ["spec-1", "spec-2", "spec-3"]) expect(after[h]).toBe(before[h]);
  });
});

// ── group order, top, before, after the last, relative to the current neighbour ──

describe("spec-455: placement targets", () => {
  it("keeps a group in the order given", async () => {
    tagAc(AC(13));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
      { handle: "spec-4", key: "V004V" },
      { handle: "spec-5", key: "V005V" },
    ]);
    const result = await placeSpecs(await ctxFor(), memexId, ["spec-2", "spec-5", "spec-1"], { after: "spec-3" });
    expect(await order(memexId)).toEqual(["spec-3", "spec-2", "spec-5", "spec-1", "spec-4"]);
    expect(result.placed.map((p) => p.handle)).toEqual(["spec-2", "spec-5", "spec-1"]);
    const ks = result.placed.map((p) => p.boardKey);
    expect([...ks].sort()).toEqual(ks);
  });

  it("places at the top, before the first Spec", async () => {
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-3", "spec-2"], { top: true });
    expect(await order(memexId)).toEqual(["spec-3", "spec-2", "spec-1"]);
  });

  it("places at the top above an archived first row too", async () => {
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V000V", archived: true },
      { handle: "spec-2", key: "V001V" },
      { handle: "spec-3", key: "V002V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-3"], { top: true });
    expect(await order(memexId)).toEqual(["spec-3", "spec-1", "spec-2"]);
  });

  it("places before a Spec", async () => {
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-3"], { before: "spec-2" });
    expect(await order(memexId)).toEqual(["spec-1", "spec-3", "spec-2"]);
  });

  it("places after the last Spec", async () => {
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-1"], { after: "spec-3" });
    expect(await order(memexId)).toEqual(["spec-2", "spec-3", "spec-1"]);
  });

  it("places a Spec relative to its current neighbour without disturbing the order", async () => {
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-2"], { after: "spec-1" });
    expect(await order(memexId)).toEqual(["spec-1", "spec-2", "spec-3"]);
    await placeSpecs(await ctxFor(), memexId, ["spec-2"], { before: "spec-3" });
    expect(await order(memexId)).toEqual(["spec-1", "spec-2", "spec-3"]);
  });

  it("counts an archived Spec as a neighbour: a key between live neighbours never collides with it", async () => {
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      // Not "V001k": that is exactly keyBetween("V001V", "V002V"), which would tie the
      // placed key with this row and leave the assertion to a uuid coin flip.
      { handle: "spec-2", key: "V001s", archived: true },
      { handle: "spec-3", key: "V002V" },
      { handle: "spec-4", key: "V003V" },
    ]);
    const before = await keys(memexId);
    await placeSpecs(await ctxFor(), memexId, ["spec-4"], { after: "spec-1" });
    const after = await keys(memexId);
    // The drop is directly after spec-1, so the placed key falls below the archived row.
    expect(await order(memexId)).toEqual(["spec-1", "spec-4", "spec-2", "spec-3"]);
    expect(after["spec-4"] < after["spec-2"]).toBe(true);
    expect(after["spec-2"]).toBe(before["spec-2"]);
  });
});

// ── ac-24: ties and too-long gaps re-key neighbours; never refused ───────────

describe("spec-455 ac-24: a tied or too-long gap re-keys neighbours instead of refusing", () => {
  it("re-keys the tied run after the drop point and lands the Spec exactly there", async () => {
    tagAc(AC(24));
    tagAc(AC(14));
    const memexId = await newMemex();
    const [lowId, midId, highId] = uniqueIds();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V", id: lowId },
      { handle: "spec-2", key: "V001V", id: midId, placedByName: "Earlier placer" },
      { handle: "spec-3", key: "V001V", id: highId, placedByName: "Earlier placer" },
      { handle: "spec-4", key: "V002V" },
      { handle: "spec-5", key: "V009V" },
    ]);
    const before = await keys(memexId);
    const spec2Before = await rowOf(memexId, "spec-2");
    const spec3Before = await rowOf(memexId, "spec-3");

    await placeSpecs(await ctxFor(), memexId, ["spec-5"], { after: "spec-1" });
    const after = await keys(memexId);

    expect(await order(memexId)).toEqual(["spec-1", "spec-5", "spec-2", "spec-3", "spec-4"]);
    // The tie is separated: every key in the window is now distinct and ascending.
    expect(after["spec-1"] < after["spec-5"]).toBe(true);
    expect(after["spec-5"] < after["spec-2"]).toBe(true);
    expect(after["spec-2"] < after["spec-3"]).toBe(true);
    expect(after["spec-3"] < after["spec-4"]).toBe(true);
    // Only the tied run after the drop point moved; the near side and beyond are untouched.
    expect(after["spec-1"]).toBe(before["spec-1"]);
    expect(after["spec-4"]).toBe(before["spec-4"]);
    // Re-keyed neighbours keep their placement attribution: nobody placed them.
    for (const [h, prior] of [
      ["spec-2", spec2Before],
      ["spec-3", spec3Before],
    ] as const) {
      const now = await rowOf(memexId, h);
      expect(now.placedByName).toBe(prior.placedByName);
      expect(now.placedByUserId).toBe(prior.placedByUserId);
      expect(now.placedChannel).toBe(prior.placedChannel);
      expect(now.placedAt?.toISOString()).toBe(prior.placedAt?.toISOString());
    }
  });

  it("separates a tie at the bottom of the board, re-keying up to the open end", async () => {
    tagAc(AC(24));
    const memexId = await newMemex();
    const [lowId, , highId] = uniqueIds();
    await seed(memexId, [
      { handle: "spec-1", key: "V000V" },
      { handle: "spec-2", key: "V005V", id: lowId },
      { handle: "spec-3", key: "V005V", id: highId },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-1"], { before: "spec-3" });
    expect(await order(memexId)).toEqual(["spec-2", "spec-1", "spec-3"]);
  });

  it("widens a too-long gap toward the shorter key, away from the long one, instead of refusing it", async () => {
    tagAc(AC(24));
    const memexId = await newMemex();
    // keyBetween("V", <256-char key just above "V">) needs 257 characters. The long key
    // is the far boundary, so the window walks the other way and re-keys spec-1.
    const longKey = "V" + "0".repeat(254) + "1";
    await seed(memexId, [
      { handle: "spec-0", key: "T" },
      { handle: "spec-1", key: "V", placedByName: "Earlier placer" },
      { handle: "spec-2", key: longKey },
      { handle: "spec-3", key: "W" },
      { handle: "spec-4", key: "X" },
    ]);
    const spec1Before = await rowOf(memexId, "spec-1");

    await placeSpecs(await ctxFor(), memexId, ["spec-4"], { after: "spec-1" });
    const after = await keys(memexId);

    expect(await order(memexId)).toEqual(["spec-0", "spec-1", "spec-4", "spec-2", "spec-3"]);
    expect(after["spec-0"]).toBe("T");
    expect(after["spec-2"]).toBe(longKey);
    expect(after["spec-3"]).toBe("W");
    expect(after["spec-1"]).not.toBe("V");
    expect(after["spec-4"].length).toBeLessThanOrEqual(64);
    // The re-keyed neighbour keeps its placement attribution: nobody placed it.
    const spec1After = await rowOf(memexId, "spec-1");
    expect(spec1After.placedByName).toBe(spec1Before.placedByName);
    expect(spec1After.placedAt?.toISOString()).toBe(spec1Before.placedAt?.toISOString());
  });

  it("widens on the near side when the far side is the open bottom", async () => {
    tagAc(AC(24));
    const memexId = await newMemex();
    // Nothing can follow a 256-character run of "z" at its own length.
    await seed(memexId, [
      { handle: "spec-1", key: "y" },
      { handle: "spec-2", key: "z".repeat(256) },
      { handle: "spec-3", key: "V001V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-3"], { after: "spec-2" });
    expect(await order(memexId)).toEqual(["spec-1", "spec-2", "spec-3"]);
    const after = await keys(memexId);
    expect(after["spec-1"]).toBe("y");
    expect(after["spec-2"].length).toBeLessThanOrEqual(256);
  });
});

describe("spec-455 ac-24: a window past 500 keys re-keys the whole board", () => {
  it("places after the first of 600 tied Specs, exactly there, without refusing", async () => {
    tagAc(AC(24));
    tagAc(AC(14));
    const memexId = await newMemex();
    const tied = Array.from({ length: 600 }, (_, i) => ({ handle: `spec-${i + 1}`, key: "V001V" }));
    await seed(memexId, [...tied, { handle: "spec-601", key: "V009V" }]);
    const before = await order(memexId);
    expect(before.at(-1)).toBe("spec-601");

    await placeSpecs(await ctxFor(), memexId, ["spec-601"], { after: before[0] });

    const expected = [before[0], "spec-601", ...before.slice(1, -1)];
    expect(await order(memexId)).toEqual(expected);
    const ks = await keys(memexId);
    expect(new Set(Object.values(ks)).size).toBe(601);
  });
});

// ── ac-18: exactly one bus event per call ────────────────────────────────────

describe("spec-455 ac-18: one spec_placement event per placement call", () => {
  it.each([
    ["one Spec", ["spec-3"]],
    ["several Specs", ["spec-3", "spec-2"]],
  ])("emits exactly one event when placing %s", async (_label, handles) => {
    tagAc(AC(18));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
      { handle: "spec-3", key: "V003V" },
    ]);
    const ctx = await ctxFor("mcp");
    const events = await captured(memexId, () => placeSpecs(ctx, memexId, handles, { top: true }));
    expect(events).toHaveLength(1);
    const [e] = events;
    expect(e.entity).toBe("spec_placement");
    expect(e.action).toBe("updated");
    expect(e.memexId).toBe(memexId);
    expect(e.docId).toBeUndefined();
    expect(e.payload).toEqual({ handles });
    expect(e.channel).toBe("mcp");
    expect(e.actorUserId).toBe(ctx.actorUserId);
  });

  it("emits one event even when the placement also re-keys neighbours", async () => {
    tagAc(AC(18));
    const memexId = await newMemex();
    const [lowId, , highId] = uniqueIds();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V", id: lowId },
      { handle: "spec-2", key: "V001V", id: highId },
      { handle: "spec-3", key: "V003V" },
    ]);
    const events = await captured(memexId, () =>
      placeSpecs({ channel: "rest_ui" }, memexId, ["spec-3"], { after: "spec-1" }),
    );
    expect(events.map((e) => `${e.entity}.${e.action}`)).toEqual(["spec_placement.updated"]);
  });

  it("emits nothing when the placement is refused", async () => {
    tagAc(AC(18));
    const memexId = await newMemex();
    await seed(memexId, [{ handle: "spec-1", key: "V001V" }]);
    const events = await captured(memexId, () =>
      placeSpecs({ channel: "rest_ui" }, memexId, ["spec-404"], { top: true }).catch(() => undefined),
    );
    expect(events).toHaveLength(0);
  });
});

// ── ac-20 / ac-12: attribution stamped, nothing else changes ─────────────────

describe("spec-455 ac-20, ac-12: the placed Spec records who placed it, when, and how", () => {
  it("stamps the four placed_* columns from ctx and changes no other column", async () => {
    tagAc(AC(20));
    tagAc(AC(12));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
    ]);
    const u = await placerUser();
    const before = await rowOf(memexId, "spec-2");
    const t0 = Date.now();
    await placeSpecs({ actorUserId: u.id, channel: "rest_ui" }, memexId, ["spec-2"], { top: true });
    const after = await rowOf(memexId, "spec-2");

    expect(after.placedByUserId).toBe(u.id);
    expect(after.placedByName).toBe(u.name);
    expect(after.placedChannel).toBe("rest_ui");
    expect(after.placedAt).not.toBeNull();
    expect(Math.abs(after.placedAt!.getTime() - t0)).toBeLessThan(60_000);

    const strip = (r: typeof before) => {
      const { boardKey, placedByUserId, placedByName, placedAt, placedChannel, ...restOfRow } = r;
      void boardKey;
      void placedByUserId;
      void placedByName;
      void placedAt;
      void placedChannel;
      return restOfRow;
    };
    expect(strip(after)).toEqual(strip(before));
  });

  it("records mcp as the channel for `spec place`, and the name the ctx carries", async () => {
    tagAc(AC(12));
    tagAc(AC(20));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
    ]);
    const u = await placerUser();
    await placeSpecs({ actorUserId: u.id, actorName: "Agent-facing name", channel: "mcp" }, memexId, ["spec-1"], {
      after: "spec-2",
    });
    const row = await rowOf(memexId, "spec-1");
    expect(row.placedChannel).toBe("mcp");
    expect(row.placedByName).toBe("Agent-facing name");
    expect(row.placedByUserId).toBe(u.id);
  });

  it("leaves a missing channel NULL rather than defaulting it to 'server'", async () => {
    tagAc(AC(20));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
    ]);
    await placeSpecs({}, memexId, ["spec-2"], { top: true });
    const row = await rowOf(memexId, "spec-2");
    expect(row.placedChannel).toBeNull();
    expect(row.placedByUserId).toBeNull();
    expect(row.placedAt).not.toBeNull();
  });
});

// ── ac-23: resolution inside the one Memex; identical not-found ──────────────

describe("spec-455 ac-23: handles resolve only to active Specs of the named Memex", () => {
  it("refuses an absent, archived, non-Spec or other-Memex handle with the same NotFoundError", async () => {
    tagAc(AC(23));
    // The same handle, `spec-2`, in four situations.
    const absentIn = await newMemex();
    await seed(absentIn, [{ handle: "spec-1", key: "V001V" }]);

    const archivedIn = await newMemex();
    await seed(archivedIn, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V", archived: true },
    ]);

    const notSpecIn = await newMemex();
    await seed(notSpecIn, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V", docType: "document" },
    ]);

    const callerMemex = await newMemex();
    const otherMemex = await newMemex();
    await seed(callerMemex, [{ handle: "spec-1", key: "V001V" }]);
    await seed(otherMemex, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
    ]);

    const ctx = await ctxFor();
    const errors: Error[] = [];
    for (const m of [absentIn, archivedIn, notSpecIn, callerMemex]) {
      errors.push(await rejection(placeSpecs(ctx, m, ["spec-2"], { top: true })));
      // As the anchor, too.
      errors.push(await rejection(placeSpecs(ctx, m, ["spec-1"], { after: "spec-2" })));
    }
    for (const err of errors) {
      expect(err).toBeInstanceOf(NotFoundError);
      expect(err.constructor).toBe(errors[0].constructor);
      expect(err.message).toBe(errors[0].message);
    }
  });

  it("refuses an anchor that is also being placed, and duplicates, as ValidationError", async () => {
    tagAc(AC(23));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
    ]);
    const ctx = await ctxFor();
    const anchorPlaced = await rejection(placeSpecs(ctx, memexId, ["spec-1", "spec-2"], { after: "spec-2" }));
    expect(anchorPlaced).toBeInstanceOf(ValidationError);
    const duplicate = await rejection(placeSpecs(ctx, memexId, ["spec-1", "spec-1"], { top: true }));
    expect(duplicate).toBeInstanceOf(ValidationError);
  });

  it("refuses an empty list, more than 500 handles, an ambiguous target and no target", async () => {
    tagAc(AC(23));
    const memexId = await newMemex();
    await seed(memexId, [{ handle: "spec-1", key: "V001V" }]);
    const ctx = await ctxFor();
    expect(await rejection(placeSpecs(ctx, memexId, [], { top: true }))).toBeInstanceOf(ValidationError);
    const many = Array.from({ length: 501 }, (_, i) => `spec-${i + 1}`);
    expect(await rejection(placeSpecs(ctx, memexId, many, { top: true }))).toBeInstanceOf(ValidationError);
    const both = { after: "spec-1", top: true } as unknown as { top: true };
    expect(await rejection(placeSpecs(ctx, memexId, ["spec-1"], both))).toBeInstanceOf(ValidationError);
    const none = null as unknown as { top: true };
    expect(await rejection(placeSpecs(ctx, memexId, ["spec-1"], none))).toBeInstanceOf(ValidationError);
  });

  it("never touches another Memex's rows, even ones sharing the handles", async () => {
    tagAc(AC(23));
    const memexId = await newMemex();
    const otherMemex = await newMemex();
    const specs = [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V001V" },
      { handle: "spec-3", key: "V003V", placedByName: "Other tenant's placer" },
    ];
    await seed(memexId, specs);
    await seed(otherMemex, specs);
    const otherBefore = await db.select().from(documents).where(eq(documents.memexId, otherMemex));

    await placeSpecs(await ctxFor(), memexId, ["spec-3"], { after: "spec-1" });

    const otherAfter = await db.select().from(documents).where(eq(documents.memexId, otherMemex));
    const byId = (rows: typeof otherBefore) => [...rows].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(byId(otherAfter)).toEqual(byId(otherBefore));
  });
});

// ── ac-4: a phase change keeps the Spec's place ──────────────────────────────

describe("spec-455 ac-4: a status change leaves the board key alone", () => {
  it("keeps board_key and placement attribution across updateDocStatus", async () => {
    tagAc(AC(4));
    const memexId = await newMemex();
    await seed(memexId, [
      { handle: "spec-1", key: "V001V" },
      { handle: "spec-2", key: "V002V" },
    ]);
    await placeSpecs(await ctxFor(), memexId, ["spec-2"], { top: true });
    const before = await rowOf(memexId, "spec-2");
    await updateDocStatus(memexId, before.id, "specify", { ctx: { channel: "rest_ui" } });
    const after = await rowOf(memexId, "spec-2");
    expect(after.status).toBe("specify");
    expect(after.boardKey).toBe(before.boardKey);
    expect(after.placedAt?.toISOString()).toBe(before.placedAt?.toISOString());
    expect(await order(memexId)).toEqual(["spec-2", "spec-1"]);
  });
});

// ── M2: opposite-order placements of the same Specs never deadlock ───────────

describe("spec-455: concurrent placements lock rows in one order", () => {
  /** Poll until `n` backends of this test database are waiting on a lock (std-37). */
  async function untilWaiting(n: number): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [row] = (await db.execute(sql`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`)) as unknown as Array<{
        waiting: number;
      }>;
      if (row.waiting >= n) return;
      if (Date.now() > deadline) throw new Error(`expected ${n} lock waiters, saw ${row.waiting}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /**
   * Hold `ids` in a separate transaction until the returned release() is called, so the
   * placements under test queue behind them and then race the moment they are freed.
   */
  async function hold(ids: string[]): Promise<{ release: () => Promise<void> }> {
    let free!: () => void;
    const freed = new Promise<void>((r) => (free = r));
    let held!: () => void;
    const isHeld = new Promise<void>((r) => (held = r));
    const blocker = db.transaction(async (tx) => {
      await tx.execute(sql`
        SELECT id FROM documents
         WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
         ORDER BY id FOR UPDATE`);
      held();
      await freed;
    });
    await isHeld;
    return {
      release: async () => {
        free();
        await blocker;
      },
    };
  }

  function assertAllSettledOk(results: PromiseSettledResult<unknown>[]): void {
    for (const r of results) {
      if (r.status === "rejected") {
        const code = (r.reason as { cause?: { code?: string } })?.cause?.code;
        throw new Error(`a placement failed (${code ?? "no code"}): ${String(r.reason)}`);
      }
    }
  }

  it("completes place([A,B]) and place([B,A]) racing on separate connections, with no 40P01", async () => {
    const ctx = await ctxFor();
    for (let round = 0; round < 3; round++) {
      const memexId = await newMemex();
      const ids = await seed(memexId, [
        { handle: "spec-1", key: "V001V" },
        { handle: "spec-2", key: "V002V" },
        { handle: "spec-3", key: "V003V" },
        { handle: "spec-4", key: "V004V" },
      ]);
      const blocker = await hold([ids["spec-1"], ids["spec-2"]]);
      const racing = Promise.allSettled([
        placeSpecs(ctx, memexId, ["spec-1", "spec-2"], { after: "spec-3" }),
        placeSpecs(ctx, memexId, ["spec-2", "spec-1"], { after: "spec-4" }),
      ]);
      await untilWaiting(2);
      await blocker.release();
      assertAllSettledOk(await racing);
      // Last write wins: the board holds one of the two outcomes, whole.
      expect([
        ["spec-3", "spec-1", "spec-2", "spec-4"],
        ["spec-3", "spec-4", "spec-2", "spec-1"],
      ]).toContainEqual(await order(memexId));
    }
  });

  it("does not deadlock when each placement re-keys the Spec the other places", async () => {
    tagAc(AC(24));
    const ctx = await ctxFor();
    for (let round = 0; round < 3; round++) {
      const memexId = await newMemex();
      const [lowX, , highB] = uniqueIds();
      const [lowY, , highA] = uniqueIds();
      // X/B and Y/A are tied pairs. Placing A after X separates the X/B tie by
      // re-keying B; placing B after Y re-keys A. So T1 writes {A placed, B re-keyed}
      // and T2 writes {B placed, A re-keyed}: placed-rows-first locking would take A then
      // B in T1 and B then A in T2.
      const ids = await seed(memexId, [
        { handle: "spec-1", key: "V001V", id: lowX }, // X
        { handle: "spec-2", key: "V001V", id: highB }, // B
        { handle: "spec-3", key: "V005V", id: lowY }, // Y
        { handle: "spec-4", key: "V005V", id: highA }, // A
        { handle: "spec-5", key: "V009V" },
      ]);
      const blocker = await hold([ids["spec-2"], ids["spec-4"]]);
      const racing = Promise.allSettled([
        placeSpecs(ctx, memexId, ["spec-4"], { after: "spec-1" }),
        placeSpecs(ctx, memexId, ["spec-2"], { after: "spec-3" }),
      ]);
      await untilWaiting(2);
      await blocker.release();
      assertAllSettledOk(await racing);
      const final = await order(memexId);
      expect(final).toHaveLength(5);
    }
  });
});
