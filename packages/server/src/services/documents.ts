import { and, eq, ne, desc, count, isNull, isNotNull, inArray, or, exists, gt, sql, type SQL } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, docSections, docComments, decisions, tasks, acs, users, tags, documentTags, activityLog, memexes, namespaces, facets, standardClauses, standardClauseFacets } from "../db/schema.js";
import type { Doc, DocSection, Decision } from "../db/schema.js";
import type { DocSummary, TaskProgress, LastActivity } from "../types/index.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, type ChangeKey, type Mutated, type RequestCtx } from "./mutate.js";
// spec-566 t-7 (dec-10) — the done-gate refuses at this seam.
import { recordLifecycleEvent } from "./lifecycle-journal.js";
import { assertDoneGateClear, countGateOverridesForBriefs } from "./done-gate.js";
// spec-589 t-7 — getDoc's derived pause fields (who paused it, why).
import { latestPauseByDoc } from "./spec-pause.js";
// spec-566 t-8 (dec-9) — reopening a closed Spec is recorded, or refused.
import {
  ReopenNeedsReasonError,
  countReopensForBriefs,
  formatReopenRefusal,
  isReopen,
} from "./spec-reopen.js";
import { resolveActorColumns } from "./actor.js";
import { ARCHIVE_REASON_MAX_LENGTH } from "./archived-docs.js";
import { refuseGenericMilestoneArchive, refuseGenericMilestoneWrite } from "./milestones/archive-guard.js";
// spec-591 dec-8 — a member Spec's archive / restore is milestone history. See the
// std-51 note on archiveDoc below.
import { archiveChangeKeys, recordSpecArchiveChange, type ArchiveVia } from "./milestones/archive-history.js";
// spec-592 dec-4 — a member Spec's phase change is milestone history, through one call
// into the milestone module, as the archive is (see updateDocStatus).
import { phaseHistoryApplies, recordSpecPhaseChange } from "./milestones/phase-history.js";
import type { Tx } from "./milestones/write-context.js";
import { isUuid } from "./shared/identifiers.js";
import { withSeqRetry } from "./shared/sequence.js";
import { docAttribution } from "./shared/doc-attribution.js";
import { ATTRIBUTION_BEARING_ACTIONS } from "./activity-log.js";
import { embedAndStoreSection, embedAndStoreDecision } from "./memex-embeddings.js";
import { aggregateAcHealthForBriefs } from "./acs.js";
import { NO_TIMING, type ListTiming } from "../observability/docs-list-timing.js";
import { maybeAutoResolveIssuesForPromotedDoc } from "./issues.js";
import { listAssigneesForDocs } from "./doc-assignees.js";
import type { ParsedTag } from "./tags.js";

// Per-account handle sequence: doc-1, doc-2, ... within an account. Avoids cross-tenant
// collisions on the (account_id, handle) unique constraint. Accepts a db OR tx client so
// move-to-another-memex can call it inside its transaction.
// Typed as `any` to paper over Drizzle's divergent `db` vs `tx` shapes — the select+where
// usage below is identical on both, and locking down the union is not worth the noise.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function nextDocHandle(memexId: string, dbx: any = db): Promise<string> {
  const [result] = await dbx
    .select({ maxNum: sql<number>`coalesce(max(cast(substring(handle from 'doc-([0-9]+)') as integer)), 0)` })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return `doc-${(result.maxNum ?? 0) + 1}`;
}

// Per b-105: specs adopt a typed `spec-N` handle prefix so they
// read as a first-class concept in tool output and URLs ("spec-3" beats "doc-7"
// when the reader is scanning a list of work). Lowercase — matches the
// URL-surface convention of `std-N` and `doc-N`. spec-N and doc-N share the
// (memex_id, handle) unique constraint but live in independent numeric
// sequences — spec-1 and doc-1 can coexist within the same Memex. The
// historical Spec handles (`b-N` from the pre-rename era) survive only on the
// b-105 allowlist (b-10, b-26, b-65, b-105) per the 0063 migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function nextSpecHandle(memexId: string, dbx: any = db): Promise<string> {
  const [result] = await dbx
    .select({ maxNum: sql<number>`coalesce(max(cast(substring(handle from 'spec-([0-9]+)') as integer)), 0)` })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return `spec-${(result.maxNum ?? 0) + 1}`;
}


// Per dec-7 of doc-8: standards adopt a typed `std-N` handle prefix so they read
// as a first-class concept in tool output ("std-3 Design Standards" beats
// "doc-7"). std-N and doc-N share the (account_id, handle) unique constraint
// but live in independent numeric sequences — std-1 and doc-1 can coexist.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function nextStandardHandle(memexId: string, dbx: any = db): Promise<string> {
  const [result] = await dbx
    .select({ maxNum: sql<number>`coalesce(max(cast(substring(handle from 'std-([0-9]+)') as integer)), 0)` })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return `std-${(result.maxNum ?? 0) + 1}`;
}

// spec-300 (dec-13): Skills adopt a typed `skill-N` handle prefix, parallel to
// spec-N / std-N — link-stable, human-readable, and its own numeric sequence
// within the Memex (skill-1 and doc-1 can coexist under the shared unique
// constraint). Skills are docType:'skill' rows in `documents` (dec-16), not a
// bespoke table.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function nextSkillHandle(memexId: string, dbx: any = db): Promise<string> {
  const [result] = await dbx
    .select({ maxNum: sql<number>`coalesce(max(cast(substring(handle from 'skill-([0-9]+)') as integer)), 0)` })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return `skill-${(result.maxNum ?? 0) + 1}`;
}

// spec-590: milestones adopt a typed `ms-N` handle, their own numeric sequence
// within the Memex like spec-N / std-N / skill-N (ms-1 and doc-1 coexist under the
// shared unique constraint). The pattern is anchored, unlike its siblings', so no
// other handle that merely contains "ms-" can feed the max.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function nextMilestoneHandle(memexId: string, dbx: any = db): Promise<string> {
  const [result] = await dbx
    .select({ maxNum: sql<number>`coalesce(max(cast(substring(handle from '^ms-([0-9]+)$') as integer)), 0)` })
    .from(documents)
    .where(eq(documents.memexId, memexId));
  return `ms-${(result.maxNum ?? 0) + 1}`;
}

export interface DecisionInput {
  title: string;
  context?: string;
}

export interface BodySectionInput {
  title: string;
  content: string;
}

export interface CreateDocExtras {
  /** Ordered discrete body sections, rendered between the overview and acceptance criteria. */
  bodySections?: BodySectionInput[];
  /** Definition-of-done / acceptance criteria section, appended last when present. */
  acceptanceCriteria?: string;
  /**
   * spec-178 (issue-2): mark the new doc as a Handhold demo spec on the SAME insert
   * that creates the row, so it reads is_demo=true from its first committed state.
   * Without this the seeder created the row is_demo=false and flipped the flag only
   * on a later terminal write — so an interrupted seed could leave a committed
   * is_demo=false row that reads as a REAL spec (search/agent/board-visible) and
   * survives the demo's idempotency guard + Reset. Defaults to false (real docs).
   */
  isDemo?: boolean;
  /**
   * spec-295 dec-3: an explicit initial status for the new document. Rarely
   * needed: since spec-664 dec-1 every Spec starts in 'specify' on every channel
   * (MCP, the web app, the in-app agent) and never flagged draft — draft is a
   * flag beside the phase, set only by a deliberate act (services/spec-draft.ts).
   */
  initialStatus?: string;
}

/**
 * spec-664 dec-1: the status a new document is born with when the caller names
 * none. A Spec starts in specify (the first phase — draft is a flag, not a phase);
 * a Standard is in force at once (spec-449); every other document keeps 'draft'.
 */
function initialStatusFor(docType: string): string {
  if (docType === "spec") return "specify";
  if (docType === "standard") return "approved";
  return "draft";
}

