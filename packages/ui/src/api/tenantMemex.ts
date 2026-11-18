// The path-resolved GET /api/<ns>/<mx>/memexes. The Milestones switch and the feature
// state both come from this one response, so concurrent readers share one request.

import type { MemexFeatureState } from '@memex/shared';
import { BASE_URL, fetchWithRetry } from './http';
import { fetchJson } from './fetchJson';

export interface TenantMemex {
  id: string;
  milestonesEnabled: boolean;
  milestoneTagGroup: string;
  featureState?: MemexFeatureState | null;
  featuresManageable?: boolean;
}

const inFlight = new Map<string, Promise<TenantMemex>>();

/** Read the Memex at /<namespace>/<memexSlug>. `fresh` skips any request already running. */
export function readTenantMemex(
  namespace: string,
  memexSlug: string,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<TenantMemex> {
  const url = `${BASE_URL}/${encodeURIComponent(namespace)}/${encodeURIComponent(memexSlug)}/memexes`;
  const running = inFlight.get(url);
  if (running && !fresh) return running;
  const request = fetchJson<{ memex: TenantMemex }>(fetchWithRetry, url, { method: 'GET' })
    .then((body) => body.memex)
    .finally(() => {
      if (inFlight.get(url) === request) inFlight.delete(url);
    });
  inFlight.set(url, request);
  return request;
}
