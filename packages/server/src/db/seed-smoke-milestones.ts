// spec-591 t-15 — the milestone fixture the post-deploy smoke reads and writes
// (__smoke__/milestones.spec-591.smoke.test.ts), provisioned by seed-smoke.ts in the
// throwaway smoke Memex. Idempotent by title, as the spec-533 probe Spec is: re-running
// creates nothing that already exists, and finishes a half-made fixture.
//
//   1. Milestones switched on for the Memex.
//   2. SMOKE_MILESTONE_TITLE, left in Plan: one milestone AC and one member Spec. The
//      smoke sets that Spec as the AC's covering Spec (`milestone ac` with `covers`).
//   3. SMOKE_DONE_MILESTONE_TITLE, taken to Done through the real stage machine (Start,
//      Sign off, accept its AC, its member Spec Done, Mark done), so the smoke's Done
//      list has a line it can name.
//   4. SMOKE_STARTED_MILESTONE_TITLE (spec-592 t-12), Started (In progress) with one member
//      Spec, for milestones.spec-592.smoke.test.ts: the smoke pauses and unpauses it and
//      reads its burn-up, which only a started milestone has. Left unpaused: a smoke run
//      cut short between its pause and its unpause is put right by the next seed.
//      spec-593 t-7: the smoke also takes its member Spec out and back, giving each change
//      a reason, so it ends with nothing needing one. A run cut short in between is put
//      right here too: the Spec is tagged again, and whatever still needs a reason on this
//      milestone is given the fixed reset reason, so the next run starts from zero.
//      spec-608 t-10: it also carries one need section, SMOKE_NEED_TITLE, which
//      milestones.spec-608.smoke.test.ts edits after Start and answers by its section. Added
//      to an already-started fixture, the add is itself a change needing a reason, which the
//      reset below answers, so the smoke still starts from zero.
//   5. SMOKE_ARCHIVE_MILESTONE_TITLE (spec-599 t-6), in Plan with no Specs, and the flat tag
//      SMOKE_ARCHIVE_TAG, which no milestone holds and no Spec carries. The spec-599 smoke
//      archives and restores each; either one a run cut short left archived is restored
//      here with the fixed reset reason, so the next run starts from both live.
//
// Every write goes through the services a person's acts use (std-8), as the smoke user.
// Imported by seed-smoke.ts and its integration test only; never by the server.

import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { db, runWithMemexId } from "./connection.js";
import { MILESTONE_OWN_SECTION_TYPE } from "@memex/shared";
import { docSections, documentTags, documents, memexes, milestoneAcs, milestones, tags } from "./schema.js";
import { applyMilestoneSettings } from "../services/memexes.js";
import { createDocDraft, updateDocStatus } from "../services/documents.js";
import { applyTagString, createTag, findTagCI, restoreTag } from "../services/tags.js";
import type { RequestCtx } from "../services/mutate.js";
import {
  addMilestoneAc,
  addMilestoneSection,
  addScopeChangeReason,
  changeMilestoneStage,
  createMilestone,
  readPendingReasons,
  restoreMilestone,
  setMilestoneAcAcceptance,
  startMilestone,
  unpauseMilestone,
  updateMilestone,
} from "../services/milestones/index.js";
import {
  SMOKE_ARCHIVE_MILESTONE_TITLE,
  SMOKE_ARCHIVE_TAG,
  SMOKE_DONE_MILESTONE_TITLE,
  SMOKE_MILESTONE_TITLE,
  SMOKE_NEED_TEXTS,
  SMOKE_NEED_TITLE,
  SMOKE_STARTED_MILESTONE_TITLE,
} from "../__smoke__/milestone-smoke-steps.js";

interface FixtureMilestone {
  readonly id: string;
  readonly handle: string;
  readonly stage: string;
  readonly tag: string;
}

export interface SmokeMilestonesSeeded {
  readonly live: { readonly handle: string };
  readonly done: { readonly handle: string };
  readonly started: { readonly handle: string };
  readonly archive: { readonly handle: string };
}

/** The live (not archived) milestone with this title, or null. */
async function milestoneByTitle(memexId: string, title: string): Promise<FixtureMilestone | null> {
  const [row] = await db
    .select({
      id: documents.id,
      handle: documents.handle,
      stage: milestones.stage,
      scope: tags.scope,
      value: tags.value,
    })
    .from(documents)
    .innerJoin(milestones, eq(milestones.documentId, documents.id))
    .innerJoin(tags, eq(tags.id, milestones.tagId))
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "milestone"),
        eq(documents.title, title),
        isNull(documents.archivedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  return { id: row.id, handle: row.handle, stage: row.stage, tag: row.scope ? `${row.scope}::${row.value}` : row.value };
}

