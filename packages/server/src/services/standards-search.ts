// The Standards page's search reads (spec-669 dec-3, dec-9).
//
// "What will my coding agent be told for this work?" (dec-9, option C): the page runs
// the agent's own lookup — `routeFacets` with the person's words and a set of
// disciplines — and shows its result: the same Standards in the same order, the same
// sections the agent's readout inlines, and that readout's exact text. The inline set
// comes from `planReadout`, the one source `formatRoutedStandards` renders from, so the
// page can never show a different set from the one the agent receives.
//
// A person rarely knows which disciplines their work touches, so when none are given
// they are suggested with no model call (std-30 cl-6, cl-18): a discipline whose key or
// name shares a word stem with the search, and the disciplines on the clauses that share
// the search's words in the first sections the search finds. A person may then choose
// any set; a choice is used exactly as given.
//
// The exact-wording fallback (`searchStandards` with `exact`) quotes the one clause of
// each Standard that contains the literal phrase, with no provider call at all.
//
// Nothing here returns an internal id: a Standard is named by its handle and canonical
// path, a clause by its `cl-N` and ref.

import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { documents, docSections, facets, standardClauses, standardClauseFacets } from "../db/schema.js";
import { loadMemexSlugs, searchMemex } from "./memex-search.js";
import { resolveEmbeddingProvider, type EmbeddingProvider } from "./embedding-provider.js";
import { getReranker, type Reranker } from "./facet-rerank.js";
import { standardWaitingCounts } from "./documents.js";
import { listFacetsForMemex } from "./facet-vocab.js";
import { formatRoutedStandards, planReadout, routeFacets } from "./facet-routing.js";

export interface StandardsSearchClause {
  /** `cl-N`. */
  handle: string;
  /** Canonical ref of the clause: `<ns>/<mx>/standards/std-N/clauses/cl-N`. */
  ref: string;
  body: string;
  /** Where the query's own words literally appear in `body`: ordered, non-overlapping
   *  character ranges. Empty when the clause was matched by meaning alone. */
  highlights: Array<{ start: number; end: number }>;
  /** The disciplines this clause is tagged to. Empty when the clause has none. */
  disciplines: Array<{ key: string; name: string }>;
}

export interface StandardsSearchResult {
  /** `std-N`. */
  handle: string;
  /** Canonical path of the Standard: `<ns>/<mx>/standards/std-N`. */
  path: string;
  title: string;
  shortName: string | null;
  plainSummary: string | null;
  driftCount: number;
  proposedChangeCount: number;
  clause: StandardsSearchClause;
}

export interface StandardsSearchResponse {
  /** The Standards whose wording contains the phrase, each quoting that clause. */
  results: StandardsSearchResult[];
}

type Range = { start: number; end: number };

/** One section of a Standard as the agent's readout inlines it. */
export interface AgentPreviewSection {
  title: string;
  /** The clauses of this section the chosen disciplines matched (empty for a section
   *  found by the search's meaning alone). */
  clauses: Array<{ handle: string; ref: string }>;
  /** The text the agent is given — the whole section, or windows around its matched
   *  clauses when it is long. */
  content: string;
  /** Words in `content` sharing a stem with a word of the search. */
  highlights: Range[];
}

export interface AgentPreviewStandard {
  handle: string;
  path: string;
  title: string;
  shortName: string | null;
  plainSummary: string | null;
  driftCount: number;
  proposedChangeCount: number;
  /** The chosen disciplines this Standard governs, in the vocabulary's order. */
  disciplines: Array<{ key: string; name: string }>;
  /** The agent's readout gives this Standard's sections in full; otherwise it only
   *  names the Standard and points to it. */
  inFull: boolean;
  /** The inlined sections. Empty when `inFull` is false. */
  sections: AgentPreviewSection[];
}

export interface AgentPreviewResponse {
  /** The Memex's whole discipline vocabulary, in its own order. */
  disciplines: Array<{ key: string; name: string; suggested: boolean; selected: boolean }>;
  /** What ranked this lookup, as the readout declares it. */
  rankerModel: string;
  /** The Standards the agent would be given, in its order (at most its top K). */
  standards: AgentPreviewStandard[];
  /** The exact readout text the agent receives when it creates a task for this work. */
  readout: string;
}

export interface PreviewAgentStandardsOptions {
  /** The disciplines to look up with. Omitted or null: suggest them. An array, even an
   *  empty one, is used exactly as given (keys outside the vocabulary are dropped). */
  facetKeys?: string[] | null;
  /** Injectable like `routeFacets`'s: tests pass a fake or null; production omits it. */
  provider?: EmbeddingProvider | null;
  /** Injectable like `routeFacets`'s: null = no re-ranker. Production omits it. */
  reranker?: Reranker | null;
}

