// spec-590 t-6 — test-only fixtures for the milestone write tests: a Memex with
// Milestones switched on, users in (and out of) its org, Specs on the board and tags in
// the milestone tag group. Every tenant-table insert runs under the Memex's own RLS
// context, so the same fixtures serve the owner suite and the restricted-role suite.
// Never imported by production code.

import { eq, inArray } from "drizzle-orm";
import { boardSeedKey } from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { documentTags, documents, memexes, orgMemberships, tags, users } from "../../../db/schema.js";
import { getOrgIdForMemex } from "../../memexes.js";
import { makeTestMemex } from "../../test-helpers.js";

const runId = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;
let seq = 0;

export interface MilestoneFixtureMemex {
  readonly memexId: string;
  readonly orgId: string;
  /** An active org member who acts in the tests (the ctx actor and the owner). */
  readonly actor: { readonly id: string; readonly name: string };
  /** A second active org member. */
  readonly member: { readonly id: string; readonly name: string };
  /** A user with no membership in this Memex's org. */
  readonly outsider: { readonly id: string; readonly name: string };
}

const createdMemexes: string[] = [];
const createdUsers: string[] = [];

async function newUser(label: string): Promise<{ id: string; name: string }> {
  seq += 1;
  const name = `Fixture ${label} ${seq}`;
  const [row] = await db
    .insert(users)
    .values({ email: `ms-writes-${label}-${runId}-${seq}@example.com`, name })
    .returning({ id: users.id });
  createdUsers.push(row.id);
  return { id: row.id, name };
}

/** A Memex with Milestones on (unless `enabled` is false) and three users. */
export async function seedMilestoneMemex(
  prefix: string,
  opts: { enabled?: boolean } = {},
): Promise<MilestoneFixtureMemex> {
  const memexId = await makeTestMemex(prefix);
  createdMemexes.push(memexId);
  if (opts.enabled !== false) {
    await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, memexId));
  }
  const orgId = await getOrgIdForMemex(memexId);
  if (!orgId) throw new Error("fixture memex has no org");
  const actor = await newUser("actor");
  const member = await newUser("member");
  const outsider = await newUser("outsider");
  await db.insert(orgMemberships).values([
    { userId: actor.id, orgId, role: "member" },
    { userId: member.id, orgId, role: "member" },
  ]);
  return { memexId, orgId, actor, member, outsider };
}

export interface FixtureSpec {
  readonly id: string;
  readonly handle: string;
}

/** A Spec on the Memex's board, in the given phase (`done` stamps status_changed_at). */
export async function seedSpec(
  memexId: string,
  opts: { status?: string; doneAt?: Date } = {},
): Promise<FixtureSpec> {
  seq += 1;
  const handle = `spec-${seq}`;
  const [row] = await runWithMemexId(memexId, async () =>
    db
      .insert(documents)
      .values({
        memexId,
        handle,
        title: `fixture ${handle}`,
        docType: "spec",
        status: opts.status ?? "build",
        boardKey: boardSeedKey(seq),
        ...(opts.doneAt ? { statusChangedAt: opts.doneAt } : {}),
      })
      .returning({ id: documents.id, handle: documents.handle }),
  );
  return row;
}

/** A tag in `scope` (the milestone tag group by default). */
export async function seedTag(memexId: string, value: string, scope = "milestone"): Promise<string> {
  const [row] = await runWithMemexId(memexId, async () =>
    db.insert(tags).values({ memexId, scope, value }).returning({ id: tags.id }),
  );
  return row.id;
}

/** Link a tag to Specs directly (fixture setup, not the tag service under test). */
export async function linkTag(memexId: string, tagId: string, specIds: readonly string[]): Promise<void> {
  if (specIds.length === 0) return;
  await runWithMemexId(memexId, async () =>
    db.insert(documentTags).values(specIds.map((docId) => ({ memexId, docId, tagId }))),
  );
}

/** Drop every Memex and user this file created. Memex deletes cascade to their rows. */
export async function cleanupMilestoneFixtures(): Promise<void> {
  if (createdMemexes.length) {
    await db.delete(memexes).where(inArray(memexes.id, createdMemexes)).catch(() => {});
  }
  if (createdUsers.length) {
    await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
  }
}
