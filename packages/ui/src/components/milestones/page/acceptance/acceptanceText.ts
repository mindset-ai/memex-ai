// spec-591 t-12 — the words and checks the milestone acceptance UI shares (Design & UX §
// Milestone acceptance and § Sign-off dialogs). The copy states that accepting is the
// owner's responsibility without enforcing it (dec-5): anyone with write access may
// accept, and the record names who did. Caps are the shared ones the server checks too
// (std-50); a refusal is the server's own words (messageOf).

import {
  AC_ALREADY_ACCEPTED_CODE,
  AC_ALREADY_REMOVED_CODE,
  AC_NOT_ACCEPTED_CODE,
  MILESTONE_DONE_CODE,
} from '../../../../api/milestones';
import { MILESTONE_ARCHIVED_CODE } from '@memex/shared';
import { ApiError } from '../../../../api/errors';
import { messageOf } from '../messageOf';

/** The section's helper line once the page is in Sign off or Done. */
export const SIGN_OFF_HELPER = 'Accepted by the owner. Evidence comes from the Specs that cover each AC, or is added by a person.';

/** Every accepting dialog says whose call it is (dec-5) and that evidence never decides (dec-2). */
export const OWNER_CALL = "Acceptance is the owner's call: the evidence informs it, and the record names who accepted.";

export const ADD_EVIDENCE = '+ Add evidence: a note, links welcome';

export const EXCEPTION_HINT = 'The exception is shown on the record and the milestone list';

/** dec-14: the note where an edit is saved, when new words withdrew the AC's acceptance. */
export function acceptanceWithdrawnByEditText(acHandle: string): string {
  return `The statement changed, so ${acHandle}'s acceptance was withdrawn. It is Open and needs accepting again.`;
}

const count = (n: number) => n.toLocaleString('en-GB');

/** "A note must be at most 2,000 characters." — null when the text fits. */
export function overCap(text: string, max: number, what: string): string | null {
  return text.length > max ? `${what} must be at most ${count(max)} characters.` : null;
}

// A refusal that means the page is behind what the server holds: someone else accepted,
// withdrew or (spec-608) removed the AC first, or the milestone went Done or (spec-599) was
// archived. Shown as said, and the page reloads. The one rule every milestone-AC act reads (std-50).
const STALE_CODES: ReadonlySet<string> = new Set([
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  AC_ALREADY_REMOVED_CODE,
  MILESTONE_DONE_CODE,
  MILESTONE_ARCHIVED_CODE,
]);

export interface Refusal {
  message: string;
  /** The page is out of date; reload it so the row shows what stands. */
  stale: boolean;
}

export function refusalOf(err: unknown, fallback: string): Refusal {
  const stale = err instanceof ApiError && err.code !== undefined && STALE_CODES.has(err.code);
  return { message: messageOf(err, fallback), stale };
}

/** spec-608: whether the refusal is "already removed": the removal someone asked for stands. */
export function isAlreadyRemoved(err: unknown): boolean {
  return err instanceof ApiError && err.code === AC_ALREADY_REMOVED_CODE;
}

/** Whether the refusal is "already accepted": a bulk accept counts it as skipped, not failed. */
export function isAlreadyAccepted(err: unknown): boolean {
  return err instanceof ApiError && err.code === AC_ALREADY_ACCEPTED_CODE;
}