export async function createDocDraft(
  memexId: string,
  title: string,
  purpose: string,
  docType: string = "spec",
  decisionInputs?: DecisionInput[],
  extras?: CreateDocExtras,
  createdByUserId?: string,
  // spec-122 dec-2/dec-5 — the activity contract (WHO + HOW). Threaded onto the
  // 'document created' event so Pulse attributes the create to the human + the
  // surface (in_app_agent / mcp / rest_ui). Defaults empty for seed/system
  // callers; actorUserId falls back to createdByUserId so the human is still
  // attributed even when a caller passes only the legacy id.
  ctx: RequestCtx = {},
): Promise<Mutated<Doc & { sections: DocSection[]; decisions: Decision[] }>> {
  // Per b-105 and std-1 (canonical URL paths):
  //   - specs         → `spec-N`    via nextSpecHandle
  //   - standards     → `std-N`     via nextStandardHandle
  //   - milestones    → `ms-N`      via nextMilestoneHandle (spec-590)
  //   - everything else (free-form `document`, `execution_plan`, `adr`,
  //     `runbook`) → `doc-N` via nextDocHandle
  // The three sequences share the (memex_id, handle) unique constraint but
  // increment independently within a Memex.
  //
  // b-47 regression: the previous shape only branched on the spec docType vs
  // default, so the MCP `create_doc({ docType: 'standard' })` path fell
  // through to `nextDocHandle` and minted `doc-N` handles on Standards rows — leaving
  // the entity unreachable via the std-N-only validator (`assertRefNotUuid` /
  // `resolveRef`). Standards created through the dedicated React-UI flow
  // (`createStandard → nextStandardHandle`) were unaffected; MCP creates
  // route through this function and need the explicit branch.
  // spec-297 (funnel stage 5/10, depth): tag the document.created event for SPEC
  // docs with the Nth-spec ordinal for the acting user, so Mixpanel can build
  // "first spec / 2nd / Nth spec" depth funnels from one event via a property
  // filter. Counted by the same user the event keys on (distinct_id). Omitted when
  // there's no human actor (seed / system creates) — a system spec has no funnel.
  const funnelActor = ctx.actorUserId ?? createdByUserId ?? null;
  let specIndex: number | undefined;
  if (docType === "spec" && funnelActor) {
    const [{ n }] = await db
      .select({ n: count() })
      .from(documents)
      .where(and(eq(documents.createdByUserId, funnelActor), eq(documents.docType, "spec")));
    // +1: this create will be the (existing + 1)th spec for the user. A small
    // read-then-create race is acceptable for telemetry depth.
    specIndex = Number(n) + 1;
  }

  return mutate(
    // Attribute the create to the human (ctx.actorUserId, else the legacy
    // createdByUserId) and the surface (ctx.channel). Without this the event
    // reached the sink unattributed and Pulse's "Just me" scope dropped it.
    { ...ctx, actorUserId: ctx.actorUserId ?? createdByUserId },
    // The new doc's id isn't known until the insert returns, so use a key
    // factory that reads it off the resolved result.
    (created) => ({
      memexId,
      docId: created.id,
      entity: "document",
      action: "created",
      // spec-306 dec-2: document.created attributes the NEW document itself
      // (doc_id/doc_type), merged with the spec-297 funnel-depth prop.
      payload: {
        ...docAttribution(created.id, created.docType),
        ...(specIndex !== undefined ? { spec_index: specIndex } : {}),
        // spec-338 dec-1: the coarse creation SOURCE = the std-32 channel
        // (rest_ui | mcp | in_app_agent | server), so funnels can split
        // "where specs/docs are created" off the one outcome event — without
        // a front-end creation event, and covering agent/MCP creates too.
        ...(ctx.channel ? { source: ctx.channel } : {}),
      },
    }),
    async () => {
      // spec-187 (b-38 F-3 finally reaching documents): the handle mint is a
      // racy COALESCE(MAX(...))+1 read — two concurrent creates in the same
      // memex can both read N and both insert handle N+1, and Postgres 23505s
      // the loser on `documents_memex_id_handle_unique`. Mirror the
      // decisions/comments/acs hardening: allocator + insert inside
      // withSeqRetry, re-minting the handle on each collision.
      const doc = await withSeqRetry(
        async () => {
          const handle =
            docType === "spec"
              ? await nextSpecHandle(memexId)
              : docType === "standard"
                ? await nextStandardHandle(memexId)
                : docType === "skill"
                  ? await nextSkillHandle(memexId)
                  : docType === "milestone"
                    ? await nextMilestoneHandle(memexId)
                    : await nextDocHandle(memexId);
          const [row] = await db
            .insert(documents)
            // spec-449 dec-1: Standards have no status lifecycle — a Standard is
            // in force the moment it exists, so it is born 'approved' (the single
            // canonical in-force value) on EVERY createDocDraft path (agent
            // create_standard, MCP create_doc({docType:'standard'}), the default-
            // standards seed). spec-664 dec-1: a Spec starts in 'specify', on
            // every channel, never flagged draft (draft_at stays NULL); other
            // documents keep 'draft'. An explicit initialStatus still wins.
            .values({ memexId, handle, title, docType, status: extras?.initialStatus ?? initialStatusFor(docType), createdByUserId: createdByUserId ?? null, isDemo: extras?.isDemo ?? false })
            .returning();
          return row;
        },
        "documents_memex_id_handle_unique",
      );

      // Spec docs get an "Overview" first section; non-Spec types keep the legacy
      // "Purpose" first section for backward compatibility with existing callers and tests.
      // Per b-105 the canonical docType is `spec` — legacy aliases are gone
      // from the type union (see types/roles.ts).
      const isSpecShape =
        docType === "spec" ||
        (extras?.bodySections && extras.bodySections.length > 0) ||
        (extras?.acceptanceCriteria && extras.acceptanceCriteria.length > 0);
      const firstSectionType = isSpecShape ? "overview" : "purpose";
      const firstSectionTitle = isSpecShape ? "Overview" : "Purpose";

      // spec-161: a standard is born with NO body section — its content arrives later as
      // clauses via section(verb: "add") (clause-first authoring). Every other docType keeps its
      // first section seeded from `purpose`.
      const isStandard = docType === "standard";
      const rows: {
        docId: string;
        sectionType: string;
        title: string;
        content: string;
        seq: number;
      }[] = isStandard
        ? []
        : [
            {
              docId: doc.id,
              sectionType: firstSectionType,
              title: firstSectionTitle,
              content: purpose,
              seq: 1,
            },
          ];

      if (extras?.bodySections) {
        extras.bodySections.forEach((s, idx) => {
          rows.push({
            docId: doc.id,
            // Unique per section — the (doc_id, section_type) unique constraint rejects
            // duplicates, so body sections are numbered rather than all sharing "body".
            sectionType: `body-${idx + 1}`,
            title: s.title,
            content: s.content,
            seq: idx + 2,
          });
        });
      }

      if (extras?.acceptanceCriteria && extras.acceptanceCriteria.trim().length > 0) {
        rows.push({
          docId: doc.id,
          sectionType: "acceptance",
          title: "Acceptance criteria",
          content: extras.acceptanceCriteria,
          seq: rows.length + 1,
        });
      }

      // spec-122 dec-2/dec-5 — the activity contract (WHO + HOW) for the section
      // and decision rows born with the doc. `doc_sections` and `decisions` each
      // carry their own actor_user_id / actor_name / channel (they're activity-
      // bearing per std-32), so the create must stamp them just like the
      // 'document created' event above — otherwise every Spec's seed sections land
      // unattributed (NULL actor, NULL channel = a silent 'server', which std-32
      // calls a visible defect) and the create drops out of Pulse's 'me' scope.
      // resolveActorColumns denormalises actor_name at write (one PK lookup when
      // the ctx didn't carry it, ac-10) and degrades a stale id to null rather
      // than breaking the insert. actorUserId falls back to the legacy
      // createdByUserId; channel falls back to an explicit 'server' for seed/
      // system callers that pass no ctx (never a silent NULL).
      const resolved = await resolveActorColumns({
        ...ctx,
        actorUserId: ctx.actorUserId ?? createdByUserId,
      });
      const bornAttribution = {
        actorUserId: resolved.actorUserId,
        actorName: resolved.actorName,
        channel: resolved.channel ?? "server",
      };

      // spec-150 (dec-2): at creation the display `position` equals the identity `seq`.
      // spec-161: a standard inserts zero sections (born sectionless).
      const insertedSections =
        rows.length > 0
          ? await db
              .insert(docSections)
              .values(rows.map((r) => ({ ...r, memexId, position: r.seq, ...bornAttribution })))
              .returning()
          : [];

      let createdDecisions: Decision[] = [];
      if (decisionInputs && decisionInputs.length > 0) {
        createdDecisions = await db
          .insert(decisions)
          .values(
            decisionInputs.map((d, i) => ({
              memexId,
              docId: doc.id,
              seq: i + 1,
              title: d.title,
              context: d.context ?? null,
              status: "open",
              ...bornAttribution,
            }))
          )
          .returning();
      }

      // Fire-and-forget embed for sections and decisions inserted here. The
      // per-mutation paths (addSection / updateSection / decision writes)
      // already do this; createDocDraft inserts directly so we mirror the
      // pattern. Without this, a freshly-created Spec is invisible to
      // search_memex's vector arm until someone edits it or a backfill runs.
      for (const s of insertedSections) {
        void embedAndStoreSection(s.id, { memexId }).catch(() => {});
      }
      for (const d of createdDecisions) {
        void embedAndStoreDecision(d.id, { memexId }).catch(() => {});
      }

      return { ...doc, sections: insertedSections, decisions: createdDecisions };
    },
  );
}

// spec-521 t-2 (std-39 cl-5) — bulk per-doc child counts for the `list_docs`
// listing.
//
// WHY THESE EXIST. The listing used to call `listDecisions(docId)` and
// `listTasks(docId)` once per row — a textbook N+1 that was survivable while the
// default set was the ~115 active Specs, and is not once dec-3 widens it to every
// phase (several hundred rows → ~2 queries each). std-39 cl-5 requires per-request
// DB work to be O(1) in the size of the workspace, and cl-24 says to replace a
// per-item loop with a single bulk query rather than accept the fan-out. Widening
// the set is what made this load-bearing, so it is fixed here rather than deferred.
//
// The filters mirror the list functions they replace exactly — non-deleted for
// decisions, and `retired_at_version IS NULL` on both (spec-448) — so the counts a
// caller sees are the same numbers the per-row calls produced.
export async function decisionCountsByDoc(
  memexId: string,
  docIds: string[],
): Promise<Map<string, number>> {
  if (docIds.length === 0) return new Map();
  const rows = await db
    .select({ docId: decisions.docId, n: count() })
    .from(decisions)
    .where(
      and(
        eq(decisions.memexId, memexId),
        inArray(decisions.docId, docIds),
        ne(decisions.status, "deleted"),
        isNull(decisions.retiredAtVersion),
      ),
    )
    .groupBy(decisions.docId);
  return new Map(rows.map((r) => [r.docId, Number(r.n)]));
}

export async function taskCountsByDoc(
  memexId: string,
  docIds: string[],
): Promise<Map<string, number>> {
  if (docIds.length === 0) return new Map();
  const rows = await db
    .select({ docId: tasks.docId, n: count() })
    .from(tasks)
    .where(
      and(
        eq(tasks.memexId, memexId),
        inArray(tasks.docId, docIds),
        isNull(tasks.retiredAtVersion),
      ),
    )
    .groupBy(tasks.docId);
  return new Map(rows.map((r) => [r.docId, Number(r.n)]));
}

/**
 * spec-529 t-2 (ac-11): the ceiling on `?handles=`. A document body can name an
 * unbounded number of handles, and the resolution request is driven by that body,
 * so the cap is what keeps one page view from becoming one unbounded query. Sized
 * far above any real document (the worked example names five) and far below
 * anything that would strain the index.
 */
export const MAX_HANDLE_FILTER = 100;

/**
 * spec-529 t-2: per-doc task progress for the reference pill and its card.
 *
 * ONE grouped query over (docId, status) — the same `tasks` rows and the same
 * `retiredAtVersion` restraint `taskCountsByDoc` uses, so the pill's fraction and
 * the Spec page's own task list are computed from one source and cannot disagree
 * for the same Spec (spec-529 dec-2). Docs with no tasks are absent from the map;
 * absence means "no tasks", which the pill renders as no fraction at all rather
 * than as 0/0.
 */
export async function taskProgressByDoc(
  memexId: string,
  docIds: string[],
): Promise<Map<string, TaskProgress>> {
  if (docIds.length === 0) return new Map();
  const rows = await db
    .select({ docId: tasks.docId, status: tasks.status, n: count() })
    .from(tasks)
    .where(
      and(
        eq(tasks.memexId, memexId),
        inArray(tasks.docId, docIds),
        isNull(tasks.retiredAtVersion),
      ),
    )
    .groupBy(tasks.docId, tasks.status);

  const out = new Map<string, TaskProgress>();
  for (const r of rows) {
    const n = Number(r.n);
    const p = out.get(r.docId) ?? { total: 0, complete: 0, inProgress: 0, notStarted: 0 };
    p.total += n;
    if (r.status === "complete") p.complete += n;
    else if (r.status === "in_progress") p.inProgress += n;
    else p.notStarted += n;
    out.set(r.docId, p);
  }
  return out;
}

/**
 * spec-529 t-5: the most recent CHANGE per Spec — WHEN it last changed and WHAT
 * changed — for the reference card's "last activity" line.
 *
 * Two things this deliberately does NOT do, both found in review:
 *
 * 1. It filters to attribution-bearing actions. The activity sink persists EVERY
 *    change event, and that includes the `viewed` events emitted on each human
 *    page open — so an unfiltered "latest row" reports that somebody LOOKED at the
 *    Spec, not that anything changed. It would also turn a hover into a read
 *    receipt, telling the reader who opened what and when.
 * 2. It returns no actor identity. This endpoint answers anonymous readers on a
 *    public Memex, and `routes/activity.ts` (deleted) already drops actor fields for anyone
 *    without write access precisely because they carry PII. A name on the card
 *    would reintroduce, on a different route, the leak that projection exists to
 *    prevent.
 *
 * `documents` carries no general updated-at column, so a truthful answer has to
 * come from the activity log itself. One `DISTINCT ON` over the existing
 * `(brief_id, created_at)` index gives the newest row per Spec in a single pass;
 * a Spec with no logged activity is absent from the map and the card omits the
 * line rather than inventing one.
 */
