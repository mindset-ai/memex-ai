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
// first, forbids the retry and names the repair (cl-2..cl-5).
// - Won't fix: updateIssueStatus(…, 'wont_fix', ctx, {resolutionReason}) commits; then
//   issue_settled.
// - Task, Spec in Build or Verify: convertIssueToTask commits (the Spec is not moved —
//   dec-1); then issue_settled.
// - Task, Spec Done: refused unless the person chose "Reopen and create task", with a
//   reason. Then updateDocStatus(done → build, {reason}) commits its spec_reopened row;
//   then convertIssueToTask; then issue_settled.
// - New Spec: promoteToSpec commits a Draft parented to the issue's Spec; then the
//   destination's tag (setTagOnDoc: spec_joined and placement); then markIssuePromoted;
//   then issue_settled — written only once the issue really is settled. Known debt, not
//   this Spec's to fix (dec-12: no refactor of Spec creation): promoteToSpec itself
//   commits twice (createDocDraft, then the parent link) with nothing guarding the second,
//   so a failure there still surfaces as an error over a Draft that exists.
//
// CONCURRENCY. Two people may settle one issue at once (dec-5). Every issue write here
// passes expectedStatus 'open' (convertIssueToTask always requires it), so the loser's
// first write is refused with a 409; when the loser's issue write comes after a commit,
// the warning says the issue was settled elsewhere and names that repair.
//
// Conversions take no reason: the task or Spec, and its ACs, say why (dec-12). A paused
// Spec is settled like any other and its pause is left in place (dec-11). Anyone with
// write access settles (dec-5); the history names who did. Every input and every refusal
// is checked before the first write (std-53 cl-9).

import { and, eq, isNull } from "drizzle-orm";
import { ISSUE_RESOLUTION_REASON_MAX } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { issues, milestoneEvents } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { afterCommit } from "../after-commit.js";
import { forwardBrand, mutate, type Mutated, type RequestCtx } from "../mutate.js";
import {
  convertIssueToTask,
  markIssuePromoted,
  updateIssueStatus,
  type ConvertIssueToTaskResult,
} from "../issues.js";
import { promoteToSpec, updateDocStatus } from "../documents.js";
import { ReopenNeedsReasonError } from "../spec-reopen.js";
import { setTagOnDoc } from "../tags.js";
import type { MilestoneHead } from "./membership.js";
import {
  actFields,
  actKey,
  memberSpec,
  openDestination,
  requiredReason,
  signOffMilestone,
  type MemberSpec,
} from "./leftovers.js";
import { assertMilestonesEnabled } from "./switch.js";
import { eventRow, lockMilestone, resolveWriteActor, type WriteActor } from "./write-context.js";

/** The phases whose issues sign-off settles. */
const SETTLED_PHASES = ["build", "verify", "done"] as const;

// C0 controls other than tab / newline / carriage return, and DEL: never in a title.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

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
  /** True when "Reopen and create task" reopened the Spec. */
  readonly reopened: boolean;
  /** std-53: the act stands, but a step after its commit failed. */
  readonly warnings?: readonly string[];
}

type ParsedAct =
  | { readonly kind: "wont_fix"; readonly reason: string }
  | { readonly kind: "task"; readonly title: string | undefined; readonly reopenReason: string | null }
  | { readonly kind: "spec"; readonly title: string; readonly milestone: unknown };

function cleanTitle(raw: unknown, what: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) throw new ValidationError(`${what} needs a title`);
  const title = raw.trim();
  if (CONTROL_CHARS.test(title)) throw new ValidationError(`${what}'s title must be plain text`);
  return title;
}

/**
 * "Reopen and create task": the reopen's reason, refused like the platform's reopen when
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
  if (CONTROL_CHARS.test(reason)) throw new ValidationError("The reopen reason must be plain text");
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
  if ((SETTLED_PHASES as readonly string[]).includes(spec.status)) return;
  throw new ValidationError(
    `${spec.handle} is in ${spec.status}. Sign-off settles issues only on Specs in Build, Verify or Done; ` +
      "a Spec that hasn't started is moved or dropped as a leftover, and its issues go with it.",
  );
}

/** dec-8's issue_settled row: what became of the issue, on the Spec it was on. */
interface Settlement {
  readonly issue: string;
  readonly action: "wont_fix" | "task" | "spec";
  readonly task?: string;
  readonly spec?: string;
  readonly milestone?: string;
}

