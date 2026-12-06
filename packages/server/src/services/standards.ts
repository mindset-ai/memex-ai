// ── Standards (t-10 / doc-10 Slice 4) ───────────────────────
// Per dec-3, dec-14, dec-15, dec-17, dec-18: standards are ordinary documents with
// docType='standard'. No new tables — they reuse `documents`, `doc_sections`, and
// `doc_comments` (drift flags are typed comments with comment_type='drift').
//
// What's here:
//   - listStandards / getStandard              — read helpers (no docType-elsewhere logic)
//   - createStandard                            — author a new standard with sections
//   - updateStandardByInstruction               — agent-driven content edit (records the
//                                                  instruction as a discussion comment so
//                                                  there's an audit trail; the actual edit
//                                                  flows through section(verb: "update") in the
//                                                  agent's existing pipeline)
//   - flagDrift                                  — post a typed comment (comment_type='drift',
//                                                  source='agent') against a section of a
//                                                  standard. Source is server-stamped per
//                                                  the t-4 contract — callers can't override.
//   - findStandardsAffectedByDecision           — Postgres FTS (to_tsvector +
//                                                  plainto_tsquery) over doc_sections.content
//                                                  in this account's standards, looking for
//                                                  `[per dec-N]` references. Used by t-13's
//                                                  decision-triggered staleness flow.
//
// All helpers are account-scoped. Cross-account leakage is prevented at the query level —
// every read joins to documents.account_id = $1, every drift comment carries account_id.

import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  documents,
  docSections,
  docComments,
  decisions,
  standardClauses,
} from "../db/schema.js";
import type { Doc, DocSection, DocComment, StandardClause } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";
import { nextStandardHandle } from "./documents.js";
import { addComment } from "./comments.js";
import { DOC_TYPES, type DocType } from "../types/roles.js";
import { embedAndStoreDoc } from "./memex-embeddings.js";
import { withSeqRetry } from "./shared/sequence.js";

// Hard-pin the docType locally so any future renames flow through one place. Keeps the
// service decoupled from string literals scattered across callers.
const STANDARD_DOC_TYPE: DocType = DOC_TYPES[1]; // 'standard' — guarded by the union
if (STANDARD_DOC_TYPE !== "standard") {
  // Defensive — DOC_TYPES is the source of truth and this should always be 'standard'.
  throw new Error(
    `Unexpected DOC_TYPES[1] (${STANDARD_DOC_TYPE}); standards service expects 'standard'.`,
  );
}

// ── Types ────────────────────────────────────────────

export interface StandardSectionInput {
  /** Conventionally `do`, `dont`, `verify`, `overview`, `rule-1`, etc. — free-form. */
  sectionType: string;
  title?: string;
  /** Markdown body. May contain `[per dec-N]` references for decision provenance. */
  content: string;
}

export interface CreateStandardInput {
  title: string;
  /**
   * Ordered sections rendered by the UI / formatters. At least one section is required —
   * a standard with no rule content isn't a standard.
   */
  sections: StandardSectionInput[];
  /** Optional summary line surfaced in list views. Stored as the first section if provided. */
  description?: string;
}

export interface StandardWithSections extends Doc {
  sections: DocSection[];
  /** Live clauses across all sections (spec-150/161), ordered by allocate-once seq.
   * Group by `sectionId` for rendering; each carries its `cl-N` handle via `seq`. */
  clauses: StandardClause[];
  /** Drift markers — open `comment_type='drift'` comments scoped to this standard. */
  driftCount: number;
}

export interface StandardListEntry {
  id: string;
  handle: string;
  title: string;
  status: string;
  createdAt: Date;
  statusChangedAt: Date;
  sectionCount: number;
  /** Open drift-typed comments across all sections of this standard. */
  driftCount: number;
}

// ── Helpers ────────────────────────────────────────────

