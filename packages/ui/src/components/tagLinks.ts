// spec-599 t-5 — the two addresses Manage Tags hands out for a tag: its milestone's page
// (a live milestone tag's ms-N link, an archived milestone tag's Open ms-N, the refusal
// dialog's Open ms-N) and the Specs board filtered by it (an archived tag's "Filter the
// board", the only place an archived tag is offered as a board filter, dec-1).
//
// Built from the router's location, as TagBindingNotice builds its milestone link, so
// they resolve inside the tenant the page is rendered under. The board keeps its tag
// filter in a repeated `tags` param of `scope::value` (spec-136, pages/SpecList.tsx).

import { useLocation } from 'react-router-dom';
import { parseTenantFromPathname, tenantPathFor } from '../utils/tenantUrl';
import { formatTagString } from './TagDialogShell';

function useTenantHref(path: string): string {
  const tenant = parseTenantFromPathname(useLocation().pathname);
  return tenant ? tenantPathFor(tenant.namespace, tenant.memex, path) : path;
}

/** The milestone page for `ms-N`. */
export function useMilestoneHref(handle: string): string {
  return useTenantHref(`/milestones/${handle}`);
}

/** The Specs board filtered by this one tag. */
export function useBoardHrefForTag(tag: { scope: string | null; value: string }): string {
  const params = new URLSearchParams([['tags', formatTagString(tag)]]);
  return useTenantHref(`/specs?${params.toString()}`);
}
