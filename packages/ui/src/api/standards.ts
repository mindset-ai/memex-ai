// spec-669: the two reads the Standards page makes beyond the document list.

import { fetchJson } from './fetchJson';
import { fetchWithRetry } from './http';
import { tBase } from './internal';

/** One discipline of the Memex's vocabulary, in the vocabulary's own order. */
export interface Discipline {
  key: string;
  name: string;
  description: string;
}

/** Every discipline the Memex has, including the ones no Standard covers yet. */
export function fetchStandardDisciplines(): Promise<Discipline[]> {
  return fetchJson<Discipline[]>(fetchWithRetry, `${tBase()}/standards/disciplines`);
}

export interface StandardsSearchClause {
  /** `cl-N`. */
  handle: string;
  ref: string;
  body: string;
  /** Where the query's own words appear in `body`: ordered, non-overlapping ranges. */
  highlights: Array<{ start: number; end: number }>;
  disciplines: Array<{ key: string; name: string }>;
}

export interface StandardsSearchResult {
  /** `std-N`. */
  handle: string;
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

/**
 * The exact-wording search: the Standards whose wording contains the literal phrase,
 * each quoting the clause that does. Call it on submit, never per keystroke.
 */
export function searchStandards(
  query: string,
  opts: { exact: true; signal?: AbortSignal },
): Promise<StandardsSearchResponse> {
  const params = new URLSearchParams({ q: query, exact: '1' });
  return fetchJson<StandardsSearchResponse>(
    fetchWithRetry,
    `${tBase()}/standards/search?${params.toString()}`,
    opts.signal ? { signal: opts.signal } : undefined,
  );
}

type Range = { start: number; end: number };

/** One section of a Standard as the coding agent's readout gives it. */
export interface AgentPreviewSection {
  title: string;
  /** The clauses the chosen disciplines matched (`cl-N` and ref); empty for a section
   *  found by meaning alone. */
  clauses: Array<{ handle: string; ref: string }>;
  content: string;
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
  /** The chosen disciplines this Standard governs. */
  disciplines: Array<{ key: string; name: string }>;
  /** The agent is given this Standard's sections in full; otherwise only its name. */
  inFull: boolean;
  sections: AgentPreviewSection[];
}

export interface AgentPreviewResponse {
  /** The whole vocabulary, in its order, with what was suggested and what was used. */
  disciplines: Array<{ key: string; name: string; suggested: boolean; selected: boolean }>;
  rankerModel: string;
  /** What the agent would be given, in its order. */
  standards: AgentPreviewStandard[];
  /** The exact text the agent receives. */
  readout: string;
}

/**
 * What the coding agent would be told for this work (spec-669 dec-9): the agent's own
 * lookup, run with these words. `facets` null lets the server suggest the disciplines;
 * an array (even empty) is used exactly. Call it on submit, never per keystroke.
 */
export function previewAgentStandards(
  query: string,
  opts: { facets: string[] | null; signal?: AbortSignal },
): Promise<AgentPreviewResponse> {
  const params = new URLSearchParams({ q: query });
  if (opts.facets !== null) params.set('facets', opts.facets.join(','));
  return fetchJson<AgentPreviewResponse>(
    fetchWithRetry,
    `${tBase()}/standards/agent-preview?${params.toString()}`,
    opts.signal ? { signal: opts.signal } : undefined,
  );
}

export interface StandardPlainTerms {
  shortName: string | null;
  plainSummary: string | null;
}

/**
 * Change how a Standard reads on the Standards page. A field left out is unchanged; an
 * empty one is cleared. Rejects with the server's own reason when it refuses a value.
 */
export async function updateStandardPlainTerms(
  docId: string,
  input: { shortName?: string; plainSummary?: string },
): Promise<StandardPlainTerms> {
  const res = await fetchWithRetry(`${tBase()}/standards/doc/${docId}/plain-terms`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
    const reason = [body?.error, body?.message].find((v): v is string => typeof v === 'string');
    throw new Error(reason ?? `The change was not saved (${res.status}).`);
  }
  return res.json();
}
