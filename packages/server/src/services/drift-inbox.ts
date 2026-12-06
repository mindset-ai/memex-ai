// Drift Inbox (t-10 of doc-8).
//
// Returns every OPEN typed comment whose type is `drift` or `plan_revision`
// on a Standard, joined with enough parent-doc and section context that the
// React UI can render the inbox in one round-trip.
//
// Why drift + plan_revision (and nothing else):
//   - `drift` is the "code reality has diverged from this rule" flag (Section 7
//     of doc-10). It's the headline signal the inbox surfaces.
//   - `plan_revision` is the "agent thinks this rule needs rewording" proposal
//     (t-8). Same actor surface (the human standard owner) reviews both, so
//     they belong on the same page.
// Other typed comments (discussion / progress / readiness_check / etc.) are
// authored on a specific doc and read in-context — they don't need a global
// inbox view.
//
// Two homes for a row (b-63, spec-566 t-9): a drift or proposal comment on a
// Standard, or an AC supersession proposal attached to a criterion (`ac_id`) on
// a Spec. A drift / plan_revision comment forced onto any other document is
// excluded. An optional `docHandle` narrows to one Standard or one Spec, and
// `kind` to one of DRIFT_INBOX_KINDS.
//
// ONE FILTER, THREE READERS (spec-605 dec-2). `openDriftScope` is the only
// definition of what counts as an open inbox item. The page, the page's `total`
// and `countDriftInbox` (the nav badge) all read it, so the badge and the list
// cannot disagree about how many items exist.
//
// Pagination: cursor on `(created_at, id)` descending. The id tiebreaker keeps
// pagination stable when several comments share a millisecond-precision
// created_at (idempotent drift scans can produce bursts). The supporting index is
// `doc_comments_drift_inbox_idx` on `(memex_id, comment_type, created_at, id)`
// (migration 0038). It is NOT partial, so `resolved_at IS NULL` is applied after
// the index narrows to this Memex's drift and plan_revision comments.

import { driftRowReason } from "./drift-reason.js";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexes, namespaces, standardClauses, testEventLatest } from "../db/schema.js";
import { buildAcRef } from "./acs.js";
import { parseAcSupersessionBody } from "./ac-supersession-body.js";
import { parseProposedChangeBody } from "./standards.js";
import { ValidationError } from "../types/errors.js";

/**
 * One clause operation of a proposal, as the Drift Inbox row renders it (spec-530 t-7).
 *
 * `before` is the target clause's body AS THE PROPOSAL WAS AUTHORED — the staleness
 * evidence dec-3's guard compares against. `current` is what the clause says RIGHT NOW.
 * Both travel because they answer different questions: `after` vs `current` is the diff a
 * reviewer judges, while `before` vs `current` is whether the proposal still applies.
 *
 * Deliberately NO derived "is stale" verdict here. dec-3 put that judgement inside the
 * accept transaction, and dec-4 gave it exactly one home; a second copy on a read model
 * that can go out of date before the user acts would be the duplication dec-4's rationale
 * exists to prevent. The row shows both bodies and lets the difference speak.
 */
export interface DriftProposalOperation {
  op: "edit" | "delete" | "add";
  /** The target's `cl-N` handle. For `add`, the ANCHOR it sits relative to. */
  clause: string;
  /** `add` only — which side of the anchor the new clause goes. */
  placement?: "before" | "after";
  /** The target's body at authoring time. Absent for `add` (nothing was there). */
  before?: string;
  /** The proposed text. Absent for `delete` (nothing replaces it). */
  after?: string;
  /** The clause's live body now, or null when it no longer exists (deleted since). */
  current: string | null;
}

/**
 * What a `plan_revision` row's body turned out to be.
 *
 * `legacy` is a pre-spec-530 whole-section replacement: readable, but not applyable by
 * the clause-grained accept path. `unreadable` is a body that parses as neither — a
 * proposal authored outside `proposeStandardChange`, or a corrupted payload. Both
 * degrade to an explanatory row rather than throwing: one unusable row is the acceptable
 * cost, a broken Inbox for every other item on the page is not (spec-530 ac-18).
 */