// Exported for the accept path (spec-530 t-4, `standard-accept.ts`), which must apply a
// proposal through the SAME memex-scope + standard-type guard the propose path uses.
export async function loadOwnedStandard(
  memexId: string,
  standardId: string,
): Promise<Doc> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, standardId), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Standard ${standardId} not found`);
  }
  if (doc.docType !== STANDARD_DOC_TYPE) {
    throw new ValidationError(
      `Document ${doc.handle} is a ${doc.docType}, not a standard. Use the generic doc tools for non-standard docs.`,
    );
  }
  return doc;
}

async function countOpenDriftCommentsForDocs(
  memexId: string,
  docIds: string[],
): Promise<Map<string, number>> {
  if (docIds.length === 0) return new Map();

  // Section / decision / work-item comments all carry account_id directly (t-1). For
  // standards we typically only see section-targeted drift comments, but join via the
  // section→doc edge to be future-proof if drift on decisions/work-items emerges.
  const rows = await db
    .select({
      docId: docSections.docId,
      count: sql<number>`count(${docComments.id})::int`,
    })
    .from(docComments)
    .innerJoin(docSections, eq(docComments.sectionId, docSections.id))
    .where(
      and(
        eq(docComments.memexId, memexId),
        eq(docComments.commentType, "drift"),
        sql`${docComments.resolvedAt} is null`,
        inArray(docSections.docId, docIds),
      ),
    )
    .groupBy(docSections.docId);

  const result = new Map<string, number>();
  for (const r of rows) {
    result.set(r.docId, Number(r.count));
  }
  return result;
}

// ── List + get ────────────────────────────────────────

export async function listStandards(
  memexId: string,
): Promise<StandardListEntry[]> {
  const rows = await db
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      createdAt: documents.createdAt,
      statusChangedAt: documents.statusChangedAt,
      sectionCount: sql<number>`count(${docSections.id})::int`,
    })
    .from(documents)
    .leftJoin(docSections, eq(documents.id, docSections.docId))
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, STANDARD_DOC_TYPE),
        sql`${documents.archivedAt} is null`,
      ),
    )
    .groupBy(documents.id)
    .orderBy(documents.createdAt);

  const driftCounts = await countOpenDriftCommentsForDocs(
    memexId,
    rows.map((r) => r.id),
  );

  return rows.map((r) => ({
    id: r.id,
    handle: r.handle,
    title: r.title,
    status: r.status,
    createdAt: r.createdAt,
    statusChangedAt: r.statusChangedAt,
    sectionCount: Number(r.sectionCount),
    driftCount: driftCounts.get(r.id) ?? 0,
  }));
}

export async function getStandard(
  memexId: string,
  standardId: string,
): Promise<StandardWithSections> {
  const doc = await loadOwnedStandard(memexId, standardId);
  const sections = await db
    .select()
    .from(docSections)
    .where(eq(docSections.docId, doc.id))
    .orderBy(docSections.seq);

  const clauses = await db
    .select()
    .from(standardClauses)
    .where(and(eq(standardClauses.docId, doc.id), ne(standardClauses.status, "deleted")))
    .orderBy(asc(standardClauses.seq));

  const driftCounts = await countOpenDriftCommentsForDocs(memexId, [doc.id]);
  return {
    ...doc,
    sections,
    clauses,
    driftCount: driftCounts.get(doc.id) ?? 0,
  };
}

// ── Create ────────────────────────────────────────────

export async function createStandard(
  memexId: string,
  input: CreateStandardInput,
  createdByUserId?: string,
): Promise<Mutated<StandardWithSections>> {
  const title = (input.title ?? "").trim();
  if (title.length === 0) {
    throw new ValidationError("Standard title must be a non-empty string");
  }

  if (!Array.isArray(input.sections) || input.sections.length === 0) {
    throw new ValidationError(
      "Standard must have at least one section. Provide sections[] with sectionType + content.",
    );
  }

  // Build the row plan up front so we can validate before opening a transaction.
  const seenSectionTypes = new Set<string>();
  const sectionRows = input.sections.map((s, idx) => {
    const sectionType = (s.sectionType ?? "").trim();
    if (sectionType.length === 0) {
      throw new ValidationError(`sections[${idx}].sectionType must be a non-empty string`);
    }
    if (seenSectionTypes.has(sectionType)) {
      // doc_sections has a (doc_id, section_type) unique constraint — fail loudly here so
      // the caller sees a clean validation error rather than a Postgres dup-key error.
      throw new ValidationError(
        `Duplicate sectionType '${sectionType}' in standard sections. Each sectionType must be unique within a document.`,
      );
    }
    seenSectionTypes.add(sectionType);
    if (typeof s.content !== "string") {
      throw new ValidationError(`sections[${idx}].content must be a string`);
    }
    const sectionTitle =
      s.title?.trim() && s.title.trim().length > 0
        ? s.title.trim()
        : sectionType.charAt(0).toUpperCase() + sectionType.slice(1);
    return { sectionType, title: sectionTitle, content: s.content };
  });

  return mutate(
    {},
    (created) => ({ memexId, docId: created.id, entity: "document", action: "created" }),
    async () => {
      // spec-187: the std-N handle mint is the racy MAX+1 read — concurrent
      // standard creates in the same memex can collide on
      // `documents_memex_id_handle_unique`. Pure-DB tx → retry it wholesale.
      const result = await withSeqRetry(() => db.transaction(async (tx) => {
    const handle = await nextStandardHandle(memexId, tx);
    const [doc] = await tx
      .insert(documents)
      .values({
        memexId,
        handle,
        title,
        docType: STANDARD_DOC_TYPE,
        // spec-449 dec-1: Standards are in force the moment they exist — born
        // 'approved' (the single canonical in-force value), never 'draft'. Same
        // rule as the agent create_standard path (agent/handlers/standards.ts).
        status: "approved",
        createdByUserId: createdByUserId ?? null,
      })
      .returning();

    // Optional `description` is rendered as a leading 'description' section so it is
    // editable through the same pipeline as any other standard content.
    const allRows: typeof sectionRows = [];
    if (input.description && input.description.trim().length > 0) {
      // If the caller already supplied a 'description' sectionType, don't double-insert.
      if (!seenSectionTypes.has("description")) {
        allRows.push({
          sectionType: "description",
          title: "Description",
          content: input.description.trim(),
        });
      }
    }
    allRows.push(...sectionRows);

    const sections = await tx
      .insert(docSections)
      .values(
        allRows.map((row, idx) => ({
          docId: doc.id,
          memexId,
          sectionType: row.sectionType,
          title: row.title,
          content: row.content,
          seq: idx + 1,
          position: idx + 1, // spec-150: display position == identity seq at creation
        })),
      )
      .returning();

    return { doc, sections };
  }), "documents_memex_id_handle_unique");

      // Fire-and-forget: embed every section in one provider batch. Failure is logged
      // inside the helper and does not surface to the caller — the standard is already
      // committed and the backfill script can replay missing rows.
      void embedAndStoreDoc(result.doc.id, { memexId }).catch(() => {
        // already logged inside the helper
      });

      return {
        ...result.doc,
        sections: result.sections,
        clauses: [],
        driftCount: 0,
      };
    },
  );
}

// ── Plain terms (spec-669 dec-1) ─────────────────────

/** The longest short name a Standard may carry: a few words, one line on a card. */
export const SHORT_NAME_MAX = 60;
/** The longest plain sentence a Standard may carry: one sentence, two lines on a card. */
export const PLAIN_SUMMARY_MAX = 240;

export interface StandardPlainTermsInput {
  /** A few words naming the rule as a person would say it. Empty clears it. */
  shortName?: string;
  /** One plain-language sentence saying what the rule asks for. Empty clears it. */
  plainSummary?: string;
  /**
   * Write a field only where the Standard has none. The check and the write are one
   * statement, so a value a person saves in the meantime is never replaced. For the
   * backfill; a person's own edit leaves this off.
   */
  keepExisting?: boolean;
}

// One field's value as it will be stored: `undefined` leaves the column alone, `null`
// clears it. Validation lives here so it runs before the write it protects (std-53).
function plainTermValue(raw: string | undefined, label: string, max: number): string | null | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") {
    throw new ValidationError(`${label} must be a string`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) {
    throw new ValidationError(`${label} must be ${max} characters or fewer (got ${trimmed.length})`);
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new ValidationError(`${label} must be a single line`);
  }
  return trimmed;
}

/**
 * Set a Standard's short name and/or plain-language sentence — what the Standards page
 * shows on a card in place of the full formal title (spec-669 dec-1).
 *
 * The ONE write path for both: the `standard(verb: 'describe')` tool and the web app's
 * edit control call this. A field that is not passed is left as it is; an empty one is
 * cleared. The text is supplied by the caller — the server never generates it (std-30
 * cl-6).
 */
export async function setStandardPlainTerms(
  memexId: string,
  standardId: string,
  input: StandardPlainTermsInput,
  ctx: RequestCtx = {},
): Promise<Mutated<Doc>> {
  const shortName = plainTermValue(input.shortName, "shortName", SHORT_NAME_MAX);
  const plainSummary = plainTermValue(input.plainSummary, "plainSummary", PLAIN_SUMMARY_MAX);
  if (shortName === undefined && plainSummary === undefined) {
    throw new ValidationError("Pass `shortName`, `plainSummary`, or both.");
  }
  // Memex scope + "is a Standard" in one place, before the write (std-7, std-53).
  await loadOwnedStandard(memexId, standardId);

  return mutate(
    ctx,
    { memexId, docId: standardId, entity: "document", action: "updated" },
    async () => {
      const [updated] = await db
        .update(documents)
        .set({
          ...(shortName !== undefined
            ? { shortName: input.keepExisting ? sql`coalesce(${documents.shortName}, ${shortName})` : shortName }
            : {}),
          ...(plainSummary !== undefined
            ? {
                plainSummary: input.keepExisting
                  ? sql`coalesce(${documents.plainSummary}, ${plainSummary})`
                  : plainSummary,
              }
            : {}),
        })
        .where(and(eq(documents.id, standardId), eq(documents.memexId, memexId)))
        .returning();
      return updated;
    },
  );
}

// ── Update by instruction ────────────────────────────

export interface UpdateStandardByInstructionResult {
  standard: Doc;
  /** The discussion comment recording the instruction (audit trail). */
  instructionComment: DocComment;
}

/**
 * Record an agent-driven update *instruction* against a standard. Per dec-14 / Section 6
 * of doc-10, the receiving side is agentic — the actual prose edits flow through the
 * agent's existing edit pipeline (calling `section(verb: "update")`). What this helper captures
 * is the audit trail: a discussion comment on the first section of the standard
 * (sourced 'agent' when the agent calls it via MCP) explaining what change was requested
 * and why. The agent's content edits are subsequent calls to `section(verb: "update")`.
 *
 * Why a comment, not a status / metadata column: dec-3 prohibits standard-specific
 * satellite tables; dec-18 says drift / staleness flags reuse `doc_comments`. Capturing
 * the instruction the same way keeps everything in the document substrate.
 */
export async function updateStandardByInstruction(
  memexId: string,
  standardId: string,
  instruction: string,
  authorName: string = "Memex agent",
): Promise<Mutated<UpdateStandardByInstructionResult>> {
  const trimmed = (instruction ?? "").trim();
  if (trimmed.length === 0) {
    throw new ValidationError("instruction must be a non-empty string");
  }

  const standard = await loadOwnedStandard(memexId, standardId);

  // First section — usually 'description' or 'overview'. Standards always have at least
  // one section (createStandard enforces it).
  const [firstSection] = await db
    .select()
    .from(docSections)
    .where(eq(docSections.docId, standard.id))
    .orderBy(docSections.seq)
    .limit(1);

  if (!firstSection) {
    // Shouldn't happen — defensive for standards created outside this service.
    throw new ValidationError(
      `Standard ${standard.handle} has no sections to anchor the instruction comment.`,
    );
  }

  return mutate(
    {},
    { memexId, docId: standard.id, entity: "document", action: "updated" },
    async () => {
      const instructionComment = await addComment(
        memexId,
        firstSection.id,
        authorName,
        `Update instruction:\n\n${trimmed}`,
        {
          type: "plan_revision",
          // Source is server-stamped — callers don't pass it. The MCP boundary always
          // resolves source='agent'; non-MCP callers (REST, etc.) get the schema default
          // ('human') which is fine for direct human-issued instructions.
          source: "agent",
        },
      );

      return { standard, instructionComment };
    },
  );
}

// ── standard(verb: "propose-change") (t-8) ─────────────────────
// Agent-authored proposal to update a specific standard section. Lands as a typed
// `plan_revision` comment whose body is structured so the React UI's review/accept
// surface (t-12) can extract the proposed replacement text and render a diff.
//
// Body shape (stable contract — t-12 parses this):
//
//   **Proposed change to section [<sectionType>]**
//
//   <rationale or "(no rationale provided)">
//
//   ~~~proposed-content
//   <proposed full section text>
//   ~~~
//
// The ~~~ fence (not ```) is intentional: proposed content frequently contains
// triple-backtick code blocks, which would prematurely terminate a ``` fence.
// ~~~ is far less common in markdown source and keeps the parser unambiguous.
// Keep the fence + language tag stable; the t-12 UI looks for them specifically.

