// spec-676 t-3 (dec-4) — identical docs list reads in flight share one result.
//
// The module's own contract, through its one function: what counts as identical, what a
// failure does, and that nothing outlives the read. The route half (the AC-health read
// really runs once for two overlapping board reads) is
// documents.single-flight.spec-676.integration.test.ts.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { runWithMemexId } from "../db/connection.js";
import {
  shareDocsListRead,
  type DocsListFlight,
  type DocsListReadIdentity,
  type SerialisedDocsList,
} from "./docs-list-single-flight.js";

const AC_7 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-7";
const AC_20 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-20";

const MEMEX_A = "00000000-0000-0000-0000-00000000a676";
const MEMEX_B = "00000000-0000-0000-0000-00000000b676";

const board = (over: Partial<DocsListReadIdentity> = {}): DocsListReadIdentity => ({
  memexId: MEMEX_A,
  access: "member:write",
  docType: "spec",
  includes: ["acHealth", "assignees", "lastActivity", "openDecisions", "qaReport"],
  includeArchived: false,
  tags: null,
  handles: null,
  ...over,
});

/** A read the test settles by hand, counting how often it was started. */
function heldRead() {
  let runs = 0;
  let settle!: { resolve: (v: SerialisedDocsList) => void; reject: (e: unknown) => void };
  const read = () => {
    runs++;
    return new Promise<SerialisedDocsList>((resolve, reject) => {
      settle = { resolve, reject };
    });
  };
  return {
    read,
    runs: () => runs,
    resolve: (v: SerialisedDocsList) => settle.resolve(v),
    reject: (e: unknown) => settle.reject(e),
  };
}

/** A flight once its read has settled, flattened for comparison. */
const landed = async (flight: DocsListFlight) => ({
  body: await flight.body,
  shared: flight.shared,
  waiters: flight.waiters(),
});

const BODY: SerialisedDocsList = { json: '[{"id":"d1"}]', docCount: 1 };
const EMPTY: SerialisedDocsList = { json: "[]", docCount: 0 };

describe("shareDocsListRead — identical reads in flight run once (spec-676 ac-7)", () => {
  it("a second identical read awaits the first; the first learns how many shared it", async () => {
    tagAc(AC_7);
    const held = heldRead();
    const first = shareDocsListRead(board(), held.read);
    const second = shareDocsListRead(board(), held.read);
    const third = shareDocsListRead(board(), held.read);
    expect(held.runs()).toBe(1);

    // Who reads and who waits is known at once, before the read settles.
    expect([first.shared, second.shared, third.shared]).toEqual([false, true, true]);

    held.resolve(BODY);
    const [a, b, c] = await Promise.all([first, second, third].map(landed));
    expect(a).toEqual({ body: BODY, shared: false, waiters: 2 });
    expect(b).toEqual({ body: BODY, shared: true, waiters: 0 });
    expect(c).toEqual({ body: BODY, shared: true, waiters: 0 });
    // What is shared is serialised text in a frozen holder, so no waiter can alter
    // what another one sends.
    expect(typeof b.body.json).toBe("string");
    expect(Object.isFrozen(b.body)).toBe(true);
  });

  it("the order of include tokens and of tags does not make two reads different", async () => {
    tagAc(AC_7);
    const held = heldRead();
    const tagX = { scope: "team", value: "x" };
    const tagY = { scope: null, value: "y" };
    const first = shareDocsListRead(board({ includes: ["acHealth", "tags"], tags: [tagX, tagY] }), held.read);
    const second = shareDocsListRead(board({ includes: ["tags", "acHealth"], tags: [tagY, tagX] }), held.read);
    expect(held.runs()).toBe(1);
    held.resolve(BODY);
    expect(second.shared).toBe(true);
    expect(await second.body).toEqual(BODY);
    expect(first.waiters()).toBe(1);
  });
});

