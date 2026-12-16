// spec-354 sol-2: carved out of the former all-domains api/client.ts (which
// is now a barrel re-exporting this module). Behaviour-preserving move only.

import type {
  DocSummary,
  DocSection,
  DocWithGraph,
  DocStatus,
  Tag,
  Decision,
  Task,
  Issue,
  Comment,
} from './types';
import type { AcWithVerification } from './acs';
import { decodeHtmlEntities } from '../utils/decodeHtmlEntities';
import { ApiError, NotFoundError } from './errors';
import { TAG_CARRIED_BY_SPECS_CODE, TAG_MILESTONE_BOUND_CODE } from '@memex/shared';
import { fetchJson as fetchJsonRaw } from './fetchJson';
import { fetchOnce, fetchWithRetry } from './http';
import { tBase } from './internal';

export interface FetchDocsOptions {
  /** Comma-separated server include tokens. `'driftCount'` (t-19 W2) attaches
   *  open drift counts to Standards; `'acHealth'` (b-66 t-2) attaches the
   *  per-Spec AC-health roll-up consumed by the Specs board; `'assignees'`
   *  (spec-118) attaches the Spec's assignees; `'tags'` (spec-136 t-4) attaches
   *  each doc's tags in one batched round-trip so cards can render chips. Pass
   *  any combination; unknown tokens are ignored server-side so the union is
   *  safe to extend. */
  include?: ReadonlyArray<
    | 'driftCount'
    | 'acHealth'
    | 'assignees'
    | 'tags'
    | 'taskProgress'
    | 'lastActivity'
    // spec-647: the Specs list's single status and its "Has QA report" filter.
    | 'openDecisions'
    | 'qaReport'
    // spec-669: each Standard's disciplines, for the Standards page's tiles.
    | 'disciplines'
  >;
  /**
   * spec-529: resolve exactly these doc handles, in ONE request. This is how a
   * document view answers every `spec-N` its body mentions without a fetch per
   * reference. The server caps the set and drops malformed entries, so a body is
   * safe to hand straight through.
   */
  handles?: ReadonlyArray<string>;
  /**
   * spec-529: include archived docs. The reference resolver MUST set this. A
   * reference to an archived Spec is exactly the case the card's banner exists
   * for, and without this the server filters those rows out, the handle resolves
   * as absent, and the reference renders as plain text — telling the reader
   * nothing about the fact that what they are pointed at has been archived.
   */
  includeArchived?: boolean;
  /**
   * spec-136 t-4: tag-facet filter as `scope::value`/flat strings. Sent as
   * repeated `?tags=` params (the server also accepts CSV). The server ANDs
   * across scopes and ORs within a scope; each flat tag is its own AND clause.
   * Empty/whitespace entries are dropped client-side. Additive to `docType`.
   */
  tags?: ReadonlyArray<string>;
  /**
   * spec-665 t-6: cancels the request. The Specs board aborts a load that has not
   * settled within its timeout, and a load a newer one superseded.
   */
  signal?: AbortSignal;
  /**
   * spec-676 dec-3: send the request once, without fetchWithRetry's two quick retries
   * of a 502/503. The Specs board sets it while its load is already failing, so a
   * backed-off reload costs the server one read, not three.
   */
  noRetry?: boolean;
}

/**
 * List documents in the current memex.
 *
 * Pass an optional `docType` (e.g. `'spec'`, `'standard'`) to scope the
 * result; the server's `/api/docs?type=` query is a single-value equality
 * filter. Used by the four list pages (Specs / Standards / Documents /
 * everything) per dec-25.
 *
 * Per t-19 W2: pass `{ include: ['driftCount'] }` to receive `driftCount`
 * inline on each summary in one round-trip rather than fanning out
 * fetchDocComments calls.
 */