export async function lastActivityByDoc(
  memexId: string,
  docIds: string[],
): Promise<Map<string, LastActivity>> {
  if (docIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([activityLog.briefId], {
      docId: activityLog.briefId,
      at: activityLog.createdAt,
      narrative: activityLog.narrative,
    })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.memexId, memexId),
        inArray(activityLog.briefId, docIds),
        inArray(activityLog.action, [...ATTRIBUTION_BEARING_ACTIONS]),
      ),
    )
    .orderBy(activityLog.briefId, desc(activityLog.createdAt));

  const out = new Map<string, LastActivity>();
  for (const r of rows) {
    if (!r.docId) continue;
    out.set(r.docId, { at: r.at, narrative: r.narrative });
  }
  return out;
}

/**
 * spec-647 (ac-7): open decisions per Spec, in ONE grouped query for the whole page
 * [std-39]. Served by `decisions_memex_doc_created_at_idx` (memex_id, doc_id, …).
 * Retired decisions (a superseded document version) and every non-open status are
 * excluded, so the count is what the Spec page shows as open.
 */
export async function openDecisionsByDoc(
  memexId: string,
  docIds: string[],
): Promise<Map<string, number>> {
  if (docIds.length === 0) return new Map();
  const rows = await db
    .select({ docId: decisions.docId, n: count() })
    .from(decisions)
    .where(
      and(
        eq(decisions.memexId, memexId),
        inArray(decisions.docId, docIds),
        eq(decisions.status, "open"),
        isNull(decisions.retiredAtVersion),
      ),
    )
    .groupBy(decisions.docId);
  const out = new Map<string, number>();
  for (const r of rows) {
    const n = Number(r.n);
    if (n > 0) out.set(r.docId, n);
  }
  return out;
}

/**
 * spec-647 (ac-11): which of these Specs carry a QA report — any non-deleted
 * `qa_report` / `qa_report-N` section (the exact keys appendQaReport mints; a
 * plain prefix match would also catch unrelated keys like `qa_report_notes`).
 * ONE query for the page, on `doc_sections_doc_created_at_idx` [std-39].
 */
export async function qaReportDocIds(memexId: string, docIds: string[]): Promise<Set<string>> {
  if (docIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ docId: docSections.docId })
    .from(docSections)
    .innerJoin(documents, eq(docSections.docId, documents.id))
    .where(
      and(
        eq(documents.memexId, memexId),
        inArray(docSections.docId, docIds),
        ne(docSections.status, "deleted"),
        sql`(${docSections.sectionType} = 'qa_report' OR ${docSections.sectionType} ~ '^qa_report-[0-9]+$')`,
      ),
    );
  return new Set(rows.map((r) => r.docId));
}

/**
 * What is waiting on each of the given Standards: open drift, and open proposed rule
 * changes, as two numbers (spec-669 dec-4). One grouped statement whatever the number
 * of Standards. A Standard with nothing waiting is absent from the map — read it as 0/0.
 * Shared by the Standards list read and the Standards search read so the two can never
 * count differently. The caller passes Standard ids only: drift is a Standards-only
 * concept (b-63), and this does not re-check the doc type.
 */
export async function standardWaitingCounts(
  memexId: string,
  standardDocIds: readonly string[],
): Promise<Map<string, { drift: number; proposed: number }>> {
  const byDoc = new Map<string, { drift: number; proposed: number }>();
  if (standardDocIds.length === 0) return byDoc;
  const rows = await db
    .select({
      docId: docSections.docId,
      drift: sql<number>`(count(*) FILTER (WHERE ${docComments.commentType} = 'drift'))::int`,
      proposed: sql<number>`(count(*) FILTER (WHERE ${docComments.commentType} = 'plan_revision' AND ${docComments.acId} IS NULL))::int`,
    })
    .from(docComments)
    .innerJoin(docSections, eq(docComments.sectionId, docSections.id))
    .where(
      and(
        eq(docComments.memexId, memexId),
        inArray(docComments.commentType, ["drift", "plan_revision"]),
        isNull(docComments.resolvedAt),
        inArray(docSections.docId, [...standardDocIds]),
      ),
    )
    .groupBy(docSections.docId);
  for (const r of rows) byDoc.set(r.docId, { drift: Number(r.drift), proposed: Number(r.proposed) });
  return byDoc;
}

export interface ListDocsOptions {
  docType?: string;
  // Default false — archived docs are hidden from the kanban. Set true to include them
  // (e.g. a future archive view or admin tooling).
  includeArchived?: boolean;
  // Optional status whitelist. When provided, only docs whose `status` is in the
  // list are returned. Used by `list_briefs` (doc-12 t-15) to scope to the
  // active Spec phases (specify / build / verify) and exclude done.
  statusIn?: readonly string[];
  // Per t-19 W2: when set, attach an open `commentType='drift'` count per doc so the
  // StandardList sidebar can render the drift badge in one round-trip instead of
  // fan-out fetchDocComments calls. Cheap because doc_comments.account_id is indexed
  // and we only count rows with comment_type='drift'.
  includeDriftCount?: boolean;
  // spec-669 dec-5: attach `disciplines` per Standard — the disciplines its tagged
  // clauses fall under — so the Standards page can group by discipline from this one
  // read. One grouped query whatever the number of Standards.
  includeDisciplines?: boolean;
  // Per b-66 t-2: when set, attach an `acHealth` six-number roll-up per Spec so
  // the Specs board can render per-card AC-health treatment in one round-trip.
  // Spec docType only — non-Spec summaries leave `acHealth` unset. Specs with
  // zero active ACs ALSO leave `acHealth` unset (absence-of-signal, b-66 Scope
  // AC-4) so the UI's "no commitments" branch trips naturally.
  includeAcHealth?: boolean;
  // spec-529 t-2 (ac-10): restrict the result to these doc HANDLES. This is what
  // lets a document view resolve every `spec-N` its body mentions in ONE request
  // instead of a fetch per reference. Handles are per-memex [per std-10 cl-14], so
  // the filter is naturally scoped by the memexId already in play — a handle from
  // another Memex simply matches nothing, which is the same absent response an
  // unreadable one gets [per std-7].
  handles?: readonly string[];
  // spec-529 t-2 (ac-10): attach `taskProgress` per Spec, from the same aggregation
  // the Spec page reads. Off by default so callers that don't ask don't pay.
  includeTaskProgress?: boolean;
  // spec-529 t-5 (ac-2): attach `lastActivity` per Spec for the reference card's
  // "last activity" line. Separate token from taskProgress so a caller that only
  // needs the pill face doesn't pay for the activity-log pass.
  includeLastActivity?: boolean;
  // spec-647 (ac-7): attach `openDecisions` per Spec for the Specs list's single status.
  includeOpenDecisions?: boolean;
  // spec-647 (ac-11): attach `hasQaReport` per Spec for the list's "Has QA report" filter.
  includeQaReport?: boolean;
  // spec-118 ac-18: when set, attach an `assignees` array per Spec so the board
  // can render assignee avatar(s) on each card (more prominent than the creator)
  // in one round-trip. Specs with no assignees leave `assignees` unset → the card
  // renders an "Unassigned" state.
  includeAssignees?: boolean;
  // spec-178 t-11 / dec-11 (ac-37): when true, exclude is_demo docs from the
  // result. Default falsy — the REST board route (routes/documents.ts) leaves
  // this unset so the Specs board KEEPS rendering demo specs (with the DEMO
  // badge). Only the MCP/agent `list_docs` path sets excludeDemo:true so a
  // coding agent never sees a demo spec in its enumeration. Demo specs are
  // invisible/inert to all agent surfaces but visible on the board.
  excludeDemo?: boolean;
  // spec-136 t-3: narrow the result to docs carrying the given tags. Facet semantics
  // (dec-1): AND across different scopes, OR within a single scope; each flat (unscoped)
  // tag is its own AND clause. Resolved via an indexed (scope, value) join — no LIKE.
  // This is ADDITIVE to the existing docType predicate above, never a replacement: the
  // Specs view still passes its own docType, so develop's finalised 'spec' value stays
  // the single source of truth for what counts as a Spec (ac-14) — never hardcoded here.
  tags?: ParsedTag[];
  // spec-610 t-1 (ac-8): when given, each step of the read reports its duration and
  // counters into it — the docs list route passes one and logs it. Omitted = no timing.
  timing?: ListTiming;
}

// spec-136 t-3: append tag-filter conditions to a listDocs WHERE clause.
// Facet semantics (dec-1): OR within a single scope, AND across different scopes; each
// flat (unscoped) tag is its own AND clause. Selected (scope, value) pairs resolve to
// tag ids via ONE indexed lookup — no LIKE and no parsing of a `scope::value` literal
// (ac-9). Each resulting group becomes a correlated EXISTS over document_tags keyed by
// (memex_id, tag_id), so the bridge's indexes carry the lookup.
async function appendTagConditions(
  conditions: SQL[],
  memexId: string,
  selected: ParsedTag[],
): Promise<void> {
  const matchAny = selected.map((t) =>
    and(
      t.scope === null ? isNull(tags.scope) : eq(tags.scope, t.scope),
      eq(tags.value, t.value),
    ),
  );
  const matched = await db
    .select({ id: tags.id, scope: tags.scope, value: tags.value })
    .from(tags)
    .where(and(eq(tags.memexId, memexId), or(...matchAny)));

  // Scoped tags sharing a scope form one OR group; each flat tag is its own group.
  // A group that resolves to zero ids means the user filtered by a tag that doesn't
  // exist → that AND clause is unsatisfiable → the whole result is empty.
  const groups = new Map<string, string[]>();
  for (const t of selected) {
    const key = t.scope === null ? `flat:${t.value}` : `scope:${t.scope}`;
    const id = matched.find((m) => m.scope === t.scope && m.value === t.value)?.id;
    const ids = groups.get(key) ?? [];
    if (id) ids.push(id);
    groups.set(key, ids);
  }

  for (const ids of groups.values()) {
    if (ids.length === 0) {
      conditions.push(sql`false`);
      continue;
    }
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(documentTags)
          .where(
            and(
              eq(documentTags.docId, documents.id),
              eq(documentTags.memexId, memexId),
              inArray(documentTags.tagId, ids),
            ),
          ),
      ),
    );
  }
}

