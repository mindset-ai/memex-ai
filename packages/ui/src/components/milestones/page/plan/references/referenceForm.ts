// spec-590 t-16 — the "Add a reference" checks, mirroring the server's
// (services/milestones/input.ts) with the server's own caps from @memex/shared (std-50):
// http(s) links only, no spaces or control characters in a link; a single-line label of
// at most 200 characters; a note of at most 1,000; at most 50 references. The server
// still checks everything — these only spare a round trip, and its refusal is shown as
// sent.

import {
  MILESTONE_REFERENCE_KINDS,
  MILESTONE_REFERENCE_LIMITS,
  type MilestoneReference,
  type MilestoneReferenceKind,
} from '../../../../../api/milestones';

export interface ReferenceValues {
  kind: MilestoneReferenceKind;
  label: string;
  url: string;
  note: string;
}

export type ReferenceErrors = Partial<Record<'label' | 'url' | 'note' | 'form', string>>;

/** How each kind reads to a person (dec-5's four kinds). */
export const REFERENCE_KIND_LABELS: Record<MilestoneReferenceKind, string> = {
  claude_artifact: 'Claude artifact',
  markdown_file: 'Markdown file',
  document: 'Document',
  link: 'Link',
};

export const REFERENCE_KINDS = MILESTONE_REFERENCE_KINDS;

// C0 controls other than tab / newline / carriage return, and DEL — as the server.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const count = (n: number) => n.toLocaleString('en-GB');

function plainTextError(text: string, what: string, max: number, multiline: boolean): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length > max) return `${what} must be at most ${count(max)} characters.`;
  if (CONTROL_CHARS.test(trimmed) || (!multiline && /[\r\n]/.test(trimmed))) return `${what} must be plain text.`;
  return undefined;
}

/** An http(s) link a browser would open, or null. */
export function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function urlError(raw: string): string | undefined {
  const text = raw.trim();
  if (text.length === 0) return 'A link is required.';
  if (text.length > MILESTONE_REFERENCE_LIMITS.url) {
    return `The link must be at most ${count(MILESTONE_REFERENCE_LIMITS.url)} characters.`;
  }
  if (/[\u0000-\u001F\u007F\s]/.test(text)) return 'A link cannot contain spaces or control characters.';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return 'That is not a link.';
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? undefined : 'Only http and https links are accepted.';
}

/** The problems with one new reference, given how many the milestone already has. */
export function validateReference(values: ReferenceValues, existingCount: number): ReferenceErrors {
  const label =
    values.label.trim().length === 0
      ? 'A label is required.'
      : plainTextError(values.label, 'The label', MILESTONE_REFERENCE_LIMITS.label, false);
  const note =
    values.note.trim().length === 0
      ? undefined
      : plainTextError(values.note, 'The note', MILESTONE_REFERENCE_LIMITS.note, true);
  const url = urlError(values.url);
  const form =
    existingCount >= MILESTONE_REFERENCE_LIMITS.count
      ? `A milestone has at most ${MILESTONE_REFERENCE_LIMITS.count} references.`
      : undefined;
  return Object.fromEntries(
    Object.entries({ label, url, note, form }).filter(([, v]) => v !== undefined),
  ) as ReferenceErrors;
}

/** The reference as sent: trimmed, and with no note key when the note is empty. */
export function toReference(values: ReferenceValues): MilestoneReference {
  const note = values.note.trim();
  return {
    kind: values.kind,
    label: values.label.trim(),
    url: values.url.trim(),
    ...(note.length > 0 ? { note } : {}),
  };
}
