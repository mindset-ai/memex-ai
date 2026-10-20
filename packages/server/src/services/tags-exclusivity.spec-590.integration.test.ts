// spec-590 t-5 (dec-13, ac-32) — the scoped-tag write path keeps one value per scope
// on a Spec, case-insensitively and under concurrency, holding exactly one documents
// row lock: the Spec's own, as FOR NO KEY UPDATE.
//
// The concurrency and lock-profile cases are deterministic, not timing races. A third,
// independent connection holds a conflicting lock while the tag writes run on the
// service's own pool connections, the test waits until Postgres reports those writes as
// blocked behind it (pg_blocking_pids), and only then lets go:
//   - the concurrent case holds the Spec row FOR UPDATE, so both applies queue at the
//     same point whatever they lock first;
//   - the lock-profile case holds the Spec's existing tag link, so the apply pauses
//     mid-transaction (after its row lock, before its clear), and a probe connection
//     reads which documents rows are locked, and how strongly, with SKIP LOCKED.
//
// Fixtures follow std-37: a fresh Memex per case, so parallel workers never share a
// Spec, a tag or a lock.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, it, expect, afterAll } from "vitest";
import { inArray } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, tags } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { getOrCreateTag, setTagOnDoc, listDocTags, formatTag, renameTag } from "./tags.js";
import type { RequestCtx } from "./mutate.js";

const AC_32 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-32";

const ctx: RequestCtx = { channel: "server" };
const memexIds: string[] = [];

// The independent connection(s) the holder and the probe run on. Never the service's
// pool: a lock held there could be the very connection the tag write waits for.
const side = postgres(process.env.DATABASE_URL as string, { max: 2, idle_timeout: 5 });