const PROPOSED_CONTENT_FENCE_OPEN = "~~~proposed-content";
const PROPOSED_CONTENT_FENCE_CLOSE = "~~~";

// spec-530 t-1 (dec-1) — the clause-grained contract that supersedes the whole-section
// one above. A proposal is an ordered SET of operations on ONE section's clauses.
const PROPOSED_CLAUSES_FENCE_OPEN = "~~~proposed-clauses";
const PROPOSED_CLAUSES_FENCE_CLOSE = "~~~";
const PROPOSAL_SCHEMA_VERSION = 1;

/**
 * One operation in a proposal. The target is always a canonical `cl-N` handle, never a
 * position [per std-10] — an ordinal captured at authoring time is stale by construction,
 * since a clause inserted ahead of the target shifts it (see spec-530 s-3, issue-1).
 *
 * `before` is the target clause's body AS READ WHEN THE PROPOSAL WAS AUTHORED. It is the
 * staleness evidence dec-3's guard compares against at accept time, and it is captured by
 * the SERVER from live clauses — never accepted from the caller, who could otherwise forge
 * agreement with a clause they never read.
 *
 * `add` has no `before` (there is nothing there yet); it names an ANCHOR it sits relative
 * to, and dec-3's check for it is that the anchor still exists.
 */
export type ClauseOperation =
  | { op: "edit"; clause: string; before: string; after: string }
  | { op: "delete"; clause: string; before: string }
  | { op: "add"; anchor: string; placement: "before" | "after"; body: string };

/**
 * What a `plan_revision` body turned out to be. `legacy` is a pre-spec-530 whole-section
 * replacement: readable, but not applyable by the clause-grained accept path. Stragglers
 * are converted by spec-530 t-11; until then a reader DEGRADES rather than crashing, which
 * is why this is a discriminated result and not a throw (spec-530 ac-18).
 */
export type ParsedProposal =
  | { kind: "clause-ops"; operations: ClauseOperation[] }
  | { kind: "legacy"; proposed: string };

/**
 * Extract the text between a fence pair, or null when the fence isn't there.
 *
 * Both fences are LINE-ANCHORED — a `~~~` has to start a line to close the block. That is
 * ordinary markdown fence semantics, and here it is what makes the encoding total: the
 * JSON payload is a single line, so a `~~~` occurring INSIDE a clause body can never be
 * mistaken for the terminator. The previous bare-`indexOf` parser truncated at the first
 * `~~~` anywhere in the content, which is the class of silent corruption this contract
 * cannot afford now that it carries the text an accept applies verbatim.
 */