export async function fetchDocs(
  docType?: string,
  opts?: FetchDocsOptions,
): Promise<DocSummary[]> {
  const params = new URLSearchParams();
  if (docType) params.set('type', docType);
  if (opts?.include?.length) params.set('include', opts.include.join(','));
  // spec-136 t-4: repeated `?tags=` params (server also accepts CSV). Skip
  // empty/whitespace entries so a stray blank never trips the server's 400.
  if (opts?.includeArchived) params.set('includeArchived', 'true');
  // spec-529: repeated `?handles=` params (the server also accepts CSV).
  if (opts?.handles?.length) {
    for (const h of opts.handles) {
      if (h.trim().length > 0) params.append('handles', h);
    }
  }
  if (opts?.tags?.length) {
    for (const t of opts.tags) {
      if (t.trim().length > 0) params.append('tags', t);
    }
  }
  const qs = params.toString();
  const url = qs ? `${tBase()}/docs?${qs}` : `${tBase()}/docs`;
  const docs = await fetchJsonRaw<DocSummary[]>(
    opts?.noRetry ? fetchOnce : fetchWithRetry,
    url,
    opts?.signal ? { signal: opts.signal } : undefined,
  );
  // spec-484 t-1: decode-on-read for every title-bearing field a summary carries —
  // its own title plus the promoted-from `parent` projection ("Promoted from <title>").
  return docs.map(decodeDocSummary);
}

// ── Tags (spec-136 t-4 REST surface) ─────────────────────────────────────────
// All three ride the existing docs router. Writes go through the server's tags
// service (create-or-pick + per-scope mutual exclusivity + change-bus emission);
// the client never constructs tag rows itself — it sends `scope::value`/flat
// strings and reads back resolved `Tag` objects.

/**
 * Fetch the whole Memex tag catalogue (every coined `{scope, value}`), ordered
 * scope-then-value. Powers the picker/filter type-ahead so the user can pick an
 * existing tag before minting a near-duplicate. GET /api/docs/tags — registered
 * before /:id on the server so the literal segment isn't swallowed.
 */
export async function fetchMemexTags(): Promise<Tag[]> {
  return fetchJsonRaw<Tag[]>(fetchWithRetry, `${tBase()}/docs/tags`);
}

/**
 * The milestone a catalogue tag is bound to (spec-590 t-37). With Milestones on the
 * server names it; with it off the tag is still bound and undeletable, and the server
 * says only that (ac-38). Mirrors the server's TagMilestone.
 */
export type TagMilestone =
  | { handle: string; title: string; archived: boolean }
  | { bound: true };

/** A catalogue tag plus how many Specs currently carry it (spec-418 t-5). Mirrors
 *  the server's TagWithCount — the extra fields the Manage-tags surface needs. */
export interface TagWithCount extends Tag {
  /** spec-599: set when the tag is archived (Manage tags lists archived tags too). */
  archivedAt?: string | null;
  /** spec-599: who archived it, by name, for the archive line; null while live. */
  archivedByName?: string | null;
  assignedCount: number;
  /** The milestone bound to the tag, or null when none is (spec-590 t-37). */
  milestone: TagMilestone | null;
}

/**
 * Fetch the whole Memex tag catalogue WITH each tag's assigned-Spec count, in one
 * aggregate round-trip. Feeds the Manage-tags admin surface (spec-418 t-5). GET
 * /api/docs/tags/with-counts — registered as a literal before /:id on the server
 * (like GET /tags) so the segment isn't swallowed by the param matcher.
 */
export async function fetchMemexTagsWithCounts(): Promise<TagWithCount[]> {
  return fetchJsonRaw<TagWithCount[]>(fetchWithRetry, `${tBase()}/docs/tags/with-counts`);
}

/**
 * Apply one or more tags to a doc. Each entry is a `scope::value` or flat
 * string; the server resolves create-or-pick and enforces per-scope mutual
 * exclusivity (setting `priority::high` replaces any existing `priority::*`).
 * Attribution: the link's `added_by` is the session user. POST /api/docs/:id/tags.
 *
 * Returns `{ applied, tags }`: `applied` is the tags resolved from THIS call,
 * `tags` is the doc's full tag set after the writes (so the picker re-renders
 * without a follow-up GET). 400 if `tags` is not a string[].
 */
export async function setDocTags(
  docId: string,
  tags: string[],
): Promise<{ applied: Tag[]; tags: Tag[] }> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/tags`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tags }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to apply tags: ${res.status}`);
  }
  return res.json();
}

/**
 * Remove a single tag's link from a doc (no-op if the doc doesn't carry it).
 * POST /api/docs/:id/tags/remove. Returns `{ tags }` — the doc's remaining tag
 * set. 400 if `tagId` is missing/empty.
 */
