// spec-590 (c-29) — the generic document archive / restore refuse a milestone.
//
// archiveDoc / restoreDoc act on any document by id, but archiving a milestone that way
// would skip its history (archiveDoc writes no milestone_events row) and its tag, and so
// would restoring one. So both refuse one, from INSIDE the document service: every caller,
// today the REST routes and any future one, gets the same refusal, pointing at the
// milestone's own archive or restore (spec-599 t-3: a milestone is restored with its tag,
// a reason and a rank, through POST /milestones/:handle/restore or milestone(verb: 'restore')).
//
// With Milestones switched off the refusal is the switch's own not-found, the same answer
// every milestone route gives: pointing at a milestone route that would 404 helps no one.
//
// A separate file from the barrel (index.ts), as tag-binding.ts is: services/documents.ts
// imports it directly, and this file reaches nothing but the switch, so no import cycle.

import { MILESTONE_ARCHIVE_ROUTE_CODE, MILESTONE_NO_VERSIONS_CODE } from "@memex/shared";
import { ValidationError } from "../../types/errors.js";
import { assertMilestonesEnabled } from "./switch.js";

/** Refuses the generic archive / restore of a milestone; any other document passes. */
export async function refuseGenericMilestoneArchive(
  memexId: string,
  doc: { readonly docType: string; readonly handle: string },
  verb: "archive" | "restore",
): Promise<void> {
  if (doc.docType !== "milestone") return;
  await assertMilestonesEnabled(memexId);
  throw new ValidationError(
    verb === "archive"
      ? `${doc.handle} is a milestone. Archive it with POST /milestones/${doc.handle}/archive ` +
          "(or `milestone archive` over MCP), which records it in the milestone's history."
      : `${doc.handle} is a milestone. Restore it with POST /milestones/${doc.handle}/restore ` +
          "(or milestone(verb: 'restore') over MCP), with a reason, which brings back its tag and records it in the milestone's history.",
    MILESTONE_ARCHIVE_ROUTE_CODE,
  );
}

/**
 * spec-603 t-8 (spec-590 issue-16): the generic title / status writes refuse a milestone too.
 * A milestone's title is changed by its own update (which bumps its revision and announces
 * it on the milestone's stream), and a milestone has no document status of its own (its
 * stage lives on the milestones row). Called from INSIDE updateDocTitle / updateDocStatus,
 * so every caller gets the same refusal. Any other document passes.
 */
export async function refuseGenericMilestoneWrite(
  memexId: string,
  doc: { readonly docType: string; readonly handle: string },
  what: "title" | "status",
): Promise<void> {
  if (doc.docType !== "milestone") return;
  await assertMilestonesEnabled(memexId);
  throw new ValidationError(
    what === "title"
      ? `${doc.handle} is a milestone. Rename it with PATCH /milestones/${doc.handle} ` +
          "(or `milestone update` over MCP)."
      : `${doc.handle} is a milestone: it has a stage, not a document status. A person moves it on its page.`,
    MILESTONE_ARCHIVE_ROUTE_CODE,
  );
}

/**
 * spec-608 dec-4 (ac-17): a document version cut or rollback refuses a milestone. Both
 * rewrite the live sections wholesale (versioning.ts's materialiseGraph), which would
 * change a milestone's need with no need_edited row and no Done or archived refusal: the
 * one route around need-edits.ts. A milestone has no document versions; its history is
 * milestone_events. Called from INSIDE cutVersion / restoreVersion, so every caller gets
 * the same refusal. Any other document passes.
 */
export async function refuseMilestoneVersion(
  memexId: string,
  doc: { readonly docType: string; readonly handle: string },
): Promise<void> {
  if (doc.docType !== "milestone") return;
  await assertMilestonesEnabled(memexId);
  throw new ValidationError(
    `${doc.handle} is a milestone, and a milestone has no document versions: its history is kept on the milestone. ` +
      "Edit its need section by section instead.",
    MILESTONE_NO_VERSIONS_CODE,
  );
}
