// spec-590 t-13 — milestone membership as the milestone page sees it: finding a
// milestone or a Spec by handle in a Memex, adding a Spec to a milestone ("Move here"
// when it is in another one, which needs a reason), and the page's Spec search.
//
// WHY IT IS HERE. Membership is the tag (S8): a Spec joins a milestone by carrying its
// bound tag, and the tag service (services/tags.ts setTagOnDoc) is the one path that
// writes it — exclusivity, scope history, bus keys and join placement all happen there.
// What the tag service deliberately does NOT do is demand a reason for a move: TagWriteOpts
// says the surface that asks enforces it (dec-15; only the milestone page's "Move here"
// requires one). That rule is milestone logic, so it lives in the milestone module
// (ac-44), and the REST routes stay thin. t-25 (add a reason later) reuses cleanMoveReason.
//
// std-7. Every miss is the same NotFoundError for a handle that is absent, archived or in
// another Memex — the lookups are scoped by the Memex, so another Memex's milestone or
// Spec is simply not found here.

import { and, eq, inArray, isNull } from "drizzle-orm";
import { MILESTONE_MOVE_REASON_MAX, MOVE_NEEDS_REASON_CODE } from "@memex/shared";
import { db } from "../../db/connection.js";
import { documents, milestones, tags, type Tag } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import { listDocTags, listDocTagsForDocs, setTagOnDoc } from "../tags.js";
import { searchMemex } from "../memex-search.js";
import { boundMilestoneFor } from "./tag-binding.js";

const MILESTONE_HANDLE = /^ms-[1-9][0-9]*$/;
const SPEC_HANDLE = /^spec-[1-9][0-9]*$/;
const SPEC_SEARCH_LIMIT_DEFAULT = 10;
const SPEC_SEARCH_LIMIT_MAX = 25;
/** A Spec search is a few words; anything longer is not a search. */
const SPEC_SEARCH_QUERY_MAX = 200;
// C0 controls other than tab / newline / carriage return, and DEL: never in a reason.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** A milestone of the Memex, found by handle, with the tag it is bound to. */
export interface MilestoneHead {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly archived: boolean;
  readonly tag: Tag;
}

function milestoneNotFound(handle: string): NotFoundError {
  return new NotFoundError(MILESTONE_HANDLE.test(handle) ? `Milestone ${handle} not found` : "Milestone not found");
}

/**
 * The milestone `handle` names in this Memex. Archived milestones are found only with
 * `includeArchived` (reads show them; writes refuse them, as the service does).
 */
export async function findMilestone(
  memexId: string,
  handle: string,
  opts: { includeArchived?: boolean } = {},
): Promise<MilestoneHead> {
  if (!MILESTONE_HANDLE.test(handle)) throw milestoneNotFound(handle);
  const [row] = await db
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      archivedAt: documents.archivedAt,
      tag: tags,
    })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .innerJoin(tags, eq(tags.id, milestones.tagId))
    .where(
      and(
        eq(milestones.memexId, memexId),
        eq(documents.docType, "milestone"),
        eq(documents.handle, handle),
        ...(opts.includeArchived ? [] : [isNull(documents.archivedAt)]),
      ),
    )
    .limit(1);
  if (!row) throw milestoneNotFound(handle);
  return { id: row.id, handle: row.handle, title: row.title, archived: row.archivedAt !== null, tag: row.tag };
}

/** The live (not archived) Spec `handle` names in this Memex. */
async function findSpec(memexId: string, handle: string): Promise<{ id: string; handle: string; title: string }> {
  if (!SPEC_HANDLE.test(handle)) {
    throw new ValidationError("Name the Spec by its handle, spec-N");
  }
  const [row] = await db
    .select({ id: documents.id, handle: documents.handle, title: documents.title })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "spec"),
        eq(documents.handle, handle),
        isNull(documents.archivedAt),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError(`Spec ${handle} not found`);
  return row;
}

/** A trimmed, non-blank, plain-text reason, or null when none was given. */
export function cleanMoveReason(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw new ValidationError("'reason' must be text");
  const reason = raw.trim();
  if (reason.length === 0) return null;
  if (reason.length > MILESTONE_MOVE_REASON_MAX) {
    throw new ValidationError(`A reason must be ${MILESTONE_MOVE_REASON_MAX} characters or fewer (got ${reason.length})`);
  }
  if (CONTROL_CHARS.test(reason)) throw new ValidationError("A reason must be plain text");
  return reason;
}

/** The milestones whose bound tags the given Specs carry, keyed by Spec id. */
async function milestonesOfSpecs(
  memexId: string,
  specIds: readonly string[],
): Promise<Map<string, { handle: string; milestoneId: string }>> {
  if (specIds.length === 0) return new Map();
  const tagsBySpec = await listDocTagsForDocs(memexId, [...specIds]);
  const allTagIds = [...new Set([...tagsBySpec.values()].flat().map((t) => t.id))];
  const bound = await boundMilestoneFor(memexId, allTagIds);
  const out = new Map<string, { handle: string; milestoneId: string }>();
  for (const [specId, specTags] of tagsBySpec) {
    const hit = specTags.map((t) => bound.get(t.id)).find((b) => b !== undefined);
    if (hit) out.set(specId, { handle: hit.handle, milestoneId: hit.milestoneId });
  }
  return out;
}

export interface SpecJoinResult {
  readonly spec: { readonly handle: string; readonly title: string };
  readonly milestone: string;
  /** False when the Spec already carried this milestone's tag: nothing was written. */
  readonly joined: boolean;
  /** The milestone the Spec moved from, when it was a move. */
  readonly movedFrom: string | null;
  /** std-53: the join stands, but its placement after the milestone's last Spec failed. */
  readonly warnings?: readonly string[];
}

