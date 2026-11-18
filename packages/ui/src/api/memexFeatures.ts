// spec-630: reading and switching a Memex's optional features.

import type { MemexFeatureSlug, MemexFeatureState } from '@memex/shared';
import { BASE_URL, fetchWithRetry } from './http';
import { fetchJson } from './fetchJson';
import { readTenantMemex } from './tenantMemex';

export interface MemexFeatures {
  memexId: string;
  /** null = every feature on. */
  state: MemexFeatureState | null;
  /** False while the new experience is switched off for this environment. */
  manageable: boolean;
}

const memexesBase = (namespace: string, memexSlug: string) =>
  `${BASE_URL}/${encodeURIComponent(namespace)}/${encodeURIComponent(memexSlug)}/memexes`;

export async function fetchMemexFeatures(
  namespace: string,
  memexSlug: string,
  options?: { fresh?: boolean },
): Promise<MemexFeatures> {
  const memex = await readTenantMemex(namespace, memexSlug, options);
  return {
    memexId: memex.id,
    state: memex.featureState ?? null,
    manageable: memex.featuresManageable === true,
  };
}

export async function setMemexFeature(
  namespace: string,
  memexSlug: string,
  memexId: string,
  slug: MemexFeatureSlug,
  enabled: boolean,
): Promise<MemexFeatureState | null> {
  const url = `${memexesBase(namespace, memexSlug)}/${encodeURIComponent(memexId)}/features/${encodeURIComponent(slug)}`;
  const body = await fetchJson<{ memex: { featureState: MemexFeatureState | null } }>(fetchWithRetry, url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  return body.memex.featureState;
}

export async function fetchFeatureContent(
  namespace: string,
  memexSlug: string,
  memexId: string,
): Promise<Record<MemexFeatureSlug, boolean>> {
  const url = `${memexesBase(namespace, memexSlug)}/${encodeURIComponent(memexId)}/feature-content`;
  const body = await fetchJson<{ content: Record<MemexFeatureSlug, boolean> }>(fetchWithRetry, url, { method: 'GET' });
  return body.content;
}