export async function listDocs(
  memexId: string,
  docTypeOrOpts?: string | ListDocsOptions,
): Promise<DocSummary[]> {
  const opts: ListDocsOptions =
    typeof docTypeOrOpts === "string" ? { docType: docTypeOrOpts } : docTypeOrOpts ?? {};
  const timing = opts.timing ?? NO_TIMING;
  const conditions = [eq(documents.memexId, memexId)];
  if (opts.docType) conditions.push(eq(documents.docType, opts.docType));
  if (!opts.includeArchived) conditions.push(isNull(documents.archivedAt));
  // spec-178 t-11 / dec-11 (ac-37): exclude demo specs from the agent/MCP
  // enumeration when asked. is_demo is NOT NULL DEFAULT false, but the
  // `isNull OR ne(true)` guard is robust against any legacy NULL while still
  // letting the board (excludeDemo falsy) keep its demo cards.
  if (opts.excludeDemo) {
    const notDemo = or(isNull(documents.isDemo), ne(documents.isDemo, true));
    if (notDemo) conditions.push(notDemo);
  }
  // spec-529 t-2 (ac-11): the handle set is UNTRUSTED and unbounded — a body can
  // name any number of handles. Cap it here rather than letting a pathological
  // document turn one page view into an unbounded IN (...) query. An empty set
  // after the cap still filters to nothing rather than silently listing the Memex.
  if (opts.handles) {
    const capped = opts.handles.slice(0, MAX_HANDLE_FILTER);
    conditions.push(
      capped.length > 0 ? inArray(documents.handle, capped as string[]) : sql`false`,
    );
  }
  if (opts.statusIn && opts.statusIn.length > 0) {
    conditions.push(inArray(documents.status, opts.statusIn as string[]));
  }
  if (opts.tags && opts.tags.length > 0) {
    await appendTagConditions(conditions, memexId, opts.tags);
  }

  const rows = await timing.step("base", () => db
    .select({
      id: documents.id,
      memexId: documents.memexId,
      handle: documents.handle,
      title: documents.title,
      docType: documents.docType,
      status: documents.status,
      parentDocId: documents.parentDocId,
      createdAt: documents.createdAt,
      statusChangedAt: documents.statusChangedAt,
      // spec-669 dec-1: a Standard's short name + plain sentence ride the same bulk
      // select as its title — the Standards page reads them with no second request.
      shortName: documents.shortName,
      plainSummary: documents.plainSummary,
      // doc-12 t-1: archivedAt is already filtered out by default (see conditions
      // above) but projected so the client can defend the contract locally.
      archivedAt: documents.archivedAt,
      // spec-521 (ac-5, ac-13): archive attribution + the supersession pointer ride on
      // every DocSummary in the same bulk select — the archive view needs the reason
      // and actor per row, and `list_docs` needs the successor to mark a superseded
      // row. Projected here rather than fetched per row, so neither surface fans out.
      archiveReason: documents.archiveReason,
      archivedByName: documents.archivedByName,
      supersededByDocId: documents.supersededByDocId,
      supersededAt: documents.supersededAt,
      supersessionNote: documents.supersessionNote,
      // spec-178 t-1 (ac-9): is_demo rides on every DocSummary (like archivedAt)
      // so the board can render the DEMO badge. Always projected — not behind an include opt.
      isDemo: documents.isDemo,
      // spec-409 (ac-1): the code-grounded flag + provenance ride on every DocSummary
      // so the board card can render the compact "Code-grounded" marker. groundedStale
      // is derived below (read-time, dec-4) for the grounded ones.
      groundedInCode: documents.groundedInCode,
      groundedAt: documents.groundedAt,
      groundedByName: documents.groundedByName,
      // spec-455 t-5: each Spec's place in the Memex's one board order, so the board
      // orders without a second call (by key, then id — compareBoardOrder). Null for
      // non-Spec docs, which have no place on the board.
      boardKey: documents.boardKey,
      // spec-589 dec-4: the pause flag rides every DocSummary in the same bulk select.
      // The reason and who paused it are looked up afterwards for paused rows only
      // (`latestPauseByDoc`), so an unpaused board pays nothing extra [std-39].
      pausedAt: documents.pausedAt,
      // spec-664: the Draft flag rides every DocSummary in the same bulk select [std-39].
      draftAt: documents.draftAt,
      draftByName: documents.draftByName,
      sectionCount: count(docSections.id),
      // LEFT JOIN — null when the doc predates migration 0036 or the creator
      // has been deleted (FK is ON DELETE SET NULL). The React UI renders
      // "Unknown" in that case.
      creatorName: users.name,
      creatorEmail: users.email,
    })
    .from(documents)
    .leftJoin(docSections, eq(documents.id, docSections.docId))
    .leftJoin(users, eq(documents.createdByUserId, users.id))
    .where(and(...conditions))
    .groupBy(documents.id, users.id)
    .orderBy(desc(documents.createdAt)));

  const summaries: DocSummary[] = rows.map((row) => {
    const { creatorName, creatorEmail, ...rest } = row;
    return {
      ...rest,
      sectionCount: Number(row.sectionCount),
      creator: creatorName || creatorEmail
        ? { name: creatorName, email: creatorEmail }
        : null,
    };
  });

  // t-20 W-F: minimal parent projection so the Specs list card can render
  // "Promoted from <title> (<docType>)" even when the parent isn't a Spec
  // (and so isn't in the same listDocs result). One extra round-trip when
  // there's at least one promoted doc; skipped entirely otherwise.
  const parentIds = Array.from(
    new Set(summaries.map((s) => s.parentDocId).filter((id): id is string => !!id)),
  );
  if (parentIds.length > 0) {
    const parents = await timing.step("parents", () => db
      .select({
        id: documents.id,
        handle: documents.handle,
        title: documents.title,
        docType: documents.docType,
      })
      .from(documents)
      .where(
        and(eq(documents.memexId, memexId), inArray(documents.id, parentIds)),
      ));
    const parentById = new Map(parents.map((p) => [p.id, p]));
    for (const s of summaries) {
      if (s.parentDocId) {
        s.parent = parentById.get(s.parentDocId) ?? null;
      }
    }
  }

  // spec-409 (ac-1 / dec-4): read-time grounded-staleness for the board card
  // marker. Only a grounded Spec can be stale, so compute it just for those
  // (bounded N — mirrors the includeAcHealth restraint). The persisted flag is
  // never mutated; groundedStale is derived only.
  const groundedSummaries = summaries.filter((s) => s.groundedInCode);
  if (groundedSummaries.length > 0) {
    // spec-610 t-2: ONE query for every grounded Spec on the page. This was a per-Spec
    // isGroundingStale through Promise.all — ~307 COUNTs per board read on the largest
    // Memex, queued on a 4-connection pool, on every docs list read [per std-39].
    timing.add("groundingSpecs", groundedSummaries.length);
    const stale = await timing.step("grounding", () =>
      staleGroundedDocIds(
        memexId,
        groundedSummaries.map((s) => s.id),
        timing,
      ),
    );
    for (const s of groundedSummaries) s.groundedStale = stale.has(s.id);
  }

  if (opts.includeAcHealth && summaries.length > 0) {
    // AC health is a Spec-only concept (acs.brief_id is NOT NULL and references
    // documents where docType='spec'). Filter to Spec docIds before calling
    // the aggregator — non-Spec summaries get no acHealth field, matching the
    // restraint pattern includeDriftCount uses for standards-only drift.
    const briefDocIds = summaries
      .filter((s) => s.docType === "spec")
      .map((s) => s.id);
    if (briefDocIds.length > 0) {
      const healthByBrief = await timing.step("acHealth", () =>
        aggregateAcHealthForBriefs(memexId, briefDocIds, timing),
      );
      for (const s of summaries) {
        if (s.docType !== "spec") continue;
        const h = healthByBrief.get(s.id);
        // Skip attachment when totalActive is 0 — absence IS the signal that
        // the Spec has no commitments yet (b-66 Scope AC-4). The card UI
        // checks `s.acHealth === undefined || s.acHealth.totalActive === 0`
        // and renders the card with no border/chip/strip in both cases; keeping
        // the wire shape sparse means the same response works for legacy
        // clients that don't know about acHealth at all.
        // spec-566 dec-2: `|| h.superseded > 0`. Absence still means "no
        // commitments yet" (b-66 Scope AC-4), but a Spec that RETIRED all of
        // its criteria is not a Spec that never wrote any — and omitting the
        // payload made those two read identically on every card. That is the
        // unfalsifiable badge this Spec exists to kill, in its purest form.
        if (h && (h.totalActive > 0 || h.superseded > 0 || h.overrides > 0 || h.reopens > 0))
          s.acHealth = h;
      }
    }
  }

  if (opts.includeTaskProgress && summaries.length > 0) {
    // Tasks are a Spec-only concept, so mirror the includeAcHealth restraint and
    // filter to Spec docIds before aggregating. A Spec with no tasks is left with
    // `taskProgress` unset — absence is the signal, exactly as it is for acHealth.
    const specIds = summaries.filter((s) => s.docType === "spec").map((s) => s.id);
    if (specIds.length > 0) {
      const byDoc = await timing.step("taskProgress", () => taskProgressByDoc(memexId, specIds));
      for (const s of summaries) {
        const p = byDoc.get(s.id);
        if (p && p.total > 0) s.taskProgress = p;
      }
    }
  }

  if (opts.includeLastActivity && summaries.length > 0) {
    const specIds = summaries.filter((s) => s.docType === "spec").map((s) => s.id);
    if (specIds.length > 0) {
      const byDoc = await timing.step("lastActivity", () => lastActivityByDoc(memexId, specIds));
      for (const s of summaries) {
        const a = byDoc.get(s.id);
        if (a) s.lastActivity = a;
      }
    }
  }

  if (opts.includeOpenDecisions && summaries.length > 0) {
    const specIds = summaries.filter((s) => s.docType === "spec").map((s) => s.id);
    if (specIds.length > 0) {
      const byDoc = await timing.step("openDecisions", () => openDecisionsByDoc(memexId, specIds));
      for (const s of summaries) {
        const n = byDoc.get(s.id);
        if (n) s.openDecisions = n;
      }
    }
  }

  if (opts.includeQaReport && summaries.length > 0) {
    const specIds = summaries.filter((s) => s.docType === "spec").map((s) => s.id);
    if (specIds.length > 0) {
      const withReport = await timing.step("qaReport", () => qaReportDocIds(memexId, specIds));
      for (const s of summaries) {
        if (withReport.has(s.id)) s.hasQaReport = true;
      }
    }
  }

  if (opts.includeAssignees && summaries.length > 0) {
    // spec-118 ac-18: roll up assignees for the Spec summaries in one query. Like
    // acHealth, this is a Spec-board concern — attach to every summary that has at
    // least one assignee; Specs with none leave `assignees` unset so the card's
    // "Unassigned" branch trips.
    const specIds = summaries.filter((s) => s.docType === "spec").map((s) => s.id);
    const byDoc = await timing.step("assignees", () => listAssigneesForDocs(memexId, specIds));
    for (const s of summaries) {
      const a = byDoc.get(s.id);
      if (a && a.length > 0) {
        s.assignees = a.map((v) => ({
          userId: v.userId,
          name: v.name,
          email: v.email,
          avatarLabel: v.avatarLabel,
          avatarColor: v.avatarColor,
        }));
      }
    }
  }

  if (opts.includeDriftCount && summaries.length > 0) {
    // Drift is a standards-only concept (b-63): only Standards can carry a drift
    // count. Restricting to standard docIds keeps this affordance from ever
    // surfacing non-standard drift, even if a stray comment is forced in — it
    // mirrors the read-side filter in services/drift-inbox.ts. Non-standard
    // summaries are left with `driftCount` unset.
    const standardDocIds = summaries
      .filter((s) => s.docType === "standard")
      .map((s) => s.id);
    if (standardDocIds.length > 0) {
      // Single grouped count over doc_sections → doc_comments, scoped to this account and
      // open drift comments. O(matching rows), no per-doc round-trip.
      // spec-669 dec-4: the same pass also counts open proposed rule changes, as its own
      // number. A proposed rule change is a `plan_revision` comment with no criterion —
      // the Drift Inbox's `rule_change` (services/drift-inbox.ts rowKind). Still one
      // statement, on the same (memex_id, comment_type, resolved_at) narrowing.
      const byDoc = await timing.step("driftCount", () => standardWaitingCounts(memexId, standardDocIds));
      for (const s of summaries) {
        if (s.docType !== "standard") continue;
        s.driftCount = byDoc.get(s.id)?.drift ?? 0;
        s.proposedChangeCount = byDoc.get(s.id)?.proposed ?? 0;
      }
    }
  }

  if (opts.includeDisciplines && summaries.length > 0) {
    // spec-669 dec-5: a Standard belongs to every discipline it has a live tagged clause
    // in. One grouped statement for the whole list (std-39): clause tags joined to their
    // clause and to the vocabulary row for the name. The explicit "governs nothing"
    // marker (facet_id NULL) is not a discipline and drops out at the facets join.
    const standardDocIds = summaries.filter((s) => s.docType === "standard").map((s) => s.id);
    if (standardDocIds.length > 0) {
      const rows = await timing.step("disciplines", () => db
        .select({
          docId: standardClauses.docId,
          key: facets.key,
          name: facets.name,
          ord: facets.ord,
          clauseCount: sql<number>`count(DISTINCT ${standardClauses.id})::int`,
        })
        .from(standardClauseFacets)
        .innerJoin(standardClauses, eq(standardClauses.id, standardClauseFacets.clauseId))
        .innerJoin(facets, eq(facets.id, standardClauseFacets.facetId))
        .where(
          and(
            eq(standardClauseFacets.memexId, memexId),
            ne(standardClauses.status, "deleted"),
            inArray(standardClauses.docId, standardDocIds),
          ),
        )
        .groupBy(standardClauses.docId, facets.key, facets.name, facets.ord));
      const byDoc = new Map<string, Array<{ key: string; name: string; clauseCount: number; ord: number }>>();
      for (const r of rows) {
        const list = byDoc.get(r.docId) ?? [];
        // The pill rule: the display name, else the key.
        list.push({ key: r.key, name: r.name ?? r.key, clauseCount: Number(r.clauseCount), ord: r.ord });
        byDoc.set(r.docId, list);
      }
      for (const s of summaries) {
        if (s.docType !== "standard") continue;
        s.disciplines = (byDoc.get(s.id) ?? [])
          // Most clauses first; a tie falls back to the vocabulary's own order.
          .sort((a, b) => b.clauseCount - a.clauseCount || a.ord - b.ord || a.key.localeCompare(b.key))
          .map(({ key, name, clauseCount }) => ({ key, name, clauseCount }));
      }
    }
  }

  return summaries;
}

