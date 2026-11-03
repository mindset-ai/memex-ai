// spec-590 — the milestone fields a person or an agent sends, checked on the server
// before any write (std-53: validation is hoisted above the write, never wrapped).
// Every refusal is a plain ValidationError a surface can show as is.
//
// References (dec-5, ac-17): `{kind, label, url, note?}`, links only. The URL must be
// http(s) — no `javascript:` or `data:` link is ever stored, so none is ever rendered.
// Label and note are plain text: stored byte for byte, never parsed as markdown or HTML
// (the UI escapes them; MCP returns them as text). Caps: label 200, note 1,000, 50 per
// milestone.

import {
  MILESTONE_AC_STATEMENT_MAX,
  MILESTONE_REFERENCE_KINDS,
  MILESTONE_REFERENCE_LIMITS,
  MILESTONE_SECTION_TITLE_MAX,
  MILESTONE_TARGET_YEAR_MAX,
  MILESTONE_TARGET_YEAR_MIN,
  MILESTONE_TITLE_MAX,
  type MilestoneReferenceKind,
} from "@memex/shared";
import type { MilestoneReference } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { PLAIN_TEXT_CONTROL_CHARS } from "../issues.js";

/**
 * dec-5's four kinds (a Claude artifact, a Markdown file, a document, any other link)
 * and the caps the server enforces. Both live in @memex/shared (std-50), so the UI states
 * the very values checked here; re-exported for the MCP `milestone update` schema (t-12)
 * and the REST validation (t-13).
 */
export { MILESTONE_REFERENCE_KINDS, type MilestoneReferenceKind };
export const REFERENCE_LIMITS = MILESTONE_REFERENCE_LIMITS;
const TITLE_MAX = MILESTONE_TITLE_MAX;
const STATEMENT_MAX = MILESTONE_AC_STATEMENT_MAX;
const TARGET_YEAR_MIN = MILESTONE_TARGET_YEAR_MIN;
const TARGET_YEAR_MAX = MILESTONE_TARGET_YEAR_MAX;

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

/** A trimmed, non-blank, plain-text reason of at most `max` characters; refused otherwise. */
export function requiredReason(raw: unknown, what: string, max: number): string {
  if (raw !== undefined && raw !== null && typeof raw !== "string") {
    throw new ValidationError(`${what} must be text`);
  }
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason.length === 0) throw new ValidationError(`${what} needs a reason: say why.`);
  if (reason.length > max) {
    throw new ValidationError(`${what}'s reason must be ${max} characters or fewer (got ${reason.length})`);
  }
  if (PLAIN_TEXT_CONTROL_CHARS.test(reason)) throw new ValidationError(`${what}'s reason must be plain text`);
  return reason;
}

export function validateTitle(raw: unknown): string {
  return plainText(raw, "Title", TITLE_MAX, { multiline: false });
}

/**
 * spec-591 dec-14: line endings are read as LF (CRLF and a lone CR alike) before the
 * trim, so a client that sends CRLF stores the same words, and an edit that only changes
 * line endings is not a changed statement (it would withdraw an acceptance).
 */
export function validateStatement(raw: unknown): string {
  const text = typeof raw === "string" ? raw.replace(/\r\n?/g, "\n") : raw;
  return plainText(text, "A milestone AC's statement", STATEMENT_MAX, { multiline: true });
}

/** A need section's title: one line of plain text (t-16's section route). */
export function validateSectionTitle(raw: unknown): string {
  return plainText(raw, "A section title", MILESTONE_SECTION_TITLE_MAX, { multiline: false });
}

/**
 * A need section's content: markdown, stored as written, like any section's. It must
 * say something — a section is never created empty.
 */
export function validateSectionContent(raw: unknown): string {
  if (typeof raw !== "string") throw new ValidationError("A section's content must be text");
  if (raw.trim().length === 0) throw new ValidationError("A section's content cannot be empty");
  return raw;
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
  // Bounded so every accepted date is one Postgres stores (year 0000 would raise 22008).
  const year = Number(raw.slice(0, 4));
  if (year < TARGET_YEAR_MIN || year > TARGET_YEAR_MAX) {
    throw new ValidationError(`A target date's year must be between ${TARGET_YEAR_MIN} and ${TARGET_YEAR_MAX}`);
  }
  const day = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== raw) {
    throw new ValidationError(`${raw} is not a calendar date`);
  }
  return raw;
}

/**
 * An http(s) link, stored as the parser's normalised `href` — never the raw text — so
 * what is stored is exactly what a browser would open. The raw text may hold no
 * control character (NUL included) and no whitespace: a URL never needs either, and
 * both are how a link smuggles a second meaning past a renderer.
 */
function validateUrl(raw: unknown, at: string): string {
  if (typeof raw !== "string" || raw.trim().length === 0) throw new ValidationError(`${at}: a link is required`);
  const text = raw.trim();
  if (text.length > REFERENCE_LIMITS.url) {
    throw new ValidationError(`${at}: the link must be at most ${REFERENCE_LIMITS.url} characters`);
  }
  if (/[\u0000-\u001F\u007F\s]/.test(text)) {
    throw new ValidationError(`${at}: a link cannot contain spaces or control characters`);
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ValidationError(`${at}: that is not a link`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ValidationError(`${at}: only http and https links are accepted`);
  }
  if (url.href.length > REFERENCE_LIMITS.url) {
    throw new ValidationError(`${at}: the link must be at most ${REFERENCE_LIMITS.url} characters`);
  }
  return url.href;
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