export async function removeDocTag(
  docId: string,
  tagId: string,
): Promise<{ tags: Tag[] }> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/tags/remove`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tagId }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to remove tag: ${res.status}`);
  }
  return res.json();
}

// ── Tag catalogue curation (spec-418 t-6 CLIENT) ─────────────────────────────
// The write-side siblings of fetchMemexTagsWithCounts, driving the Manage-tags
// dialogs. Each hits a curation route on the docs router (t-3): create (POST
// /tags), rename (PATCH /tags/:tagId), delete (DELETE /tags/:tagId). All three
// resolve the same tags service as REST + MCP, so a block surfaces the SAME
// plain reason (dec-3). On a non-2xx the server returns `{ error: <reason> }`
// (error-handler.ts) — we extract that reason and throw it verbatim so the
// dialog can show the block inline and disable its confirm.

/** A tag as `scope::value`/flat string, or the already-split structured form.
 *  Both are accepted by the curation routes (parseCurationTagBody). */
export type TagInput = string | { scope: string | null; value: string };

function tagBody(input: TagInput): string {
  return JSON.stringify(
    typeof input === 'string' ? { tag: input } : { scope: input.scope, value: input.value },
  );
}

/** Pull the server's plain-reason message off a non-2xx curation response. The
 *  curation routes answer `{ error: <human message> }`; fall back to the raw
 *  body, then to a status-coded default, so the UI always has something to show. */
async function tagErrorMessage(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => '');
  if (!text) return fallback;
  try {
    const parsed = JSON.parse(text) as { error?: string; message?: string };
    return parsed.error || parsed.message || text;
  } catch {
    return text;
  }
}

/**
 * Mint a NEW catalogue tag (spec-418 dec-7). POST /api/docs/tags. Returns the
 * created `Tag`. Blocked ONLY by the duplicate-name guard (case-insensitive,
 * dec-8/ac-29) — a brand-new tag is on no Spec, so the per-scope exclusivity
 * block can never apply. On a duplicate (or any non-2xx) throws an Error whose
 * message is the server's plain reason (`A tag named "…" already exists`).
 */
export async function createCatalogueTag(input: TagInput): Promise<Tag> {
  const res = await fetchWithRetry(`${tBase()}/docs/tags`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: tagBody(input),
  });
  if (!res.ok) {
    throw new Error(await tagErrorMessage(res, `Failed to create tag: ${res.status}`));
  }
  return res.json();
}

/**
 * Rename a catalogue tag's scope/value (spec-418). PATCH /api/docs/tags/:tagId.
 * The new name is reflected on EVERY Spec carrying it. Returns the updated `Tag`.
 * A blocked rename — duplicate (case-insensitive) OR scope-exclusivity — throws
 * an Error carrying the server's plain reason, with NO change made (dec-3).
 */
export async function renameCatalogueTag(tagId: string, input: TagInput): Promise<Tag> {
  const res = await fetchWithRetry(`${tBase()}/docs/tags/${tagId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: tagBody(input),
  });
  if (!res.ok) {
    throw new Error(await tagErrorMessage(res, `Failed to rename tag: ${res.status}`));
  }
  return res.json();
}

/** What a delete removed. `affectedDocIds` is always empty since spec-599 dec-3: only a
 *  tag no Spec carries is deleted. */
export interface DeletedTagResult {
  removed: number;
  affectedDocIds: string[];
}

/**
 * Delete a catalogue tag (spec-418). DELETE /api/docs/tags/:tagId. Only a tag no Spec
 * carries and no milestone holds is deleted (spec-599 dec-3). A tag Specs carry is refused
 * with code TAG_CARRIED_BY_SPECS (archive it instead), and a tag bound to a milestone with
 * TAG_MILESTONE_BOUND (spec-590 ac-30).
 *
 * A non-2xx throws ApiError(status, the server's plain reason, its code) — spec-590
 * t-37: the page tells a milestone binding (isTagMilestoneBound) from a failure worth
 * retrying by the code, never by the wording.
 */
export async function deleteCatalogueTag(tagId: string): Promise<DeletedTagResult> {
  const res = await fetchWithRetry(`${tBase()}/docs/tags/${tagId}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let body: { error?: string; message?: string; code?: string } = {};
    try {
      body = text ? (JSON.parse(text) as typeof body) : {};
    } catch {
      body = {};
    }
    const message = body.error || body.message || text || `Failed to delete tag: ${res.status}`;
    throw new ApiError(res.status, message, typeof body.code === 'string' ? body.code : undefined);
  }
  return res.json();
}