export interface SearchStandardsOptions {
  /** Must be true: the literal-phrase search is the one this function runs. Kept as a
   *  flag so a caller says which search it means. */
  exact: true;
}

const EXACT_RESULT_LIMIT = 20;
// How many search hits feed the discipline suggestion.
const SUGGEST_HITS = 3;

// Words too common to tell a reader anything when lit up, or to pick a clause by.
const COMMON_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "does", "for", "from", "has",
  "have", "how", "i", "if", "in", "into", "is", "it", "its", "my", "no", "not", "of", "on", "or", "our",
  "so", "that", "the", "their", "then", "there", "these", "this", "to", "was", "we", "what", "when",
  "which", "who", "will", "with", "you", "your",
]);

const WORD = /[\p{L}\p{N}]+/gu;

/** The query's distinguishing words, lower-cased. */
function queryWords(query: string): Set<string> {
  const words = new Set<string>();
  for (const m of query.matchAll(WORD)) {
    const w = m[0].toLowerCase();
    if (w.length > 1 && !COMMON_WORDS.has(w)) words.add(w);
  }
  return words;
}

/**
 * A word's stem, so "deletes", "deleted" and "deleting" all meet "delete" (dec-3). Light
 * on purpose: it strips a few English endings and nothing else, so two words meet only
 * when one is the other with an ending added — "knowledge" never meets "know".
 */
function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (/(ss|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) w = w.slice(0, -1);
  if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  if (w.endsWith("e") && w.length > 3) w = w.slice(0, -1);
  return w;
}

/** The stems of the query's words. */
function stemsOf(words: Set<string>): Set<string> {
  return new Set([...words].map(stem));
}

/** Ranges of `body` that are whole words sharing a stem with one of the query's words.
 *  Only text that is really in the clause is ever marked. */
function wordHighlights(body: string, words: Set<string>): Array<{ start: number; end: number }> {
  if (words.size === 0) return [];
  const stems = stemsOf(words);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const m of body.matchAll(WORD)) {
    if (stems.has(stem(m[0]))) ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

/** Every occurrence of the literal phrase in `body`, whatever its case. */
function phraseHighlights(body: string, phrase: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const haystack = body.toLowerCase();
  const needle = phrase.toLowerCase();
  // Lower-casing can change a string's length for a few characters; where it does, the
  // offsets would not line up with `body`, so quote the clause plain rather than
  // highlight the wrong span.
  if (needle.length === 0 || haystack.length !== body.length) return ranges;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    ranges.push({ start: at, end: at + needle.length });
    from = at + needle.length;
  }
  return ranges;
}

interface ClauseRow {
  id: string;
  docId: string;
  sectionId: string;
  seq: number;
  body: string;
}

interface Picked {
  docId: string;
  handle: string;
  path: string;
  title: string;
  clause: ClauseRow;
  highlights: Array<{ start: number; end: number }>;
}

/** Attach what every result shows beside its clause — the Standard's short name and
 *  sentence, what is waiting on it, and the clause's disciplines — in three statements
 *  whatever the number of results. */
async function toResults(memexId: string, picked: Picked[]): Promise<StandardsSearchResult[]> {
  if (picked.length === 0) return [];
  const docIds = picked.map((p) => p.docId);
  const clauseIds = picked.map((p) => p.clause.id);

  const [docRows, waiting, disciplineRows] = await Promise.all([
    db
      .select({ id: documents.id, shortName: documents.shortName, plainSummary: documents.plainSummary })
      .from(documents)
      .where(and(eq(documents.memexId, memexId), inArray(documents.id, docIds))),
    standardWaitingCounts(memexId, docIds),
    db
      .select({ clauseId: standardClauseFacets.clauseId, key: facets.key, name: facets.name })
      .from(standardClauseFacets)
      .innerJoin(facets, eq(facets.id, standardClauseFacets.facetId))
      .where(and(eq(standardClauseFacets.memexId, memexId), inArray(standardClauseFacets.clauseId, clauseIds)))
      .orderBy(asc(facets.ord), asc(facets.key)),
  ]);

  const docById = new Map(docRows.map((d) => [d.id, d]));
  const disciplinesByClause = new Map<string, Array<{ key: string; name: string }>>();
  for (const r of disciplineRows) {
    const list = disciplinesByClause.get(r.clauseId) ?? [];
    list.push({ key: r.key, name: r.name ?? r.key });
    disciplinesByClause.set(r.clauseId, list);
  }

  return picked.map((p) => ({
    handle: p.handle,
    path: p.path,
    title: p.title,
    shortName: docById.get(p.docId)?.shortName ?? null,
    plainSummary: docById.get(p.docId)?.plainSummary ?? null,
    driftCount: waiting.get(p.docId)?.drift ?? 0,
    proposedChangeCount: waiting.get(p.docId)?.proposed ?? 0,
    clause: {
      handle: `cl-${p.clause.seq}`,
      ref: `${p.path}/clauses/cl-${p.clause.seq}`,
      body: p.clause.body,
      highlights: p.highlights,
      disciplines: disciplinesByClause.get(p.clause.id) ?? [],
    },
  }));
}

