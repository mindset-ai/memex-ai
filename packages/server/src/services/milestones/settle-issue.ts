// spec-591 t-4 — settling an open issue at sign-off (dec-12, dec-1): won't fix, a task on
// the issue's own Spec, or a new Spec. Only issues on member Specs in Build, Verify or
// Done are settled here: a Spec that hasn't started is moved or dropped as a leftover,
// and its issues go with it (s-2).
//
// EXISTING WRITE PATHS, IN STEPS. Each act calls the issue / document / tag services as
// they stand, with the caller's RequestCtx (std-8, std-32), and records `issue_settled`
// (dec-8) in the milestone's history in its own small transaction, under the milestone's
// row lock. Nothing here makes those services share a transaction (dec-1, dec-12: no
// refactor of the status path or of Spec creation). So the first write commits, and every
// step after it runs behind afterCommit (std-53 cl-1): a failed step logs the original
// error object (cl-8) and the reply is a SUCCESS with a warning that states the outcome
// first, forbids the retry and names the repair (cl-2..cl-5). The words are in
// settle-issue-words.ts.
// - Won't fix: updateIssueStatus(…, 'wont_fix', ctx, {resolutionReason}) commits; then
//   issue_settled.
// - Task, Spec in Build or Verify: convertIssueToTask commits (the Spec is not moved —
//   dec-1); then issue_settled.
// - Task, Spec Done: refused unless the person chose "Reopen and add task", with a
//   reason. Then updateDocStatus(done → build, {reason}) commits its spec_reopened row;
//   then convertIssueToTask; then issue_settled.
// - New Spec: promoteToSpec commits a new Spec (in Specify) parented to the issue's Spec; then the
//   destination's tag (setTagOnDoc: spec_joined and placement); then markIssuePromoted;
//   then issue_settled, which says whether the tag went on and the issue was linked.
//   Known debt, not this Spec's to fix (dec-12: no refactor of Spec creation):
//   promoteToSpec itself commits twice (createDocDraft, then the parent link) with nothing
//   guarding the second, so a failure there still surfaces as an error over a Spec that
//   exists.
//
// CONCURRENCY. Two people may settle one issue at once (dec-5). Every issue write here
// passes expectedStatus 'open' (convertIssueToTask always requires it), so the loser's
// first write is refused with a 409; when the loser's issue write comes after a commit,
// the warning says the issue was settled elsewhere and names that repair. A settle may
// also race Mark done: the history row is written under the milestone's lock all the same
// (the act happened), and the reply warns when the milestone is Done by then. Mark done
// does not lock member Spec rows to prevent it: with the tag path's order (Spec row, then
// tag scope) that would deadlock (std-39 cl-2).
//
// Conversions take no reason: the task or Spec, and its ACs, say why (dec-12). A paused
// Spec is settled like any other and its pause is left in place (dec-11). Anyone with
// write access settles (dec-5); the history names who did. Every input and every refusal
// is checked before the first write (std-53 cl-9).

import { and, eq, isNull } from "drizzle-orm";
import { ISSUE_RESOLUTION_REASON_MAX } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { issues, milestoneEvents, type MilestoneStage } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { afterCommit } from "../after-commit.js";
import { forwardBrand, mutate, type Mutated, type RequestCtx } from "../mutate.js";
import {
  PLAIN_TEXT_CONTROL_CHARS,
  convertIssueToTask,
  markIssuePromoted,
  updateIssueStatus,
  type ConvertIssueToTaskResult,
} from "../issues.js";
import { promoteToSpec, updateDocStatus } from "../documents.js";
import { ReopenNeedsReasonError } from "../spec-reopen.js";
import { latestPauseByDoc } from "../spec-pause.js";
import { setTagOnDoc } from "../tags.js";
import type { MilestoneHead } from "./membership.js";
import {
  actFields,
  actKey,
  memberSpec,
  openDestination,
  signOffMilestone,
  type MemberSpec,
} from "./leftovers.js";
import { assertFromMilestonePage } from "./ac-write-context.js";
import { requiredReason } from "./input.js";
import { ISSUE_PHASES } from "./stage-reads.js";
import { assertMilestonesEnabled } from "./switch.js";
import { eventRow, lockMilestone, resolveWriteActor, type WriteActor } from "./write-context.js";
import {
  doneMeanwhileWarning,
  newSpecWarning,
  outcomeLine,
  pauseNote,
  recordLostWarning,
  reopenedNotConvertedWarning,
  verifyNote,
} from "./settle-issue-words.js";

const ISSUE_STATUS_WORDS: Record<string, string> = {
  converted: "converted",
  resolved: "resolved",
  wont_fix: "won't fix",
};