describe("shareDocsListRead — only identical reads share (spec-676 ac-20)", () => {
  const differing: Array<[string, Partial<DocsListReadIdentity>]> = [
    ["another Memex", { memexId: MEMEX_B }],
    ["another access level", { access: "member:read" }],
    ["a public reader", { access: "public" }],
    ["another doc type", { docType: "standard" }],
    ["no doc type", { docType: null }],
    ["another include set", { includes: ["acHealth"] }],
    ["archived included", { includeArchived: true }],
    ["a tag filter", { tags: [{ scope: null, value: "x" }] }],
    ["a handle filter", { handles: ["spec-1"] }],
    ["an empty handle filter (lists nothing, unlike no filter)", { handles: [] }],
  ];

  it.each(differing)("%s runs its own read", async (_name, over) => {
    tagAc(AC_20);
    const a = heldRead();
    const b = heldRead();
    const first = shareDocsListRead(board(), a.read);
    const second = shareDocsListRead(board(over), b.read);
    expect(a.runs()).toBe(1);
    expect(b.runs()).toBe(1);
    a.resolve(BODY);
    b.resolve(EMPTY);
    expect(await landed(first)).toEqual({ body: BODY, shared: false, waiters: 0 });
    expect(await landed(second)).toEqual({ body: EMPTY, shared: false, waiters: 0 });
  });

  it("a scoped tag and a flat tag spelled alike are different filters", async () => {
    tagAc(AC_20);
    const a = heldRead();
    const b = heldRead();
    const first = shareDocsListRead(board({ tags: [{ scope: "a", value: "b" }] }), a.read);
    const second = shareDocsListRead(board({ tags: [{ scope: null, value: "a::b" }] }), b.read);
    expect(b.runs()).toBe(1);
    a.resolve(BODY);
    b.resolve(BODY);
    expect([first.shared, second.shared]).toEqual([false, false]);
    await Promise.all([first.body, second.body]);
  });

  it("handles keep their order: the service resolves only the first N of them", async () => {
    tagAc(AC_20);
    const a = heldRead();
    const b = heldRead();
    const first = shareDocsListRead(board({ handles: ["spec-1", "spec-2"] }), a.read);
    const second = shareDocsListRead(board({ handles: ["spec-2", "spec-1"] }), b.read);
    expect(b.runs()).toBe(1);
    a.resolve(BODY);
    b.resolve(BODY);
    expect([first.shared, second.shared]).toEqual([false, false]);
    await Promise.all([first.body, second.body]);
  });

  it("reads under different row-level-security subjects never share, whatever the caller passes", async () => {
    tagAc(AC_20);
    const a = heldRead();
    const b = heldRead();
    const first = await runWithMemexId(MEMEX_A, async () => shareDocsListRead(board(), a.read));
    const second = await runWithMemexId(MEMEX_B, async () => shareDocsListRead(board(), b.read));
    // The same subject as the first: this one does share, so the subject is what differed.
    const third = await runWithMemexId(MEMEX_A, async () => shareDocsListRead(board(), a.read));
    expect(a.runs()).toBe(1);
    expect(b.runs()).toBe(1);
    expect([first.shared, second.shared, third.shared]).toEqual([false, false, true]);
    a.resolve(BODY);
    b.resolve(BODY);
    await Promise.all([first.body, second.body, third.body]);
  });

  it("a failed read rejects every waiter with the same error and is not reused", async () => {
    tagAc(AC_20);
    const failing = heldRead();
    const first = shareDocsListRead(board(), failing.read);
    const second = shareDocsListRead(board(), failing.read);
    const boom = new Error("read failed");
    failing.reject(boom);
    expect(second.shared).toBe(true);
    await expect(first.body).rejects.toBe(boom);
    await expect(second.body).rejects.toBe(boom);
    expect(failing.runs()).toBe(1);

    const fresh = heldRead();
    const next = shareDocsListRead(board(), fresh.read);
    expect(fresh.runs()).toBe(1);
    fresh.resolve(BODY);
    expect(await landed(next)).toEqual({ body: BODY, shared: false, waiters: 0 });
  });

  it("a read that throws before returning a promise is a failed read, not a stuck entry", async () => {
    tagAc(AC_20);
    const boom = new Error("threw synchronously");
    await expect(
      shareDocsListRead(board(), () => {
        throw boom;
      }).body,
    ).rejects.toBe(boom);
    const fresh = heldRead();
    const next = shareDocsListRead(board(), fresh.read);
    expect(fresh.runs()).toBe(1);
    expect(next.shared).toBe(false);
    fresh.resolve(BODY);
    await next.body;
  });

  it("nothing is kept once a read settles: the next request runs a new read", async () => {
    tagAc(AC_20);
    let runs = 0;
    const read = async () => ({ json: `[${++runs}]`, docCount: 1 });
    const first = await landed(shareDocsListRead(board(), read));
    const second = await landed(shareDocsListRead(board(), read));
    expect(runs).toBe(2);
    expect(first.body.json).toBe("[1]");
    expect(second.body.json).toBe("[2]");
    expect(second.shared).toBe(false);
  });
});
