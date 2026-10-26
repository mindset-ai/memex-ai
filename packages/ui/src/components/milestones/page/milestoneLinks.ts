// spec-590 t-16 — the two addresses the milestone page hands out.
//
// - Open on board: the ordinary Specs board URL with its tag filter set to the
//   milestone's tag. The board keeps that filter in the URL as a repeated `tags` param
//   holding `scope::value` (spec-136, pages/SpecList.tsx), so the link is the board's own
//   shareable form, not a special milestone view. Back is the browser's.
// - The milestone's full canonical ref, `<ns>/<mx>/milestones/ms-N`, for the coding-agent
//   prompt: a bare `ms-N` resolves in no other workspace (std-22).

import type { MilestoneTagRef } from '../../../api/milestones';
import { formatTagString } from '../../TagDialogShell';
import { tenantPath, type CurrentTenant } from '../../../utils/tenantUrl';

/** The tag as the board's filter and the prompt write it: `scope::value`, or the flat value. */
export function milestoneTagText(tag: Pick<MilestoneTagRef, 'scope' | 'value'>): string {
  return formatTagString({ scope: tag.scope, value: tag.value });
}

export function boardUrlForTag(tag: Pick<MilestoneTagRef, 'scope' | 'value'>): string {
  const params = new URLSearchParams([['tags', milestoneTagText(tag)]]);
  return tenantPath(`/specs?${params.toString()}`);
}

/** `<ns>/<mx>/milestones/ms-N`, or the bare handle when there is no tenant to qualify it. */
export function milestoneCanonicalRef(tenant: CurrentTenant | null, handle: string): string {
  return tenant ? `${tenant.namespace}/${tenant.memex}/milestones/${handle}` : handle;
}

export function memexRef(tenant: CurrentTenant | null): string {
  return tenant ? `${tenant.namespace}/${tenant.memex}` : '';
}