/** spec-599 t-3: what a tag archive or restore answers: the tag, and whether it changed. */
export interface TagArchiveResult {
  tag: Tag & { archivedAt: string | null; archivedByName: string | null };
  /** False when it was already archived (archive) or already live (restore). */
  changed: boolean;
}

/**
 * spec-599 t-3 (dec-4): archive a catalogue tag, with no reason. It stays on every Spec that
 * carries it and leaves pickers and filters. POST /api/docs/tags/:tagId/archive. A
 * milestone's tag is refused (400 TAG_MILESTONE_BOUND, naming the milestone: see
 * isTagMilestoneBound). Single-shot: a failure surfaces in the dialog.
 */
export function archiveCatalogueTag(tagId: string): Promise<TagArchiveResult> {
  return fetchJsonRaw<TagArchiveResult>(fetchOnce, `${tBase()}/docs/tags/${encodeURIComponent(tagId)}/archive`, {
    method: 'POST',
  });
}

/** spec-599 t-3: restore an archived catalogue tag. POST /api/docs/tags/:tagId/restore. */
export function restoreCatalogueTag(tagId: string): Promise<TagArchiveResult> {
  return fetchJsonRaw<TagArchiveResult>(fetchOnce, `${tBase()}/docs/tags/${encodeURIComponent(tagId)}/restore`, {
    method: 'POST',
  });
}

/** spec-599 t-3 (dec-6): only the archived tags, each as Manage Tags sees it. GET /api/docs/tags?archived=true. */
export function fetchArchivedTags(): Promise<TagWithCount[]> {
  return fetchJsonRaw<TagWithCount[]>(fetchWithRetry, `${tBase()}/docs/tags?archived=true`);
}

/** True when a tag write was refused because a milestone is bound to the tag (spec-590
 *  t-37). Any other failure — a network error, a 5xx — is worth retrying. */
export function isTagMilestoneBound(err: unknown): boolean {
  return err instanceof ApiError && err.code === TAG_MILESTONE_BOUND_CODE;
}

/** spec-599 dec-3: true when a delete was refused because Specs carry the tag (archive it
 *  instead). Told by the code, never the wording. */
export function isTagCarriedBySpecs(err: unknown): boolean {
  return err instanceof ApiError && err.code === TAG_CARRIED_BY_SPECS_CODE;
}

// ── spec-118: assignment (spec-651 removed per-Spec roles and /doc-members) ──

export interface DocAssigneeView {
  userId: string;
  name: string | null;
  email: string | null;
  /** spec-574: nominated avatar letters. Optional: absent (older server/cached payload) reads as unset. */
  avatarLabel?: string | null;
  /** spec-574: avatar palette key. Optional: absent reads as the neutral default. */
  avatarColor?: string | null;
  assignedAt: string;
}

/** The current assignees of a Spec (spec-118 t-4). */
export async function fetchDocAssignees(docId: string): Promise<DocAssigneeView[]> {
  return fetchJsonRaw<DocAssigneeView[]>(fetchWithRetry, `${tBase()}/doc-assignees/doc/${docId}`);
}

export async function assignUser(docId: string, userId?: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/doc-assignees/doc/${docId}/assign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(userId ? { userId } : {}),
  });
  if (!res.ok) throw new Error(`Failed to assign: ${res.status}`);
}