/** The exact-text fallback: Standards with a clause whose wording contains the literal
 *  phrase. `strpos` on lower-cased text rather than LIKE, so `%` and `_` in the phrase
 *  are text. Scans this Memex's clauses (indexed by memex_id) — a per-Memex corpus of
 *  hundreds of short rows, on an explicit click, never per keystroke (std-39). */
async function searchExact(memexId: string, phrase: string): Promise<StandardsSearchResponse> {
  const slugs = await loadMemexSlugs(memexId);
  if (!slugs) return { results: [] };

  const rows = await db
    .select({
      id: standardClauses.id,
      docId: standardClauses.docId,
      sectionId: standardClauses.sectionId,
      seq: standardClauses.seq,
      body: standardClauses.body,
      handle: documents.handle,
      title: documents.title,
    })
    .from(standardClauses)
    .innerJoin(documents, eq(documents.id, standardClauses.docId))
    .innerJoin(docSections, eq(docSections.id, standardClauses.sectionId))
    .where(
      and(
        eq(standardClauses.memexId, memexId),
        eq(documents.memexId, memexId),
        eq(documents.docType, "standard"),
        sql`${documents.archivedAt} IS NULL`,
        ne(standardClauses.status, "deleted"),
        ne(docSections.status, "deleted"),
        sql`strpos(lower(${standardClauses.body}), lower(${phrase})) > 0`,
      ),
    )
    .orderBy(asc(documents.createdAt), asc(docSections.position), asc(standardClauses.position));

  // The first matching clause of each Standard, in reading order.
  const picked: Picked[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.docId)) continue;
    seen.add(r.docId);
    const path = `${slugs.namespace_slug}/${slugs.memex_slug}/standards/${r.handle}`;
    picked.push({
      docId: r.docId,
      handle: r.handle,
      path,
      title: r.title,
      clause: r,
      highlights: phraseHighlights(r.body, phrase),
    });
    if (picked.length === EXACT_RESULT_LIMIT) break;
  }
  return { results: await toResults(memexId, picked) };
}

/**
 * The exact-wording search: the Standards whose wording contains `query` literally,
 * each quoting the clause that does. Read-only; no provider call. The caller has
 * already resolved `memexId` as readable (std-7).
 */
export async function searchStandards(
  memexId: string,
  query: string,
  _options: SearchStandardsOptions,
): Promise<StandardsSearchResponse> {
  const trimmed = (query ?? "").trim();
  if (trimmed.length === 0) return { results: [] };
  return searchExact(memexId, trimmed);
}

/** The words of a discipline's key and name, as stems. */
function disciplineStems(key: string, name: string): Set<string> {
  const out = new Set<string>();
  for (const m of `${key} ${name}`.matchAll(WORD)) {
    const w = m[0].toLowerCase();
    if (w.length > 1 && !COMMON_WORDS.has(w)) out.add(stem(w));
  }
  return out;
}

/**
 * Suggest the disciplines a piece of work touches, with no model call (dec-9): a
 * discipline whose key or name shares a stem with a word of the search, and the
 * disciplines on the clauses that share the search's words in the sections the first
 * few search hits matched. Returned in the vocabulary's order.
 */
