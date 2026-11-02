// Unified search across the entire Memex (b-34 — generalised from the
// standards-only search shipped in doc-8 t-6).
//
// Searches Specs, Standards, free-form documents, and Decisions inside a
// single Memex. Result format is markdown with the canonical URL path as the
// per-hit heading (per b-34 D-4 + b-36 D-1/D-2/D-7 — no UUIDs in output).
//
// Three lookup strategies, merged into one ranked result list:
//
//   1. Handle exact lookup. If the query is `spec-N`, `std-N`, `doc-N`
//      (Spec / Standard / free-form doc), short-circuit to a direct lookup.
//      Highest confidence; always wins the ranking. Per b-36 D-5/D-8 UUIDs
//      are no longer accepted at the MCP boundary — UUID-shape queries fall
//      through to the normal FTS / vector path (they'll match nothing useful,
//      which is the correct behaviour for an opaque identifier we don't
//      recognise). Decisions can be addressed via the qualified
//      `<docHandle>:dec-N` shape (handled by
//      services/decisions.ts:getDecisionByHandle, NOT this file — keeps the
//      cross-table resolution rules in one place).
//
//   1b. Number (spec-590 t-29, ac-52). A bare number ("52") or a short handle ("s52")
//      finds the doc carrying that number through the SAME lookup as ⌘K's Jump-to lane
//      (resolveNumberJump), first in the result and with no minimum length; the other
//      arms still run, less that doc. Scoped by `kind`.
//
//   2. Full-text search via Postgres tsvector. For sections,
//      `doc_sections.content_tsv` (generated column added in
//      0027_v2_deferral_fixes). For decisions and issues, `content_tsv` — a
//      trigger-maintained tsvector with a GIN index (0179, spec-522). Never build
//      `to_tsvector(...)` at query time here: it scans every row (spec-522 s-11).
//
//   2b. Spec title (spec-590 dec-17). A case-insensitive part of a Spec's
//      TITLE finds that Spec, through the same query as ⌘K's Jump-to lane
//      (retrieval.ts runSpecTitleMatch), so the milestone page, MCP
//      `search_memex` and the in-app agent find a Spec by name with no
//      embedding provider. Specs only; kind 'spec' or no kind.
//
//   3. Vector cosine search via pgvector. For sections,
//      `doc_sections.embedding` (HNSW index from 0032). For decisions,
//      `decisions.embedding` (HNSW index from 0052). Catches paraphrased
//      queries that lexical FTS would miss. Bounded by a cosine-distance
//      relevance floor (DEFAULT_MAX_VECTOR_DISTANCE) so a low-signal query
//      doesn't surface unrelated nearest neighbours — see spec-64 i-1.
//
// FTS + vector results are merged by reciprocal-rank-fusion (RRF) so callers
// don't need to tune a similarity-vs-rank threshold. Section hits group under
// their parent doc; decision hits are atomic. The search method (FTS vs
// vector) is recorded per-result for debug / telemetry.
//
// Archived content is excluded by default (per b-34 spec requirement);
// `includeArchived: true` opts back in. Paused Specs are always included:
// spec-589's pause stops agent work, never visibility (dec-1), so no lane
// filters on documents.paused_at.
//
// Handhold demo specs (documents.is_demo) are excluded UNCONDITIONALLY from
// every arm (spec-178 t-11 / dec-11, ac-36). This reverses the earlier
// "searchable" posture (ac-20): a demo spec must be invisible AND inert to ⌘K
// AND to the MCP `search_memex` tool (and thereby to both in-app agents, which
// reach search only through this function). The board (SpecList) does NOT use
// searchMemex — it renders demo specs via listDocs — so no opt-in flag is
// needed here; the predicate is hard-wired into every query. The canonical
// predicate is `AND d.is_demo IS NOT TRUE` (column is NOT NULL DEFAULT false,
// but IS NOT TRUE is robust against any legacy NULL and reads as the intent).
//
// ── spec-363 sol-7: this file is now the thin ENTRY/orchestration layer. ──
// The four concerns it used to mix have moved to focused modules under
// memex-search/: retrieval (the FTS/vector SQL arms + handle lookup + slug /
// open-comment loads), ranking (the RRF merge), refs (canonical-path building),
// and formatting (the markdown renderer). This file wires them together
// (searchMemex / resolveJumpTo / resolveAssignedSpecs) and re-exports the public
// surface so every importer keeps importing the same names from the same path.

import { sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { resolveEmbeddingProvider } from "./embedding-provider.js";
import { listSpecsAssignedToUser } from "./doc-assignees.js";
import { buildDocPath, kindForDocType } from "./memex-search/refs.js";
import { mergeWithRrf } from "./memex-search/ranking.js";
import {
  resolveQueryVector,
  type ResolvedQueryVector,
} from "./memex-search/query-vector.js";
import {
  attachOpenComments,
  attachSupersession,
  inScopeDocTypes,
  loadMemexSlugs,
  lookupByHandle,
  resolveMaxVectorDistance,
  runDecisionFts,
  runDecisionVector,
  runIssueFts,
  runIssueVector,
  runSectionFts,
  runSectionVector,
  runSpecTitleMatch,
} from "./memex-search/retrieval.js";
import type {
  DecisionRow,
  IssueRow,
  MemexSearchHit,
  MemexSearchKind,
  MemexSlugs,
  SectionRow,
  SpecTitleRow,
} from "./memex-search/types.js";

// Re-export the public surface (types + the formatter) so existing importers —
// agent/tool-specs.ts, routes/search.ts, mcp/formatters.ts, the test suites —
// keep importing the same names from "./memex-search.js" with zero edits
// (spec-363 dec-1).
export type {
  FormatOptions,
  MatchingSection,
  MemexSearchHit,
  MemexSearchKind,
  SearchMemexOptions,
  SearchStrategy,
} from "./memex-search/types.js";
export { formatSearchResults } from "./memex-search/formatting.js";
export { loadMemexSlugs } from "./memex-search/retrieval.js";

import type { SearchMemexOptions } from "./memex-search/types.js";

// spec-590: `ms-N` (milestones) is a memex-global handle like the other three.
const HANDLE_REGEX = /^(spec|std|doc|ms)-\d+$/i;

// spec-191: the number-jump grammar for the ⌘K Jump-to lane (dec-2). An optional
// type token + optional single `-`/space separator + a required integer, anchored
// to the whole query, case-insensitive. The token+separator form ONE optional
// group, so a lone leading separator (e.g. `-178`) does NOT parse as a bare number.
// The alternation is ordered longest-first (`spec|std|doc|s`) so `std178` resolves
// the Standard, and only a lone leading `s` (`s178`/`s-178`) takes the single-letter
// Spec short form (std-1's `s-N` vocabulary). A bare integer (no token) fans out to
// every memex-global kind (dec-1; four since spec-590 added ms); a token scopes to one. `@name` assignee
// queries never match — they carry no digit in this position. Capture groups:
// [1] = optional type token, [2] = the integer.
//
// spec-590: `ms` (milestones) joins the token set, so `ms12` / `ms-12` / `ms 12` scope
// to the milestone. The leading `^` anchor is what keeps `ms12` from reading as an `s`
// Spec short form, so the token order inside the group does not matter for it.
const NUMBER_JUMP_REGEX = /^(?:(spec|std|doc|ms|s)[\s-]?)?(\d+)$/i;

// Number-jump rows rank below an exact full-handle hit (score 1) and above the
// title-substring rows (0.5); the descending per-kind scores also keep the
// spec→std→doc→ms order (dec-1; ms from spec-590) stable regardless of how the
// parallel lookups resolve. A milestone ranks last of the four, still above the title rows.
type JumpKind = "spec" | "std" | "doc" | "ms";
const NUMBER_JUMP_SCORE: Record<JumpKind, number> = {
  spec: 0.9,
  std: 0.8,
  doc: 0.7,
  ms: 0.6,
};

// spec-590 t-29 (ac-52): the number-jump kind a searchMemex `kind` scopes to. Decisions
// and issues carry no memex-global number, so with those kinds a number resolves to nothing.
const JUMP_KIND_FOR_SEARCH_KIND: Partial<Record<MemexSearchKind, JumpKind>> = {
  spec: "spec",
  standard: "std",
  document: "doc",
  milestone: "ms",
};

// spec-590 dec-17 (t-27 review MEDIUM-1): the shortest query the Spec title lane runs
// for. One or two characters match nearly every title, so they would flood the result.
const TITLE_QUERY_MIN = 3;

// ── Number jump (spec-191; shared with searchMemex since spec-590 t-29) ────────
// The ONE number parser and lookup (std-51): ⌘K's Jump-to lane and searchMemex's number
// lane both call resolveNumberJump, so the two never disagree on what "52" or "s52" means.
//
// A bare integer — or a kind-scoped short/long form — resolves to the doc(s) carrying that
// number across the memex-global kinds (spec-N / std-N / doc-N, and ms-N since spec-590).
// It reuses the SAME lookupByHandle the exact-handle arm uses, so the number jump and the
// full-handle jump always agree on what a handle points at — no new SQL pattern, just
// indexed equality lookups. A bare number fans out to all of them, specs first (spec-191
// dec-1); a prefix scopes to one (s/spec → Spec, std → Standard, doc → Document, ms →
// milestone — dec-2). `scope` narrows further to one kind (searchMemex's `kind`), and a
// `null` scope means the caller's kind has no number, so nothing resolves. Visibility
// (archived + is_demo excluded, drafts included) is inherited from lookupByHandle; with
// Milestones off no milestone resolves (spec-590 ac-38).

/** The candidate kinds a query's number names, in rank order, or null when it is not one. */
function parseNumberJump(query: string): { kinds: ReadonlyArray<JumpKind>; n: number } | null {
  const match = NUMBER_JUMP_REGEX.exec(query);
  if (!match) return null;
  const token = match[1]?.toLowerCase();
  // token → ordered candidate kinds. No token → every memex-global kind, specs first
  // (dec-1); milestones (spec-590) last. `s` is the single-letter short form for a Spec
  // (std-1's `s-N` vocabulary).
  const kinds: ReadonlyArray<JumpKind> =
    token === undefined
      ? ["spec", "std", "doc", "ms"]
      : token === "std"
        ? ["std"]
        : token === "doc"
          ? ["doc"]
          : token === "ms"
            ? ["ms"]
            : ["spec"]; // "s" | "spec"
  return { kinds, n: Number.parseInt(match[2], 10) };
}

async function resolveNumberJump(
  memexId: string,
  slugs: MemexSlugs,
  query: string,
  options: { includeArchived: boolean; scope?: JumpKind | null },
): Promise<MemexSearchHit[]> {
  const parsed = parseNumberJump(query);
  if (!parsed || options.scope === null) return [];
  const milestonesEnabled = slugs.milestones_enabled === true;
  const kinds = parsed.kinds.filter(
    (kind) => (milestonesEnabled || kind !== "ms") && (options.scope === undefined || kind === options.scope),
  );
  // Resolve the (up to 4) candidate handles in parallel, then keep kind order so the
  // spec→std→doc→ms ranking is deterministic regardless of resolution timing.
  const resolved = await Promise.all(
    kinds.map((kind) => lookupByHandle(memexId, slugs, `${kind}-${parsed.n}`, options.includeArchived)),
  );
  return kinds.flatMap((kind, i) => {
    const hit = resolved[i];
    return hit ? [{ ...hit, score: NUMBER_JUMP_SCORE[kind] }] : [];
  });
}

// ── Public entry point ─────────────────────────────────

export async function searchMemex(
  memexId: string,
  query: string,
  options: SearchMemexOptions = {},
): Promise<MemexSearchHit[]> {
  const trimmed = (query ?? "").trim();
  if (trimmed.length === 0) return [];

  const limit = options.limit ?? 8;
  const includeArchived = options.includeArchived ?? false;
  const excludeDocId = options.excludeDocId;
  // t-27 review HIGH-1: docs the caller already lists elsewhere (⌘K's Jump to) are left
  // out of the doc-level arms BEFORE the cap, so they never take a place in the result.
  const excludeDocIds = options.excludeDocIds ?? [];

  // spec-522 dec-5: the route resolves the slugs once and passes them to every
  // lane it runs. Falling back to our own load keeps every other caller unchanged.
  const slugs = options.slugs ?? (await loadMemexSlugs(memexId));
  if (!slugs) return [];

  // spec-522 dec-5: opt-in, default off. Only the agent-facing markdown formatter
  // renders this; the ⌘K palette discarded it on every keystroke burst.
  const withOpenComments = options.withOpenComments === true;

  // 1. Handle short-circuit — exact lookup wins. Direct lookups bypass
  //    the self-filter: if you explicitly named the doc, you want it back.
  //    (UUIDs no longer accepted per b-36 D-5/D-8; UUID-shape queries fall
  //    through to FTS/vector.)
  const milestonesEnabled = slugs.milestones_enabled === true;
  if (HANDLE_REGEX.test(trimmed)) {
    const direct = await lookupByHandle(memexId, slugs, trimmed, includeArchived);
    // spec-590 (ac-38): with Milestones off, an `ms-N` handle finds nothing.
    if (direct && (milestonesEnabled || direct.kind !== "milestone")) {
      // The caller already lists the named doc (⌘K's Jump to), so there is nothing to add.
      if (excludeDocIds.includes(direct.id)) return [];
      return withOpenComments ? attachOpenComments([direct]) : [direct];
    }
    // Fall through to fuzzy search if nothing matched (the user might have
    // typed a handle that doesn't exist; better to show paraphrase candidates
    // than an empty result).
  }

  // 1b. Number lane (spec-590 t-29, ac-52). A bare number ("52") or a short handle ("s52")
  //     finds the doc carrying that number through resolveNumberJump — the same lookup as
  //     ⌘K's Jump-to lane — so the milestone page, MCP `search_memex` and the in-app agent
  //     find a Spec by typing its number. It reverses spec-191 dec-3, which kept numbers
  //     out of this core. No minimum length: a Spec number can be one digit. The hits come
  //     first and the other lanes still run (unlike the full-handle short-circuit), with
  //     the matched docs left out of them before the cap (t-27 HIGH-1), so a doc is listed
  //     once. A `kind` scopes the number to that kind; decision/issue have no number. It
  //     runs whenever the short-circuit above returned nothing, including for a full
  //     handle that missed, so a zero-padded "spec-052" still finds spec-52 as ⌘K's Jump
  //     to does (t-29 review L1). On a plain miss ("spec-99999") that repeats one indexed
  //     lookup, cheaper than a second parser deciding when to skip it. Like a
  //     direct lookup, naming a doc's number bypasses the excludeDocId self-filter;
  //     excludeDocIds (docs the caller lists elsewhere) is honoured. ⌘K turns the lane
  //     off (`numberLane: false`): its Jump-to lane already resolved the number (std-39).
  //     A number hit carries no sections: the number, not any text, matched it, and a
  //     fan-out of four whole docs would crowd the MCP response budget (t-29 review M1);
  //     the formatter says "(handle match)" and get_doc reads the doc in full.
  const numberHits = options.numberLane !== false
    ? (
        await resolveNumberJump(memexId, slugs, trimmed, {
          includeArchived,
          scope: options.kind === undefined ? undefined : (JUMP_KIND_FOR_SEARCH_KIND[options.kind] ?? null),
        })
      )
        .filter((hit) => !excludeDocIds.includes(hit.id))
        .map((hit) => ({ ...hit, matchingSections: [] }))
    : [];
  const excludedDocs = [
    ...(excludeDocId ? [excludeDocId] : []),
    ...excludeDocIds,
    ...numberHits.map((hit) => hit.id),
  ];

  const provider =
    options.provider !== undefined ? options.provider : resolveEmbeddingProvider();
  const disableVector = options.disableVector === true || provider === null;
  const maxVectorDistance = resolveMaxVectorDistance(options.maxVectorDistance);

  // spec-522 dec-1 — ONE embed per search, shared by all three vector arms.
  // Previously each arm embedded the same string independently: three external
  // round-trips per search, and every search waited on the slowest of three
  // independent samples (measured p50 810 ms / p90 1153 ms — s-2).
  //
  // DELIBERATELY NOT AWAITED HERE. Awaiting before the arms are built would put
  // the embed round-trip in front of the FTS arms as well, turning
  // `max(fts, embed + vector)` into `embed + max(fts, vector)`. Instead the
  // promise is created once and every vector arm awaits the same one, so the FTS
  // arms still start immediately and the three vector arms share one round-trip.
  const queryVectorPromise: Promise<ResolvedQueryVector | null> =
    disableVector || !provider ? Promise.resolve(null) : resolveQueryVector(provider, trimmed);

  /** Run a vector arm once the shared query vector resolves. Yields no rows when
   *  it could not be resolved — no provider, provider error, or timeout — so the
   *  handle + FTS lanes still answer and search degrades rather than failing
   *  (ac-4). The per-arm try/catch that used to live in each `run*Vector` now has
   *  its single home here. */
  async function vectorArm<T>(
    run: (queryVec: ResolvedQueryVector) => Promise<T[]>,
  ): Promise<T[]> {
    const queryVec = await queryVectorPromise;
    if (!queryVec) return [];
    return run(queryVec);
  }

  const sectionDocTypes = inScopeDocTypes(options.kind, { milestonesEnabled });
  const includeDecisions =
    options.kind === undefined || options.kind === "decision";
  const includeIssues =
    options.kind === undefined || options.kind === "issue";
  // spec-590 dec-17: titles apply to Specs only, so the lane runs for kind 'spec' or
  // no kind, and only for a query of TITLE_QUERY_MIN characters or more (t-27 review
  // MEDIUM-1: "a" would match nearly every title). One query, capped at the result limit
  // — the merge never keeps more.
  const includeSpecTitles =
    (options.kind === undefined || options.kind === "spec") && trimmed.length >= TITLE_QUERY_MIN;
  const specTitleTask = includeSpecTitles
    ? runSpecTitleMatch(memexId, trimmed, { includeArchived, limit, excludeDocIds: excludedDocs })
    : Promise.resolve<SpecTitleRow[]>([]);

  // 2. Run FTS + vector across all arms in parallel.
  const sectionTasks = sectionDocTypes
    ? [
        runSectionFts(memexId, trimmed, sectionDocTypes, includeArchived, excludedDocs),
        vectorArm<SectionRow>((queryVec) =>
          runSectionVector(
            memexId,
            sectionDocTypes,
            includeArchived,
            queryVec,
            maxVectorDistance,
            excludedDocs,
          ),
        ),
      ]
    : [Promise.resolve<SectionRow[]>([]), Promise.resolve<SectionRow[]>([])];

  const decisionTasks = includeDecisions
    ? [
        runDecisionFts(memexId, trimmed, includeArchived, excludeDocId),
        vectorArm<DecisionRow>((queryVec) =>
          runDecisionVector(
            memexId,
            includeArchived,
            queryVec,
            maxVectorDistance,
            excludeDocId,
          ),
        ),
      ]
    : [Promise.resolve<DecisionRow[]>([]), Promise.resolve<DecisionRow[]>([])];

  const issueTasks = includeIssues
    ? [
        runIssueFts(memexId, trimmed, includeArchived, excludeDocId),
        vectorArm<IssueRow>((queryVec) =>
          runIssueVector(
            memexId,
            includeArchived,
            queryVec,
            maxVectorDistance,
            excludeDocId,
          ),
        ),
      ]
    : [Promise.resolve<IssueRow[]>([]), Promise.resolve<IssueRow[]>([])];

  const [
    sectionFts,
    sectionVector,
    decisionFts,
    decisionVector,
    issueFts,
    issueVector,
    specTitles,
  ] = await Promise.all([
    sectionTasks[0],
    sectionTasks[1],
    decisionTasks[0],
    decisionTasks[1],
    issueTasks[0],
    issueTasks[1],
    specTitleTask,
  ]);

  const merged = mergeWithRrf(
    sectionFts as SectionRow[],
    sectionVector as SectionRow[],
    decisionFts as DecisionRow[],
    decisionVector as DecisionRow[],
    issueFts as IssueRow[],
    issueVector as IssueRow[],
    specTitles as SpecTitleRow[],
    slugs,
    Math.max(limit - numberHits.length, 0),
  );
  // ac-52: the number hits lead; the cap still holds when a bare number fans out past it.
  const capped = [...numberHits, ...merged].slice(0, limit);

  // spec-259 ac-12: enrich the (already-capped) result set with open-comment
  // indicators in one grouped query — batched over the result docs, never N+1.
  // spec-521 ac-7: the supersession pointer rides the same post-merge seat, for the
  // same reason and at the same cost — one batched query over the capped set.
  // spec-522 dec-5: the open-comment indicator is opt-in. Only the agent-facing
  // markdown formatter renders it; the ⌘K palette never displayed it.
  return attachSupersession(withOpenComments ? await attachOpenComments(capped) : capped);
}

// ── Jump-to lane (spec-64 t-2) ─────────────────────────
// The omnibox's "Jump to" tier: high-confidence, doc-level navigation hints
// that sit ABOVE the fuzzy content tier (ac-17/ac-18). Three strategies, merged
// (exact handle first, then the number jump of spec-191 — arm 1b below, shared with
// searchMemex through resolveNumberJump — then case-insensitive Spec title-substring):
//
//   1. Exact handle (ac-17). `spec-N` / `std-N` / `doc-N` resolves directly via
//      the SAME lookupByHandle the search core uses for its handle short-circuit
//      — reusing the resolution rather than reinventing it, so the jump lane and
//      the content lane agree on what a handle points at.
//   2. Spec title-substring (ac-18). A free-text query that appears inside a
//      Spec's TITLE (docType='spec' only, per "Spec title") surfaces that Spec
//      so you can jump straight to it. ILIKE = case-insensitive contains. Since
//      spec-590 dec-17 the query lives in retrieval.ts (runSpecTitleMatch) and
//      searchMemex's title lane calls it too; the ⌘K route passes these doc ids
//      to searchMemex as `excludeDocIds`, so one Spec is never shown twice.
//
// Visibility posture matches the content tier EXACTLY: archived and demo
// (`is_demo`) docs excluded, drafts included (NO status filter). Both arms get it
// from the queries they share with the content tier — lookupByHandle and
// runSpecTitleMatch. archived_at is the only visibility column: a paused Spec
// (spec-589) is a normal jump target. The route projects these MemexSearchHit[] through the same
// public, UUID-stripped shape as content.

// Cap on title-substring jump hits. The jump lane is a short, high-signal list;
// 5 keeps it scannable without flooding the omnibox.
const JUMP_TITLE_LIMIT = 5;

export async function resolveJumpTo(
  memexId: string,
  query: string,
  /** Pre-resolved slugs from the caller (spec-522 dec-5). The search route used to
   *  load the same single row once per lane. Omit to load our own, so every other
   *  caller is unaffected. */
  slugsHint?: MemexSlugs,
): Promise<MemexSearchHit[]> {
  const trimmed = (query ?? "").trim();
  if (trimmed.length === 0) return [];

  const slugs = slugsHint ?? (await loadMemexSlugs(memexId));
  if (!slugs) return [];

  const hits: MemexSearchHit[] = [];
  const seenDocIds = new Set<string>();

  // 1. Exact handle (ac-17) — reuse the core's handle resolver. includeArchived
  //    is false to match the content tier's archived-excluded posture.
  // spec-590 (ac-38): with Milestones off, no milestone is a jump target either.
  const milestonesEnabled = slugs.milestones_enabled === true;
  if (HANDLE_REGEX.test(trimmed)) {
    const direct = await lookupByHandle(memexId, slugs, trimmed, false);
    if (direct && (milestonesEnabled || direct.kind !== "milestone")) {
      hits.push(direct);
      seenDocIds.add(direct.id);
    }
  }

  // 1b. Number / short-handle jump (spec-191) — resolveNumberJump, the one number
  //     lookup searchMemex's number lane shares (spec-590 t-29, ac-52). A full handle
  //     like `spec-178` is already resolved by the exact-handle arm above and deduped
  //     here via seenDocIds, so it is never listed twice.
  for (const hit of await resolveNumberJump(memexId, slugs, trimmed, { includeArchived: false })) {
    if (seenDocIds.has(hit.id)) continue;
    seenDocIds.add(hit.id);
    hits.push(hit);
  }

  // 2. Spec title-substring (ac-18) — the one Spec title query searchMemex's title
  //    lane shares (spec-590 dec-17): Specs only, case-insensitive contains, the
  //    content tier's archived exclusion, NO status filter so drafts are eligible.
  const titleRows = await runSpecTitleMatch(memexId, trimmed, {
    includeArchived: false,
    limit: JUMP_TITLE_LIMIT,
    // A navigation row renders no byline (spec-285 dec-3), so skip its lookup.
    withByline: false,
  });

  for (const r of titleRows) {
    // Dedupe against the handle hit: if the exact-handle arm already returned
    // this Spec, don't list it twice in the jump lane.
    if (seenDocIds.has(r.doc_id)) continue;
    seenDocIds.add(r.doc_id);
    hits.push({
      id: r.doc_id,
      parentDocId: r.doc_id,
      kind: kindForDocType(r.doc_type),
      path: buildDocPath(slugs, r.doc_type, r.doc_handle),
      title: r.doc_title,
      // spec-521 ac-9: the jumpTo lane is the ⌘K omnibox's NAVIGATION tier (consumed
      // by routes/search.ts, never by search_memex's markdown formatter), so it
      // renders no label and carries no recency. ac-9 governs search_memex hit
      // labels; adding a timestamp here would cost a query for something nothing
      // displays.
      recencyAt: null,
      recencyVerb: "updated" as const,
      status: r.doc_status,
      // Title-substring is a weaker signal than an exact handle (score 1 above),
      // so it ranks below the handle hit but is still a deliberate jump target.
      score: 0.5,
      strategies: ["handle"],
      // Navigation-only lane (⌘K jump tier) — WHO/WHEN isn't rendered here
      // (spec-285 dec-3 defers palette metadata), so leave them null.
      authorName: null,
      lastUpdatedAt: null,
      matchingSections: [],
    });
  }

  return hits;
}

// ── Assigned lane (spec-64 t-2 / ac-19) ────────────────
// The omnibox's "assigned to @<name>" tier. Given the user(s) an `@<name>`
// query resolved to (services/users.ts:resolveOrgMembersByName), return the
// Specs assigned to them in THIS memex as navigable hits. The assignment data
// itself comes from the spec-118 doc_assignees relation
// (doc-assignees.ts:listSpecsAssignedToUser, which applies the same
// archived exclusion + no-status-filter posture as the content tier).
// Here we only own the slug/path projection — building the canonical doc path
// so the hit is a jump target, identical to how the section/handle arms do it.
// A Spec assigned to two matched people (an ambiguous `@al`) is deduped so it
// appears once.
export async function resolveAssignedSpecs(
  memexId: string,
  userIds: string[],
  /** Pre-resolved slugs (spec-522 dec-5) — an `@name` query used to make this the
   *  THIRD identical slug load in one request. */
  slugsHint?: MemexSlugs,
): Promise<MemexSearchHit[]> {
  if (userIds.length === 0) return [];

  const slugs = slugsHint ?? (await loadMemexSlugs(memexId));
  if (!slugs) return [];

  // spec-178 t-11 / dec-11 (ac-36): a demo spec must not surface in the
  // assigned lane either. listSpecsAssignedToUser (doc-assignees.ts) excludes
  // archived but not is_demo and doesn't project the flag, so resolve the
  // demo doc ids for this memex in one batched read and skip them below. The
  // demo set is tiny (one per phase), so this is a cheap single round-trip.
  const demoRows = (await db.execute(sql`
    SELECT id FROM documents
    WHERE memex_id = ${memexId} AND is_demo IS TRUE
  `)) as unknown as { id: string }[];
  const demoDocIds = new Set(demoRows.map((r) => r.id));

  const hits: MemexSearchHit[] = [];
  const seenDocIds = new Set<string>();
  for (const userId of userIds) {
    const rows = await listSpecsAssignedToUser(memexId, userId);
    for (const r of rows) {
      if (demoDocIds.has(r.docId)) continue;
      if (seenDocIds.has(r.docId)) continue;
      seenDocIds.add(r.docId);
      hits.push({
        id: r.docId,
        parentDocId: r.docId,
        kind: kindForDocType(r.docType),
        path: buildDocPath(slugs, r.docType, r.handle),
        title: r.title,
        status: r.status,
        score: 1,
        // spec-521 ac-9: the `assigned` lane is another ⌘K navigation tier (see the
        // jumpTo note above) — no label is rendered, so no recency is carried.
        recencyAt: null,
        recencyVerb: "updated" as const,
        // "assignment" isn't a search channel (it's a relation, not FTS/vector/
        // handle); the closest existing label is the direct, non-fuzzy "handle"
        // tier, so we reuse it rather than widening the SearchStrategy union for
        // a lane the formatter never renders.
        strategies: ["handle"],
        // Navigation-only lane — WHO/WHEN unrendered here (spec-285 dec-3).
        authorName: null,
        lastUpdatedAt: null,
        matchingSections: [],
      });
    }
  }
  return hits;
}