export async function unassignUser(docId: string, userId: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/doc-assignees/doc/${docId}/unassign`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  if (!res.ok) throw new Error(`Failed to unassign: ${res.status}`);
}

// Decode HTML-entity-encoded plain-text TITLES on the fetched graph. Some legacy
// section-creation paths persisted titles encoded (e.g. "Architecture &amp; Security"),
// and titles render as plain React text — so the entity would show literally. Body
// `content` is markdown and is deliberately NOT touched (ReactMarkdown decodes entities
// itself; re-decoding could corrupt an intentional entity inside a code span). Idempotent
// for already-clean titles (a bare "&" without a trailing ";" is left untouched).
function decodeTitle<T extends { title?: string | null }>(x: T): T {
  return x.title ? { ...x, title: decodeHtmlEntities(x.title) } : x;
}

// spec-484 t-1: the shared decode-on-read normalizer for a board summary. Decodes the
// summary's own title AND its promoted-from `parent` projection (both title-bearing),
// reusing the same `decodeTitle` primitive as fetchDoc/splitSection so there is one
// decode path, not per-call-site copies. Content/body fields are never touched.
function decodeDocSummary(doc: DocSummary): DocSummary {
  const decoded = decodeTitle(doc);
  return doc.parent ? { ...decoded, parent: decodeTitle(doc.parent) } : decoded;
}

function normalizeDocTitles(doc: DocWithGraph): DocWithGraph {
  return {
    ...doc,
    title: decodeHtmlEntities(doc.title),
    sections: doc.sections.map(decodeTitle),
    decisions: doc.decisions.map(decodeTitle),
    tasks: doc.tasks.map(decodeTitle),
  };
}

export async function fetchDoc(id: string): Promise<DocWithGraph> {
  const doc = await fetchJsonRaw<DocWithGraph>(fetchWithRetry, `${tBase()}/docs/${id}`, undefined, {
    errorFactory: (status) => {
      if (status === 404) return new NotFoundError(`Document not found: ${id}`);
      return new Error(`Failed to fetch document: ${status}`);
    },
  });
  return normalizeDocTitles(doc);
}

/**
 * spec-566 dec-10 (ac-29) — the code the done-gate refuses with.
 *
 * The board switches on this to tell "the gate blocked this close" from "the
 * request failed", and that distinction is the whole reason a block at the
 * shared seam is survivable: spec-391's attempt was reverted because a refused
 * drag looked identical to a fault — the card just snapped back. Kept in step
 * with `DONE_GATE_BLOCKED` in packages/server/src/services/done-gate.ts.
 */
export const DONE_GATE_BLOCKED = 'DONE_GATE_BLOCKED';

export async function updateDocStatus(
  docId: string,
  status: DocStatus,
  /** spec-566 t-8 (dec-9) — required by the server for ONE move: leaving `done`.
   *  Omitted everywhere else, where the server ignores it. */
  reason?: string,
): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason === undefined ? { status } : { status, reason }),
  });
  if (!res.ok) {
    // spec-566 ac-29: throw the TYPED error, not a bare one. This call site was
    // hand-rolled — it discarded the body, so a gate refusal reached the board
    // as `Failed to update status: 409` with no way to tell it from a fault.
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      code?: string;
    };
    throw new ApiError(
      res.status,
      body.message ?? body.error ?? `Failed to update status: ${res.status}`,
      body.code,
    );
  }
}

/**
 * spec-455 t-5 — where a placement drops Specs in the Memex's one board order:
 * directly after or before one Spec (by handle), or at the top. Never a position
 * or a key — placement is always relative, and the last write wins.
 */
export type PlacementTarget = { after: string } | { before: string } | { top: true };

export interface PlacementResult {
  /** The placed Specs, in the order given, with the board keys they now hold. */
  placed: Array<{ handle: string; boardKey: string }>;
}

/**
 * spec-455 t-5 — place Specs on the board: `handles` land, in the order given, at
 * `target`. A board drag is the one-handle case. Refused with a 404 for a handle
 * that is not an active Spec of this Memex (or a caller without write access), and
 * a 400 for a malformed request; never refused because of where it places.
 */
export async function placeSpecs(
  handles: readonly string[],
  target: PlacementTarget,
): Promise<PlacementResult> {
  return fetchJsonRaw<PlacementResult>(fetchWithRetry, `${tBase()}/docs/placement`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ handles, ...target }),
  });
}

export async function updateDocTitle(docId: string, title: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/title`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to rename spec: ${res.status}`);
  }
}

// spec-521 (ac-4): archiving now carries a REASON. Optional on the wire so an older
// client cannot 400, but the dialog always sends one — it is the load-bearing column
// in the archive view, and without it archive is a black hole.
export async function archiveDoc(docId: string, reason?: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/archive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason ? { reason } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to archive spec: ${res.status}`);
  }
}

