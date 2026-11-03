// spec-599 t-1 (review follow-up) — the tag archive's locks, proven deterministically with
// two connections (the spec-590 / spec-591 lock-test pattern): a side connection holds a
// transaction open at the exact point under test, the service call is started and seen to
// BLOCK behind it (pg_blocking_pids), then the side transaction commits and the outcome is
// asserted. No timing race decides a result.
//   (a) ac-11: an archive held open after its UPDATE blocks an apply of that tag (the apply
//       reads the tags row FOR SHARE); once the archive commits, the apply is refused and
//       links nothing.
//   (b) ac-8: an apply in flight (it holds the tags row FOR SHARE and has inserted its
//       link) blocks deleteTag (FOR UPDATE); once the apply commits, the delete counts its
//       link and refuses the tag as carried.
//   (c) ac-12: createTag losing its check-then-write race to a concurrent create is refused
//       as the pre-check would have: "already exists" for a live winner, the reserved-name
//       words for an archived one — never a raw unique violation.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  TAG_ARCHIVED_NAME_RESERVED_CODE,
  TAG_CARRIED_BY_SPECS_CODE,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { documentTags, tags } from "../db/schema.js";
import { ValidationError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";
import { createTag, deleteTag, setTagOnDoc } from "./tags.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

// The side connection runs as the owner (no RLS), like the suite's own fixtures.
const side = postgres(process.env.DATABASE_URL as string, { max: 2, idle_timeout: 5 });

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("tagarchlock");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await side.end({ timeout: 5 }).catch(() => {});
  await cleanupMilestoneFixtures();
});

type SideTx = postgres.ReservedSql;

/**
 * Run `open` in a side transaction, start `op` while it is held, wait until `op` blocks
 * behind it, then COMMIT the side transaction and return `op`'s settled outcome.
 */
async function behindSideTx<T>(
  open: (conn: SideTx) => Promise<void>,
  op: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const conn = await side.reserve();
  let pending: Promise<T> | null = null;
  try {
    await conn`BEGIN`;
    await open(conn);
    const [{ pid }] = await conn<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    pending = op();
    pending.catch(() => {});
    await waitForBlocked(pid);
    await conn`COMMIT`;
  } catch (err) {
    await conn`ROLLBACK`.catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
  return pending!.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

async function waitForBlocked(holderPid: number, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rows = await side<{ blockers: number[] }[]>`
      SELECT pg_blocking_pids(pid) AS blockers
        FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
    `;
    if (rows.some((r) => r.blockers.includes(holderPid))) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitForBlocked: nothing blocked behind ${holderPid} after ${timeoutMs}ms`);
}

function refusalOf(outcome: { ok: true } | { ok: false; error: unknown }): ValidationError {
  expect(outcome.ok, "expected a refusal").toBe(false);
  const err = (outcome as { error: unknown }).error;
  expect(err).toBeInstanceOf(ValidationError);
  return err as ValidationError;
}

async function linksOf(tagId: string) {
  return db.select().from(documentTags).where(eq(documentTags.tagId, tagId));
}

describe("ac-11: an archive and an apply of one tag queue on the tags row", () => {
  it("an apply blocked behind an open archive is refused once it commits, and links nothing", async () => {
    tagAc(AC(11));
    const spec = await seedSpec(fx.memexId);
    const tagId = await seedTag(fx.memexId, `lock-archive-${++seq}`, "area");
    const [tag] = await db.select().from(tags).where(eq(tags.id, tagId));

    const outcome = await behindSideTx(
      async (conn) => {
        // The archive step's own write, held open (services/tag-archive.ts).
        await conn`UPDATE tags SET archived_at = now(), archived_by_name = 'Side archiver' WHERE id = ${tagId}::uuid`;
      },
      () => setTagOnDoc(ctx, fx.memexId, spec.id, tag!),
    );

    const err = refusalOf(outcome);
    expect(err.code).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
    expect(await linksOf(tagId)).toHaveLength(0);
  });
});

describe("ac-8: an apply in flight and a delete of its tag queue on the tags row", () => {
  it("deleteTag blocked behind an open apply counts its link once it commits, and refuses as carried", async () => {
    tagAc(AC(8));
    const spec = await seedSpec(fx.memexId);
    const tagId = await seedTag(fx.memexId, `lock-delete-${++seq}`, "area");

    const outcome = await behindSideTx(
      async (conn) => {
        // An apply's tag-row read and its link insert (services/tags.ts setTagOnDoc), held open.
        await conn`SELECT id FROM tags WHERE id = ${tagId}::uuid FOR SHARE`;
        await conn`INSERT INTO document_tags (memex_id, document_id, tag_id) VALUES (${fx.memexId}::uuid, ${spec.id}::uuid, ${tagId}::uuid)`;
      },
      () => deleteTag(ctx, fx.memexId, tagId),
    );

    const err = refusalOf(outcome);
    expect(err.code).toBe(TAG_CARRIED_BY_SPECS_CODE);
    expect(err.message).toContain("1 Spec carries it");
    expect(await db.select().from(tags).where(eq(tags.id, tagId))).toHaveLength(1);
    expect(await linksOf(tagId)).toHaveLength(1);
  });
});

describe("ac-12: createTag losing its race to a concurrent create", () => {
  async function racedCreate(archivedWinner: boolean) {
    const value = `lock-race-${++seq}`;
    // The winner's INSERT is uncommitted, so createTag's pre-check cannot see it; its own
    // INSERT then waits on the unique index and fails once the winner commits.
    const outcome = await behindSideTx(
      async (conn) => {
        await conn`
          INSERT INTO tags (memex_id, scope, value, archived_at, archived_by_name)
          VALUES (${fx.memexId}::uuid, 'area', ${value},
                  ${archivedWinner ? new Date() : null}, ${archivedWinner ? "Side archiver" : null})`;
      },
      () => createTag(ctx, fx.memexId, "AREA", value.toUpperCase()),
    );
    return { value, err: refusalOf(outcome) };
  }

  it("a live winner: refused as a duplicate naming it", async () => {
    tagAc(AC(12));
    const { value, err } = await racedCreate(false);
    expect(err.message).toBe(`A tag named "area::${value}" already exists`);
  });

  it("an archived winner: refused with the reserved-name words", async () => {
    tagAc(AC(12));
    const { err } = await racedCreate(true);
    expect(err.message).toBe("An archived tag has this name: restore it or choose another.");
    expect(err.code).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
  });
});
