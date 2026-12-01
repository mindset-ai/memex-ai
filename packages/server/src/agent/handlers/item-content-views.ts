// spec-625 dec-1 — the content read of an item that is not get_doc's own: an AC, an
// Issue, a comment, a milestone AC. ONE table, read by both `get(view: "content")`
// (reads.ts) and `get_doc` (docs.ts), so the two tools answer these refs with the same
// view by construction. It lives here, not in reads.ts, because reads.ts imports
// docs.ts: get_doc reading reads.ts would be an import cycle.
import type { ChildType, DocType, ParsedRef } from "../../services/refs.js";
import { acContentView } from "./acs.js";
import { commentContentView } from "./comments.js";
import { issueContentView } from "./issues.js";
import { assetContentView } from "./assets.js";
import { milestoneAcContentView } from "./milestone-reads.js";
import type { ReadView } from "./tool-contract.js";

/** What a ref names, read from its shape alone. A milestone's ACs live apart from
 *  Spec ACs (spec-590 dec-10), so `…/milestones/ms-N/acs/ac-N` is a kind of its own. */
export type RefKind = DocType | ChildType | "milestone-acs";

export function kindOf(parsed: ParsedRef): RefKind {
  if (parsed.docType === "milestones" && parsed.child?.type === "acs") return "milestone-acs";
  return parsed.child?.type ?? parsed.docType;
}

/** The item kinds whose content both tools read through these views. Documents,
 *  sections, decisions and tasks are get_doc's own read; a milestone's is get's own. */
export const ITEM_CONTENT_VIEWS: Readonly<Partial<Record<RefKind, ReadView>>> = {
  acs: acContentView,
  issues: issueContentView,
  // spec-660: one asset in full, an image as image content.
  assets: assetContentView,
  comments: commentContentView,
  "milestone-acs": milestoneAcContentView,
};