/** An issue as sign-off names it: by the Spec it is on and its handle there. */
export interface IssueRef {
  readonly spec: string;
  readonly issue: string;
}

/** Won't fix (with its required reason), a task, or a new Spec in a milestone. */
export type IssueAct =
  | { readonly wontFix: { readonly reason: string } }
  | { readonly task: { readonly title?: string; readonly reopen?: { readonly reason: string } } }
  | { readonly spec: { readonly title: string; readonly milestone: string } };

export interface IssueSettled {
  readonly outcome: "wont_fix" | "task" | "spec";
  /** The milestone being signed off. */
  readonly milestone: string;
  readonly issue: string;
  /** The issue's Spec as the act left it (phase after a reopen; its pause untouched). */
  readonly onSpec: { readonly handle: string; readonly phase: string; readonly paused: boolean };
  /** The task it became (t-N), null otherwise or when that step did not happen. */
  readonly task: string | null;
  /** The task's verifying AC (ac-N). */
  readonly ac: string | null;
  /** The new Spec it became (spec-N). */
  readonly spec: string | null;
  /** True when "Reopen and add task" reopened the Spec. */
  readonly reopened: boolean;
  /** Facts about the act for the dialog, server-written (dec-1's Verify note, dec-11's pause). */
  readonly notes: readonly string[];
  /** std-53: the act stands, but a step after its commit failed, or Mark done landed first. */
  readonly warnings?: readonly string[];
}

type ParsedAct =
  | { readonly kind: "wont_fix"; readonly reason: string }
  | { readonly kind: "task"; readonly title: string | undefined; readonly reopenReason: string | null }
  | { readonly kind: "spec"; readonly title: string; readonly milestone: unknown };

function cleanTitle(raw: unknown, what: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) throw new ValidationError(`${what} needs a title`);
  const title = raw.trim();
  if (PLAIN_TEXT_CONTROL_CHARS.test(title)) throw new ValidationError(`${what}'s title must be plain text`);
  return title;
}

/**
 * "Reopen and add task": the reopen's reason, refused like the platform's reopen when
 * blank (REOPEN_NEEDS_REASON). No length cap beyond the one updateDocStatus applies (it
 * has none), so sign-off accepts any reason the Spec's own Reopen does (std-50).
 */
function reopenReason(raw: unknown): string | null {
  if (raw === undefined) return null;
  const fields = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const reason = typeof fields.reason === "string" ? fields.reason.trim() : "";
  if (reason.length === 0) {
    throw new ReopenNeedsReasonError("Reopening a Done Spec needs a reason: say why it is reopened.");
  }
  if (PLAIN_TEXT_CONTROL_CHARS.test(reason)) throw new ValidationError("The reopen reason must be plain text");
  return reason;
}

function parseIssueAct(act: unknown): ParsedAct {
  const key = actKey(act, ["wontFix", "task", "spec"] as const, "Settling an issue");
  const fields = actFields(act, key);
  if (key === "wontFix") {
    return { kind: "wont_fix", reason: requiredReason(fields.reason, "Won't fix", ISSUE_RESOLUTION_REASON_MAX) };
  }
  if (key === "task") {
    const title = fields.title === undefined ? undefined : cleanTitle(fields.title, "The task");
    return { kind: "task", title, reopenReason: reopenReason(fields.reopen) };
  }
  return { kind: "spec", title: cleanTitle(fields.title, "The new Spec"), milestone: fields.milestone };
}

interface OpenIssue {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly body: string;
}

