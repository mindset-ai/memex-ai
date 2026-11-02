// spec-599 t-4 — the words of the milestone Archive and Restore dialogs (dec-4, dec-5), in one
// place so the Milestones row, the milestone page header and the Archived tab say the same.
//
// The copy is dec-4's, settled in the prototype round. Titles are statements, never
// questions. The counts are plain numbers the caller already holds (the list row's Spec
// counts, or the page read's Specs); nothing is fetched to word a dialog. Two small
// departures keep the sentences true: "Spec" / "Specs" and "isn't" / "aren't" follow the
// count, and a milestone with no Specs drops the "keep the tag" sentence, which would name
// Specs that do not exist (std-34: never claim what isn't so).

import { MILESTONE_STAGES, type MilestoneStage, type MilestoneTagRef } from '../../../api/milestones';
import { formatTagString } from '../../TagDialogShell';

/** What an Archive dialog needs to know about the milestone. */
export interface ArchiveSubject {
  handle: string;
  title: string;
  stage: MilestoneStage;
  tag: Pick<MilestoneTagRef, 'scope' | 'value'>;
  /** Live Specs carrying its tag. */
  specCount: number;
  /** Of those, the ones not Done. */
  specsNotDone: number;
}

/** What a Restore dialog needs to know about the milestone. */
export type RestoreSubject = Pick<ArchiveSubject, 'handle' | 'title' | 'stage' | 'tag'>;

const specs = (n: number) => `${n} ${n === 1 ? 'Spec' : 'Specs'}`;

/** "Plan", "In progress", "Sign off", "Done": the stage bar's own labels. */
export function stageLabel(stage: MilestoneStage): string {
  return MILESTONE_STAGES.find((s) => s.key === stage)?.label ?? stage;
}

/** "Archive ms-N: [title]". */
export function archiveTitle(m: Pick<ArchiveSubject, 'handle' | 'title'>): string {
  return `Archive ${m.handle}: ${m.title}`;
}

/** "Restore ms-N: [title]". */
export function restoreTitle(m: Pick<RestoreSubject, 'handle' | 'title'>): string {
  return `Restore ${m.handle}: ${m.title}`;
}

/** The tag as a person types it: `scope::value`, or the flat value. */
export function tagText(tag: ArchiveSubject['tag']): string {
  return formatTagString({ scope: tag.scope ?? null, value: tag.value });
}

/**
 * "It leaves the Milestones page, and its tag [tag] is archived with it. Its n Specs keep the
 * tag. Nothing is deleted."
 */
export function archiveText(m: ArchiveSubject): string {
  const keep =
    m.specCount === 0 ? '' : ` Its ${specs(m.specCount)} ${m.specCount === 1 ? 'keeps' : 'keep'} the tag.`;
  return `It leaves the Milestones page, and its tag ${tagText(m.tag)} is archived with it.${keep} Nothing is deleted.`;
}

/**
 * A milestone that isn't Done, with Specs not Done: "n of its m Specs aren't Done. They stay
 * on the board in their phase." Null when there is nothing to say (Done, or every Spec Done).
 */
export function archiveNotDoneText(m: ArchiveSubject): string | null {
  if (m.stage === 'done' || m.specsNotDone === 0) return null;
  const n = m.specsNotDone;
  return n === 1
    ? `1 of its ${specs(m.specCount)} isn't Done. It stays on the board in its phase.`
    : `${n} of its ${specs(m.specCount)} aren't Done. They stay on the board in their phase.`;
}

/**
 * "It comes back [stage], at the bottom of the Milestones list, with its tag [tag]." (dec-5).
 * A Done milestone is not ranked: it comes back to the Done tab, and says so (the
 * orchestrator's call, 2026-11-02, recorded in dec-4).
 */
export function restoreText(m: RestoreSubject): string {
  if (m.stage === 'done') return `It comes back Done, on the Done tab, with its tag ${tagText(m.tag)}.`;
  return `It comes back ${stageLabel(m.stage)}, at the bottom of the Milestones list, with its tag ${tagText(m.tag)}.`;
}

/** The archive line split for the banner: the leading "Archived" (shown strong) and the rest. */
export function splitArchiveLine(text: string): { lead: string; rest: string } {
  const match = /^Archived\s+/.exec(text);
  return match ? { lead: 'Archived', rest: text.slice(match[0].length) } : { lead: '', rest: text };
}