function extractFenced(body: string, open: string, close: string): string | null {
  const openAt = body.indexOf(open);
  if (openAt === -1) return null;
  // The open fence must itself start a line (or the body).
  if (openAt > 0 && body[openAt - 1] !== "\n") return null;
  const after = body.slice(openAt + open.length);
  const closeAt = after.indexOf(`\n${close}`);
  if (closeAt === -1) return null;
  return after.slice(0, closeAt).replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

/** A one-line, human-readable summary of what the proposal does, for the comment header. */
function summarizeOperations(operations: ClauseOperation[]): string {
  const counts = { edit: 0, add: 0, delete: 0 };
  for (const o of operations) counts[o.op] += 1;
  const parts = [
    counts.edit > 0 ? `${counts.edit} edited` : null,
    counts.add > 0 ? `${counts.add} added` : null,
    counts.delete > 0 ? `${counts.delete} deleted` : null,
  ].filter((p): p is string => p !== null);
  const total = operations.length;
  return `${total} clause operation${total === 1 ? "" : "s"} (${parts.join(", ")})`;
}

export interface ProposeStandardChangeResult {
  /** The standard the section belongs to. */
  standard: Doc;
  /** The section that was targeted. */
  section: DocSection;
  /** The plan_revision comment that holds the proposal. */
  comment: DocComment;
}

/**
 * Build the structured comment body for a proposed standard change. Exported for
 * t-12's UI parser to round-trip against, plus for tests that want to assert the
 * exact contract.
 */
export function buildProposedChangeBody(
  sectionType: string,
  operations: ClauseOperation[],
  rationale?: string,
): string {
  const rat = rationale?.trim() && rationale.trim().length > 0
    ? rationale.trim()
    : "(no rationale provided)";
  // The payload is JSON rather than nested markdown fences, deliberately. A proposal
  // now carries up to 2N clause bodies (a before AND an after per operation), and real
  // clause bodies contain code blocks — the previous contract already had to pick `~~~`
  // because ``` was common, and with 2N bodies a delimiter-based encoding eventually
  // meets its own delimiter. JSON escaping makes the round-trip exact for ANY content,
  // which is what ac-7 requires and what dec-3's byte-for-byte comparison depends on.
  // The human reads the rendered diff on the Inbox row (t-7), not this block.
  const payload = JSON.stringify({ v: PROPOSAL_SCHEMA_VERSION, operations });
  return [
    `**Proposed change to section [${sectionType}]** — ${summarizeOperations(operations)}`,
    "",
    rat,
    "",
    PROPOSED_CLAUSES_FENCE_OPEN,
    payload,
    PROPOSED_CLAUSES_FENCE_CLOSE,
  ].join("\n");
}

/**
 * The PRE-spec-530 writer: one whole-section replacement in a `~~~proposed-content`
 * fence. Retained ONLY so `proposeStandardChange` keeps working unchanged until t-2
 * migrates it to the operation set — at which point this goes, and nothing writes the
 * legacy shape any more. `parseProposedChangeBody` still READS it after that (t-9), for
 * the stragglers t-11 converts. Two writers would be drift; a writer plus a reader for
 * rows already in the database is a migration.
 */
export function buildLegacyProposedChangeBody(
  sectionType: string,
  proposed: string,
  rationale?: string,
): string {
  const rat = rationale?.trim() && rationale.trim().length > 0
    ? rationale.trim()
    : "(no rationale provided)";
  return [
    `**Proposed change to section [${sectionType}]**`,
    "",
    rat,
    "",
    PROPOSED_CONTENT_FENCE_OPEN,
    proposed,
    PROPOSED_CONTENT_FENCE_CLOSE,
  ].join("\n");
}

/** Shape-check one decoded operation. A malformed entry makes the WHOLE payload
 *  unparseable rather than silently dropping an operation — a proposal that applies
 *  a subset of what was reviewed is the failure ac-10 exists to prevent. */
function isClauseOperation(value: unknown): value is ClauseOperation {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  if (o.op === "edit") {
    return (
      typeof o.clause === "string" &&
      typeof o.before === "string" &&
      typeof o.after === "string"
    );
  }
  if (o.op === "delete") {
    return typeof o.clause === "string" && typeof o.before === "string";
  }
  if (o.op === "add") {
    return (
      typeof o.anchor === "string" &&
      (o.placement === "before" || o.placement === "after") &&
      typeof o.body === "string"
    );
  }
  return false;
}

/**
 * Parser companion for buildProposedChangeBody — pull the proposed-content payload
 * out of a comment body. Returns null if the comment isn't shaped like a proposal.
 *
 * Exported for its two real consumers: the Drift Inbox read model (which renders the
 * diff) and `acceptStandardChange` (which applies it). The "future server-side accept
 * flow" this comment used to point at is no longer future and no longer a route —
 * spec-530 dec-6 deleted the dead REST endpoint; the verb is the accept path.
 */
export function parseProposedChangeBody(body: string): ParsedProposal | null {
  // The clause-grained shape first — it is what everything written from spec-530
  // onwards carries.
  const payload = extractFenced(
    body,
    PROPOSED_CLAUSES_FENCE_OPEN,
    PROPOSED_CLAUSES_FENCE_CLOSE,
  );
  if (payload !== null) {
    try {
      const decoded: unknown = JSON.parse(payload);
      const ops = (decoded as { operations?: unknown })?.operations;
      if (Array.isArray(ops) && ops.length > 0 && ops.every(isClauseOperation)) {
        return { kind: "clause-ops", operations: ops };
      }
    } catch {
      // Fall through: a corrupt payload is not a proposal we can apply. Returning
      // null (rather than throwing) keeps one bad row from breaking the Inbox for
      // every other item on the page.
    }
    return null;
  }

  // A pre-spec-530 whole-section replacement. Still readable, NOT applyable by the
  // clause-grained accept path — the caller decides what to do with that (t-11
  // converts the stragglers; t-9 renders them as unapplyable-with-a-reason).
  const legacy = extractFenced(
    body,
    PROPOSED_CONTENT_FENCE_OPEN,
    PROPOSED_CONTENT_FENCE_CLOSE,
  );
  if (legacy !== null) return { kind: "legacy", proposed: legacy };

  return null;
}

/**
 * What a CALLER supplies: which clauses change and what they should say. Targets are
 * clause ids resolved from `cl-N` refs at the boundary [per std-10]. Note what is
 * absent — the caller never supplies a "before". That text is read by the server from
 * the live clause, because a caller who could supply it could forge agreement with a
 * clause they never read, and dec-3's whole guard rests on that text being evidence.
 */
export type ProposalOperationInput =
  | { op: "edit"; clauseId: string; after: string }
  | { op: "delete"; clauseId: string }
  | { op: "add"; anchorClauseId: string; placement: "before" | "after"; body: string };

/** The clause a given operation targets (the edited/deleted one, or an add's anchor). */
function targetClauseId(op: ProposalOperationInput): string {
  return op.op === "add" ? op.anchorClauseId : op.clauseId;
}

export async function proposeStandardChange(
  memexId: string,
  operations: ProposalOperationInput[],
  rationale?: string,
  // spec-669 dec-8: the one-line reason the Inbox row shows. The `standard` tool
  // requires it; service callers without one get the rationale's first sentence.
  options: { authorName?: string; reason?: string | null } = {},
  ctx: RequestCtx = {},
): Promise<Mutated<ProposeStandardChangeResult>> {
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new ValidationError(
      "A proposal must carry at least one clause operation (edit, add, or delete).",
    );
  }

  // Load every targeted clause, memex-scoped and live. A soft-deleted target is
  // refused rather than silently skipped: proposing an edit to a clause that no longer
  // exists is a mistake worth surfacing at authoring time, not at accept time.
  const rows = await Promise.all(
    operations.map(async (op) => {
      const id = targetClauseId(op);
      const clause = await db.query.standardClauses.findFirst({
        where: and(eq(standardClauses.id, id), eq(standardClauses.memexId, memexId)),
      });
      if (!clause) throw new NotFoundError(`Clause ${id} not found`);
      if (clause.status === "deleted") {
        throw new ValidationError(
          `Clause cl-${clause.seq} is deleted and cannot be the target of a proposal.`,
        );
      }
      return clause;
    }),
  );

  // dec-1: a proposal is ONE section's business. The section is DERIVED from the
  // clauses rather than supplied, so it cannot disagree with them — and a set that
  // spans two sections has no coherent review item, since the Inbox row renders one
  // section's diff (ac-8).
  const sectionIds = [...new Set(rows.map((r) => r.sectionId))];
  if (sectionIds.length > 1) {
    throw new ValidationError(
      `A proposal targets one section's clauses; this set spans ${sectionIds.length}. Split it into one proposal per section.`,
    );
  }

  const section = await db.query.docSections.findFirst({
    where: eq(docSections.id, sectionIds[0]),
  });
  if (!section) {
    throw new NotFoundError(`Section ${sectionIds[0]} not found`);
  }

  // Account-scope + standard-type check.
  const standard = await loadOwnedStandard(memexId, section.docId);

  // Build the stored operations: handles for targets, server-read text for the
  // "before". Order is the caller's, preserved exactly (ac-7).
  const stored: ClauseOperation[] = operations.map((op, i) => {
    const clause = rows[i];
    const handle = `cl-${clause.seq}`;
    if (op.op === "edit") {
      if (typeof op.after !== "string" || op.after.trim().length === 0) {
        throw new ValidationError(`Operation ${i + 1} (edit ${handle}) needs replacement text.`);
      }
      return { op: "edit", clause: handle, before: clause.body, after: op.after };
    }
    if (op.op === "delete") {
      return { op: "delete", clause: handle, before: clause.body };
    }
    if (typeof op.body !== "string" || op.body.trim().length === 0) {
      throw new ValidationError(`Operation ${i + 1} (add near ${handle}) needs a clause body.`);
    }
    return { op: "add", anchor: handle, placement: op.placement, body: op.body };
  });

  const body = buildProposedChangeBody(section.sectionType, stored, rationale);

  // Two emits per dec-2 (spec-143) — mirrors flagDrift's dual emit:
  //  - comment.created fires from inside addComment for any tab subscribed to the standard doc.
  //  - standard_drift.created fires here for the StandardList aggregate drift-count subscriber,
  //    so the drift-count chip refetches when a plan-revision proposal lands (spec-156 ac-17).
  return mutate(
    ctx,
    { memexId, docId: section.docId, entity: "standard_drift", action: "created" },
    async () => {
      const comment = await addComment(
        memexId,
        section.id,
        options.authorName ?? "Memex agent",
        body,
        {
          type: "plan_revision",
          // Source server-stamped per t-4 contract.
          source: "agent",
          reason: options.reason ?? null,
        },
      );

      return { standard, section, comment };
    },
  );
}

