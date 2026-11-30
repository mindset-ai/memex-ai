// spec-591 t-4 — the words settleIssue's reply carries (s-3: the server writes the words;
// the dialog shows them as sent). Two kinds:
// - WARNINGS (std-53 cl-3..cl-5): a step after the act's commit failed, or the milestone
//   moved on meanwhile. Outcome first, then ⚠️ and what is missing, then the forbidden
//   retry, then the repair a person can make on the page.
// - NOTES (dec-1, dec-11): plain facts about the act that are not failures — a Verify Spec
//   stays in Verify, a paused Spec keeps its pause.
// Handles only, never names of people beyond the pause's own display snapshot (std-31).

/** What the act did, as the first words of any warning about it. */
export function outcomeLine(
  act:
    | { readonly kind: "wont_fix"; readonly issue: string; readonly spec: string }
    | { readonly kind: "task"; readonly issue: string; readonly spec: string; readonly task: string; readonly reopened: boolean }
    | { readonly kind: "spec"; readonly issue: string; readonly child: string },
): string {
  if (act.kind === "wont_fix") return `${act.issue} is closed as won't fix on ${act.spec}, with your reason.`;
  if (act.kind === "spec") return `${act.child} is created in Specify from ${act.issue}.`;
  return act.reopened
    ? `${act.spec} is reopened (in Build), and ${act.issue} is converted to ${act.task}.`
    : `${act.issue} is converted to ${act.task} on ${act.spec}.`;
}

// A lost history row has no repair call: the outcome itself stands on the issue, and
// nothing about it needs redoing. The warning says exactly that rather than invent one.
const notRecorded = (milestone: string) =>
  `⚠️ ${milestone}'s history doesn't show it: its record of this could not be written. ` +
  "Nothing needs redoing; only the history entry is missing.";

export function recordLostWarning(outcome: string, milestone: string, retry: string): string {
  return `${outcome} ${notRecorded(milestone)} ${retry}`;
}

/** Mark done landed between the settle's early read and its history row (the row is still written). */
export function doneMeanwhileWarning(outcome: string, milestone: string): string {
  return (
    `${outcome} ⚠️ ${milestone} was marked done meanwhile, so this settle lands after its Done record. ` +
    `Nothing needs redoing; reopen ${milestone} if its record should include it.`
  );
}

export function reopenedNotConvertedWarning(issue: string, spec: string, settledElsewhere: boolean): string {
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

export interface SpecSteps {
  readonly tagged: boolean;
  readonly marked: boolean;
  /** The issue was settled by someone else between the read and the link (not open any more). */
  readonly settledElsewhere: boolean;
  readonly recorded: boolean;
}

export function newSpecWarning(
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
    missing.push(`${issue}'s link to ${child} wasn't recorded: ${issue} still shows as open on ${onSpec}.`);
    repairs.push(`Resolve ${issue} from ${onSpec}'s Issues panel: ${child} carries its work now.`);
  }
  if (!steps.recorded && !steps.settledElsewhere) {
    missing.push(`${milestone}'s history doesn't show the conversion: its record could not be written.`);
  }
  if (missing.length === 0) return null;
  return [
    outcomeLine({ kind: "spec", issue, child }),
    "⚠️",
    ...missing,
    `Do not convert ${issue} to a Spec again: ${child} is that Spec.`,
    ...repairs,
  ].join(" ");
}

/** dec-1: a task on a Verify Spec leaves it in Verify. */
export function verifyNote(spec: string): string {
  return `${spec} stays in Verify. Whoever picks up the task moves it back to Build.`;
}

/** dec-11: converting a paused Spec's issue names the pause, which stays. */
export function pauseNote(spec: string, pause: { readonly reason: string; readonly byName: string | null } | null): string {
  if (!pause) return `${spec} is paused. The pause stays in place.`;
  const by = pause.byName ? ` (paused by ${pause.byName})` : "";
  return `${spec} is paused${by}: ${pause.reason}. The pause stays in place.`;
}