export type DriftProposal =
  | { kind: "clause-ops"; operations: DriftProposalOperation[] }
  | { kind: "legacy"; proposed: string }
  | { kind: "unreadable" }
  /**
   * spec-566 t-9 (dec-1) — an AC supersession proposal, in the same queue.
   *
   * `before` is the criterion's statement when the proposal was written, `after`
   * the replacement (NULL retires it with no successor — a legitimate proposal,
   * not a corrupt one), and `current` its live statement now. Three fields
   * rather than two because the accept REFUSES when the criterion moved
   * underneath the proposal, and a reviewer should see that here rather than
   * discover it at accept time — the same reason the clause variant carries
   * `current`.
   */
  | { kind: "ac-supersession"; before: string; after: string | null; current: string | null };

/** spec-566 t-9 — the criterion a supersession proposal targets. */
export interface DriftInboxAc {
  /** `ac-N`, so the row is referenceable the way the agent handoff needs. */
  handle: string;
  kind: string;
  /** The criterion's LIVE statement. */
  statement: string;
  /**
   * spec-583 t-5 (dec-5 point 6): every test currently tagged to the criterion, with
   * its latest result. Accepting a supersession keeps the handle, so these are the
   * tests that will go on reporting to the criterion — listed beside before/after so
   * a reviewer sees "after: writes a PDF" next to "test › writes a CSV". Failures
   * first, then by identifier. Empty when nothing is tagged yet; never omitted.
   */
  tests: Array<{ testIdentifier: string | null; latestStatus: "pass" | "fail" | "error"; latestRunAt: Date }>;
}

export interface DriftInboxRow {
  commentId: string;
  /**
   * The comment's per-doc `c-N` handle (spec-143 i-2). Surfaced so the inbox
   * rows are referenceable by handle — the user and the drift agent discuss an
   * item as "c-2 on std-1", not "the second one", and the agent can act on the
   * ref without a list_comments recovery round-trip.
   */
  commentHandle: string;
  commentType: "drift" | "plan_revision";
  /** Which of the three things this row is, and so which verb decides it. */
  kind: DriftInboxKind;
  source: "human" | "agent" | null;
  authorName: string;
  content: string;
  /**
   * spec-669 dec-8: the one plain sentence the Inbox row shows. The filer's stored
   * reason, or for an item filed before reasons existed, the first sentence of its body.
   * Never empty.
   */
  reason: string;
  /**
   * Proposed replacement text for a `plan_revision` row. Non-null for every
   * `plan_revision`, null for a `drift` observation.
   *
   * spec-530 t-7 CORRECTION: this field's original contract — "normalized proposed
   * replacement text, so the UI renders a before/after diff" (spec-143 dec-2 / ac-9) —
   * only ever made sense when a proposal WAS one replacement body. At the clause grain
   * a proposal is a SET of operations and has no single "proposed body", so for a
   * clause-ops row this carries the raw comment content (which holds the operations
   * payload) rather than a synthesised rendering. **The UI renders `proposal`, not this
   * field.** It stays non-null because the drift agent's context reads it, and after
   * dec-4 the agent no longer needs to reproduce proposal text verbatim — it explains
   * the proposal and calls the accept verb by ref, for which the payload suffices.
   *
   * Kept rather than removed, and its docstring corrected rather than left describing a
   * contract it stopped honouring — which is the exact defect class this Spec is named
   * after.
   */
  proposedContent: string | null;
  /**
   * The proposal's operations, resolved against the live clauses (spec-530 t-7). This
   * is what the Inbox row renders. `null` for a `drift` observation.
   */
  proposal: DriftProposal | null;
  createdAt: Date;
  /**
   * The source DECISION a `drift` finding contradicts (spec-498 dec-4): a drift
   * comment carries `drift_decision_id` — the resolved decision whose intent the
   * repo has diverged from. Surfaced so the inbox can read the finding as a
   * relationship ("dec-N contradicts std-M") instead of a raw comment body.
   * `null` when the drift isn't linked to a decision (legacy rows) or for a
   * `plan_revision` proposal.
   */
  decision: {
    handle: string;
    title: string;
    /**
     * The owning SPEC's handle (`spec-N`), so the client can build the canonical
     * decision URL `/specs/:specHandle/decisions/:decHandle` (there is no decision
     * route without a spec). `null` when the decision isn't owned by a spec (an
     * edge case — decisions normally live on specs) → the UI degrades to a
     * non-linked handle.
     */
    specHandle: string | null;
  } | null;
  section: {
    id: string;
    sectionType: string;
    title: string | null;
    content: string;
  } | null;
  doc: {
    id: string;
    handle: string;
    title: string;
    docType: string;
    status: string;
  };
  /** spec-566 t-9 — set when the row is an AC supersession proposal. */
  ac: DriftInboxAc | null;
  /** Who the item is assigned to for solving (spec-605 dec-5); null when nobody is. */
  assignee: { userId: string; name: string | null; email: string | null } | null;
  /**
   * spec-583 t-13 (dec-6 points 3 and 5, ac-28): the decision an AC supersession
   * proposal was filed under, from the 0161 column, and whether it belongs to
   * another Spec than the criterion. The row reads "cross-Spec — from spec-X/dec-N"
   * (and "→ closed Spec" when `doc.status` is done). null for every other row.
   */
  cause: { specHandle: string; decisionHandle: string; crossSpec: boolean } | null;
  /**
   * spec-583 t-13: true when the inbox is filtered to the CAUSING Spec and this row
   * is its proposal on another Spec's criterion. That Spec's people decide it, so the
   * row is read-only here: "proposed on spec-Y, awaiting spec-Y".
   */
  awaitingOtherSpec: boolean;
}