// ── Spec lineage (t-2 / dec-11) ──────────────────────────
// Specs form a tree via documents.parent_doc_id. promoteToSpec creates a child
// Spec that points back at its source; getSpecLineage walks the parent chain up
// and returns the chain in root→leaf order (with the requested doc itself as the leaf).
// All walks are scoped to the requesting account — a parent FK pointing into another
// account is treated as a missing edge so cross-tenant lineage can't leak.

export async function getSpecLineage(
  memexId: string,
  docId: string,
): Promise<Doc[]> {
  // Anchor the walk on the requested doc. If the caller passes a doc from another
  // account, we 404 here — the caller never receives a partial chain.
  const start = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.memexId, memexId)),
  });
  if (!start) {
    throw new NotFoundError(`Document ${docId} not found`);
  }

  const chain: Doc[] = [start];
  // Cycle-safe: a malformed parent_doc_id (loop) terminates the walk instead of looping
  // forever. The breaking row is included once; we don't error so a corrupted edge
  // doesn't make the whole lineage view unreachable.
  const visited = new Set<string>([start.id]);
  let cursor: Doc = start;
  while (cursor.parentDocId) {
    if (visited.has(cursor.parentDocId)) break;
    const parent = await db.query.documents.findFirst({
      where: and(
        eq(documents.id, cursor.parentDocId),
        eq(documents.memexId, memexId),
      ),
    });
    if (!parent) break;
    chain.push(parent);
    visited.add(parent.id);
    cursor = parent;
  }
  return chain.reverse();
}

export async function promoteToSpec(
  memexId: string,
  sourceDocId: string,
  title: string,
  purpose?: string,
  createdByUserId?: string,
  // spec-122 dec-2/dec-5 — the activity contract (WHO + HOW), threaded onto BOTH
  // the createDocDraft create AND the lineage re-emit below so a promoted Spec is
  // attributed to the human + surface exactly like a fresh create. Defaults empty
  // for seed/system callers.
  ctx: RequestCtx = {},
): Promise<Mutated<Doc & { sections: DocSection[]; decisions: Decision[] }>> {
  const trimmedTitle = typeof title === "string" ? title.trim() : "";
  if (trimmedTitle.length === 0) {
    throw new ValidationError("Title must be a non-empty string");
  }

  const source = await db.query.documents.findFirst({
    where: and(eq(documents.id, sourceDocId), eq(documents.memexId, memexId)),
  });
  if (!source) {
    throw new NotFoundError(`Document ${sourceDocId} not found`);
  }

  const child = await createDocDraft(
    memexId,
    trimmedTitle,
    purpose ?? `Promoted from ${source.handle}.`,
    "spec",
    undefined,
    undefined,
    createdByUserId,
    ctx,
  );

  // Re-emit on promotion specifically — createDocDraft already fired a "created" event,
  // but the lineage edge is what downstream UI/MCP cares about, so let consumers see
  // the linked state too.
  return mutate(
    { ...ctx, actorUserId: ctx.actorUserId ?? createdByUserId },
    { memexId, docId: child.id, entity: "document", action: "updated" },
    async () => {
      const [linked] = await db
        .update(documents)
        .set({ parentDocId: source.id })
        .where(and(eq(documents.id, child.id), eq(documents.memexId, memexId)))
        .returning();
      return { ...linked, sections: child.sections, decisions: child.decisions };
    },
  );
}

export interface GetDocOptions {
  includeArchived?: boolean;
}

/**
 * The id of the document a per-doc read names, by UUID or by handle (spec-N, doc-N…).
 *
 * The Spec page reads a Spec's criteria, issues, assets and comments in the same breath
 * as the Spec itself; taking the handle from its URL means it need not wait for the doc
 * read to learn the UUID first, which cost a whole extra request round per page load.
 *
 * By default a UUID is returned untouched, with no query: those reads already scope by
 * memex and answer an id from another Memex as not found, so nothing changes for UUID
 * callers. A handle is one lookup on the (memex_id, handle) unique index.
 *
 * `{ asGetDoc: true }` answers exactly as getDoc's own lookup would — the UUID checked
 * too, archived documents not found — for a caller that used getDoc only for the id.
 *
 * Not found — an unknown handle, a string that is neither — is a NotFoundError: 404,
 * never a 500 from Postgres rejecting it as a uuid (std-7).
 */
export async function resolveDocId(
  memexId: string,
  idOrHandle: string,
  opts: { asGetDoc?: boolean } = {},
): Promise<string> {
  const uuid = isUuid(idOrHandle);
  if (uuid && !opts.asGetDoc) return idOrHandle;
  const conditions = [eq(documents.memexId, memexId), uuid ? eq(documents.id, idOrHandle) : eq(documents.handle, idOrHandle)];
  if (opts.asGetDoc) conditions.push(isNull(documents.archivedAt));
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(...conditions));
  if (!row) throw new NotFoundError(`Document ${idOrHandle} not found`);
  return row.id;
}

/**
 * spec-585 t-3: the document an in-app agent is bound to, read inside the caller's
 * Memex — `null` when the doc is not in that Memex (std-7: not-found, never "someone
 * else's"). The tool gate refuses mutations while its status is `done`; the agent
 * context derives its ref from the handle. (Moved here from services/doc-members.ts (deleted)
 * when spec-651 deleted per-Spec roles.)
 */
export async function resolveBoundDoc(
  memexId: string,
  docId: string,
): Promise<{ status: string; handle: string } | null> {
  const row = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.memexId, memexId)),
    columns: { status: true, handle: true },
  });
  return row ? { status: row.status, handle: row.handle } : null;
}

export async function getDoc(
  memexId: string,
  idOrHandle: string,
  opts: GetDocOptions = {},
): Promise<
  Doc & {
    sections: DocSection[];
    creator: { name: string | null; email: string | null } | null;
    // spec-371: the current checkout holder's display fields, resolved from
    // checked_out_by (the durable checkout record rides along on `...doc`). null
    // when the spec is free or the holder was wiped (FK ON DELETE SET NULL). The
    // formatter renders "Checked out by X (N minutes ago)" from this + checked_out_at.
    checkoutHolder: { name: string | null; email: string | null } | null;
    // spec-409 (dec-4): read-time staleness for the code-grounded badge — true
    // when the Spec is grounded but a decision/AC changed since groundedAt. The
    // persisted flag (groundedInCode) rides along on `...doc`; this is the derived
    // companion the UI uses to render the "stale" state.
    groundedStale: boolean;
    // spec-521 dec-5 (ac-14): the supersession relationship resolved to HANDLES so the
    // page can render its banner and the mirror without a second round trip and
    // without ever seeing a UUID (std-10). The raw columns ride along on `...doc`.
    //   supersededByHandle — the successor, when this Spec has been superseded.
    //   replacesHandles    — every Spec this one replaced (the mirror). Empty is the
    //                        common case; the banner renders nothing for it.
    supersededByHandle: string | null;
    replacesHandles: string[];
    // spec-566 dec-7 (ac-22): how many times this Spec's done-gate was
    // overridden. On the doc payload rather than fetched separately because the
    // four coverage surfaces that render from AC ROWS — AcPanel, AcAboutDialog,
    // DoneSummary, DecisionAcStrip — have no Spec-level shape to read it from,
    // and an override count they cannot see is the count dec-7 relies on going
    // missing on four of the nine surfaces.
    gateOverrides: number;
    /** spec-566 dec-9 (t-8) — reopens on this Spec, for the same four row-fed
     *  coverage surfaces `gateOverrides` serves. */
    reopens: number;
    // spec-589 t-7 (dec-2, dec-4): who paused this Spec, when and why — the latest
    // `paused` journal row, for the banner. All null when the Spec is not paused;
    // `pausedAt` itself rides along on `...doc`. A re-pause keeps `pausedAt` (the
    // pause's start) and moves these to the newest row; `pausedLatestAt` is the date the
    // agent header line shows (dec-5), so the banner tells the same story.
    pausedByName: string | null;
    pauseReason: string | null;
    pausedLatestAt: Date | null;
  }
