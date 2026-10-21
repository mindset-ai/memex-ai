// spec-590 — the milestone fields a person or an agent sends, checked on the server
// before any write (std-53: validation is hoisted above the write, never wrapped).
// Every refusal is a plain ValidationError a surface can show as is.
//
// References (dec-5, ac-17): `{kind, label, url, note?}`, links only. The URL must be
// http(s) — no `javascript:` or `data:` link is ever stored, so none is ever rendered.
// Label and note are plain text: stored byte for byte, never parsed as markdown or HTML
// (the UI escapes them; MCP returns them as text). Caps: label 200, note 1,000, 50 per
// milestone.

import type { MilestoneReference } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";

/** dec-5's four kinds: a Claude artifact, a Markdown file, a document, any other link. */
export const MILESTONE_REFERENCE_KINDS = ["claude_artifact", "markdown_file", "document", "link"] as const;
export type MilestoneReferenceKind = (typeof MILESTONE_REFERENCE_KINDS)[number];

export const REFERENCE_LIMITS = { label: 200, note: 1000, url: 2048, count: 50 } as const;
const TITLE_MAX = 500;
// services/tags.ts's MAX_TAG_PART_LENGTH (spec-418 ac-37): a tag value is a short label.
const TAG_VALUE_MAX = 128;
const STATEMENT_MAX = 2000;

const REFERENCE_KEYS = new Set(["kind", "label", "url", "note"]);
// C0 controls other than tab / newline / carriage return, and DEL: always corruption.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function plainText(raw: unknown, field: string, max: number, opts: { multiline: boolean }): string {
  if (typeof raw !== "string") throw new ValidationError(`${field} must be text`);
  const text = raw.trim();
  if (text.length === 0) throw new ValidationError(`${field} cannot be empty`);
  if (text.length > max) throw new ValidationError(`${field} must be at most ${max.toLocaleString("en-GB")} characters`);
  if (CONTROL_CHARS.test(text) || (!opts.multiline && /[\r\n]/.test(text))) {
    throw new ValidationError(`${field} must be plain text`);
  }
  return text;
}

export function validateTitle(raw: unknown): string {
  return plainText(raw, "Title", TITLE_MAX, { multiline: false });
}

/**
 * A new tag value for a milestone, by tags.ts's own rules (trimmed, 1–128 characters,
 * no control characters) plus no `::`, which would read as a second scope. Checked
 * here rather than through tags.ts's validateTagInput: tags.ts calls into this module
 * (tag-binding.ts), so importing it back would make the two a cycle.
 */
export function validateTagValue(raw: unknown): string {
  const value = plainText(raw, "The tag value", TAG_VALUE_MAX, { multiline: false });
  if (value.includes("::")) throw new ValidationError("The tag value cannot contain ::");
  return value;
}

export function validateStatement(raw: unknown): string {
  return plainText(raw, "A milestone AC's statement", STATEMENT_MAX, { multiline: true });
}

/**
 * A target is a calendar date `YYYY-MM-DD`, read as that day in GMT (dec-6). `null`
 * clears it; the caller decides whether clearing is allowed (not once started).
 */
export function validateTargetDate(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new ValidationError("A target date must be a calendar date, YYYY-MM-DD");
  }
  const day = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw) {
    throw new ValidationError(`${raw} is not a calendar date`);
  }
  return raw;
}

function validateUrl(raw: unknown, at: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) throw new ValidationError(`${at}: a link is required`);
  const text = raw.trim();
  if (text.length > REFERENCE_LIMITS.url) {
    throw new ValidationError(`${at}: the link must be at most ${REFERENCE_LIMITS.url} characters`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ValidationError(`${at}: "${text.slice(0, 80)}" is not a link`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ValidationError(`${at}: only http and https links are accepted`);
  }
  return text;
}

function validateReference(raw: unknown, index: number): MilestoneReference {
  const at = `Reference ${index + 1}`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError(`${at} must be {kind, label, url, note?}`);
  }
  const unknownKey = Object.keys(raw).find((k) => !REFERENCE_KEYS.has(k));
  if (unknownKey) throw new ValidationError(`${at}: "${unknownKey}" is not a reference field`);
  const r = raw as Record<string, unknown>;
  if (!MILESTONE_REFERENCE_KINDS.includes(r.kind as MilestoneReferenceKind)) {
    throw new ValidationError(`${at}: kind must be one of ${MILESTONE_REFERENCE_KINDS.join(", ")}`);
  }
  const reference: MilestoneReference = {
    kind: r.kind as MilestoneReferenceKind,
    label: plainText(r.label, `${at}: the label`, REFERENCE_LIMITS.label, { multiline: false }),
    url: validateUrl(r.url, at),
  };
  return r.note === undefined || r.note === null || r.note === ""
    ? reference
    : { ...reference, note: plainText(r.note, `${at}: the note`, REFERENCE_LIMITS.note, { multiline: true }) };
}

/** The whole list a milestone's references are replaced with. */
export function validateReferences(raw: unknown): MilestoneReference[] {
  if (!Array.isArray(raw)) throw new ValidationError("References must be a list");
  if (raw.length > REFERENCE_LIMITS.count) {
    throw new ValidationError(`A milestone has at most ${REFERENCE_LIMITS.count} references (got ${raw.length})`);
  }
  return raw.map(validateReference);
}