// spec-521 (ac-4, ac-5): the way back. Archiving was one-way before this, which is
// why it went unused — nobody archives on suspicion if they cannot undo it. Restore
// returns the Spec to exactly the phase it had, because archivedAt is orthogonal to
// status and archiving never moved it.
//
// ac-16: this is the ONLY caller-facing path that clears archivedAt, and it is
// web-only. No MCP tool and no in-app-agent tool reaches it.
export async function restoreDoc(docId: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/restore`, {
    method: 'POST',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to restore spec: ${res.status}`);
  }
}

// spec-521 (ac-5): the archive view's data source — archived Specs only, each with
// when/by whom/why. Uses the existing includeArchived projection rather than a new
// endpoint; the caller filters to the archived ones.
export async function fetchArchivedDocs(): Promise<DocSummary[]> {
  const res = await fetchWithRetry(`${tBase()}/docs?includeArchived=true`);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to load archived specs: ${res.status}`);
  }
  const all = (await res.json()) as DocSummary[];
  return all.filter((d) => d.archivedAt);
}

// spec-293 dec-2/dec-3: a move is always whole — no per-artifact opt-out flags.
export interface MoveDocInput {
  targetMemexId: string;
}

export interface MoveDocResponse {
  docId: string;
  fromMemexId: string;
  toMemexId: string;
  newHandle: string;
  removedDecisionDeps: number;
  removedTaskDeps: number;
  revokedShareTokens: number;
}

export async function moveDocApi(docId: string, input: MoveDocInput): Promise<MoveDocResponse> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text || `Failed to move spec: ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: string };
      if (parsed.message) message = parsed.message;
    } catch {
      /* leave message as-is */
    }
    throw new Error(message);
  }
  return res.json();
}

export async function splitSection(sectionId: string): Promise<DocSection[]> {
  const res = await fetchWithRetry(`${tBase()}/docs/sections/${sectionId}/split`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(`Failed to split section: ${res.status}`);
  }
  // spec-484 t-1: decode-on-read the returned section titles, same as fetchDoc's graph.
  const sections = (await res.json()) as DocSection[];
  return sections.map(decodeTitle);
}

/**
 * Replace one section's content through the generic section write (POST
 * /docs/sections/:sectionId, the REST mirror of the MCP `section` update). On a
 * milestone's need, the server's milestone hook (spec-608 t-4) decides what is recorded
 * and refuses a Done or archived milestone; the refusal arrives as an ApiError carrying
 * the server's `code`.
 *
 * Single-shot (fetchOnce), not fetchWithRetry: a retry after a 502/503 the server had in
 * fact committed would record the edit twice. A failure surfaces to the caller, and the
 * person saves again.
 */