/** Record `settlement` in milestone `handle`'s history, under its row lock (dec-8). */
async function recordIssueSettled(
  ctx: RequestCtx,
  actor: WriteActor,
  memexId: string,
  handle: string,
  onSpec: MemberSpec,
  settlement: Settlement,
  reason: string | null,
): Promise<Mutated<{ id: string; handle: string }>> {
  return mutate(
    ctx,
    (r: { id: string; handle: string }) => ({
      memexId,
      docId: r.id,
      entity: "milestone",
      action: "updated",
      payload: { handle: r.handle, issue: settlement.issue, settled: settlement.action },
    }),
    () =>
      db.transaction(async (tx) => {
        const m = await lockMilestone(tx, memexId, handle);
        await tx
          .insert(milestoneEvents)
          .values(eventRow(memexId, m, actor, "issue_settled", { to: settlement, reason, spec: onSpec }));
        return { id: m.id, handle: m.handle };
      }),
  );
}

// ── The warnings (std-53 cl-3..cl-5): outcome first, then what is missing, the
//    forbidden retry, and the repair a person can make on the page. ───────────────────

// A lost history row has no repair call: the outcome itself stands on the issue, and
// nothing about it needs redoing. The warning says exactly that rather than invent one.
const notRecorded = (milestone: string) =>
  `⚠️ ${milestone}'s history doesn't show it: its record of this could not be written. ` +
  "Nothing needs redoing; only the history entry is missing.";

function wontFixRecordWarning(milestone: string, issue: string, spec: string): string {
  return `${issue} is closed as won't fix on ${spec}, with your reason. ${notRecorded(milestone)} Do not close ${issue} again.`;
}

function taskRecordWarning(milestone: string, issue: string, task: string, spec: string, reopened: boolean): string {
  const outcome = reopened
    ? `${spec} is reopened (in Build), and ${issue} is converted to ${task}.`
    : `${issue} is converted to ${task} on ${spec}.`;
  const retry = reopened ? `Do not reopen ${spec} or convert ${issue} again.` : `Do not convert ${issue} again.`;
  return `${outcome} ${notRecorded(milestone)} ${retry}`;
}

function reopenedNotConvertedWarning(issue: string, spec: string, settledElsewhere: boolean): string {
  if (settledElsewhere) {
    return (
      `${spec} is reopened (in Build), but ${issue} was settled by someone else meanwhile, so no task was made. ` +
      `⚠️ Do not reopen ${spec} again. If nothing else needs doing on it, move ${spec} back to Done.`
    );
  }
  return (
    `${spec} is reopened (in Build), and ${issue} is not converted to a task. ⚠️ Do not reopen ${spec} again. ` +
    `Convert ${issue} from ${spec}'s Issues panel: it offers Convert to Task now that ${spec} is in Build.`
  );
}

interface SpecSteps {
  readonly tagged: boolean;
  readonly marked: boolean;
  /** The issue was settled by someone else between the read and the link (not open any more). */
  readonly settledElsewhere: boolean;
  readonly recorded: boolean;
}

function newSpecWarning(
  child: string,
  issue: string,
  onSpec: string,
  milestone: string,
  destination: string,
  steps: SpecSteps,
): string | null {
  const missing: string[] = [];
  const repairs: string[] = [];
  if (!steps.tagged) {
    missing.push(`It isn't tagged to ${destination} yet.`);
    repairs.push(`Add ${child} to ${destination} from ${destination}'s page.`);
  }
  if (steps.settledElsewhere) {
    missing.push(`${issue} was settled by someone else meanwhile, so ${child} duplicates that outcome.`);
    repairs.push(`If nothing else needs ${child}, archive it from its page.`);
  } else if (!steps.marked) {
    missing.push(`${issue} is still open: it isn't linked to ${child}.`);
    repairs.push(`Resolve ${issue} from ${onSpec}'s Issues panel: ${child} carries its work now.`);
  } else if (!steps.recorded) {
    missing.push(`${milestone}'s history doesn't show the conversion: its record could not be written.`);
  }
  if (missing.length === 0) return null;
  return [
    `${child} is created in Draft from ${issue}. ⚠️`,
    ...missing,
    `Do not convert ${issue} to a Spec again: ${child} is that Spec.`,
    ...repairs,
  ].join(" ");
}

// ── The acts ─────────────────────────────────────────────────────────────────────