export interface ListDriftInboxOptions {
  /** Maximum rows to return. Default 50, hard-capped at 200. */
  limit?: number;
  /**
   * Cursor for the next page. Pass the `nextCursor` returned by the previous
   * call. Encodes `(created_at, comment_id)` so pagination is stable under bursts
   * of comments with identical created_at.
   */
  cursor?: string | null;
  /**
   * Narrow the inbox to one document by handle: a Standard (`std-N`), or a Spec
   * (`spec-N`), which also brings in the proposals that Spec filed on other Specs'
   * criteria. Unknown or out-of-memex handles simply match nothing (empty page) —
   * no existence leak (std-7). Used by the per-standard drift-badge deep-link
   * (`/drift?doc=std-N`).
   */
  docHandle?: string | null;
  /** Narrow to one kind of item. */
  kind?: DriftInboxKind | null;
  /** Narrow to the items assigned to any of these people, and/or the unassigned ones. */
  assignees?: DriftAssigneeFilter | null;
}

/**
 * Who an item must be assigned to (spec-605 dec-5): any of `userIds`, or nobody when
 * `unassigned` is set. Both together widen, never narrow. Ids are already resolved
 * against the Memex's members by the caller; an empty filter matches nothing.
 */
export interface DriftAssigneeFilter {
  userIds: string[];
  unassigned: boolean;
}

/** The filters that decide which open items match: shared by the page, its total and the count. */
export type DriftScopeFilter = Pick<ListDriftInboxOptions, "docHandle" | "kind" | "assignees">;

export interface DriftInboxPage {
  items: DriftInboxRow[];
  /** When non-null, more rows exist — pass this back as `cursor`. */
  nextCursor: string | null;
  /**
   * Every open item matching the filter, independent of `limit` (spec-605 ac-17).
   * Computed on the first page only (no cursor); later pages carry null rather than
   * recounting on every page turn.
   */
  total: number | null;
  /**
   * `rowCursors[i]` resumes after `items[i]`. A reader that shows only part of the page
   * (a response budget cut it short) passes the cursor of the last row it SHOWED, so a
   * row it dropped is read next instead of being skipped.
   */
  rowCursors: string[];
}

/**
 * The three things the inbox holds, each decided by a different verb:
 *   - `drift`              an observation that code diverged from a rule — resolved
 *   - `rule_change`        a proposed rewording of a Standard's clauses — accept-change
 *   - `criterion_rewrite`  a proposed rewrite of an acceptance criterion — ac_supersession
 */
export const DRIFT_INBOX_KINDS = ["drift", "rule_change", "criterion_rewrite"] as const;
export type DriftInboxKind = (typeof DRIFT_INBOX_KINDS)[number];

/** The kind of a row, from the two columns `kindFilter` below narrows on. */
function rowKind(commentType: "drift" | "plan_revision", acId: string | null): DriftInboxKind {
  if (commentType === "drift") return "drift";
  return acId ? "criterion_rewrite" : "rule_change";
}

function kindFilter(kind: DriftInboxKind | null | undefined) {
  if (!kind) return sql``;
  switch (kind) {
    case "drift":
      return sql`AND c.comment_type = 'drift'`;
    case "rule_change":
      return sql`AND c.comment_type = 'plan_revision' AND c.ac_id IS NULL`;
    case "criterion_rewrite":
      return sql`AND c.comment_type = 'plan_revision' AND c.ac_id IS NOT NULL`;
    default:
      throw new ValidationError(
        `Unknown drift kind '${String(kind)}'. Kinds: ${DRIFT_INBOX_KINDS.join(", ")}.`,
      );
  }
}