> {
  const idMatch = isUuid(idOrHandle)
    ? eq(documents.id, idOrHandle)
    : eq(documents.handle, idOrHandle);
  const conditions = [idMatch, eq(documents.memexId, memexId)];
  if (!opts.includeArchived) conditions.push(isNull(documents.archivedAt));

  const doc = await db.query.documents.findFirst({
    where: and(...conditions),
  });

  if (!doc) {
    // 404 (not 403) so cross-account requests don't reveal that the resource exists.
    // Archived docs also 404 by default — the caller must opt in via includeArchived.
    throw new NotFoundError(`Document ${idOrHandle} not found`);
  }

  // Everything below reads only the doc row, so it is asked for at once rather than one
  // query after another: on prod each query is its own round trip to Cloud SQL, and this
  // read sits on the Spec page's critical path (the waves are pinned by
  // routes/spec-page-load.perf.test.ts). Each read is the one it always was.
  const userById = async (userId: string | null) => {
    if (!userId) return null;
    const [u] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId));
    return u ?? null;
  };
  const [
    sections,
    creator,
    checkoutHolder,
    groundedStale,
    supersededByHandle,
    predecessors,
    pause,
    gateOverrides,
    reopens,
  ] = await Promise.all([
    // Exclude soft-deleted sections (spec-107 dec-2). NULL is treated as active
    // for rows that predate the status column / migration window.
    // spec-448 (t-3, ac-18): also exclude sections a version-cut left behind
    // (retired_at_version IS NOT NULL) — the live read of the primary shows
    // only the current working set; a retired section still renders when
    // viewing that version's frozen snapshot (getVersionSnapshot), never here.
    db
      .select()
      .from(docSections)
      .where(
        and(
          eq(docSections.docId, doc.id),
          sql`(${docSections.status} <> 'deleted' OR ${docSections.status} IS NULL)`,
          isNull(docSections.retiredAtVersion),
        ),
      )
      .orderBy(docSections.seq),
    // Optional creator projection (migration 0036). Skipped entirely when the doc
    // pre-dates the column or its creator was wiped (FK is ON DELETE SET NULL).
    userById(doc.createdByUserId),
    // spec-371: resolve the current checkout holder (mirrors creator). Skipped when
    // the spec is free or the holder was wiped.
    userById(doc.checkedOutBy),
    // spec-409 (dec-4): derive the grounded-but-drifted state at read time.
    isGroundingStale(doc.id, doc.groundedInCode, doc.groundedAt),
    // spec-474: the spec-178 demo value-banner (demoValueCallout) was removed with the
    // demo walkthrough — no demo Specs are seeded any more and the UI banner is gone.
    // spec-521 (ac-14): resolve both directions of supersession. Two cheap lookups on a
    // single-doc read — the reverse one rides the partial index added by 0131 (std-39).
    doc.supersededByDocId
      ? db.query.documents
          .findFirst({ where: eq(documents.id, doc.supersededByDocId), columns: { handle: true } })
          .then((successor) => successor?.handle ?? null)
      : Promise.resolve(null),
    db
      .select({ handle: documents.handle })
      .from(documents)
      .where(and(eq(documents.memexId, memexId), eq(documents.supersededByDocId, doc.id))),
    // spec-589 t-7 (dec-4): the who and why of a pause live only in the journal. Looked
    // up only while `paused_at` is set — an unpaused Spec's past pauses are history, not
    // a pause — so an unpaused read costs no query [std-39].
    doc.pausedAt ? latestPauseByDoc(memexId, [doc.id]).then((m) => m.get(doc.id)) : Promise.resolve(undefined),
    countGateOverridesForBriefs(memexId, [doc.id]).then((m) => m.get(doc.id) ?? 0),
    countReopensForBriefs(memexId, [doc.id]).then((m) => m.get(doc.id) ?? 0),
  ]);
  const replacesHandles = predecessors.map((p) => p.handle).sort();

  return {
    ...doc,
    sections,
    creator,
    checkoutHolder,
    groundedStale,
    supersededByHandle,
    replacesHandles,
    gateOverrides,
    reopens,
    pausedByName: pause?.byName ?? null,
    pauseReason: pause?.reason ?? null,
    pausedLatestAt: pause?.at ?? null,
  };
}

export async function updateDocTitle(memexId: string, id: string, title: string): Promise<Mutated<Doc>> {
  const trimmed = typeof title === "string" ? title.trim() : "";
  if (trimmed.length === 0) {
    throw new ValidationError("Title must be a non-empty string");
  }
  if (trimmed.length > 500) {
    throw new ValidationError("Title must be 500 characters or fewer");
  }

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Document ${id} not found`);
  }
  await refuseGenericMilestoneWrite(memexId, doc, "title");

  return mutate(
    {},
    { memexId, docId: id, entity: "document", action: "updated" },
    async () => {
      const [updated] = await db
        .update(documents)
        .set({ title: trimmed })
        .where(and(eq(documents.id, id), eq(documents.memexId, memexId)))
        .returning();
      return updated;
    },
  );
}

/** The document as committed now, read in `tx`: what a lost archive / restore race returns. */
async function currentDoc(tx: Tx, memexId: string, id: string): Promise<Doc> {
  const [row] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.memexId, memexId)));
  if (!row) throw new NotFoundError(`Document ${id} not found`);
  return row;
}

// spec-521 (ac-4, ac-12) — archive a document, recording WHY and WHO.
//
// The reason is not decoration. Before spec-521 archive recorded only a timestamp,
// which made it a black hole: the board hid the Spec and nothing said whether it
// was absorbed elsewhere, abandoned, or parked for a fortnight. Now that archiving
// also makes a Spec inert to every agent surface (dec-1/dec-2), the reason is what
// makes the state legible to the next person — and legible enough to reverse.
//
// `ctx` is REQUIRED rather than defaulted. std-32 forbids a silently-defaulted
// channel ("a mutation that reaches the activity sink with no channel is a visible
// defect, never silently defaulted to 'server'"), and the previous signature passed
// a bare `{}` into mutate(), so archive writes arrived unattributed. Making the
// parameter mandatory means a caller cannot forget it.
//
// spec-591 dec-8 — archiving a Spec that carries a milestone's bound tag writes
// `spec_archived` on that milestone, in THIS transaction, by every route (the Spec page,
// the Specs list, sign-off's won't do), whatever the Milestones switch says and for a
// Done milestone too, and emits `milestone/updated` for it so an open milestone page
// refetches. `opts.via` is 'wont_do' only from sign-off's won't do (t-4); the Done
// record tells the two apart by it. The whole call runs under the Memex's tenant
// context itself (std-36), whatever the caller set.
//
// NOTE (std-51 cl-5): one feature (milestones) hooks archive / restore, through one
// narrow pair of calls into its module (archive-history.ts: plan the keys, record the
// rows), as the tag service calls recordScopeChange. When a SECOND feature needs an
// archive / restore hook, do not add its calls here: invert this into a seam that
// features register into, and move the milestone calls onto it.
export async function archiveDoc(
  memexId: string,
  id: string,
  ctx: RequestCtx,
  reason?: string,
  opts: { readonly via?: Extract<ArchiveVia, "wont_do"> } = {},
): Promise<Mutated<Doc>> {
  return runWithMemexId(memexId, async () => {
    const doc = await db.query.documents.findFirst({
      where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
    });
    if (!doc) {
      throw new NotFoundError(`Document ${id} not found`);
    }
    // spec-590 (c-29): a milestone archives through the milestone service, which records history.
    await refuseGenericMilestoneArchive(memexId, doc, "archive");

    // ac-12: capped at write so the agent-facing stub cannot become a back door for
    // the content the archive exists to withhold. Trim first — a reason of pure
    // whitespace is no reason, and storing it would render an empty "Reason:" line.
    const trimmedReason = reason?.trim() || null;
    if (trimmedReason && trimmedReason.length > ARCHIVE_REASON_MAX_LENGTH) {
      throw new ValidationError(
        `Archive reason must be ${ARCHIVE_REASON_MAX_LENGTH} characters or fewer (got ${trimmedReason.length}).`,
      );
    }

    // Idempotent: already-archived docs succeed without bumping the timestamp.
    // silent: true — no DB write, no observable state change, no need to emit.
    if (doc.archivedAt) {
      return mutate(
        ctx,
        { memexId, docId: id, entity: "document", action: "updated" },
        async () => doc,
        { silent: true },
      );
    }

    // std-32: actorName is the DENORMALISED snapshot stamped here at write, so a
    // later rename or user deletion can never rewrite who archived this.
    const actor = await resolveActorColumns(ctx);
    // spec-591 dec-8: one milestone/updated key per milestone the Spec belongs to.
    const milestoneKeys = await archiveChangeKeys(memexId, doc);

    return mutate(
      ctx,
      [{ memexId, docId: id, entity: "document", action: "updated" }, ...milestoneKeys],
      () =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(documents)
            .set({
              archivedAt: new Date(),
              archiveReason: trimmedReason,
              archivedByUserId: actor.actorUserId,
              archivedByName: actor.actorName,
            })
            // Still live: a concurrent archive that committed first wins, and this one
            // records no second history row (spec-591 dec-8). The loser still emits
            // its keys (mutate() can't turn silent mid-flight): a redundant refetch,
            // accepted.
            .where(and(eq(documents.id, id), eq(documents.memexId, memexId), isNull(documents.archivedAt)))
            .returning();
          if (!updated) return currentDoc(tx, memexId, id);
          // After the UPDATE, which holds the Spec's row: the milestone binding is read as
          // committed now (spec-591 dec-8; see archive-history.ts).
          await recordSpecArchiveChange(tx, {
            memexId,
            doc: updated,
            change: { kind: "archived", reason: trimmedReason, via: opts.via ?? "archive" },
            actor,
            ctx,
          });
          return updated;
        }),
    );
  });
}

// spec-521 (ac-4) — restore an archived document. No unarchive route, service or
// tool existed before this: archiving was one-way, which is precisely why nobody
// used it. Archive on suspicion has to cost nothing, and that requires a way back.
//
// Restoring returns the doc to EXACTLY the phase and content it had, and does so by
// simply clearing archivedAt — there is no phase to reinstate, because archivedAt is
// orthogonal to `status` and archiving never moved it. The archive attribution is
// cleared alongside, so a restored-then-rearchived doc carries the reason for the
// CURRENT archive rather than a stale one.
//
// Human-only by design (ac-16, dec-6). This service is reachable from the web route
// and from nowhere else — no MCP tool and no in-app-agent tool clears archivedAt,
// because withholding content from an agent is a judgement that belongs to a person.
//
// spec-591 dec-8: restoring a member Spec writes `spec_restored` (it is a member again)
// and emits milestone/updated, exactly as archiveDoc does (see its note).
export async function restoreDoc(
  memexId: string,
  id: string,
  ctx: RequestCtx,
): Promise<Mutated<Doc>> {
  return runWithMemexId(memexId, async () => {
    const doc = await db.query.documents.findFirst({
      where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
    });
    if (!doc) {
      throw new NotFoundError(`Document ${id} not found`);
    }
    // spec-590 (c-29): a milestone has no restore.
    await refuseGenericMilestoneArchive(memexId, doc, "restore");
    // Idempotent, mirroring archiveDoc's already-archived branch: restoring a live
    // doc is a no-op success, not an error.
    if (!doc.archivedAt) {
      return mutate(
        ctx,
        { memexId, docId: id, entity: "document", action: "updated" },
        async () => doc,
        { silent: true },
      );
    }

    // std-32: who restored it, for the milestone history row (spec-591 dec-8).
    const actor = await resolveActorColumns(ctx);
    const milestoneKeys = await archiveChangeKeys(memexId, doc);

    return mutate(
      ctx,
      [{ memexId, docId: id, entity: "document", action: "updated" }, ...milestoneKeys],
      () =>
        db.transaction(async (tx) => {
          const [updated] = await tx
            .update(documents)
            .set({
              archivedAt: null,
              archiveReason: null,
              archivedByUserId: null,
              archivedByName: null,
            })
            // Still archived: a concurrent restore that committed first wins, and the
            // loser records nothing (it still emits, as archiveDoc's loser does).
            .where(and(eq(documents.id, id), eq(documents.memexId, memexId), isNotNull(documents.archivedAt)))
            .returning();
          if (!updated) return currentDoc(tx, memexId, id);
          await recordSpecArchiveChange(tx, { memexId, doc: updated, change: { kind: "restored" }, actor, ctx });
          return updated;
        }),
    );
  });
}

// spec-409 (dec-1/dec-2/dec-5) — set the standalone code-grounded flag on a Spec
// and stamp provenance. Called only by the `ground_spec` MCP handler, which
// enforces the dec-3 presence checks (channel='mcp' + codebase_present) before it
// gets here. WHO/WHEN ride the activity contract: `groundedAt` is now and
// `groundedBy{UserId,Name}` come from resolveActorColumns (std-32) so the name is
// denormalised at write and a later rename can't rewrite history (ac-2). The
// write goes through mutate() with the threaded RequestCtx, so it emits a
// document/updated event on the bus → activity_log (std-8, ac-11). Staleness
// (dec-4) is never written here; it is computed at read time.
export async function groundSpec(
  memexId: string,
  id: string,
  ctx: RequestCtx,
): Promise<Mutated<Doc>> {
  // dec-3 (ac-8) defense-in-depth: grounding is only meaningful over the
  // coding-agent MCP channel where the repo is in hand. The handler guards this
  // too; enforcing here keeps the invariant true for any caller of the service.
  if ((ctx.channel ?? "mcp") !== "mcp") {
    throw new ValidationError(
      `ground_spec requires channel='mcp' (got '${ctx.channel}') — only a coding agent with the codebase open can ground a Spec (dec-3).`,
    );
  }
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Document ${id} not found`);
  }
  const now = new Date();
  const actor = await resolveActorColumns(ctx);

  return mutate(
    ctx,
    {
      memexId,
      docId: id,
      entity: "document",
      action: "updated",
      narrative: `grounded ${doc.handle} in code`,
      payload: { grounded: true },
    },
    async () => {
      const [updated] = await db
        .update(documents)
        .set({
          groundedInCode: true,
          groundedAt: now,
          groundedByUserId: actor.actorUserId,
          groundedByName: actor.actorName,
        })
        .where(and(eq(documents.id, id), eq(documents.memexId, memexId)))
        .returning();
      return updated;
    },
  );
}