async function suggestDisciplines(
  memexId: string,
  query: string,
  vocabulary: Array<{ key: string; name: string }>,
  provider: EmbeddingProvider | null | undefined,
): Promise<Set<string>> {
  const words = queryWords(query);
  const stems = stemsOf(words);
  const out = new Set<string>();
  for (const f of vocabulary) {
    for (const st of disciplineStems(f.key, f.name)) if (stems.has(st)) out.add(f.key);
  }

  const hits = await searchMemex(memexId, query, {
    kind: "standard",
    limit: SUGGEST_HITS,
    numberLane: false,
    ...(provider !== undefined ? { provider } : {}),
  });
  const sectionIds = [...new Set(hits.flatMap((h) => h.matchingSections.map((sec) => sec.id)))];
  if (sectionIds.length > 0 && stems.size > 0) {
    const rows = await db
      .select({ body: standardClauses.body, key: facets.key })
      .from(standardClauses)
      .innerJoin(standardClauseFacets, eq(standardClauseFacets.clauseId, standardClauses.id))
      .innerJoin(facets, eq(facets.id, standardClauseFacets.facetId))
      .where(
        and(
          eq(standardClauses.memexId, memexId),
          inArray(standardClauses.sectionId, sectionIds),
          ne(standardClauses.status, "deleted"),
        ),
      );
    for (const r of rows) {
      if (wordHighlights(r.body, words).length > 0) out.add(r.key);
    }
  }
  return out;
}

/**
 * What the coding agent would be told for this work (dec-9): `routeFacets` run with the
 * search and the disciplines, shown as the readout shows it. Read-only. The caller has
 * already resolved `memexId` as readable (std-7).
 */
export async function previewAgentStandards(
  memexId: string,
  query: string,
  options: PreviewAgentStandardsOptions = {},
): Promise<AgentPreviewResponse> {
  const trimmed = (query ?? "").trim();
  const vocabRows = await listFacetsForMemex(memexId);
  const vocabulary = vocabRows.map((f) => ({ key: f.key, name: f.name ?? f.key }));
  const known = new Set(vocabulary.map((f) => f.key));

  const chosen = options.facetKeys;
  const suggested =
    trimmed.length > 0 && (chosen === undefined || chosen === null)
      ? await suggestDisciplines(memexId, trimmed, vocabulary, options.provider)
      : new Set<string>();
  const selected = new Set(chosen === undefined || chosen === null ? suggested : chosen.filter((k) => known.has(k)));
  const disciplines = vocabulary.map((f) => ({
    ...f,
    suggested: suggested.has(f.key),
    selected: selected.has(f.key),
  }));

  if (trimmed.length === 0) return { disciplines, rankerModel: "", standards: [], readout: "" };

  // The agent's own lookup, with its own defaults where a test does not inject one.
  const result = await routeFacets(
    memexId,
    vocabulary.filter((f) => selected.has(f.key)).map((f) => f.key),
    trimmed,
    options.reranker !== undefined ? options.reranker : getReranker(),
    options.provider !== undefined ? options.provider : resolveEmbeddingProvider(),
  );
  const plan = planReadout(result, "created");
  const readout = formatRoutedStandards(result, "created");
  if (!plan) return { disciplines, rankerModel: result.rankerModel, standards: [], readout };

  const slugs = await loadMemexSlugs(memexId);
  const pathBase = slugs ? `${slugs.namespace_slug}/${slugs.memex_slug}/standards` : "standards";
  const handles = plan.entries.map((e) => e.standard.handle);
  const docRows = await db
    .select({ id: documents.id, handle: documents.handle, shortName: documents.shortName, plainSummary: documents.plainSummary })
    .from(documents)
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "standard"), inArray(documents.handle, handles)));
  const docByHandle = new Map(docRows.map((d) => [d.handle, d]));
  const waiting = await standardWaitingCounts(
    memexId,
    docRows.map((d) => d.id),
  );
  const nameOf = new Map(vocabulary.map((f) => [f.key, f.name]));
  const words = queryWords(trimmed);

  const standards: AgentPreviewStandard[] = plan.entries.map((e) => {
    const doc = docByHandle.get(e.standard.handle);
    const inFull = e.inlined.length > 0;
    return {
      handle: e.standard.handle,
      path: `${pathBase}/${e.standard.handle}`,
      title: e.standard.title,
      shortName: doc?.shortName ?? null,
      plainSummary: doc?.plainSummary ?? null,
      driftCount: (doc && waiting.get(doc.id)?.drift) || 0,
      proposedChangeCount: (doc && waiting.get(doc.id)?.proposed) || 0,
      disciplines: vocabulary
        .filter((f) => e.standard.facetKeys.includes(f.key))
        .map((f) => ({ key: f.key, name: nameOf.get(f.key) ?? f.key })),
      inFull,
      sections: e.inlined.map((sec) => ({
        title: sec.sectionTitle,
        clauses: sec.clauseRefs.map((ref) => ({ handle: ref.slice(ref.lastIndexOf("/") + 1), ref })),
        content: sec.content,
        highlights: wordHighlights(sec.content, words),
      })),
    };
  });
  return { disciplines, rankerModel: result.rankerModel, standards, readout };
}
