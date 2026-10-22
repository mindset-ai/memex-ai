// spec-589 (dec-2, "Which date shows") — the one line that says a Spec is paused,
// by whom, when and why. The Spec page banner shows it with the full reason; the
// board card's tooltip (t-8) shows it with the reason cut short. Both read it from
// here, so the two surfaces can never disagree about one pause.
//
// The date is the LATEST pause's (`pausedLatestAt`), so name, date and reason all
// describe one act; `pausedAt` (the start of the open pause) is only the fallback.
// The no-name wording matches the agent header line (dec-5), and the truncation is
// the header line's own grapheme-safe cut from @memex/shared — one rule everywhere.
// The result is plain text: callers render it in a text node, never as HTML.

import { truncateGraphemes } from '@memex/shared';
import { formatWhen } from './format';

export interface PauseSummaryFields {
  pausedByName?: string | null;
  pausedLatestAt?: string | null;
  pausedAt?: string | null;
  pauseReason?: string | null;
}

const NO_NAME = '(no name recorded)';
const NO_REASON = '(no reason given)';

const oneLine = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

/**
 * "Paused by {name} on {date}: {reason}" — or "Paused on {date} (no name recorded):
 * {reason}" when no name was recorded. The reason is collapsed to one line; with
 * `maxReasonChars` it is cut grapheme-safe to at most that many characters, the "…"
 * included. Without it the reason is never shortened.
 */
export function pauseSummary(doc: PauseSummaryFields, opts: { maxReasonChars?: number } = {}): string {
  const when = formatWhen(doc.pausedLatestAt ?? doc.pausedAt);
  const on = when ? ` on ${when}` : '';
  const name = oneLine(doc.pausedByName);
  const who = name ? `Paused by ${name}${on}` : `Paused${on} ${NO_NAME}`;
  const reason = oneLine(doc.pauseReason) || NO_REASON;
  const shown = opts.maxReasonChars === undefined ? reason : truncateGraphemes(reason, opts.maxReasonChars);
  return `${who}: ${shown}`;
}