/**
 * Add a Spec to a milestone by giving it the milestone's bound tag (S8). When the Spec
 * already carries ANOTHER milestone's bound tag this is "Move here", and it is refused
 * without a non-blank reason (dec-15, ac-47) — the refusal says how to proceed. The
 * reason, when given, is stored on the spec_left / spec_joined history rows.
 *
 * The check reads the Spec's tags just before the write; a concurrent tag write landing
 * between the two can move a Spec without a reason. That gap is accepted: the reason is
 * a record for people, not an access control, and every move is still in the history.
 */
export async function addSpecToMilestone(
  ctx: RequestCtx,
  memexId: string,
  milestone: MilestoneHead,
  specHandle: string,
  rawReason: unknown,
  addedBy: string | null,
): Promise<SpecJoinResult> {
  const reason = cleanMoveReason(rawReason);
  const spec = await findSpec(memexId, specHandle);
  const specTags = await listDocTags(memexId, spec.id);
  const base = { spec: { handle: spec.handle, title: spec.title }, milestone: milestone.handle };
  if (specTags.some((t) => t.id === milestone.tag.id)) {
    return { ...base, joined: false, movedFrom: null };
  }
  const bound = await boundMilestoneFor(memexId, specTags.map((t) => t.id));
  const from = [...bound.values()].find((b) => b.milestoneId !== milestone.id) ?? null;
  if (from && reason === null) {
    throw new ValidationError(
      `${spec.handle} is in ${from.handle}. Moving it to ${milestone.handle} needs a reason: ` +
        "send it as 'reason' to say why it belongs here instead.",
      MOVE_NEEDS_REASON_CODE,
    );
  }
  const link = await setTagOnDoc(ctx, memexId, spec.id, milestone.tag, addedBy, { reason });
  const warning = link?.placementWarning ?? null;
  return {
    ...base,
    joined: link !== null,
    movedFrom: from?.handle ?? null,
    ...(warning ? { warnings: [warning] } : {}),
  };
}

/** One Spec the milestone page's search offers, and what the page can do with it. */
export interface MilestoneSpecSearchResult {
  readonly handle: string;
  readonly title: string;
  readonly phase: string;
  /**
   * The milestone the Spec is in now ("in <milestone>"), or null. An archived milestone
   * still counts (dec-12 keeps its tag bound), flagged so the page can say so.
   */
  readonly milestone: { readonly handle: string; readonly title: string; readonly archived: boolean } | null;
  /** add: not in a milestone · move: in another one ("Move here", needs a reason) · none: already here. */
  readonly action: "add" | "move" | "none";
}

/** The query and limit a search takes: the query capped, the limit clamped to the page's maximum. */
function searchBounds(query: string, limit: number | undefined): { query: string; limit: number } {
  if (query.length > SPEC_SEARCH_QUERY_MAX) {
    throw new ValidationError(`A search is at most ${SPEC_SEARCH_QUERY_MAX} characters`);
  }
  return { query, limit: Math.min(limit ?? SPEC_SEARCH_LIMIT_DEFAULT, SPEC_SEARCH_LIMIT_MAX) };
}

/**
 * ac-16: the milestone page's Spec search. searchMemex with kind 'spec', scoped to the
 * milestone's own Memex (dec-4), so it matches a Spec by handle, by part of its title
 * (searchMemex's title lane, dec-17) and by its text. searchMemex leaves archived Specs
 * out, and every hit is re-checked to be a live Spec, so a handle short-circuit to another
 * doc type never shows. Each result says which milestone, if any, it is in.
 */
export async function searchSpecsForMilestone(
  memexId: string,
  milestone: MilestoneHead,
  rawQuery: string,
  rawLimit?: number,
): Promise<MilestoneSpecSearchResult[]> {
  const { query, limit } = searchBounds(rawQuery, rawLimit);
  const hits = (await searchMemex(memexId, query, { kind: "spec", limit })).filter((h) => h.kind === "spec");
  if (hits.length === 0) return [];
  const live = await db
    .select({ id: documents.id, handle: documents.handle })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "spec"),
        isNull(documents.archivedAt),
        inArray(
          documents.id,
          hits.map((h) => h.id),
        ),
      ),
    );
  const handleById = new Map(live.map((r) => [r.id, r.handle]));
  const memberships = await milestonesOfSpecs(memexId, [...handleById.keys()]);
  const heads = await milestoneHeads(memexId, [...new Set([...memberships.values()].map((m) => m.milestoneId))]);
  return hits.flatMap((hit) => {
    const handle = handleById.get(hit.id);
    if (!handle) return [];
    const inMilestone = memberships.get(hit.id) ?? null;
    const action = !inMilestone ? "add" : inMilestone.milestoneId === milestone.id ? "none" : "move";
    const head = inMilestone ? heads.get(inMilestone.milestoneId) : undefined;
    return [
      {
        handle,
        title: hit.title,
        phase: hit.status,
        milestone: inMilestone
          ? { handle: inMilestone.handle, title: head?.title ?? "", archived: head?.archived ?? false }
          : null,
        action,
      },
    ];
  });
}

async function milestoneHeads(
  memexId: string,
  ids: readonly string[],
): Promise<Map<string, { title: string; archived: boolean }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: documents.id, title: documents.title, archivedAt: documents.archivedAt })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), inArray(documents.id, [...ids])));
  return new Map(rows.map((r) => [r.id, { title: r.title, archived: r.archivedAt !== null }]));
}