// ── Drift flag ────────────────────────────────────────

/**
 * Post a drift comment on a section of a standard. `source` is server-stamped:
 * agent-mediated callers (MCP) always pass 'agent'; bare service-layer calls default to
 * 'agent' too because drift detection is conceptually an agent activity. Per the t-4
 * contract this fn does NOT accept a caller-supplied source — that prevents spoofing.
 */
export async function flagDrift(
  memexId: string,
  standardSectionId: string,
  observation: string,
  // spec-669 dec-8: `reason` is the one-line sentence the Inbox row shows.
  options: { authorName?: string; driftDecisionId?: string | null; reason?: string | null } = {},
  ctx: RequestCtx = {},
): Promise<Mutated<DocComment>> {
  const trimmed = (observation ?? "").trim();
  if (trimmed.length === 0) {
    throw new ValidationError("observation must be a non-empty string");
  }

  // Verify the section belongs to a standard document in this account.
  const section = await db.query.docSections.findFirst({
    where: eq(docSections.id, standardSectionId),
  });
  if (!section) {
    throw new NotFoundError(`Section ${standardSectionId} not found`);
  }

  // Account-scope check, plus standard-type check — both via loadOwnedStandard.
  await loadOwnedStandard(memexId, section.docId);

  // Two emits per dec-2 (doc-16) — independent invariants:
  //  - comment.created fires from inside addComment for any tab subscribed to the standard doc.
  //  - standard_drift.created fires here for the StandardList aggregate drift-count subscriber.
  return mutate(
    ctx,
    { memexId, docId: section.docId, entity: "standard_drift", action: "created" },
    async () =>
      addComment(
        memexId,
        standardSectionId,
        options.authorName ?? "Memex agent",
        trimmed,
        // spec-497 dec-3: stamp the triggering decision (when known) so the
        // knowledge-graph endpoint reads drift→decision from a column.
        {
          type: "drift",
          source: "agent",
          driftDecisionId: options.driftDecisionId ?? null,
          reason: options.reason ?? null,
        },
      ),
  );
}

// ── Decision-affected lookup (FTS) ─────────────────────

export interface AffectedStandardMatch {
  standard: Doc;
  /** Sections that mention `[per dec-N]`. */
  matchingSections: DocSection[];
}

/**
 * Find every standard in the account whose section content references a given decision
 * via the conventional `[per dec-N]` inline citation (Section 6 of doc-10, dec-17).
 *
 * Lookup mechanism: Postgres FTS over the materialised `doc_sections.content_tsv`
 * generated column (added in 0027_v2_deferral_fixes via t-20 W-D). The
 * `doc_sections_content_tsv_idx` GIN index turns the FTS narrow from a sequential scan
 * into a bitmap index scan, which matters once standard volume grows past trivial.
 * A literal ILIKE post-filter confirms the `[per dec-N]` shape so we don't
 * false-positive on any section that happens to contain the words `dec` and `N`
 * separately.
 *
 * Idempotency / dedup: returns deterministic `Doc` rows; callers (t-13) decide how to
 * handle re-runs — typically by checking for an existing drift comment with the same
 * decision handle in its content.
 */
