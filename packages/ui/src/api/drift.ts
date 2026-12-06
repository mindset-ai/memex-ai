// spec-354 sol-2: carved out of the former all-domains api/client.ts (which
// is now a barrel re-exporting this module). Behaviour-preserving move only.

import { fetchJson as fetchJsonRaw } from './fetchJson';
import { fetchWithRetry } from './http';
import { tBase } from './internal';

/**
 * One clause operation of a proposal (spec-530 t-7).
 *
 * `after` vs `current` is the diff a reviewer judges. `before` vs `current` says whether
 * the proposal still applies — the row shows both bodies and derives no verdict, because
 * that judgement lives inside the accept transaction (spec-530 dec-3/dec-4), not here.
 */
export interface DriftProposalOperation {
  op: 'edit' | 'delete' | 'add';
  /** The target's `cl-N` handle. For `add`, the ANCHOR it sits relative to. */
  clause: string;
  /** `add` only — which side of the anchor the new clause goes. */
  placement?: 'before' | 'after';
  /** The target's body at authoring time. Absent for `add`. */
  before?: string;
  /** The proposed text. Absent for `delete`. */
  after?: string;
  /** The clause's live body now, or null when it no longer exists. */
  current: string | null;
}

/**
 * A `plan_revision`'s body, as the server read it. `legacy` is a pre-spec-530
 * whole-section replacement (readable, not applyable clause by clause); `unreadable` is
 * a body that parses as neither. Both render an explanatory row rather than breaking the
 * page for every other item on it.
 */
export type DriftProposal =
  | { kind: 'clause-ops'; operations: DriftProposalOperation[] }
  | { kind: 'legacy'; proposed: string }
  | { kind: 'unreadable' }
  /**
   * spec-566 t-9 (dec-1) — an AC supersession proposal, in the same queue as a
   * standards one. `after: null` retires the criterion with no successor, which
   * is a legitimate proposal rather than an empty payload. `current` is the
   * criterion's live statement: the accept REFUSES when it moved underneath the
   * proposal, so the reviewer sees that here instead of at accept time.
   */
  | { kind: 'ac-supersession'; before: string; after: string | null; current: string | null };

/** spec-566 t-9 — the criterion a supersession proposal targets. */
export interface DriftInboxAc {
  /** `ac-N`. */
  handle: string;
  kind: string;
  statement: string;
  /** spec-583 t-5: the tests tagged to the criterion and their latest result (ISO
   *  `latestRunAt`). Empty when nothing is tagged yet. */
  tests: Array<{ testIdentifier: string | null; latestStatus: 'pass' | 'fail' | 'error'; latestRunAt: string }>;
}

/** The three kinds of inbox item; mirrors `DRIFT_INBOX_KINDS` in the server's drift-inbox service. */
export type DriftInboxKind = 'drift' | 'rule_change' | 'criterion_rewrite';

/**
 * Drift Inbox row — open `drift` or `plan_revision` typed comment with parent
 * doc + section context attached. See packages/server/src/services/drift-inbox.ts
 * for the canonical shape.
 */