/**
 * THE definition of an open inbox item (see the file header). Returns the joins
 * and the WHERE body that the page, its total and the count-only read share; the
 * page adds only display joins that cannot change which rows match.
 */
function assigneeFilter(filter: DriftAssigneeFilter | null | undefined) {
  if (!filter) return sql``;
  const clauses = [
    ...(filter.userIds.length > 0
      ? [sql`c.assignee_user_id IN (${sql.join(filter.userIds.map((id) => sql`${id}`), sql`, `)})`]
      : []),
    ...(filter.unassigned ? [sql`c.assignee_user_id IS NULL`] : []),
  ];
  // An empty filter names nobody, so it matches nothing rather than everything.
  if (clauses.length === 0) return sql`AND FALSE`;
  return sql`AND (${sql.join(clauses, sql` OR `)})`;
}

function openDriftScope(memexId: string, opts: DriftScopeFilter) {
  // spec-583 t-13: filtered to a Spec, the inbox also shows the proposals that Spec
  // FILED on other Specs' criteria (read-only there, awaiting the other Spec).
  const docFilter = opts.docHandle
    ? sql`AND (d.handle = ${opts.docHandle} OR cause_doc.handle = ${opts.docHandle})`
    : sql``;

  const joins = sql`
    LEFT JOIN doc_sections s ON s.id = c.section_id
    LEFT JOIN acs a ON a.id = c.ac_id
    -- Same-Memex on both hops: the FK and the propose path already make a foreign
    -- cause impossible, but this query is the last line [std-7, std-36].
    LEFT JOIN decisions cause ON cause.id = c.supersession_decision_id AND cause.memex_id = c.memex_id
    LEFT JOIN documents cause_doc ON cause_doc.id = cause.doc_id AND cause_doc.memex_id = c.memex_id
    -- spec-566 t-9 adds a.brief_id. A supersession proposal hangs off ac_id,
    -- which matches none of the three other target columns, so without it the
    -- row would resolve no parent doc and this INNER JOIN would drop it.
    -- (No backticks in here: this is inside a sql template literal.)
    INNER JOIN documents d ON d.id = COALESCE(
      s.doc_id,
      (SELECT doc_id FROM decisions WHERE id = c.decision_id),
      (SELECT doc_id FROM tasks WHERE id = c.task_id),
      a.brief_id
    )`;

  const where = sql`
    c.memex_id = ${memexId}
      AND c.resolved_at IS NULL
      AND c.comment_type IN ('drift', 'plan_revision')
      -- spec-566 t-9 (dec-1): standards proposals, OR a comment that targets a
      -- CRITERION. Deliberately not "any Spec comment": widening that far would
      -- put every review note on every Spec into the queue, and an inbox nobody
      -- can use is a worse outcome than the row being missing.
      AND (d.doc_type = 'standard' OR c.ac_id IS NOT NULL)
      AND d.archived_at IS NULL
      ${docFilter}
      ${kindFilter(opts.kind)}
      ${assigneeFilter(opts.assignees)}`;

  return { joins, where };
}

/**
 * How many open items match the filter (spec-605 dec-2): one aggregate over
 * `openDriftScope`, no rows, no clause or tagged-test lookups. This backs the nav
 * badge, which refreshes on every relevant SSE event in every open tab, so it must
 * stay a single query.
 */