export async function updateSectionContent(sectionId: string, content: string): Promise<DocSection> {
  const section = await fetchJsonRaw<DocSection>(
    fetchOnce,
    `${tBase()}/docs/sections/${encodeURIComponent(sectionId)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) },
  );
  return decodeTitle(section);
}

// ── Document versioning (spec-448 t-6 REST surface) ─────────────────────────
// Thin client for services/versioning.ts (t-2/t-3/t-4) via routes/versions.ts.
// GET /docs/:id (fetchDoc above) is UNCHANGED by this surface — it keeps
// resolving to the live primary with no version specified (ac-3); these calls
// are strictly additive, reached only from the create-version dialog / version
// switcher (t-8/t-9).

/** The five artifact classes a version cut can choose to carry forward
 *  (narrative sections always carry and are never a member of this set). */
export const CARRY_FORWARD_CLASSES = ['decisions', 'acs', 'tasks', 'issues', 'comments'] as const;
export type CarryForwardClass = (typeof CARRY_FORWARD_CLASSES)[number];

export interface CreateVersionInput {
  name: string;
  carryForward: CarryForwardClass[];
}

/** A snapshot's task entry is the raw stored row — it carries none of
 *  `Task`'s live-computed blocking fields (those come from the doc's
 *  blocking graph at read time, not from the frozen snapshot). */
export type VersionSnapshotTask = Omit<Task, 'blocked' | 'blockedByDecisions' | 'blockedByTasks'>;

/** The full artifact graph one version snapshot captures — mirrors the
 *  server's `ArtifactSnapshot` (services/versioning.ts). */
export interface ArtifactVersionSnapshot {
  sections: DocSection[];
  decisions: Decision[];
  acs: AcWithVerification['ac'][];
  tasks: VersionSnapshotTask[];
  issues: Issue[];
  /** Each comment carries the doc's `version` that was active when it was
   *  originally written (ac-24) — lets "view as-of vK" render vK's comments
   *  correctly even though comments have no dedicated version column. */
  comments: Array<Comment & { versionAtWrite: number }>;
}

/** One row from `document_versions` — an immutable cut (ac-1, ac-2) or a
 *  rollback's restore cut (`restoredFromVersion` set, ac-22). */
export interface DocumentVersionRow {
  id: string;
  memexId: string;
  docId: string;
  versionNumber: number;
  name: string;
  checksum: string;
  snapshot: ArtifactVersionSnapshot;
  restoredFromVersion: number | null;
  actorUserId: string | null;
  actorName: string | null;
  channel: string | null;
  createdAt: string;
}

/** Lightweight projection for the version-history list/switcher — omits the
 *  (potentially large) snapshot payload. */
export interface VersionSummary {
  versionNumber: number;
  name: string;
  createdAt: string;
  actorName: string | null;
  restoredFromVersion: number | null;
}

/** One side of a diff request: a concrete cut version, or the live primary
 *  (ac-26 — the version switcher can compare ANY two versions, including the
 *  doc's current working state). */
export type SnapshotToken = number | 'primary';

export interface VersionOrPrimarySnapshot {
  version: SnapshotToken;
  /** null for the live "primary" side — it has no `document_versions` row of
   *  its own until it's next cut. */
  name: string | null;
  createdAt: string | null;
  restoredFromVersion: number | null;
  checksum: string;
  snapshot: ArtifactVersionSnapshot;
}

export interface VersionDiffData {
  from: VersionOrPrimarySnapshot;
  to: VersionOrPrimarySnapshot;
}

/** Cut a new version of a Spec (or any doc type, ac-34). Returns the newly
 *  created `document_versions` row. POST /api/.../versions/doc/:docId. */
export async function createVersion(
  docId: string,
  input: CreateVersionInput,
): Promise<DocumentVersionRow> {
  const res = await fetchWithRetry(`${tBase()}/versions/doc/${docId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to create version: ${res.status}`);
  }
  return res.json();
}

/** List every cut version of a doc, newest first — the version-switcher /
 *  history surface. GET /api/.../versions/doc/:docId. */
export async function listVersions(docId: string): Promise<VersionSummary[]> {
  return fetchJsonRaw<VersionSummary[]>(fetchWithRetry, `${tBase()}/versions/doc/${docId}`);
}

/** View a specific frozen version as-of that cut (ac-4, ac-18, ac-25).
 *  GET /api/.../versions/doc/:docId/:versionNumber. */
export async function getVersionAsOf(
  docId: string,
  versionNumber: number,
): Promise<DocumentVersionRow> {
  return fetchJsonRaw<DocumentVersionRow>(
    fetchWithRetry,
    `${tBase()}/versions/doc/${docId}/${versionNumber}`,
    undefined,
    {
      errorFactory: (status) => {
        if (status === 404) {
          return new NotFoundError(`Version ${versionNumber} not found for document ${docId}`);
        }
        return new Error(`Failed to fetch version: ${status}`);
      },
    },
  );
}

/** Roll back the doc's live content to a prior version's snapshot. Auto-
 *  freezes the pre-rollback state first (ac-20) and returns the newly
 *  materialised `document_versions` row (`restoredFromVersion` set, ac-22).
 *  POST /api/.../versions/doc/:docId/rollback. */
export async function rollbackVersion(
  docId: string,
  sourceVersion: number,
): Promise<DocumentVersionRow> {
  const res = await fetchWithRetry(`${tBase()}/versions/doc/${docId}/rollback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceVersion }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to roll back: ${res.status}`);
  }
  return res.json();
}

/** The two snapshots to diff (ac-6, ac-26) — either side may be a concrete
 *  version number or `'primary'` (the live current state).
 *  GET /api/.../versions/doc/:docId/diff?from=&to=. */
export async function getVersionDiffData(
  docId: string,
  from: SnapshotToken,
  to: SnapshotToken,
): Promise<VersionDiffData> {
  const params = new URLSearchParams({ from: String(from), to: String(to) });
  return fetchJsonRaw<VersionDiffData>(
    fetchWithRetry,
    `${tBase()}/versions/doc/${docId}/diff?${params.toString()}`,
  );
}

// spec-535 dec-4 — the byline control's two verbs. Neither takes a body: flagging
// is a self-action (the caller becomes the contact, dec-2) and there is no reason
// field (ac-7, dec-1 — this Memex is public read-only, so a "why is this
// dangerous" box is a leak surface).
export async function setDocSensitive(docId: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/sensitive`, {
    method: 'POST',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to flag spec as sensitive: ${res.status}`);
  }
}

export async function clearDocSensitive(docId: string): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/sensitive/clear`, {
    method: 'POST',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to clear the sensitive flag: ${res.status}`);
  }
}

/**
 * spec-589 t-7 (dec-2, dec-4) — pause a Spec, with a reason (1–280 characters). The
 * reason goes on the Spec's permanent record with the caller's name, and is public in
 * a publicly readable Memex (std-31). Re-pausing a paused Spec keeps its pause and
 * records the new reason. People are never stopped by a pause; agents stop and ask.
 *
 * Throws NotFoundError (404: missing, or not in this Memex — std-7) or ApiError
 * (400: a bad reason or an archived Spec; 403: a read-only visitor), carrying the
 * server's message so the reason dialog can show it inline.
 */
export async function pauseDoc(docId: string, reason: string): Promise<void> {
  await postPauseAct(docId, 'pause', reason);
}

/**
 * spec-589 t-7 — end a Spec's pause, with a reason. Unpausing a Spec that is not
 * paused succeeds and records nothing. Throws as `pauseDoc` does.
 */
export async function unpauseDoc(docId: string, reason: string): Promise<void> {
  await postPauseAct(docId, 'unpause', reason);
}

// Single-shot (fetchOnce), deliberately NOT fetchWithRetry. Each act appends a row to
// the Spec's permanent pause record; a retry after a lost response (or a 502/503 that
// the server had in fact committed) would append a second `paused` row with the same
// reason. A failure surfaces in the dialog instead, and the person decides to retry.
function postPauseAct(docId: string, act: 'pause' | 'unpause', reason: string): Promise<unknown> {
  return fetchJsonRaw<unknown>(fetchOnce, `${tBase()}/docs/${docId}/${act}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
}

/**
 * spec-664 (dec-1, dec-3) — mark a Spec as draft, or ready again. A label beside the
 * phase: neither act moves the phase or blocks anything, and marking a Spec what it
 * already is changes nothing. No body: who and where come from the session. Both are
 * idempotent, so a retry after a lost response is safe (fetchWithRetry).
 */
export async function markDocDraft(docId: string): Promise<void> {
  await postDraftAct(docId, 'draft');
}

export async function markDocReady(docId: string): Promise<void> {
  await postDraftAct(docId, 'ready');
}

async function postDraftAct(docId: string, act: 'draft' | 'ready'): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/docs/${docId}/${act}`, { method: 'POST' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Failed to mark the Spec as ${act}: ${res.status}`);
  }
}

/**
 * spec-566 t-7 (dec-7) — close a Spec over an unaccepted supersession proposal,
 * on the record. Called by the board after `updateDocStatus` refuses with
 * `DONE_GATE_BLOCKED`, and by the Spec page's own override control.
 *
 * The reason is mandatory and the server refuses a blank one: an override with
 * no stated reason is the quiet path dec-7's count exists to close.
 */
export async function overrideDoneGate(
  docId: string,
  reason: string,
): Promise<{ overriddenCount: number }> {
  return fetchJsonRaw<{ overriddenCount: number }>(
    fetchWithRetry,
    `${tBase()}/docs/${docId}/done-gate-override`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    },
  );
}