export interface DriftInboxItem {
  commentId: string;
  /** The comment's per-doc `c-N` handle (spec-143 i-2) — rendered on the row
   *  and threaded into the drift_item focus chip so the agent gets an
   *  actionable ref without a list_comments round-trip. */
  commentHandle: string;
  commentType: 'drift' | 'plan_revision';
  /** Which of the three things the row is, and so which verb decides it. Always sent
   *  by the server; optional only so older fixtures still type-check. */
  kind?: DriftInboxKind;
  source: 'human' | 'agent' | null;
  authorName: string;
  content: string;
  /** spec-669 dec-8: the one plain sentence the row shows — the filer's reason, or the
   *  first sentence of an older item's body. Optional only so older fixtures type-check. */
  reason?: string;
  /**
   * Proposed replacement text; non-null for every `plan_revision`, null for a `drift`.
   *
   * spec-530 t-7: **the row does NOT render this.** At the clause grain a proposal is a
   * set of operations with no single "proposed body", so for a clause-ops row this is
   * the raw comment content. It survives because the drift agent's context reads it.
   * Render `proposal` instead.
   */
  proposedContent: string | null;
  /**
   * The proposal's operations, resolved against the live clauses (spec-530 t-7) — what
   * the row renders. `null` for a `drift` observation.
   */
  proposal: DriftProposal | null;
  /** spec-566 t-9 — set when the row is an AC supersession proposal, null otherwise. */
  ac?: DriftInboxAc | null;
  /** spec-583 t-13 (ac-28): the decision an AC supersession proposal was filed under,
   *  and whether it is another Spec's. Drives the "cross-Spec — from spec-X/dec-N" label. */
  cause?: { specHandle: string; decisionHandle: string; crossSpec: boolean } | null;
  /** spec-583 t-13: the inbox is filtered to the causing Spec and this is its proposal
   *  on another Spec's criterion — read-only here, decided on the criterion's Spec. */
  awaitingOtherSpec?: boolean;
  /** spec-605 dec-5: who the item is assigned to for solving; null when nobody is.
   *  Absent when the reader may not see it (not a member of the Memex). */
  assignee?: { userId: string; name: string | null; email: string | null } | null;
  createdAt: string; // ISO timestamp from the JSON wire
  /**
   * The source DECISION a `drift` finding contradicts (spec-498 dec-4) — its
   * `dec-N` handle + title, so the inbox reads the finding as a relationship
   * ("dec-N contradicts std-M"). `null` for a proposal, or a drift with no
   * linked decision (legacy rows).
   */
  decision: {
    handle: string;
    title: string;
    /**
     * The owning spec's handle (`spec-N`) — lets the row link `dec-N` to its
     * canonical URL `/specs/:specHandle/decisions/:decHandle`. `null` when the
     * decision has no owning spec (edge case) → rendered as a non-linked handle.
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
}

/** The largest page `GET …/drift` returns (the server's MAX_LIMIT). */
export const DRIFT_PAGE_MAX = 200;

/** One page of the inbox, as `GET …/drift` returns it. */
export interface DriftInboxPage {
  items: DriftInboxItem[];
  /** Non-null while more rows exist: pass it back as `cursor` for the next page. */
  nextCursor: string | null;
  /** Every open item matching the filter, on the first page only; null on later pages. */
  total: number | null;
}

/**
 * Fetch ONE page of the inbox. Without a `cursor` this is the first page, which also
 * carries `total`. `doc` narrows to one Standard or Spec, exactly as on the page;
 * `assignee: 'me'` to the caller's own items (the Inbox's default, spec-648).
 */
export async function fetchDriftInboxPage(
  opts?: { doc?: string; assignee?: 'me'; cursor?: string | null; limit?: number; signal?: AbortSignal },
): Promise<DriftInboxPage> {
  const params = new URLSearchParams();
  if (opts?.doc) params.set('doc', opts.doc);
  if (opts?.assignee) params.set('assignee', opts.assignee);
  if (opts?.cursor) params.set('cursor', opts.cursor);
  if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
  const qs = params.toString();
  const body = await fetchJsonRaw<{
    items: DriftInboxItem[];
    nextCursor?: string | null;
    total?: number | null;
  }>(fetchWithRetry, `${tBase()}/drift${qs ? `?${qs}` : ''}`, opts?.signal ? { signal: opts.signal } : undefined);
  return { items: body.items, nextCursor: body.nextCursor ?? null, total: body.total ?? null };
}

/**
 * Fetch EVERY open inbox item, following `nextCursor` until no page remains, so an
 * inbox larger than one page is never silently cut off at the newest page. Pass
 * `{ doc: 'std-N' }` to narrow to one document (the per-standard drift-badge
 * deep-link, `/drift?doc=std-N`); the filter is sent on every page.
 *
 * Each page costs one request, so it asks for the server's largest page
 * ({@link DRIFT_PAGE_MAX}), and a caller that needs a sample reads
 * {@link fetchDriftInboxPage}. An aborted `signal` stops the paging: a load that has
 * been superseded does not keep reading pages nobody will show.
 */
export async function fetchDriftInbox(
  opts?: { doc?: string; assignee?: 'me'; signal?: AbortSignal },
): Promise<DriftInboxItem[]> {
  const items: DriftInboxItem[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: DriftInboxPage = await fetchDriftInboxPage({
      doc: opts?.doc,
      assignee: opts?.assignee,
      cursor,
      limit: DRIFT_PAGE_MAX,
      signal: opts?.signal,
    });
    // A page that arrived after the load was aborted is not shown, and no further
    // page is read for it.
    if (opts?.signal?.aborted) throw new DOMException('The drift inbox load was superseded.', 'AbortError');
    items.push(...page.items);
    cursor = page.nextCursor;
    // A cursor the server has already handed out would page forever: stop loudly.
    if (cursor !== null) {
      if (seen.has(cursor)) {
        throw new Error('The drift inbox returned a page cursor twice, so loading stopped.');
      }
      seen.add(cursor);
    }
  } while (cursor !== null);
  return items;
}

/**
 * spec-657 dec-3 — decide a criterion rewrite from its Inbox row. The server applies
 * (or declines) exactly the proposal the row showed, by its comment id, and refuses
 * one that no longer applies; that refusal is thrown in the server's own words so the
 * row can show it. A Standard's rows have no such call: they are decided with the
 * drift agent (spec-143 dec-3).
 */
export async function decideCriterionRewrite(commentId: string, decision: 'accept' | 'reject'): Promise<void> {
  const res = await fetchWithRetry(`${tBase()}/drift/${commentId}/${decision}-supersession`, { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Could not ${decision} this rewrite (${res.status}).`);
  }
}
