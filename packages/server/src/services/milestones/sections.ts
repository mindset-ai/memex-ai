// spec-590 t-16 — a new section on a milestone's need, from the milestone page's chips
// (dec-3, ac-15).
//
// The section is an ordinary doc section, written by the same `addSection` service the
// MCP `section add` verb uses (no second insert path). What this adds is the page's
// contract: the type key is one of the six suggested keys or "+ Your own section"'s
// `custom` (MILESTONE_SUGGESTED_SECTIONS / MILESTONE_OWN_SECTION_TYPE in @memex/shared,
// the constant the chips read), the title is one line of plain text, and the content is
// not empty.
//
// `doc_sections` is unique on (doc, section type), deleted rows included. So:
//   - a suggested key the need already uses live is refused, naming the section;
//   - a suggested key held only by a DELETED section, and every own section after the
//     first, take the next free numbered key (`problem-2`, `custom-3`), so the chip
//     still works. The page treats `<key>-N` as that suggestion being used.
// Two adds racing for the same key: the loser gets addSection's own refusal and retries.

import { and, eq } from "drizzle-orm";
import { MILESTONE_OWN_SECTION_TYPE, MILESTONE_SUGGESTED_SECTIONS } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { docSections, type DocSection } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import type { Mutated, RequestCtx } from "../mutate.js";
import { addSection } from "../sections.js";
import { validateSectionContent, validateSectionTitle } from "./input.js";
import { findMilestone } from "./membership.js";
import { assertMilestonesEnabled } from "./switch.js";
import { milestoneArchived } from "./write-context.js";

const SUGGESTED_KEYS: readonly string[] = MILESTONE_SUGGESTED_SECTIONS.map((s) => s.sectionType);
const ALLOWED_KEYS: readonly string[] = [...SUGGESTED_KEYS, MILESTONE_OWN_SECTION_TYPE];

export interface MilestoneSectionInput {
  readonly sectionType: unknown;
  readonly title: unknown;
  readonly content: unknown;
}

function validateSectionType(raw: unknown): string {
  if (typeof raw !== "string" || !ALLOWED_KEYS.includes(raw)) {
    throw new ValidationError(`A need section's type must be one of ${ALLOWED_KEYS.join(", ")}`);
  }
  return raw;
}

/** `key`, else the first free `key-N` (N from 2) among every section type the doc ever used. */
function freeKey(key: string, taken: ReadonlySet<string>): string {
  if (!taken.has(key)) return key;
  let n = 2;
  while (taken.has(`${key}-${n}`)) n += 1;
  return `${key}-${n}`;
}

/** Add a section to a live milestone's need in this Memex. */
export async function addMilestoneSection(
  ctx: RequestCtx,
  memexId: string,
  milestoneHandle: string,
  input: MilestoneSectionInput,
): Promise<Mutated<DocSection>> {
  const requested = validateSectionType(input.sectionType);
  const title = validateSectionTitle(input.title);
  const content = validateSectionContent(input.content);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    // spec-599 ac-17: an archived milestone's need is read-only, said as such (std-7: an
    // absent or other-Memex handle stays not-found). need-edits.ts re-checks it under the
    // milestone's lock inside addSection, so an archive racing this read is refused too.
    const milestone = await findMilestone(memexId, milestoneHandle, { includeArchived: true });
    if (milestone.archived) throw milestoneArchived(milestone.handle);
    const rows = await db
      .select({ sectionType: docSections.sectionType, status: docSections.status })
      .from(docSections)
      .where(and(eq(docSections.memexId, memexId), eq(docSections.docId, milestone.id)));
    const numbered = new RegExp(`^${requested}-[0-9]+$`);
    const inUse = rows.some(
      (r) => r.status !== "deleted" && (r.sectionType === requested || numbered.test(r.sectionType)),
    );
    if (inUse && requested !== MILESTONE_OWN_SECTION_TYPE) {
      throw new ValidationError(`${milestone.handle} already has a "${title}" section`);
    }
    const sectionType = freeKey(requested, new Set(rows.map((r) => r.sectionType)));
    return addSection(memexId, milestone.id, sectionType, content, title, undefined, ctx);
  });
}