/** Find the milestone by title, or create it bound to a tag named after `tagValue`. */
async function ensureMilestone(
  ctx: RequestCtx,
  memexId: string,
  ownerUserId: string,
  title: string,
  tagValue: string,
): Promise<FixtureMilestone> {
  const found = await milestoneByTitle(memexId, title);
  if (found) return found;
  // A tag left by an earlier, archived fixture is reused rather than refused as taken.
  const [existing] = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.memexId, memexId), eq(tags.value, tagValue)))
    .limit(1);
  await createMilestone(ctx, memexId, {
    title,
    ownerUserId,
    tag: existing ? { kind: "existing", tagId: existing.id } : { kind: "new", value: tagValue },
  });
  return (await milestoneByTitle(memexId, title)) as FixtureMilestone;
}

/** One milestone AC, added when the milestone has none. */
async function ensureAc(ctx: RequestCtx, memexId: string, m: FixtureMilestone, statement: string): Promise<void> {
  // spec-608 dec-2: a removed AC counts nowhere, so it is not one the milestone has.
  const [ac] = await db
    .select({ seq: milestoneAcs.seq })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.status, "active")))
    .limit(1);
  if (!ac) await addMilestoneAc(ctx, memexId, m.handle, statement);
}

/** One member Spec (found by title, else drafted), carrying the milestone's tag. Returns its id. */
async function ensureMember(
  ctx: RequestCtx,
  memexId: string,
  userId: string,
  m: FixtureMilestone,
  title: string,
): Promise<string> {
  const [found] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(eq(documents.memexId, memexId), eq(documents.docType, "spec"), eq(documents.title, title), isNull(documents.archivedAt)),
    )
    .limit(1);
  const specId =
    found?.id ??
    (
      await createDocDraft(
        memexId,
        title,
        "A member Spec of a post-deploy smoke milestone (spec-591). Nothing here is real work.",
        "spec",
        undefined,
        undefined,
        userId,
      )
    ).id;
  const [linked] = await db
    .select({ docId: documentTags.docId })
    .from(documentTags)
    .innerJoin(milestones, eq(milestones.tagId, documentTags.tagId))
    .where(and(eq(documentTags.docId, specId), eq(milestones.documentId, m.id)))
    .limit(1);
  if (!linked) await applyTagString(ctx, memexId, specId, m.tag, userId);
  return specId;
}

/**
 * spec-608 t-10: the need section the smoke edits, added when the milestone has no live
 * section of that title. One section, ever: the smoke swaps its text, never adds another.
 */
async function ensureNeedSection(ctx: RequestCtx, memexId: string, m: FixtureMilestone): Promise<void> {
  const [found] = await db
    .select({ id: docSections.id })
    .from(docSections)
    .where(
      and(
        eq(docSections.memexId, memexId),
        eq(docSections.docId, m.id),
        eq(docSections.title, SMOKE_NEED_TITLE),
        ne(docSections.status, "deleted"),
      ),
    )
    .limit(1);
  if (found) return;
  await addMilestoneSection(ctx, memexId, m.handle, {
    sectionType: MILESTONE_OWN_SECTION_TYPE,
    title: SMOKE_NEED_TITLE,
    content: SMOKE_NEED_TEXTS[0],
  });
}

/** Take the Done fixture from wherever it stands to Done, through the real moves. */
async function driveToDone(ctx: RequestCtx, memexId: string, m: FixtureMilestone, memberId: string): Promise<void> {
  let stage = m.stage;
  if (stage === "plan") {
    await updateMilestone(ctx, memexId, m.handle, { targetDate: "2030-12-31" });
    await startMilestone(ctx, memexId, m.handle);
    stage = "in_progress";
  }
  if (stage === "in_progress") {
    await changeMilestoneStage(ctx, memexId, m.handle, "sign_off");
    stage = "sign_off";
  }
  if (stage !== "sign_off") return; // already Done
  const [spec] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, memberId));
  if (spec?.status !== "done") await updateDocStatus(memexId, memberId, "done", { ctx });
  const pending = await db
    .select({ seq: milestoneAcs.seq })
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.status, "active"), isNull(milestoneAcs.acceptedAt)));
  for (const { seq } of pending) {
    await setMilestoneAcAcceptance(ctx, memexId, m.handle, seq, { kind: "accept" });
  }
  await changeMilestoneStage(ctx, memexId, m.handle, "done");
}

/** The reason the seed gives a change a cut-short smoke left without one (spec-593 t-7). */
const RESET_REASON = "Smoke fixture reset: a smoke run stopped before it gave this change its reason";