export async function countDriftInbox(memexId: string, opts: DriftScopeFilter = {}): Promise<number> {
  const scope = openDriftScope(memexId, opts);
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS n
    FROM doc_comments c
    ${scope.joins}
    WHERE ${scope.where}
  `)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Normalize a `plan_revision` comment body to its applyable proposed text
 * (spec-143 dec-2 / ac-9). The canonical proposal shape carries a
 * `~~~proposed-content` fence (see `buildProposedChangeBody` in standards.ts);
 * `parseProposedChangeBody` is the canonical parser for it. When a proposal was
 * authored WITHOUT the fence (older rows, or written outside
 * `proposeStandardChange`) the parser returns null — rather than letting the
 * row fall through to an undifferentiated blob in the UI, we fall back to the
 * full comment body as the proposed text. Either way a `plan_revision` ALWAYS
 * yields non-empty applyable text, so every proposal renders as a before/after
 * diff. Returns null only for non-`plan_revision` rows.
 */
function normalizeProposedContent(
  commentType: "drift" | "plan_revision",
  content: string,
): string | null {
  if (commentType !== "plan_revision") return null;
  const parsed = parseProposedChangeBody(content);
  // Only the LEGACY shape yields a single replacement text. A clause-grained proposal is
  // a set of operations and has no one "proposed body", so it falls through to the raw
  // content — which is what the agent reads, and which carries the operations payload.
  // Deliberately no synthesised rendering: inventing one would put text on a screen that
  // nobody proposed. The structured `proposal` field below is what the UI renders
  // (spec-530 t-7); see the field docstring for why this one survives.
  if (parsed?.kind === "legacy" && parsed.proposed.trim().length > 0) {
    return parsed.proposed;
  }
  return content;
}

/**
 * Resolve every proposal on the page against the live clauses, in ONE query.
 *
 * `cl-N` is per-STANDARD (seq is allocated MAX+1 per doc), so a handle only identifies a
 * clause together with its docId — matching on seq alone would collide across two
 * Standards in the same Memex and show the wrong rule text. The lookup is therefore an
 * OR of per-doc `seq IN (…)` groups.
 *
 * Batched deliberately [per std-39]: the natural shape is a lookup inside the operation
 * loop, which would be one query per clause per row — 50 proposals of 3 operations each
 * would be 150 round-trips on a page render.
 */
async function resolveProposals(
  memexId: string,
  rows: {
    docId: string;
    commentType: "drift" | "plan_revision";
    content: string;
    /** spec-566 t-9 — the criterion's LIVE statement, when this row is one. */
    acStatement?: string | null;
  }[],
): Promise<Map<string, DriftProposal | null>> {
  const out = new Map<string, DriftProposal | null>();
  const parsedByKey = new Map<string, ReturnType<typeof parseProposedChangeBody>>();
  const seqsByDoc = new Map<string, Set<number>>();

  rows.forEach((r, i) => {
    if (r.commentType !== "plan_revision") return;
    // spec-566 t-9: an AC supersession carries a different payload and needs no
    // clause lookup at all, so it never enters the seq-collection pass below.
    if (r.acStatement !== undefined && r.acStatement !== null) return;
    const parsed = parseProposedChangeBody(r.content);
    parsedByKey.set(String(i), parsed);
    if (parsed?.kind !== "clause-ops") return;
    for (const op of parsed.operations) {
      const handle = op.op === "add" ? op.anchor : op.clause;
      const seq = Number.parseInt(handle.replace(/^cl-/, ""), 10);
      if (!Number.isInteger(seq)) continue;
      const set = seqsByDoc.get(r.docId) ?? new Set<number>();
      set.add(seq);
      seqsByDoc.set(r.docId, set);
    }
  });

  // doc → seq → live body, for every clause any proposal on this page targets.
  const bodies = new Map<string, string>();
  if (seqsByDoc.size > 0) {
    const groups = [...seqsByDoc.entries()].map(([docId, seqs]) =>
      and(eq(standardClauses.docId, docId), inArray(standardClauses.seq, [...seqs])),
    );
    const clauseRows = await db
      .select({
        docId: standardClauses.docId,
        seq: standardClauses.seq,
        body: standardClauses.body,
      })
      .from(standardClauses)
      .where(
        and(
          eq(standardClauses.memexId, memexId),
          ne(standardClauses.status, "deleted"),
          groups.length === 1 ? groups[0] : or(...groups),
        ),
      );
    for (const c of clauseRows) bodies.set(`${c.docId}|${c.seq}`, c.body);
  }

  rows.forEach((r, i) => {
    if (r.commentType !== "plan_revision") {
      out.set(String(i), null);
      return;
    }
    // spec-566 t-9 (dec-1) — the AC branch, BEFORE the clause parse. Running
    // `parseProposedChangeBody` over a supersession body yields nothing, and the
    // row would degrade to `unreadable`: the reviewer would be told the payload
    // was corrupt when it is simply a different, well-formed shape.
    if (r.acStatement !== undefined && r.acStatement !== null) {
      const sup = parseAcSupersessionBody(r.content);
      out.set(
        String(i),
        sup
          ? {
              kind: "ac-supersession",
              before: sup.before,
              after: sup.after,
              current: r.acStatement,
            }
          : { kind: "unreadable" },
      );
      return;
    }
    const parsed = parsedByKey.get(String(i));
    if (!parsed) {
      out.set(String(i), { kind: "unreadable" });
      return;
    }
    if (parsed.kind === "legacy") {
      out.set(String(i), { kind: "legacy", proposed: parsed.proposed });
      return;
    }
    const operations: DriftProposalOperation[] = parsed.operations.map((op) => {
      const handle = op.op === "add" ? op.anchor : op.clause;
      const seq = Number.parseInt(handle.replace(/^cl-/, ""), 10);
      const current = Number.isInteger(seq)
        ? (bodies.get(`${r.docId}|${seq}`) ?? null)
        : null;
      if (op.op === "add") {
        return { op: "add", clause: op.anchor, placement: op.placement, after: op.body, current };
      }
      if (op.op === "edit") {
        return { op: "edit", clause: op.clause, before: op.before, after: op.after, current };
      }
      return { op: "delete", clause: op.clause, before: op.before, current };
    });
    out.set(String(i), { kind: "clause-ops", operations });
  });

  return out;
}

interface RawRow {
  comment_id: string;
  comment_seq: number;
  comment_type: "drift" | "plan_revision";
  source: "human" | "agent" | null;
  author_name: string;
  content: string;
  reason: string | null;
  created_at: Date;
  decision_seq: number | null;
  decision_title: string | null;
  decision_spec_handle: string | null;
  section_id: string | null;
  section_type: string | null;
  section_title: string | null;
  section_content: string | null;
  doc_id: string;
  doc_handle: string;
  doc_title: string;
  doc_type: string;
  doc_status: string;
  // spec-566 t-9 — null on every row that is not an AC supersession proposal.
  ac_id: string | null;
  ac_seq: number | null;
  ac_kind: string | null;
  ac_statement: string | null;
  cause_seq: number | null;
  cause_doc_id: string | null;
  cause_doc_handle: string | null;
  assignee_id: string | null;
  assignee_name: string | null;
  assignee_email: string | null;
  cursor_ts: string;
}

// A cursor holds the row's created_at at the column's full microsecond precision, as
// text. Through a JavaScript Date it would lose the microseconds, and the next page's
// `(created_at, id) <` predicate would then skip a row filed within the same millisecond
// as the page's last row.
function encodeCursor(createdAtExact: string, commentId: string): string {
  return Buffer.from(`${createdAtExact}|${commentId}`, "utf8").toString("base64url");
}

/** created_at at microsecond precision, in UTC, the form `encodeCursor` carries. */
const CURSOR_TS = sql`to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The refusal for a cursor this inbox did not issue, or one that was cut short. */
export const INVALID_DRIFT_CURSOR_CODE = "invalid_drift_cursor";

/**
 * Decode a cursor, or refuse it. A cursor that cannot be read is never treated as the
 * first page: the caller believes it is on a later page, and silently restarting would
 * hand it page one again under that belief.
 */
function decodeCursor(cursor: string): { createdAt: string; commentId: string } {
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const sepIdx = decoded.lastIndexOf("|");
  const createdAt = sepIdx === -1 ? "" : decoded.slice(0, sepIdx);
  const commentId = sepIdx === -1 ? "" : decoded.slice(sepIdx + 1);
  // A date off the calendar (Feb 30) parses in JavaScript by rolling over, then fails
  // the database's cast; requiring the same calendar day back refuses it here instead.
  const parsed = Date.parse(createdAt);
  const onCalendar = !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === createdAt.slice(0, 10);
  if (!CURSOR_TS_RE.test(createdAt) || !onCalendar || !UUID_RE.test(commentId)) {
    throw new ValidationError(
      "The drift inbox cursor could not be read: pass back the exact cursor the previous page returned, " +
        "or omit it to start again from the newest item.",
      INVALID_DRIFT_CURSOR_CODE,
    );
  }
  return { createdAt, commentId };
}

export async function listDriftInbox(
  memexId: string,
  opts: ListDriftInboxOptions = {},
): Promise<DriftInboxPage> {
  const requestedLimit = opts.limit ?? DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(requestedLimit)));

  const cursor = opts.cursor ? decodeCursor(opts.cursor) : null;

  // Resolve the parent doc through whichever target column the comment uses
  // (section_id → doc_sections.doc_id; decision_id → decisions.doc_id;
  // task_id → tasks.doc_id). COALESCE picks the first non-null. The
  // inbox cares about the doc-level location, not which target type the
  // comment was anchored to.
  //
  // We fetch `limit + 1` so we can tell if a next page exists without a count
  // query; the extra row, if present, is dropped from the response and used to
  // mint `nextCursor`.
  // Pass the cursor timestamp as an ISO string with an explicit timestamptz cast so
  // postgres-js doesn't try to bind the Date through its parameter encoder (which
  // chokes on the Bind step here for reasons specific to this SQL shape).
  const cursorClause = cursor
    ? sql`AND (c.created_at, c.id) < (${cursor.createdAt}::timestamptz, ${cursor.commentId}::uuid)`
    : sql``;

  const filter: DriftScopeFilter = {
    docHandle: opts.docHandle ?? null,
    kind: opts.kind ?? null,
    assignees: opts.assignees ?? null,
  };
  const scope = openDriftScope(memexId, filter);

  // The total is a first-page fact: counting again on every page turn would make
  // paging through N items cost N/limit extra aggregates for a number already shown.
  const totalPromise = cursor ? Promise.resolve(null) : countDriftInbox(memexId, filter);

  const rowsPromise = db.execute(sql`
    SELECT
      c.id              AS comment_id,
      c.seq             AS comment_seq,
      c.comment_type    AS comment_type,
      c.source          AS source,
      c.author_name     AS author_name,
      c.content         AS content,
      c.reason          AS reason,
      c.created_at      AS created_at,
      ${CURSOR_TS}      AS cursor_ts,
      dec.seq           AS decision_seq,
      dec.title         AS decision_title,
      dec_spec.handle   AS decision_spec_handle,
      s.id              AS section_id,
      s.section_type    AS section_type,
      s.title           AS section_title,
      s.content         AS section_content,
      d.id              AS doc_id,
      d.handle          AS doc_handle,
      d.title           AS doc_title,
      d.doc_type        AS doc_type,
      d.status          AS doc_status,
      -- spec-566 t-9: the criterion a supersession proposal targets.
      a.id              AS ac_id,
      a.seq             AS ac_seq,
      a.kind            AS ac_kind,
      a.statement       AS ac_statement,
      -- spec-583 t-13: the decision a supersession proposal was filed under (0161).
      cause.seq         AS cause_seq,
      cause_doc.id      AS cause_doc_id,
      cause_doc.handle  AS cause_doc_handle,
      -- spec-605 dec-5: who the item is assigned to for solving.
      assignee.id       AS assignee_id,
      assignee.name     AS assignee_name,
      assignee.email    AS assignee_email
    FROM doc_comments c
    ${scope.joins}
    -- Display-only joins below: each is a LEFT JOIN on a primary key, so neither
    -- can change which rows match the shared scope.
    LEFT JOIN decisions dec ON dec.id = c.drift_decision_id
    -- The decision's owning SPEC (for the canonical /specs/:h/decisions/:h URL).
    -- Gated to doc_type='spec' so a decision on a non-spec doc degrades to no-link.
    LEFT JOIN documents dec_spec ON dec_spec.id = dec.doc_id AND dec_spec.doc_type = 'spec'
    LEFT JOIN users assignee ON assignee.id = c.assignee_user_id
    WHERE ${scope.where}
      ${cursorClause}
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ${limit + 1}
  `) as unknown as Promise<RawRow[]>;

  const [rows, total] = await Promise.all([rowsPromise, totalPromise]);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  const rowCursors = pageRows.map((r) => encodeCursor(r.cursor_ts, r.comment_id));
  const nextCursor = hasMore && last ? rowCursors[rowCursors.length - 1] : null;

  // One extra query for the whole page, not one per operation [per std-39].
  const proposals = await resolveProposals(
    memexId,
    pageRows.map((r) => ({
      docId: r.doc_id,
      commentType: r.comment_type,
      content: r.content,
      acStatement: r.ac_statement,
    })),
  );

  const testsByAcSeqAndDoc = await taggedTestsForPage(memexId, pageRows);

  const items: DriftInboxRow[] = pageRows.map((r, i) => ({
    commentId: r.comment_id,
    // The `(doc_id, seq)` allocator mints per-doc `c-N` handles (schema.ts);
    // derive the canonical form here so every consumer gets the same string.
    commentHandle: `c-${r.comment_seq}`,
    commentType: r.comment_type,
    kind: rowKind(r.comment_type, r.ac_id),
    source: r.source,
    authorName: r.author_name,
    content: r.content,
    reason: driftRowReason(r.reason, r.content, rowKind(r.comment_type, r.ac_id)),
    proposedContent: normalizeProposedContent(r.comment_type, r.content),
    proposal: proposals.get(String(i)) ?? null,
    // Raw SQL via db.execute returns timestamptz as ISO string; DriftInboxRow.createdAt
    // is typed as Date for callers, so coerce here.
    createdAt: r.created_at instanceof Date ? r.created_at : new Date(r.created_at),
    // dec-N handle derived from the per-doc seq (same convention as commentHandle).
    decision:
      r.decision_seq != null
        ? {
            handle: `dec-${r.decision_seq}`,
            title: r.decision_title ?? "",
            specHandle: r.decision_spec_handle ?? null,
          }
        : null,
    section: r.section_id
      ? {
          id: r.section_id,
          sectionType: r.section_type ?? "",
          title: r.section_title,
          content: r.section_content ?? "",
        }
      : null,
    doc: {
      id: r.doc_id,
      handle: r.doc_handle,
      title: r.doc_title,
      docType: r.doc_type,
      status: r.doc_status,
    },
    ac:
      r.ac_id && r.ac_seq != null
        ? {
            handle: `ac-${r.ac_seq}`,
            kind: r.ac_kind ?? "",
            statement: r.ac_statement ?? "",
            tests: testsByAcSeqAndDoc.get(`${r.doc_handle}#${r.ac_seq}`) ?? [],
          }
        : null,
    cause:
      r.ac_id && r.cause_seq != null && r.cause_doc_handle
        ? {
            specHandle: r.cause_doc_handle,
            decisionHandle: `dec-${r.cause_seq}`,
            crossSpec: r.cause_doc_id !== r.doc_id,
          }
        : null,
    awaitingOtherSpec:
      !!opts.docHandle && r.cause_doc_handle === opts.docHandle && r.cause_doc_id !== r.doc_id,
    assignee: r.assignee_id
      ? { userId: r.assignee_id, name: r.assignee_name, email: r.assignee_email }
      : null,
  }));

  return { items, nextCursor, total, rowCursors };
}