export async function findStandardsAffectedByDecision(
  memexId: string,
  decisionHandle: string,
): Promise<AffectedStandardMatch[]> {
  // Accept "dec-7", "DEC-7", and the bare "7" form just in case. Normalise to "dec-N".
  const handle = decisionHandle.trim().toLowerCase();
  const match = handle.match(/^(?:dec-)?(\d+)$/);
  if (!match) {
    throw new ValidationError(
      `Invalid decision handle '${decisionHandle}'. Expected format: 'dec-N' (e.g. 'dec-7').`,
    );
  }
  const seqNum = match[1];
  const normalisedHandle = `dec-${seqNum}`;

  // FTS-narrow: pass `dec-N` with the hyphen so plainto_tsquery tokenises it as
  // 'dec' & '-N' under the english config. That matches how the section body's
  // `[per dec-7]` reference also tokenises (the parser keeps the leading hyphen on the
  // numeric portion as the lexeme `'-7'`). Stripping the hyphen and passing
  // `dec ${seqNum}` would produce `'dec' & '7'` which DOES NOT MATCH the body's `'-7'`
  // lexeme — so the FTS narrow would silently drop every legitimate match.
  const ftsQuery = normalisedHandle;
  // Literal pattern: the post-filter that excludes false positives. ILIKE is case-insensitive
  // and exact on the bracketed form.
  const literalPattern = `%[per ${normalisedHandle}]%`;

  const rows = await db
    .select({
      docId: documents.id,
      docHandle: documents.handle,
      docTitle: documents.title,
      docDocType: documents.docType,
      docStatus: documents.status,
      docAccountId: documents.memexId,
      docParentDocId: documents.parentDocId,
      docCreatedAt: documents.createdAt,
      docStatusChangedAt: documents.statusChangedAt,
      docArchivedAt: documents.archivedAt,
      docNarrativeLastConsolidatedAt: documents.narrativeLastConsolidatedAt,
      sectionId: docSections.id,
      sectionDocId: docSections.docId,
      sectionType: docSections.sectionType,
      sectionTitle: docSections.title,
      sectionDescription: docSections.description,
      sectionContent: docSections.content,
      sectionPreamble: docSections.preamble,
      sectionSeq: docSections.seq,
      sectionPosition: docSections.position,
      sectionCreatedAt: docSections.createdAt,
      sectionUpdatedAt: docSections.updatedAt,
      sectionStatus: docSections.status,
      sectionPreviousStatus: docSections.previousStatus,
    })
    .from(docSections)
    .innerJoin(documents, eq(docSections.docId, documents.id))
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, STANDARD_DOC_TYPE),
        sql`${documents.archivedAt} is null`,
        // FTS pre-narrow against the materialised `content_tsv` generated column —
        // backed by the `doc_sections_content_tsv_idx` GIN index (t-20 W-D /
        // 0027_v2_deferral_fixes). Postgres rewrites the @@ to a bitmap index scan
        // so candidate sections are fetched without a sequential pass over the
        // table. The query string still passes through plainto_tsquery for the
        // 'dec-N' tokenisation alignment described above. The `content_tsv` column
        // is referenced via raw SQL because it isn't modelled in the Drizzle
        // schema (a generated column in InferSelectModel would force every
        // DocSection fixture to set it — see schema.ts comment).
        sql`doc_sections.content_tsv @@ plainto_tsquery('english', ${ftsQuery})`,
        // Literal post-filter (case-insensitive ILIKE for `[per dec-N]`)
        sql`${docSections.content} ilike ${literalPattern}`,
        // Exclude soft-deleted sections from drift matches (spec-107).
        sql`(${docSections.status} <> 'deleted' OR ${docSections.status} IS NULL)`,
      ),
    )
    .orderBy(documents.handle, docSections.seq);

  // Group rows by standard id.
  const byDoc = new Map<string, AffectedStandardMatch>();
  for (const row of rows) {
    let entry = byDoc.get(row.docId);
    if (!entry) {
      entry = {
        standard: {
          id: row.docId, memexId: row.docAccountId,
          handle: row.docHandle,
          title: row.docTitle,
          docType: row.docDocType,
          description: null,
          skillCapabilities: null,
          skillFrontmatter: null,
          status: row.docStatus,
          parentDocId: row.docParentDocId,
          createdByUserId: null,
          createdAt: row.docCreatedAt,
          statusChangedAt: row.docStatusChangedAt,
          archivedAt: row.docArchivedAt,
          narrativeLastConsolidatedAt: row.docNarrativeLastConsolidatedAt,
          isDemo: false,
          groundedInCode: false,
          groundedAt: null,
          groundedByUserId: null,
          groundedByName: null,
          sensitive: false,
          sensitiveByUserId: null,
          sensitiveByName: null,
          checkedOutBy: null,
          checkedOutAt: null,
          checkedOutThread: null,
          // spec-521: archive attribution + supersession are not selected above
          // (this reconstructs a partial Doc, like the other stub fields in this
          // literal). Drift matching only needs the standard's identity and
          // sections, so these stay null placeholders rather than widening the
          // select — nothing downstream of this match reads them.
          archiveReason: null,
          archivedByUserId: null,
          archivedByName: null,
          supersededByDocId: null,
          supersededAt: null,
          supersessionNote: null,
          // spec-448 t-1: not selected above (this reconstructs a partial Doc,
          // like the other stub fields in this literal) — placeholder default.
          version: 1,
          // spec-455: board key + placement attribution are Spec-only and not selected
          // above; a Standard has no board key, so null is also its true value.
          boardKey: null,
          placedByUserId: null,
          placedByName: null,
          placedAt: null,
          placedChannel: null,
          // spec-589: not selected above; a Standard never pauses, so null is its true value.
          pausedAt: null,
          draftAt: null,
          draftByUserId: null,
          draftByName: null,
          draftChannel: null,
          shortName: null,
          plainSummary: null,
        },
        matchingSections: [],
      };
      byDoc.set(row.docId, entry);
    }
    entry.matchingSections.push({
      id: row.sectionId,
      docId: row.sectionDocId,
      // spec-563 (0147): doc_sections now carries its own memex_id. This projection
      // reconstructs a partial DocSection and the match query is already scoped to one
      // Memex, so the section's tenant is the caller's — read from the scope rather than
      // re-selected, and never defaulted to something that could belong elsewhere.
      memexId,
      sectionType: row.sectionType,
      title: row.sectionTitle,
      description: row.sectionDescription,
      content: row.sectionContent,
      preamble: row.sectionPreamble,
      seq: row.sectionSeq,
      position: row.sectionPosition,
      createdAt: row.sectionCreatedAt,
      updatedAt: row.sectionUpdatedAt,
      status: row.sectionStatus,
      previousStatus: row.sectionPreviousStatus,
      // spec-122 activity contract — not selected by the standards-drift match
      // query (irrelevant to the affected-standards view), so null here.
      actorUserId: null,
      actorName: null,
      channel: null,
      // spec-448 t-1 — likewise not selected above.
      retiredAtVersion: null,
    });
  }
  return Array.from(byDoc.values());
}

/**
 * Resolve a decision UUID to its `dec-N` handle within an account. Convenience for the
 * MCP `affected_by_decision` tool, which takes a UUID rather than a handle.
 */