afterAll(async () => {
  await side.end({ timeout: 5 }).catch(() => {});
  if (memexIds.length > 0) {
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(tags).where(inArray(tags.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
});

async function freshMemex(label: string): Promise<string> {
  const id = await makeTestMemex(label);
  memexIds.push(id);
  return id;
}

async function makeSpec(memexId: string, handle: string): Promise<string> {
  const [doc] = await db
    .insert(documents)
    .values({ memexId, handle, title: `fixture ${handle}`, docType: "spec" })
    .returning({ id: documents.id });
  return doc.id;
}

async function scopeTags(memexId: string, docId: string, scope: string): Promise<string[]> {
  const onDoc = await listDocTags(memexId, docId);
  return onDoc.filter((t) => t.scope?.toLowerCase() === scope).map(formatTag).sort();
}

interface HeldLock {
  pid: number;
  release: () => Promise<void>;
}

/** Open a transaction on a reserved side connection, run `lockSql` in it, and keep it
 *  open until `release()`. */
async function holdLock(lockSql: (c: postgres.ReservedSql) => Promise<unknown>): Promise<HeldLock> {
  const conn = await side.reserve();
  await conn`BEGIN`;
  await lockSql(conn);
  const [{ pid }] = await conn<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return {
    pid,
    release: async () => {
      try {
        await conn`COMMIT`;
      } finally {
        conn.release();
      }
    },
  };
}

/** How many backends are blocked, directly or through one another, behind `holderPid`. */
async function blockedBehind(holderPid: number): Promise<number> {
  const rows = await side<{ pid: number; blockers: number[] }[]>`
    SELECT pid, pg_blocking_pids(pid) AS blockers
      FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock'
  `;
  const behind = new Set<number>([holderPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (!behind.has(r.pid) && r.blockers.some((b) => behind.has(b))) {
        behind.add(r.pid);
        grew = true;
      }
    }
  }
  return behind.size - 1;
}

/** Wait until at least `n` backends are blocked behind the holder, or until `settled()`
 *  reports the write under test finished without queueing (then returns false). Fails
 *  loudly on timeout rather than letting the test pass vacuously. */
async function waitForBlocked(
  holderPid: number,
  n: number,
  settled: () => boolean = () => false,
  timeoutMs = 10_000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if ((await blockedBehind(holderPid)) >= n) return true;
    if (settled()) return false;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`waitForBlocked: fewer than ${n} backend(s) blocked behind pid ${holderPid} after ${timeoutMs}ms`);
}

/** Track a promise's settlement without consuming its result (it is awaited later). */
function track<T>(p: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  return { promise: p, settled: () => done };
}

describe("spec-590 ac-32: one value per scope on a Spec, case-insensitively", () => {
  it("Milestone::b applied after milestone::a leaves only Milestone::b", async () => {
    tagAc(AC_32);
    const memexId = await freshMemex("s590ci");
    const spec = await makeSpec(memexId, "spec-1");

    const a = await getOrCreateTag(ctx, memexId, "milestone", "a");
    const b = await getOrCreateTag(ctx, memexId, "Milestone", "b");
    // The two tags really are stored under differently-cased scopes; that is the case
    // an exact-match clear misses.
    expect(a.scope).toBe("milestone");
    expect(b.scope).toBe("Milestone");

    await setTagOnDoc(ctx, memexId, spec, a);
    await setTagOnDoc(ctx, memexId, spec, b);

    expect(await scopeTags(memexId, spec, "milestone")).toEqual(["Milestone::b"]);
  });

  it("the clear never touches flat tags, other scopes, or another Spec", async () => {
    tagAc(AC_32);
    const memexId = await freshMemex("s590ci2");
    const spec = await makeSpec(memexId, "spec-1");
    const other = await makeSpec(memexId, "spec-2");

    const flat = await getOrCreateTag(ctx, memexId, null, "milestone");
    const priority = await getOrCreateTag(ctx, memexId, "priority", "high");
    const a = await getOrCreateTag(ctx, memexId, "milestone", "a");
    const b = await getOrCreateTag(ctx, memexId, "MILESTONE", "b");

    await setTagOnDoc(ctx, memexId, spec, flat);
    await setTagOnDoc(ctx, memexId, spec, priority);
    await setTagOnDoc(ctx, memexId, spec, a);
    await setTagOnDoc(ctx, memexId, other, a);
    await setTagOnDoc(ctx, memexId, spec, b);

    const onSpec = (await listDocTags(memexId, spec)).map(formatTag).sort();
    expect(onSpec).toEqual(["MILESTONE::b", "milestone", "priority::high"].sort());
    expect((await listDocTags(memexId, other)).map(formatTag)).toEqual(["milestone::a"]);
  });
});

describe("spec-590 ac-32: concurrent applies of different same-scope tags leave exactly one", () => {
  it("two applies released together onto one Spec leave one milestone tag", async () => {
    tagAc(AC_32);
    const memexId = await freshMemex("s590cc");
    const spec = await makeSpec(memexId, "spec-1");
    const alpha = await getOrCreateTag(ctx, memexId, "milestone", "alpha");
    const beta = await getOrCreateTag(ctx, memexId, "Milestone", "beta");

    const holder = await holdLock(
      (c) => c`SELECT id FROM documents WHERE id = ${spec}::uuid FOR UPDATE`,
    );
    let applies: Promise<unknown>[] = [];
    try {
      applies = [
        setTagOnDoc(ctx, memexId, spec, alpha),
        setTagOnDoc(ctx, memexId, spec, beta),
      ];
      // Both writes are in flight, each on its own pool connection, and queued.
      await waitForBlocked(holder.pid, 2);
    } finally {
      await holder.release();
    }
    await Promise.all(applies);

    const left = await scopeTags(memexId, spec, "milestone");
    expect(left).toHaveLength(1);
    expect(["milestone::alpha", "Milestone::beta"]).toContain(left[0]);
  });
});

describe("spec-590 ac-32: the tag transaction locks only the Spec's row, FOR NO KEY UPDATE", () => {
  // What this proves, precisely: among the fixture Memex's documents rows, at the point
  // the apply has reached its same-scope clear (after its row lock, before its insert),
  // only the tagged Spec's row is locked, and by a lock weaker than FOR UPDATE.
  it("before its insert, an apply holds a lock on only the tagged Spec among the Memex's documents, and not FOR UPDATE", async () => {
    tagAc(AC_32);
    const memexId = await freshMemex("s590lk");
    const spec = await makeSpec(memexId, "spec-1");
    const neighbourA = await makeSpec(memexId, "spec-2");
    const neighbourB = await makeSpec(memexId, "spec-3");
    const one = await getOrCreateTag(ctx, memexId, "phase", "one");
    // Same-cased scope on purpose: this case is about locks, not case-folding.
    const two = await getOrCreateTag(ctx, memexId, "phase", "two");
    await setTagOnDoc(ctx, memexId, spec, one);
    await setTagOnDoc(ctx, memexId, neighbourA, one);

    // Hold the Spec's existing link so the apply stops at its same-scope clear, after
    // it has taken whatever documents locks it takes.
    const holder = await holdLock(
      (c) => c`SELECT id FROM document_tags WHERE document_id = ${spec}::uuid FOR UPDATE`,
    );
    let apply: Promise<unknown> = Promise.resolve();
    let sharable: string[] = [];
    let keyShareable: string[] = [];
    try {
      apply = setTagOnDoc(ctx, memexId, spec, two);
      await waitForBlocked(holder.pid, 1);

      // FOR SHARE conflicts with FOR NO KEY UPDATE and FOR UPDATE, so the rows it skips
      // are the ones the tag transaction locked. FOR KEY SHARE conflicts only with FOR
      // UPDATE, so skipping nothing there proves the lock is the weaker NO KEY UPDATE,
      // which leaves foreign-key inserts that reference the Spec unblocked.
      await side.begin(async (probe) => {
        sharable = (
          await probe<{ id: string }[]>`
            SELECT id FROM documents WHERE memex_id = ${memexId}::uuid FOR SHARE SKIP LOCKED`
        ).map((r) => r.id);
        keyShareable = (
          await probe<{ id: string }[]>`
            SELECT id FROM documents WHERE memex_id = ${memexId}::uuid FOR KEY SHARE SKIP LOCKED`
        ).map((r) => r.id);
      });
    } finally {
      await holder.release();
    }
    await apply;

    expect(sharable.sort()).toEqual([neighbourA, neighbourB].sort());
    expect(keyShareable.sort()).toEqual([spec, neighbourA, neighbourB].sort());
    expect(await scopeTags(memexId, spec, "phase")).toEqual(["phase::two"]);
    expect(await scopeTags(memexId, neighbourA, "phase")).toEqual(["phase::one"]);
  });

  it("an apply to a Spec outside the Memex is refused and writes nothing", async () => {
    tagAc(AC_32);
    const memexId = await freshMemex("s590nf");
    const foreignMemex = await freshMemex("s590nf2");
    const foreignSpec = await makeSpec(foreignMemex, "spec-1");
    const t = await getOrCreateTag(ctx, memexId, "milestone", "a");

    await expect(setTagOnDoc(ctx, memexId, foreignSpec, t)).rejects.toThrow(/not found/i);
    expect(await listDocTags(foreignMemex, foreignSpec)).toEqual([]);
  });
});

// spec-590 t-5 review (MEDIUM 2): a catalogue rename that moves a tag INTO a scope must
// not race an apply in that scope into leaving two values on one Spec. renameTag's own
// guard counts the Specs that would end up doubled, but read before the apply commits,
// that count is stale. Renames and applies in one Memex are serialised by an advisory
// lock (exclusive for a rename, shared for an apply), and an apply re-reads its tag's
// scope under that lock, so whichever goes first, the Spec ends with one value or the
// rename is refused.
describe("spec-590 ac-32: a rename into a scope and an apply in it serialise", () => {
  async function fixture(label: string) {
    const memexId = await freshMemex(label);
    const spec = await makeSpec(memexId, "spec-1");
    const x = await getOrCreateTag(ctx, memexId, "foo", "x");
    const a = await getOrCreateTag(ctx, memexId, "milestone", "a");
    return { memexId, spec, x, a };
  }

  it("rename first: the apply waits, then its clear sees the renamed tag and drops it", async () => {
    tagAc(AC_32);
    const { memexId, spec, x, a } = await fixture("s590rn1");
    await setTagOnDoc(ctx, memexId, spec, x);

    // Pause the rename at its UPDATE, after its guard has counted (nothing to refuse yet).
    const holder = await holdLock((c) => c`SELECT id FROM tags WHERE id = ${x.id}::uuid FOR UPDATE`);
    let rename = track(Promise.resolve<unknown>(null));
    let apply = track(Promise.resolve<unknown>(null));
    try {
      rename = track(renameTag(ctx, memexId, x.id, "milestone", "x"));
      await waitForBlocked(holder.pid, 1);
      apply = track(setTagOnDoc(ctx, memexId, spec, a));
      // Either the apply queues behind the rename, or (without serialisation) it
      // finishes while the rename is still open; both are judged by the outcome.
      await waitForBlocked(holder.pid, 2, apply.settled);
    } finally {
      await holder.release();
    }
    await rename.promise;
    await apply.promise;

    expect(await scopeTags(memexId, spec, "milestone")).toEqual(["milestone::a"]);
  });

  it("apply first: the rename waits, then its guard sees both values and refuses", async () => {
    tagAc(AC_32);
    const { memexId, spec, x, a } = await fixture("s590rn2");
    await setTagOnDoc(ctx, memexId, spec, x);

    // Pause the apply at its insert (its FK check on the applied tag), after its clear.
    const holder = await holdLock((c) => c`SELECT id FROM tags WHERE id = ${a.id}::uuid FOR UPDATE`);
    let apply = track(Promise.resolve<unknown>(null));
    let rename = track(Promise.resolve<unknown>(null));
    try {
      apply = track(setTagOnDoc(ctx, memexId, spec, a));
      await waitForBlocked(holder.pid, 1);
      rename = track(renameTag(ctx, memexId, x.id, "milestone", "x"));
      await waitForBlocked(holder.pid, 2, rename.settled);
    } finally {
      await holder.release();
    }
    await apply.promise;
    const outcome = await rename.promise.then(
      () => "renamed",
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );

    expect(outcome).toMatch(/two "milestone" values/);
    expect(await scopeTags(memexId, spec, "milestone")).toEqual(["milestone::a"]);
    expect((await listDocTags(memexId, spec)).map(formatTag).sort()).toEqual(["foo::x", "milestone::a"]);
  });

  it("applying the tag being renamed: the apply clears by the tag's scope as committed, not as it was read", async () => {
    tagAc(AC_32);
    const { memexId, spec, x, a } = await fixture("s590rn3");
    await setTagOnDoc(ctx, memexId, spec, a);

    // The apply holds a Tag object read as foo::x; the rename moves it into milestone.
    const holder = await holdLock((c) => c`SELECT id FROM tags WHERE id = ${x.id}::uuid FOR UPDATE`);
    let rename = track(Promise.resolve<unknown>(null));
    let apply = track(Promise.resolve<unknown>(null));
    try {
      rename = track(renameTag(ctx, memexId, x.id, "milestone", "x"));
      await waitForBlocked(holder.pid, 1);
      apply = track(setTagOnDoc(ctx, memexId, spec, x));
      await waitForBlocked(holder.pid, 2, apply.settled);
    } finally {
      await holder.release();
    }
    await rename.promise;
    await apply.promise;

    expect(await scopeTags(memexId, spec, "milestone")).toEqual(["milestone::x"]);
  });
});