/**
 * Take the started fixture to In progress (it stays there), end a pause a cut-short smoke
 * left, and answer any change on it still needing a reason (the member Spec's leave, or
 * the rejoin ensureMember just wrote putting it back), so the smoke starts from zero.
 */
async function ensureStarted(ctx: RequestCtx, memexId: string, m: FixtureMilestone): Promise<void> {
  if (m.stage === "plan") {
    await updateMilestone(ctx, memexId, m.handle, { targetDate: "2030-12-31" });
    await startMilestone(ctx, memexId, m.handle);
  }
  const [doc] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, m.id));
  if (doc?.pausedAt) {
    await unpauseMilestone(memexId, m.handle, { reason: "Smoke fixture reset: a smoke run stopped while it was paused" }, {
      ...ctx,
      channel: "rest_ui",
    });
  }
  const pending = (await readPendingReasons(memexId, [m.id])).get(m.id) ?? [];
  for (const change of pending) {
    await addScopeChangeReason(ctx, memexId, m.handle, change.eventId, RESET_REASON);
  }
}

/**
 * Provision the milestone smoke fixture in `memexId`, acting as `userId` (the Memex's
 * owner, so the milestones' owner is a member). The acts are the page's, so the
 * channel is rest_ui: acceptance is people-only (dec-5) and refused on any other.
 */
export async function seedSmokeMilestones(memexId: string, userId: string): Promise<SmokeMilestonesSeeded> {
  const ctx: RequestCtx = { actorUserId: userId, channel: "rest_ui" };
  return runWithMemexId(memexId, async () => {
    const [memex] = await db.select({ on: memexes.milestonesEnabled }).from(memexes).where(eq(memexes.id, memexId));
    if (!memex?.on) await applyMilestoneSettings(memexId, { milestonesEnabled: true }, ctx);

    const live = await ensureMilestone(ctx, memexId, userId, SMOKE_MILESTONE_TITLE, "smoke-591-live");
    await ensureAc(ctx, memexId, live, "The post-deploy smoke can set this AC's covering Spec");
    await ensureMember(ctx, memexId, userId, live, "Smoke milestone member (spec-591)");

    const done = await ensureMilestone(ctx, memexId, userId, SMOKE_DONE_MILESTONE_TITLE, "smoke-591-done");
    if (done.stage !== "done") {
      await ensureAc(ctx, memexId, done, "The post-deploy smoke finds this milestone in the Done list");
      const memberId = await ensureMember(ctx, memexId, userId, done, "Smoke Done milestone member (spec-591)");
      await driveToDone(ctx, memexId, done, memberId);
    }

    const started = await ensureMilestone(ctx, memexId, userId, SMOKE_STARTED_MILESTONE_TITLE, "smoke-592-started");
    await ensureMember(ctx, memexId, userId, started, "Smoke started milestone member (spec-592)");
    await ensureNeedSection(ctx, memexId, started);
    await ensureStarted(ctx, memexId, started);

    await restoreArchivedFixture(ctx, memexId, SMOKE_ARCHIVE_MILESTONE_TITLE);
    const archive = await ensureMilestone(ctx, memexId, userId, SMOKE_ARCHIVE_MILESTONE_TITLE, "smoke-599-archive");
    await ensureLiveTag(ctx, memexId, SMOKE_ARCHIVE_TAG);

    return {
      live: { handle: live.handle },
      done: { handle: done.handle },
      started: { handle: started.handle },
      archive: { handle: archive.handle },
    };
  });
}

/** The reason the seed restores a fixture a cut-short spec-599 smoke left archived. */
const ARCHIVE_RESET_REASON = "Smoke fixture reset: a smoke run stopped before it restored this milestone";

/**
 * spec-599 t-6: restore the milestone titled `title` when a run cut short left it archived
 * (and none live has that title), so ensureMilestone finds it rather than making a second
 * one, whose tag would clash with the archived one's.
 */
async function restoreArchivedFixture(ctx: RequestCtx, memexId: string, title: string): Promise<void> {
  if (await milestoneByTitle(memexId, title)) return;
  const [archived] = await db
    .select({ handle: documents.handle })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "milestone"),
        eq(documents.title, title),
        isNotNull(documents.archivedAt),
      ),
    )
    .limit(1);
  if (archived) await restoreMilestone(ctx, memexId, archived.handle, ARCHIVE_RESET_REASON);
}

/** spec-599 t-6: the flat tag `value`, created when absent and restored when archived (idempotent). */
async function ensureLiveTag(ctx: RequestCtx, memexId: string, value: string): Promise<void> {
  const found = await findTagCI(memexId, null, value);
  if (!found) {
    await createTag(ctx, memexId, null, value);
    return;
  }
  if (found.archivedAt !== null) await restoreTag(ctx, memexId, found.id);
}
