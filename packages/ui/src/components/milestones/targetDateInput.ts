// spec-590 t-34 (issue-5, ac-53) — the check both target-date dialogs (New milestone and
// the milestone page's Target date) run before a date leaves the page.
//
// `<input type="date">` shows the date in the browser's locale (DD/MM/YYYY, MM/DD/YYYY…)
// but always submits ISO. So no message a person sees may name a date format: the
// server's "YYYY-MM-DD" refusal is written for API callers and stays as it is, and this
// check catches every case before it would reach them. An incomplete entry reaches the
// page as an empty value with `validity.badInput` set, so the caller passes that flag.
// The year bounds are the server's own, from @memex/shared (std-50).

import { MILESTONE_TARGET_YEAR_MAX, MILESTONE_TARGET_YEAR_MIN } from '@memex/shared';

/** The date input's min and max: the first and last day the server accepts. */
export const TARGET_DATE_BOUNDS = {
  min: `${MILESTONE_TARGET_YEAR_MIN}-01-01`,
  max: `${MILESTONE_TARGET_YEAR_MAX}-12-31`,
} as const;

const CHOOSE = 'Choose a date.';
const FULL_DATE = 'Enter a full date.';
const IN_RANGE = `Choose a date between ${MILESTONE_TARGET_YEAR_MIN} and ${MILESTONE_TARGET_YEAR_MAX}.`;

export function targetDateError(
  raw: string,
  { required, incomplete }: { required: boolean; incomplete: boolean },
): string | undefined {
  if (incomplete) return FULL_DATE;
  if (raw === '') return required ? CHOOSE : undefined;
  // A browser lets a year run past four digits; any year is caught by the range check.
  const parts = /^(\d+)-(\d{2})-(\d{2})$/.exec(raw);
  if (!parts) return FULL_DATE;
  const year = Number(parts[1]);
  if (year < MILESTONE_TARGET_YEAR_MIN || year > MILESTONE_TARGET_YEAR_MAX) return IN_RANGE;
  const day = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw) return FULL_DATE;
  return undefined;
}