interface ActScope {
  readonly ctx: RequestCtx;
  readonly actor: WriteActor;
  readonly memexId: string;
  readonly milestone: MilestoneHead;
  readonly spec: MemberSpec;
  readonly issue: OpenIssue;
}

function reply(
  scope: ActScope,
  outcome: IssueSettled["outcome"],
  fields: Partial<Pick<IssueSettled, "task" | "ac" | "spec" | "reopened">> & { phase?: string },
  warnings: readonly string[],
): IssueSettled {
  return {
    outcome,
    milestone: scope.milestone.handle,
    issue: scope.issue.handle,
    onSpec: { handle: scope.spec.handle, phase: fields.phase ?? scope.spec.status, paused: scope.spec.pausedAt !== null },
    task: fields.task ?? null,
    ac: fields.ac ?? null,
    spec: fields.spec ?? null,
    reopened: fields.reopened ?? false,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

async function record(scope: ActScope, settlement: Settlement, reason: string | null): Promise<boolean> {
  const { ctx, actor, memexId, milestone, spec } = scope;
  const recorded = await afterCommit(`sign-off ${milestone.handle}: issue_settled for ${scope.issue.handle}`, () =>
    recordIssueSettled(ctx, actor, memexId, milestone.handle, spec, settlement, reason),
  );
  return recorded.ok;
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
  const { ctx, memexId, milestone, spec, issue } = scope;
  // expectedStatus: an issue settled by someone else since the read is refused, not overwritten.
  const closed = await updateIssueStatus(memexId, issue.id, "wont_fix", ctx, {
    resolutionReason: reason,
    expectedStatus: "open",
  });
  const recorded = await record(scope, { issue: issue.handle, action: "wont_fix" }, reason);
  const warnings = recorded ? [] : [wontFixRecordWarning(milestone.handle, issue.handle, spec.handle)];
  return forwardBrand(closed, reply(scope, "wont_fix", {}, warnings));
}

function taskFields(converted: ConvertIssueToTaskResult): { task: string; ac: string } {
  return { task: `t-${converted.task.seq}`, ac: `ac-${converted.acSeq}` };
}

async function settleTaskInPlace(scope: ActScope, title: string | undefined): Promise<Mutated<IssueSettled>> {
  const { ctx, memexId, milestone, spec, issue } = scope;
  const converted = await convertIssueToTask(memexId, issue.id, ctx, { title });
  const made = taskFields(converted);
  const recorded = await record(scope, { issue: issue.handle, action: "task", task: made.task }, null);
  const warnings = recorded ? [] : [taskRecordWarning(milestone.handle, issue.handle, made.task, spec.handle, false)];
  return forwardBrand(converted, reply(scope, "task", made, warnings));
}

async function settleTaskReopening(
  scope: ActScope,
  title: string | undefined,
  reason: string,
): Promise<Mutated<IssueSettled>> {
  const { ctx, memexId, milestone, spec, issue } = scope;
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
  const warnings = recorded ? [] : [taskRecordWarning(milestone.handle, issue.handle, made.task, spec.handle, true)];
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
  // The history says the issue became a Spec only once the issue really did, and names the
  // destination only when the tag really went on.
  const recorded = marked.ok
    ? await record(
        scope,
        {
          issue: issue.handle,
          action: "spec",
          spec: child.handle,
          ...(tagged.ok ? { milestone: destination.handle } : {}),
        },
        null,
      )
    : false;

  const warning = newSpecWarning(child.handle, issue.handle, spec.handle, milestone.handle, destination.handle, {
    tagged: tagged.ok,
    marked: marked.ok,
    settledElsewhere: !marked.ok && (await settledElsewhere(scope)),
    recorded,
  });
  const placement = tagged.ok ? (tagged.value?.placementWarning ?? null) : null;
  const warnings = [warning, placement].filter((w): w is string => w !== null);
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
    // std-32: the display name resolved once, so every service this act calls stamps the
    // same WHO on its activity (the issue writes have no actor columns of their own).
    const actorCtx: RequestCtx = actor.actorName !== null ? { ...ctx, actorName: actor.actorName } : ctx;
    const milestone = await signOffMilestone(memexId, handle);
    const spec = await memberSpec(memexId, milestone, ref?.spec);
    assertSettledPhase(spec);
    const issue = await openIssueOn(memexId, spec, ref?.issue);
    const scope: ActScope = { ctx: actorCtx, actor, memexId, milestone, spec, issue };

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
            "it's Done again: choose Reopen and create task, with a reason, or convert the issue to a new Spec.",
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