export async function getDecisionHandleById(
  memexId: string,
  decisionId: string,
): Promise<string> {
  const dec = await db.query.decisions.findFirst({
    where: and(eq(decisions.id, decisionId), eq(decisions.memexId, memexId)),
  });
  if (!dec) {
    throw new NotFoundError(`Decision ${decisionId} not found`);
  }
  return `dec-${dec.seq}`;
}

// ── Decision-triggered drift scan (t-13) ──────────────────────
// Per dec-28: when a decision flips to resolved, scan all standards in the same account
// for `[per dec-N]` references and post a typed `drift` comment on each affected section
// so standard owners know the rule may need review. This is the post-commit side-effect
// invoked from services/decisions.ts::resolveDecision.

const DEBUG_DRIFT_SCAN = process.env.DEBUG_AGENT !== "0";

/** Stable phrase used to detect previously-posted drift comments for the same decision. */
export const DRIFT_COMMENT_RESOLVED_MARKER = "was resolved";

/**
 * Build the drift comment body for a resolved decision. The phrase
 * `Decision dec-N ("<title>") was resolved` includes the handle and the marker phrase
 * (`was resolved`) — both used for idempotency lookup. Title can be edited later, so
 * dedup checks must NOT match on title — only on handle + marker.
 */
export function driftCommentBody(decisionHandle: string, decisionTitle: string): string {
  return `Decision ${decisionHandle} ("${decisionTitle}") was resolved; this rule may need review.`;
}

/**
 * Recover the triggering decision's handle from a drift comment body (spec-497 t-3,
 * the backfill parse). Anchored to the SAME `driftCommentBody` shape above — the
 * `dec-N` handle immediately follows `Decision ` and precedes the `("<title>")… was
 * resolved` marker. A regression test (drift-decision-marker) asserts a body built by
 * driftCommentBody always round-trips through this parser, so a copy edit that breaks
 * the two apart fails CI rather than silently zeroing out historical drift edges.
 * Returns null for any body that doesn't match (human-authored drift, legacy shapes).
 */