/** The open issue `ref.issue` names on `spec`; not found or refused otherwise. */
async function openIssueOn(memexId: string, spec: MemberSpec, handle: unknown): Promise<OpenIssue> {
  const m = typeof handle === "string" ? /^issue-([1-9][0-9]*)$/.exec(handle) : null;
  if (!m) throw new ValidationError("Name the issue by its handle, issue-N");
  const [row] = await db
    .select({ id: issues.id, seq: issues.seq, title: issues.title, body: issues.body, status: issues.status })
    .from(issues)
    .where(
      and(
        eq(issues.memexId, memexId),
        eq(issues.docId, spec.id),
        eq(issues.seq, Number(m[1])),
        isNull(issues.retiredAtVersion),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError(`${handle} not found on ${spec.handle}`);
  if (row.status !== "open") {
    throw new ValidationError(
      `${handle} is ${ISSUE_STATUS_WORDS[row.status] ?? row.status}; only an open issue is settled at sign-off.`,
    );
  }
  return { id: row.id, handle: `issue-${row.seq}`, title: row.title, body: row.body };
}

function assertSettledPhase(spec: MemberSpec): void {
  // The one phase list sign-off lists issues by (std-50), so what it lists is what it settles.
  if (ISSUE_PHASES.includes(spec.status)) return;
  throw new ValidationError(
    `${spec.handle} is in ${spec.status}. Sign-off settles issues only on Specs in Build, Verify or Done; ` +
      "a Spec that hasn't started is moved or dropped as a leftover, and its issues go with it.",
  );
}

/** dec-8's issue_settled row: what became of the issue, on the Spec it was on. */
type Settlement =
  | { readonly issue: string; readonly action: "wont_fix" }
  | { readonly issue: string; readonly action: "task"; readonly task: string }
  | {
      readonly issue: string;
      readonly action: "spec";
      readonly spec: string;
      /** The destination chosen, and whether its tag really went on. */
      readonly milestone: string;
      readonly tagged: boolean;
      /** Whether the issue was marked converted with promoted_doc_id. */
      readonly linked: boolean;
    };

interface Recorded {
  readonly id: string;
  readonly handle: string;
  /** The milestone's stage under its lock, when the row went in. */
  readonly stage: MilestoneStage;
}

/**
 * Record `settlement` in milestone `handle`'s history, under its row lock (dec-8). The row
 * is written whatever the stage by then (the act happened); the stage comes back so the
 * reply can say Mark done landed first.
 */
async function recordIssueSettled(
  ctx: RequestCtx,
  actor: WriteActor,
  memexId: string,
  handle: string,
  onSpec: MemberSpec,
  settlement: Settlement,
  reason: string | null,
): Promise<Mutated<Recorded>> {
  return mutate(
    ctx,
    (r: Recorded) => ({
      memexId,
      docId: r.id,
      entity: "milestone",
      action: "updated",
      payload: { handle: r.handle, issue: settlement.issue, settled: settlement.action },
    }),
    () =>
      db.transaction(async (tx): Promise<Recorded> => {
        const m = await lockMilestone(tx, memexId, handle);
        await tx
          .insert(milestoneEvents)
          .values(eventRow(memexId, m, actor, "issue_settled", { to: settlement, reason, spec: onSpec }));
        return { id: m.id, handle: m.handle, stage: m.stage };
      }),
  );
}

// ── The acts ─────────────────────────────────────────────────────────────────────

interface ActScope {
  readonly ctx: RequestCtx;
  readonly actor: WriteActor;
  readonly memexId: string;
  readonly milestone: MilestoneHead;
  readonly spec: MemberSpec;
  readonly issue: OpenIssue;
  /** dec-11: the Spec's pause, read before any write, for the pause note. */
  readonly pause: { readonly reason: string; readonly byName: string | null } | null;
}

function reply(
  scope: ActScope,
  outcome: IssueSettled["outcome"],
  fields: Partial<Pick<IssueSettled, "task" | "ac" | "spec" | "reopened">> & { phase?: string },
  warnings: readonly string[],
): IssueSettled {
  const phase = fields.phase ?? scope.spec.status;
  const paused = scope.spec.pausedAt !== null;
  const notes =
    outcome === "task"
      ? [
          ...(phase === "verify" ? [verifyNote(scope.spec.handle)] : []),
          ...(paused ? [pauseNote(scope.spec.handle, scope.pause)] : []),
        ]
      : [];
  return {
    outcome,
    milestone: scope.milestone.handle,
    issue: scope.issue.handle,
    onSpec: { handle: scope.spec.handle, phase, paused },
    task: fields.task ?? null,
    ac: fields.ac ?? null,
    spec: fields.spec ?? null,
    reopened: fields.reopened ?? false,
    notes,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/** The history row, behind afterCommit: whether it went in, and the stage it found. */
async function record(
  scope: ActScope,
  settlement: Settlement,
  reason: string | null,
): Promise<{ readonly ok: boolean; readonly stage: MilestoneStage | null }> {
  const { ctx, actor, memexId, milestone, spec } = scope;
  const recorded = await afterCommit(`sign-off ${milestone.handle}: issue_settled for ${scope.issue.handle}`, () =>
    recordIssueSettled(ctx, actor, memexId, milestone.handle, spec, settlement, reason),
  );
  return recorded.ok ? { ok: true, stage: recorded.value.stage } : { ok: false, stage: null };
}

/** The warning for a history row that was lost, or that landed after Mark done; none otherwise. */
function recordWarnings(
  scope: ActScope,
  outcome: string,
  recorded: { readonly ok: boolean; readonly stage: MilestoneStage | null },
  retry: string,
): string[] {
  if (!recorded.ok) return [recordLostWarning(outcome, scope.milestone.handle, retry)];
  if (recorded.stage === "done") return [doneMeanwhileWarning(outcome, scope.milestone.handle)];
  return [];
}

/**
 * After a step on the issue failed post-commit: is the issue still open? A no means it was
 * settled concurrently (the step's expected-status guard refused it), which changes the
 * repair. Unknown (the read failed too) reads as still open, the safer repair.
 */
async function settledElsewhere(scope: ActScope): Promise<boolean> {
  const read = await afterCommit(`sign-off ${scope.milestone.handle}: re-read ${scope.issue.handle}`, async () => {
    const [row] = await db.select({ status: issues.status }).from(issues).where(eq(issues.id, scope.issue.id)).limit(1);
    return row?.status ?? null;
  });
  return read.ok && read.value !== null && read.value !== "open";
}

async function settleWontFix(scope: ActScope, reason: string): Promise<Mutated<IssueSettled>> {
  const { ctx, memexId, spec, issue } = scope;
  // expectedStatus: an issue settled by someone else since the read is refused, not overwritten.
  const closed = await updateIssueStatus(memexId, issue.id, "wont_fix", ctx, {
    resolutionReason: reason,
    expectedStatus: "open",
  });
  const recorded = await record(scope, { issue: issue.handle, action: "wont_fix" }, reason);
  const outcome = outcomeLine({ kind: "wont_fix", issue: issue.handle, spec: spec.handle });
  const warnings = recordWarnings(scope, outcome, recorded, `Do not close ${issue.handle} again.`);
  return forwardBrand(closed, reply(scope, "wont_fix", {}, warnings));
}

function taskFields(converted: ConvertIssueToTaskResult): { task: string; ac: string } {
  return { task: `t-${converted.task.seq}`, ac: `ac-${converted.acSeq}` };
}

async function settleTaskInPlace(scope: ActScope, title: string | undefined): Promise<Mutated<IssueSettled>> {
  const { ctx, memexId, spec, issue } = scope;
  const converted = await convertIssueToTask(memexId, issue.id, ctx, { title });
  const made = taskFields(converted);
  const recorded = await record(scope, { issue: issue.handle, action: "task", task: made.task }, null);
  const outcome = outcomeLine({ kind: "task", issue: issue.handle, spec: spec.handle, task: made.task, reopened: false });
  const warnings = recordWarnings(scope, outcome, recorded, `Do not convert ${issue.handle} again.`);
  return forwardBrand(converted, reply(scope, "task", made, warnings));
}

async function settleTaskReopening(
  scope: ActScope,
  title: string | undefined,
  reason: string,
): Promise<Mutated<IssueSettled>> {
  const { ctx, memexId, milestone, spec, issue } = scope;
  // Re-read the stage just before the first write, so a Mark done since the early read
  // refuses the reopen rather than reopening a Spec of a Done milestone (it narrows the
  // window; the history row's own check covers what is left of it).
  await signOffMilestone(memexId, milestone.handle);
  // Step 1 commits the reopen and its spec_reopened row (expectedStatus: a Spec that left
  // Done since the read above is refused, not reopened twice).
  const reopened = await updateDocStatus(memexId, spec.id, "build", { ctx, reason, expectedStatus: "done" });
  const converted = await afterCommit(`sign-off ${milestone.handle}: convert ${issue.handle} after reopening ${spec.handle}`, () =>
    convertIssueToTask(memexId, issue.id, ctx, { title }),
  );
  if (!converted.ok) {
    const warning = reopenedNotConvertedWarning(issue.handle, spec.handle, await settledElsewhere(scope));
    return forwardBrand(reopened, reply(scope, "task", { reopened: true, phase: "build" }, [warning]));
  }
  const made = taskFields(converted.value);
  const recorded = await record(scope, { issue: issue.handle, action: "task", task: made.task }, null);
  const outcome = outcomeLine({ kind: "task", issue: issue.handle, spec: spec.handle, task: made.task, reopened: true });
  const warnings = recordWarnings(scope, outcome, recorded, `Do not reopen ${spec.handle} or convert ${issue.handle} again.`);
  return forwardBrand(reopened, reply(scope, "task", { ...made, reopened: true, phase: "build" }, warnings));
}

async function settleNewSpec(scope: ActScope, title: string, destination: MilestoneHead): Promise<Mutated<IssueSettled>> {
  const { ctx, memexId, milestone, spec, issue } = scope;
  const purpose =
    `Converted from ${issue.handle} ("${issue.title}") on ${spec.handle}, at sign-off of ${milestone.handle}.` +
    (issue.body.trim() ? `\n\n${issue.body.trim()}` : "");
  const child = await promoteToSpec(memexId, spec.id, title, purpose, ctx.actorUserId, ctx);

  const tagged = await afterCommit(`sign-off ${milestone.handle}: tag ${child.handle} to ${destination.handle}`, () =>
    setTagOnDoc(ctx, memexId, child.id, destination.tag, ctx.actorUserId ?? null),
  );
  const marked = await afterCommit(`sign-off ${milestone.handle}: mark ${issue.handle} promoted to ${child.handle}`, () =>
    markIssuePromoted(memexId, issue.id, child.id, ctx, { expectedStatus: "open" }),
  );
  // An issue another settle took in the meantime has its own history row; recording this
  // one too would claim a second outcome for it. Otherwise the row is written, saying
  // whether the tag went on and the issue was linked.
  const elsewhere = !marked.ok && (await settledElsewhere(scope));
  const recorded = elsewhere
    ? { ok: true, stage: null }
    : await record(
        scope,
        {
          issue: issue.handle,
          action: "spec",
          spec: child.handle,
          milestone: destination.handle,
          tagged: tagged.ok,
          linked: marked.ok,
        },
        null,
      );

  const warning = newSpecWarning(child.handle, issue.handle, spec.handle, milestone.handle, destination.handle, {
    tagged: tagged.ok,
    marked: marked.ok,
    settledElsewhere: elsewhere,
    recorded: recorded.ok,
  });
  const outcome = outcomeLine({ kind: "spec", issue: issue.handle, child: child.handle });
  const late = warning === null && recorded.stage === "done" ? doneMeanwhileWarning(outcome, milestone.handle) : null;
  const placement = tagged.ok ? (tagged.value?.placementWarning ?? null) : null;
  const warnings = [warning, late, placement].filter((w): w is string => w !== null);
  return forwardBrand(child, reply(scope, "spec", { spec: child.handle }, warnings));
}

/**
 * Settle one open issue on a member Spec of milestone `handle`, in Sign off: won't fix
 * (with a reason), convert it to a task on its Spec (a Done Spec only with
 * `reopen: {reason}`), or convert it to a new Draft Spec in a milestone that isn't Done
 * or archived. Every refusal comes before the first write; a step that fails after it
 * returns a success with a std-53 warning.
 */
export async function settleIssue(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  ref: IssueRef,
  act: IssueAct,
): Promise<Mutated<IssueSettled>> {
  const parsed = parseIssueAct(act);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    // People only (s-3): no MCP path settles an issue at sign-off, and the service refuses
    // any channel but the milestone page's too, before the first write (std-53 cl-9).
    assertFromMilestonePage(actor, "Settling an issue at sign-off");
    // std-32: the display name resolved once, so every service this act calls stamps the
    // same WHO on its activity (the issue writes have no actor columns of their own).
    const actorCtx: RequestCtx = actor.actorName !== null ? { ...ctx, actorName: actor.actorName } : ctx;
    const milestone = await signOffMilestone(memexId, handle);
    const spec = await memberSpec(memexId, milestone, ref?.spec);
    assertSettledPhase(spec);
    const issue = await openIssueOn(memexId, spec, ref?.issue);
    const pause = spec.pausedAt ? ((await latestPauseByDoc(memexId, [spec.id])).get(spec.id) ?? null) : null;
    const scope: ActScope = { ctx: actorCtx, actor, memexId, milestone, spec, issue, pause };

    if (parsed.kind === "wont_fix") return settleWontFix(scope, parsed.reason);
    if (parsed.kind === "spec") {
      // dec-12: the destination defaults visibly to THIS milestone and may be any that is
      // not Done or archived, so this one is allowed here (unlike a leftover's move).
      const destination = await openDestination(memexId, parsed.milestone);
      return settleNewSpec(scope, parsed.title, destination);
    }
    if (spec.status === "done") {
      if (parsed.reopenReason === null) {
        throw new ReopenNeedsReasonError(
          `${spec.handle} is Done. Adding a task reopens it, and ${milestone.handle} can't be marked done until ` +
            "it's Done again: choose Reopen and add task, with a reason, or convert the issue to a new Spec.",
        );
      }
      return settleTaskReopening(scope, parsed.title, parsed.reopenReason);
    }
    if (parsed.reopenReason !== null) {
      throw new ValidationError(`${spec.handle} is in ${spec.status}, not Done, so there is nothing to reopen.`);
    }
    return settleTaskInPlace(scope, parsed.title);
  });
}
