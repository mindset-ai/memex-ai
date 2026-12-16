// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-5 — the client call behind the hidden Outcome page: the members-only read at
// /api/:namespace/:memex/measured-outcomes/:handle, answered with OutcomePageRead (dec-5).
// The path segment and the shape come from the contract in @memex/shared so the page and
// the server read cannot drift [per std-50]. The server answers 404 for anyone it refuses
// (not a member, Memex not on the allow-list, Outcome missing, Milestones switched off),
// and fetchJson turns that into NotFoundError, which the page shows as not-found (std-7).

import { OUTCOME_PAGE_SEGMENT, type OutcomePageRead } from '@memex/shared';
import { fetchJson } from '../../fetchJson';
import { BASE_URL, fetchOnce } from '../../http';

/** The read's address for one Outcome in one Memex. */
export function outcomePageReadUrl(namespace: string, memex: string, handle: string): string {
  const parts = [namespace, memex, OUTCOME_PAGE_SEGMENT, handle].map(encodeURIComponent);
  return `${BASE_URL}/${parts.join('/')}`;
}

/** Read one Outcome's measured behaviours, daily lines and health. Throws NotFoundError on 404. */
export function fetchOutcomePage(
  namespace: string,
  memex: string,
  handle: string,
  signal?: AbortSignal,
): Promise<OutcomePageRead> {
  return fetchJson<OutcomePageRead>(fetchOnce, outcomePageReadUrl(namespace, memex, handle), {
    method: 'GET',
    signal,
  });
}