// spec-535 (dec-1/dec-2) — mark a Spec as sensitive: delicate or complex, so
// talk to someone before changing it. Advisory ONLY — it refuses nothing, from
// any channel (ac-3); what it buys is that a reader (or an agent about to edit)
// sees the warning before it starts, the same purpose the `Checked out by:`
// line already serves on the MCP read surface.
//
// Deliberately NOT channel-guarded, and that is the one thing NOT to copy from
// `groundSpec` above. Grounding is meaningful only over MCP with the repo in
// hand, so it rejects every other channel. This flag is the opposite: its
// primary setter is the web byline (dec-4), so `rest_ui` and `mcp` are both
// first-class and no guard belongs here.
//
// WHO rides the activity contract via resolveActorColumns (std-32): the id is
// the live join key AND the contact (dec-2 — whoever raised the flag is who to
// ask, so there is no separate steward field), and the name is denormalised at
// write so a later rename cannot rewrite history. The write goes through
// mutate() with the threaded RequestCtx, so it emits document/updated on the bus
// → activity_log (std-8).
//
// There is no `reason` parameter, and that is a decision rather than an
// oversight (ac-7): this Memex is published publicly read-only, so a free-text
// "why is this dangerous" field is a leak surface (std-31), and a stale reason
// misleads worse than a bare flag under-informs.
//
// A ctx with no channel is NOT rejected here. `services/actor.ts` is explicit
// that attribution must never break a write; the loud half is spec-122 ac-21's
// `flagAttributionDefect`, which counts and logs the offending call site at the
// sink. Throwing would contradict that contract, not strengthen it.
export async function setSensitive(
  memexId: string,
  id: string,
  ctx: RequestCtx,
): Promise<Mutated<Doc>> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Document ${id} not found`);
  }
  const actor = await resolveActorColumns(ctx);

  return mutate(
    ctx,
    {
      memexId,
      docId: id,
      entity: "document",
      action: "updated",
      narrative: `flagged ${doc.handle} as sensitive`,
      payload: { sensitive: true },
    },
    async () => {
      const [updated] = await db
        .update(documents)
        .set({
          sensitive: true,
          // Re-flagging moves the contact to the most recent flagger — the
          // provenance answers "who to ask now", not "who first noticed".
          sensitiveByUserId: actor.actorUserId,
          sensitiveByName: actor.actorName,
        })
        .where(and(eq(documents.id, id), eq(documents.memexId, memexId)))
        .returning();
      return updated;
    },
  );
}

// spec-535 (ac-9) — clear the flag. Nulls the provenance alongside it, so a Spec
// that was once flagged carries no stale attribution: a lingering name on an
// unflagged Spec would point a reader at someone who is no longer the contact
// for anything, which is the same class of misleading-residue defect spec-506
// documents for accreting editor rows.
export async function clearSensitive(
  memexId: string,
  id: string,
  ctx: RequestCtx,
): Promise<Mutated<Doc>> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Document ${id} not found`);
  }

  return mutate(
    ctx,
    {
      memexId,
      docId: id,
      entity: "document",
      action: "updated",
      narrative: `cleared the sensitive flag on ${doc.handle}`,
      payload: { sensitive: false },
    },
    async () => {
      const [updated] = await db
        .update(documents)
        .set({ sensitive: false, sensitiveByUserId: null, sensitiveByName: null })
        .where(and(eq(documents.id, id), eq(documents.memexId, memexId)))
        .returning();
      return updated;
    },
  );
}

// spec-409 (dec-4) — read-time staleness. A grounded Spec is "stale" when a
// decision or AC has changed since it was grounded, so the badge stops claiming a
// state that drift has invalidated (std-20). Computed, never persisted — the flag
// itself is untouched. `decisions` has no updatedAt column, so a decision counts
// as changed when it was created OR resolved after groundedAt; `acs` carries
// updatedAt (which defaults to createdAt, covering creation too).
export async function isGroundingStale(
  docId: string,
  groundedInCode: boolean,
  groundedAt: Date | null,
): Promise<boolean> {
  if (!groundedInCode || !groundedAt) return false;
  // Both counts at once: this runs on every read of a grounded Spec (getDoc), where
  // each query is a round trip.
  const [[d], [a]] = await Promise.all([
    db
      .select({ c: count() })
      .from(decisions)
      .where(
        and(
          eq(decisions.docId, docId),
          or(gt(decisions.createdAt, groundedAt), gt(decisions.resolvedAt, groundedAt)),
        ),
      ),
    db
      .select({ c: count() })
      .from(acs)
      .where(and(eq(acs.briefId, docId), gt(acs.updatedAt, groundedAt))),
  ]);
  return Number(d.c) > 0 || Number(a.c) > 0;
}

// spec-610 t-2: isGroundingStale for many Specs in ONE query — the ids of the given
// Specs that are grounded and stale, by exactly isGroundingStale's rule: a decision
// created or resolved after groundedAt, else an AC updated after it. Scoped to the
// Memex, so another tenant's ids answer nothing. Each EXISTS is carried by the
// (doc_id, seq) unique index on decisions and acs_brief_id_idx; the outer scan is
// bounded by the ids passed in. Each query it runs is counted on `timing` as
// groundingQueries, at the call itself, so the board's timing line reports what
// actually ran (one per call — a caller looping per Spec shows up as N).
export async function staleGroundedDocIds(
  memexId: string,
  docIds: readonly string[],
  timing: Pick<ListTiming, "add"> = NO_TIMING,
): Promise<Set<string>> {
  if (docIds.length === 0) return new Set();
  timing.add("groundingQueries", 1);
  const rows = await db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.memexId, memexId),
        inArray(documents.id, docIds as string[]),
        eq(documents.groundedInCode, true),
        isNotNull(documents.groundedAt),
        or(
          exists(
            db
              .select({ one: sql`1` })
              .from(decisions)
              .where(
                and(
                  eq(decisions.docId, documents.id),
                  or(
                    gt(decisions.createdAt, documents.groundedAt),
                    gt(decisions.resolvedAt, documents.groundedAt),
                  ),
                ),
              ),
          ),
          exists(
            db
              .select({ one: sql`1` })
              .from(acs)
              .where(and(eq(acs.briefId, documents.id), gt(acs.updatedAt, documents.groundedAt))),
          ),
        ),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

// Re-export from the central enum (types/roles.ts) so the admin / route surface
// keeps a single source of truth. The Spec rename in doc-10 (`review`→`plan`,
// `implementation`→`build`, plus new `verify`) widens DOC_STATUSES; non-Spec
// docTypes still use the legacy values, so `'approved'` and friends remain valid.
import { DOC_STATUSES, SPEC_STATUSES, type DocStatus, type SpecStatus } from "../types/roles.js";
export { DOC_STATUSES, SPEC_STATUSES, type DocStatus, type SpecStatus };

// Per dec-6 of doc-12 the lifecycle is a guide, not a contract: the service
// layer no longer hard-blocks any status transition. Forward / backward /
// done is up to the caller. The agent surfaces (REST `/api/llm/chat`, MCP
// `update_doc_status`, MCP `publish_brief`) emit a soft nudge or a strong
// dec-3 warning when an agent closes a Spec without first running
// `assess_phase_transition`. `opts.source` is preserved as a hook for future
// per-source logging / telemetry; today nothing reads it.
//
// spec-189: `opts.ctx` threads the originating channel into the emitted
// events (Pulse attribution for traffic-driven auto-advances) and
// `opts.narrative` overrides the default status_changed prose so automatic
// transitions read as auto-advanced rather than humanly moved. Both
// optional — existing callers are unchanged.
// spec-511 dec-9: the refusal of a `from`-guarded move. `current` is null when the
// document left `expected` between the read and the write.
function statusPreconditionError(
  handle: string,
  current: string | null,
  expected: string,
): ValidationError {
  const where =
    current === null ? `moved out of "${expected}" while this call ran` : `is in "${current}", not "${expected}"`;
  // No retry advice: `from` exists to stop a move from anywhere but `expected`, so
  // pointing the caller at the unguarded move would steer it into exactly that.
  return new ValidationError(
    `${handle} ${where}, so nothing was changed. ` +
      "Read its current status before deciding whether any move is still wanted.",
  );
}

