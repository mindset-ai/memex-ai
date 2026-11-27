import { eq } from "drizzle-orm";
import {
  QA_REPORT_SECTION_PREFIX,
  isQaReportSectionType,
  qaReportVersion,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { docSections } from "../db/schema.js";
import type { DocSection } from "../db/schema.js";
import type { Mutated, RequestCtx } from "./mutate.js";
import { addSection } from "./sections.js";

// spec-260 (dec-1, dec-2): a QA report is a read-only `doc_sections` row with
// section_type='qa_report'. Each build session APPENDS a distinct, dated version
// rather than overwriting, so history survives build→verify→reopen→build. Because
// (doc_id, section_type) is unique per doc, each version gets its own key:
//
//   qa_report, qa_report-2, qa_report-3, …
//
// The latest version is the highest suffix (also the newest created_at). Every row
// carries its own created_at + std-32 actor. (spec-646 deleted the cross-Spec feed and
// its unread counter with the QA Reports page; each report is read on its Spec's Verify
// phase, and the Specs list filters on whether one exists.) The version grammar itself lives in @memex/shared (one source for
// the server paths and the UI render seats); re-exported here for the existing
// service-layer call sites.
export { QA_REPORT_SECTION_PREFIX, isQaReportSectionType, qaReportVersion };

/**
 * Compute the next qa_report section_type for a doc. We scan ALL existing rows
 * (including soft-deleted — the (doc_id, section_type) unique constraint is
 * unconditional, so a reused key would collide even with a deleted row) and pick
 * one past the highest version present. The first ever report is `qa_report`.
 */
export async function nextQaReportSectionType(docId: string): Promise<string> {
  const rows = await db
    .select({ sectionType: docSections.sectionType })
    .from(docSections)
    .where(eq(docSections.docId, docId));

  let maxVersion = 0;
  for (const { sectionType } of rows) {
    const v = qaReportVersion(sectionType);
    if (v !== null) maxVersion = Math.max(maxVersion, v);
  }

  const next = maxVersion + 1;
  return next === 1 ? QA_REPORT_SECTION_PREFIX : `${QA_REPORT_SECTION_PREFIX}-${next}`;
}

/**
 * Append a QA report to a Spec as a new versioned `doc_sections` row. The write goes
 * through addSection → mutate(), so the std-32 actor/channel columns are stamped (who
 * executed it) and the std-8 bus fires (live panels).
 *
 * APPEND, never overwrite (ac-14): a second call on the same Spec lands a fresh
 * section_type (qa_report-2, …); the previous session's row stays retrievable. The
 * caller never picks the version key — that's computed here so a build agent can't
 * accidentally clobber a prior session by reusing `qa_report`.
 */
export async function appendQaReport(
  memexId: string,
  docId: string,
  content: string,
  title?: string,
  ctx: RequestCtx = {},
): Promise<Mutated<DocSection>> {
  const sectionType = await nextQaReportSectionType(docId);
  // addSection re-checks the doc belongs to memexId before mutating (tenancy gate).
  return addSection(memexId, docId, sectionType, content, title ?? "QA Report", undefined, ctx);
}