/**
 * spec-583 t-5 — the tests tagged to each criterion on this page, in ONE read of
 * test_event_latest scoped by memex_id [std-39]: one row per (subject_ref,
 * test_identifier), units per criterion. The canonical ref comes from `buildAcRef`,
 * the same builder the AC tab joins on, so the two surfaces cannot disagree on which
 * tests a criterion has. Keyed by `<docHandle>#<acSeq>` for the page mapping.
 */
async function taggedTestsForPage(
  memexId: string,
  pageRows: Array<{ ac_id: string | null; ac_seq: number | null; doc_handle: string | null }>,
): Promise<Map<string, DriftInboxAc["tests"]>> {
  const out = new Map<string, DriftInboxAc["tests"]>();
  const targets = pageRows.filter((r) => r.ac_id && r.ac_seq != null && r.doc_handle);
  if (targets.length === 0) return out;

  const [slugs] = await db
    .select({ namespace: namespaces.slug, memex: memexes.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (!slugs) return out;

  const keyByRef = new Map<string, string>();
  for (const r of targets) {
    const ref = buildAcRef({ ...slugs, briefHandle: r.doc_handle! }, r.ac_seq!);
    keyByRef.set(ref, `${r.doc_handle}#${r.ac_seq}`);
    out.set(`${r.doc_handle}#${r.ac_seq}`, []);
  }
  const rows = await db
    .select({
      subjectRef: testEventLatest.subjectRef,
      testIdentifier: testEventLatest.testIdentifier,
      latestStatus: testEventLatest.latestStatus,
      latestRunAt: testEventLatest.latestRunAt,
    })
    .from(testEventLatest)
    .where(and(eq(testEventLatest.memexId, memexId), inArray(testEventLatest.subjectRef, [...keyByRef.keys()])));
  for (const row of rows) {
    const key = keyByRef.get(row.subjectRef);
    if (!key) continue;
    out.get(key)!.push({
      testIdentifier: row.testIdentifier === "" ? null : row.testIdentifier,
      latestStatus: row.latestStatus as "pass" | "fail" | "error",
      latestRunAt: row.latestRunAt,
    });
  }
  // A stable order, chosen for the review moment: a red test still tagged is the one
  // most likely to assert the OLD statement, so failures and errors read first, then
  // by identifier. Without it the order follows the query plan and can change between
  // two openings of the same row.
  const rank = (s: string) => (s === "pass" ? 1 : 0);
  for (const tests of out.values()) {
    tests.sort(
      (a, b) =>
        rank(a.latestStatus) - rank(b.latestStatus) ||
        (a.testIdentifier ?? "").localeCompare(b.testIdentifier ?? ""),
    );
  }
  return out;
}