export async function updateDocStatus(
  memexId: string,
  id: string,
  status: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  opts: {
    source?: "agent" | "rest";
    ctx?: RequestCtx;
    narrative?: string;
    /**
     * spec-566 t-8 (dec-9) — WHY this closed Spec is being reopened. Required
     * when, and only when, the move leaves `done` on a Spec; ignored otherwise.
     */
    reason?: string;
    /**
     * spec-511 dec-9 — move only if the document is in this status now. Checked
     * before the write and again in its WHERE clause, so a concurrent move between
     * the read and the write is refused rather than overwritten.
     */
    expectedStatus?: string;
  } = {},
): Promise<Mutated<Doc>> {
  if (!(DOC_STATUSES as readonly string[]).includes(status)) {
    throw new ValidationError(
      `Invalid status '${status}'. Must be one of: ${DOC_STATUSES.join(", ")}`
    );
  }

  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.memexId, memexId)),
  });
  if (!doc) {
    throw new NotFoundError(`Document ${id} not found`);
  }
  await refuseGenericMilestoneWrite(memexId, doc, "status");

  // spec-449 dec-3: Standards have no status lifecycle — a Standard is in force
  // the moment it exists (born 'approved'; see createDocDraft / createStandard).
  // Hard-reject any status flip on a standard so the removed draft/approved
  // concept can't be silently reintroduced through the generic update_doc tool
  // or REST POST /:id/status. Unlike Specs, standards are NOT kanban cards, so
  // erroring here can't strand a board drag — the spec-258/spec-391 "moving a
  // card must never error" concern is spec-only. A no-op set (same status) is
  // allowed so idempotent callers don't trip.
  if (doc.docType === "standard" && doc.status !== status) {
    throw new ValidationError(
      `Standards have no status lifecycle; the status of ${doc.handle} cannot be changed.`,
    );
  }
  // spec-664 dec-1: 'draft' is not a Spec phase. A draft Spec is FLAGGED beside its
  // phase (services/spec-draft.ts), so a move "into draft" is refused, naming the act
  // that does mean it. No board column offers it, so no drag can strand here.
  if (doc.docType === "spec" && status === "draft") {
    throw new ValidationError(
      `'draft' is not a phase of a Spec: a Spec starts in specify, and Draft is a label beside its phase. ` +
        `To mark ${doc.handle} as draft (its phase stays where it is), use spec({ verb: "draft", ref }) — only when the person asks.`,
    );
  }
  // After the Standard rule, so a Standard gets that plain refusal rather than one
  // about `from` (spec-511 dec-9).
  if (opts.expectedStatus !== undefined && doc.status !== opts.expectedStatus) {
    throw statusPreconditionError(doc.handle, doc.status, opts.expectedStatus);
  }

  // Advancement stays advisory (spec-12 soft-guidance, doc-12 dec-6): the
  // service layer does NOT hard-block any status transition. spec-391 briefly
  // made verify→done and build→verify true blocks (ValidationError) at this
  // seam, departing from the soft-gate principle; that was reverted because
  // moving a card on the kanban must never error out — the kanban (REST
  // `POST /:id/status`) funnels through here, and spec-258 guarantees anyone in
  // the Memex always has a web-UI path forward. assess_spec still surfaces the same
  // untested/failing-AC and naked-decision conditions as advisory nudges.

  // spec-566 t-7 (dec-7 option C, dec-10 option A) — THE DONE-GATE.
  //
  // This is a deliberate, decided exception to the paragraph above, not drift.
  // dec-10 read spec-391's revert, spec-12 dec-3 and spec-258 dec-5 and chose
  // this seam anyway, because it is the only one all four surfaces funnel
  // through: a gate the kanban can walk around is a gate whose override count —
  // dec-7's entire anti-decay device — undercounts by construction.
  //
  // What makes it survivable where spec-391's was not: the refusal is TYPED
  // (`DONE_GATE_BLOCKED`, 409). The board switches on that code to open the
  // override dialog instead of rolling the card back in silence, which was the
  // "must never error out" experience that got the previous attempt reverted.
  // spec-258's guarantee holds — anyone in the Memex still has a web-UI path
  // forward — but the path is the override, not the drag (ac-29).
  //
  // Scoped as narrowly as the decision allows: Specs only, only on entry to
  // `done`, and only when an unaccepted supersession proposal exists. Every
  // other transition, and every Spec that has never had one, is untouched.
  if (doc.docType === "spec" && status === "done" && doc.status !== "done") {
    await assertDoneGateClear(memexId, id);
  }

  // spec-566 t-8 (dec-9) — REOPENING IS AN ATTRIBUTED ACT.
  //
  // dec-9 froze a closed Spec's criteria and named reopening as the sanctioned
  // way back in. Left free and silent, reopening is just the route around that
  // guard: reopen, edit the criterion the Spec had certified, close again, and
  // nothing says so. The guard and its escape hatch have to cost the same.
  //
  // Enforced HERE rather than in a `reopen_spec` verb for dec-10's reason: this
  // is the one function the Done screen's Reopen button, `update_doc` and the
  // kanban drag out of Done all pass through. A verb would leave all three
  // unrecorded. Validation hoisted above the write it protects [per std-53].
  const reopening = isReopen(doc.docType, doc.status, status);
  if (reopening && !opts.reason?.trim()) {
    // The ref is resolved only on the refusing path, like the done-gate's.
    const [slug] = await db
      .select({ namespace: namespaces.slug, memex: memexes.slug })
      .from(memexes)
      .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
      .where(eq(memexes.id, memexId))
      .limit(1);
    const specRef = slug
      ? `${slug.namespace}/${slug.memex}/specs/${doc.handle}`
      : "<this-spec>";
    throw new ReopenNeedsReasonError(formatReopenRefusal(specRef));
  }

  // spec-179 (ac-5): a Spec status flip emits a second, payload-carrying event
  // alongside the plain "updated" one (per std-8 dec-2: one event per logical
  // change). The activity-log sink persists it, giving an immutable {from, to}
  // transition history — documents.statusChangedAt only ever holds the latest
  // change, which is why phase durations were previously unrecoverable.
  const keys: ChangeKey[] = [{ memexId, docId: id, entity: "document", action: "updated" }];
  if (doc.docType === "spec" && doc.status !== status) {
    keys.push({
      memexId,
      docId: id,
      entity: "document",
      action: "status_changed",
      narrative: opts.narrative ?? `moved ${doc.handle} ${doc.status} → ${status}`,
      // spec-306 dec-2: attribute the phase flip to the Spec, alongside {from,to}.
      payload: { from: doc.status, to: status, ...docAttribution(id, doc.docType) },
    });
  }

  // spec-592 dec-4 — A MEMBER SPEC'S PHASE CHANGE IS MILESTONE HISTORY (std-55 cl-4).
  // One call into the milestone module (phase-history.ts, the archive-history.ts shape)
  // records `spec_phase_changed` in the same transaction as the status. Membership and the
  // Milestones switch are checked first, outside the write, in one indexed lookup, and only
  // for a Spec whose status actually changes; the ordinary path opens a transaction only
  // when it says yes, so a non-member keeps its plain one-statement UPDATE. The reopen path
  // already has a transaction, and recordSpecPhaseChange re-reads the lookup inside it.
  // Locks: the transaction reads the old status FOR NO KEY UPDATE on the Spec row, then
  // updates it; the event insert's FK check takes KEY SHARE on the milestones row,
  // compatible with the FOR NO KEY UPDATE milestone writes take (write-context.ts
  // lockMilestone), so no cycle. Bus keys unchanged (std-8).
  const phaseChanging = doc.docType === "spec" && doc.status !== status;
  const recordsPhase = phaseChanging && !reopening && (await phaseHistoryApplies(memexId, id));
  const txActor = reopening || recordsPhase ? await resolveActorColumns(opts.ctx ?? {}) : null;
  // The row's id scopes the write; an expected status narrows it further, so a
  // move that raced this one matches no row and is refused, writing nothing.
  const statusWhere = and(
    eq(documents.id, id),
    eq(documents.memexId, memexId),
    opts.expectedStatus !== undefined ? eq(documents.status, opts.expectedStatus) : undefined,
  );

  const updated = await mutate(
    opts.ctx ?? {},
    keys,
    async () => {
      // The reopen and its record commit TOGETHER, in one transaction — the
      // same atomicity t-4 established for retirements. A reopen whose record
      // failed is a reopen nobody can see, which is exactly the state this
      // guard exists to make impossible. An ordinary phase move takes the
      // plain path and opens no transaction, unless its Spec is a milestone
      // member (spec-592 dec-4): then its history row commits with it too.
      if (!reopening && !recordsPhase) {
        const [row] = await db
          .update(documents)
          .set({ status, statusChangedAt: new Date() })
          .where(statusWhere)
          .returning();
        if (!row && opts.expectedStatus !== undefined) {
          throw statusPreconditionError(doc.handle, null, opts.expectedStatus);
        }
        return row;
      }
      return db.transaction(async (tx) => {
        // spec-592 dec-4: the status this move leaves, read under the Spec row's lock,
        // so the history row's `from` is the committed one even when two moves race
        // (the pre-read above may be stale), and a race that already made the move
        // records no non-change. The UPDATE below takes the same lock it already held.
        const [locked] = await tx
          .select({ status: documents.status })
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.memexId, memexId)))
          .for("no key update");
        const [row] = await tx
          .update(documents)
          .set({ status, statusChangedAt: new Date() })
          .where(statusWhere)
          .returning();
        if (!row && opts.expectedStatus !== undefined) {
          throw statusPreconditionError(doc.handle, null, opts.expectedStatus);
        }
        if (reopening) {
          await recordLifecycleEvent(
            {
              memexId,
              briefId: id,
              kind: "spec_reopened",
              reason: opts.reason!.trim(),
              fromStatus: doc.status,
              toStatus: status,
              actorUserId: txActor?.actorUserId ?? null,
              actorName: txActor?.actorName ?? null,
              channel: opts.ctx?.channel ?? "server",
            },
            tx,
          );
        }
        if (row && locked && phaseChanging) {
          await recordSpecPhaseChange(tx, {
            memexId,
            spec: { id, handle: doc.handle },
            from: locked.status,
            to: status,
            actor: { actorUserId: txActor?.actorUserId ?? null, actorName: txActor?.actorName ?? null },
            // HOW (std-32): a member Spec's move with no channel is refused there, not
            // stamped 'server'.
            ctx: opts.ctx ?? {},
          });
        }
        return row;
      });
    },
  );

  // spec-112 ac-24: a child Spec promoted from an Issue (promoteFromIssueRef)
  // reaching `done` auto-resolves its source Issue (converted→resolved). Service-
  // layer placement so it fires for any caller (UI, MCP, agent). Best-effort:
  // never fail the status write if the hook hiccups.
  if (status === "done") {
    await maybeAutoResolveIssuesForPromotedDoc(memexId, id).catch(() => {});
  }

  return updated;
}