export function parseDriftDecisionHandle(content: string | null | undefined): string | null {
  const text = content ?? "";
  if (!text.includes(DRIFT_COMMENT_RESOLVED_MARKER)) return null;
  const m = /Decision (dec-\d+) \(/.exec(text);
  return m ? m[1] : null;
}

/**
 * Richer parse for the t-3 backfill: recover the decision's per-spec seq AND its title
 * from a drift comment body. `dec-N` handles are per-spec, so seq alone is ambiguous
 * across a memex; the quoted title is the tiebreak (matching decisions on seq+title).
 * Anchored to the SAME driftCommentBody shape. Returns null for non-matching bodies.
 */
export function parseDriftDecisionRef(
  content: string | null | undefined,
): { seq: number; title: string } | null {
  const text = content ?? "";
  if (!text.includes(DRIFT_COMMENT_RESOLVED_MARKER)) return null;
  const m = /Decision dec-(\d+) \("(.*)"\) was resolved/.exec(text);
  if (!m) return null;
  return { seq: Number(m[1]), title: m[2] };
}

/**
 * One-off backfill (spec-497 t-3): stamp drift_decision_id on historical OPEN drift
 * comments by parsing their body back to the triggering decision (seq + title, scoped
 * to the memex). Rows that don't parse, or whose (seq,title) matches zero or more than
 * one decision, stay NULL — they still count in openDriftCount, they just draw no edge.
 * Idempotent: only touches rows where drift_decision_id IS NULL.
 */
export async function backfillDriftDecisionLinks(
  memexId: string,
): Promise<{ scanned: number; linked: number; unresolved: number }> {
  const rows = await db.query.docComments.findMany({
    where: and(
      eq(docComments.memexId, memexId),
      eq(docComments.commentType, "drift"),
      isNull(docComments.driftDecisionId),
    ),
  });

  let linked = 0;
  let unresolved = 0;
  for (const row of rows) {
    const parsed = parseDriftDecisionRef(row.content);
    if (!parsed) {
      unresolved += 1;
      continue;
    }
    const matches = await db
      .select({ id: decisions.id })
      .from(decisions)
      .where(
        and(
          eq(decisions.memexId, memexId),
          eq(decisions.seq, parsed.seq),
          eq(decisions.title, parsed.title),
        ),
      );
    if (matches.length !== 1) {
      unresolved += 1;
      continue;
    }
    // Route through mutate() per std-8. silent:true — a one-off historical backfill
    // must not spam the SSE bus with a comment-updated event per row (the drift
    // comment's content is unchanged; only the derived link column is filled in).
    await mutate(
      {},
      { memexId, docId: row.docId, entity: "comment", action: "updated" },
      async () => {
        await db
          .update(docComments)
          .set({ driftDecisionId: matches[0].id })
          .where(eq(docComments.id, row.id));
        return { id: row.id };
      },
      { silent: true },
    );
    linked += 1;
  }

  return { scanned: rows.length, linked, unresolved };
}

/**
 * Idempotency predicate: a section already has a drift comment for this decision iff
 * an OPEN drift comment exists whose content references the handle and contains the
 * `was resolved` marker. We deliberately don't match the full body — titles can be
 * edited between resolve and re-resolve, so a strict equality check would fail to
 * dedupe and we'd duplicate the comment.
 */
function alreadyFlagged(
  comment: DocComment,
  decisionHandle: string,
): boolean {
  if (comment.commentType !== "drift") return false;
  const content = comment.content ?? "";
  return (
    content.includes(decisionHandle) &&
    content.includes(DRIFT_COMMENT_RESOLVED_MARKER)
  );
}

/**
 * Post-commit drift scan run by `resolveDecision`. For every standard section in the
 * account that mentions `[per dec-N]`, post a `drift` typed comment unless one already
 * exists for the same decision (per `alreadyFlagged`).
 *
 * Returns the count of NEWLY-flagged standards (not sections) so the log line matches
 * the spec language "<count> standards flagged".
 *
 * **Best-effort.** Callers should wrap in try/catch — drift detection is not part of the
 * decision-resolution transaction and must not propagate failures (the decision is
 * already committed by the time this runs).
 */
// Called as side-effect from resolveDecision; no manual MCP trigger today. Tracked on doc-10 deferral list (item #5).
export async function scanForDecisionDrift(
  memexId: string,
  decisionHandle: string,
  decisionTitle: string,
  // spec-497 dec-3: the resolving decision's id, stamped onto every drift comment
  // this scan posts so the knowledge-graph endpoint can draw the decision→standard
  // edge from a column. Optional so legacy callers (none today) and tests without a
  // real decision row still work — a NULL stamp degrades the edge to a badge.
  decisionId?: string | null,
): Promise<{ standardsFlagged: number; sectionsFlagged: number }> {
  const matches = await findStandardsAffectedByDecision(memexId, decisionHandle);

  if (matches.length === 0) {
    if (DEBUG_DRIFT_SCAN) {
      // eslint-disable-next-line no-console
      console.log(`[AGENT drift-scan] ${decisionHandle} → 0 (no references)`);
    }
    return { standardsFlagged: 0, sectionsFlagged: 0 };
  }

  const body = driftCommentBody(decisionHandle, decisionTitle);

  let standardsFlagged = 0;
  let sectionsFlagged = 0;

  for (const match of matches) {
    let flaggedAnySectionInThisStandard = false;

    for (const section of match.matchingSections) {
      // Account-scoped check on existing drift comments for this section.
      const existing = await db.query.docComments.findMany({
        where: and(
          eq(docComments.sectionId, section.id),
          eq(docComments.memexId, memexId),
        ),
      });
      const dup = existing.some((c) => alreadyFlagged(c, decisionHandle));
      if (dup) continue;

      // flagDrift handles validation + emits a doc-events `comment created` event so SSE
      // subscribers refresh. Source is server-stamped to 'agent' inside the helper.
      // spec-497 dec-3: pass the triggering decision so the drift comment carries it.
      await flagDrift(memexId, section.id, body, {
        driftDecisionId: decisionId ?? null,
        // spec-669 dec-8: drift the server files itself carries its own reason.
        reason: `This rule cites ${decisionHandle}, which has since been decided, so it may no longer match.`,
      });
      sectionsFlagged += 1;
      flaggedAnySectionInThisStandard = true;
    }

    if (flaggedAnySectionInThisStandard) {
      standardsFlagged += 1;
    }
  }

  if (DEBUG_DRIFT_SCAN) {
    // eslint-disable-next-line no-console
    console.log(
      `[AGENT drift-scan] ${decisionHandle} → ${standardsFlagged} standard${
        standardsFlagged === 1 ? "" : "s"
      } flagged (${sectionsFlagged} section${sectionsFlagged === 1 ? "" : "s"})`,
    );
  }

  return { standardsFlagged, sectionsFlagged };
}

// ── Ambiguous bare decision-reference scan (t-20 W-A) ─────────────────────
// One-time helper. Walks every standard section in the account, extracts bare
// `[per dec-N]` references (the legacy form), and posts a typed `drift` comment
// on the section for each reference whose bare handle matches MORE THAN ONE
// decision in the account. Qualified `[per doc-N:dec-M]` references are
// skipped — they're already unambiguous.
//
// Does NOT auto-rewrite standard content (per the t-20 hard constraints):
// the human reviewer reads the drift comment and decides which decision the
// reference should bind to before editing the source.
//
// Idempotent: dedupes against existing drift comments on the same section that
// mention the same handle and the marker phrase "ambiguous reference" — re-runs
// don't multiply comments. Returns the count of NEWLY-flagged sections so a
// caller (CLI / one-shot script / admin tool) can report progress.

const AMBIGUOUS_REF_MARKER = "ambiguous reference";

function ambiguousRefAlreadyFlagged(comment: DocComment, handle: string): boolean {
  if (comment.commentType !== "drift") return false;
  const content = comment.content ?? "";
  return content.includes(handle) && content.includes(AMBIGUOUS_REF_MARKER);
}

function ambiguousRefBody(handle: string, candidates: string[]): string {
  // Body uses the AMBIGUOUS_REF_MARKER substring so the dedup predicate above
  // can spot a previously-posted comment without exact-match string compare.
  return [
    `Bare reference \`[per ${handle}]\` is an ambiguous reference: it matches ${candidates.length} decisions in this account.`,
    "",
    "Candidates:",
    ...candidates.map((c) => `- \`${c}\``),
    "",
    `Rewrite as \`[per <one-of-the-candidates>]\` to disambiguate.`,
  ].join("\n");
}

export interface AmbiguousReferenceScanResult {
  standardsScanned: number;
  sectionsScanned: number;
  ambiguousReferencesFound: number;
  newDriftCommentsPosted: number;
}

export async function scanForAmbiguousBareDecisionReferences(
  memexId: string,
): Promise<AmbiguousReferenceScanResult> {
  // Pull every standard + sections in this account.
  const sections = await db
    .select({
      sectionId: docSections.id,
      docId: docSections.docId,
      content: docSections.content,
    })
    .from(docSections)
    .innerJoin(documents, eq(docSections.docId, documents.id))
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, STANDARD_DOC_TYPE),
        sql`${documents.archivedAt} is null`,
      ),
    );

  // Bare-only matcher — qualified references (`[per doc-N:dec-M]`) skip this
  // scan because they're already disambiguated.
  const BARE_REF_REGEX = /\[per (dec-\d+)\](?!:)/g;

  // Per-account bare-handle multiplicity map: dec-N → list of qualified candidates.
  // Built lazily and memoised inside the loop.
  const candidatesCache = new Map<string, string[]>();

  let ambiguousReferencesFound = 0;
  let newDriftCommentsPosted = 0;
  const standardsTouched = new Set<string>();

  for (const section of sections) {
    BARE_REF_REGEX.lastIndex = 0;
    const seen = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = BARE_REF_REGEX.exec(section.content)) !== null) {
      const handle = match[1]; // 'dec-7'
      if (seen.has(handle)) continue; // one drift comment per (section, handle)
      seen.add(handle);

      let candidates = candidatesCache.get(handle);
      if (!candidates) {
        const decSeq = Number(handle.slice("dec-".length));
        const rows = await db
          .select({
            seq: decisions.seq,
            docHandle: documents.handle,
          })
          .from(decisions)
          .innerJoin(documents, eq(decisions.docId, documents.id))
          .where(and(eq(decisions.memexId, memexId), eq(decisions.seq, decSeq)));
        candidates = rows
          .map((r) => `${r.docHandle}:dec-${r.seq}`)
          .sort();
        candidatesCache.set(handle, candidates);
      }
      if (candidates.length <= 1) continue; // unambiguous — skip

      ambiguousReferencesFound += 1;

      const existing = await db.query.docComments.findMany({
        where: and(
          eq(docComments.sectionId, section.sectionId),
          eq(docComments.memexId, memexId),
        ),
      });
      if (existing.some((c) => ambiguousRefAlreadyFlagged(c, handle))) continue;

      await flagDrift(memexId, section.sectionId, ambiguousRefBody(handle, candidates), {
        reason: `This rule cites ${handle}, which matches ${candidates.length} decisions, so it is unclear which one it means.`,
      });
      newDriftCommentsPosted += 1;
      standardsTouched.add(section.docId);
    }
  }

  return {
    standardsScanned: new Set(sections.map((s) => s.docId)).size,
    sectionsScanned: sections.length,
    ambiguousReferencesFound,
    newDriftCommentsPosted,
  };
}
