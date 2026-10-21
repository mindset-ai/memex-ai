// spec-590 t-14 — "is the person an org admin of the Memex in the URL?", and where its
// settings live. Read from the session membership matching the URL tenant, the same rule
// AppShell and MemexSettings use (a personal-Memex owner is role 'administrator'; a
// visited read-only row is 'member'). The server's adminGate is the real gate; this only
// decides what to offer (std-34: a settings link only for someone who can act on it).
//
// Under components/milestones/, not hooks/ (the spec-582 vocabulary guard).

import { useLocation } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { parseTenantFromPathname, tenantPathFor } from '../../utils/tenantUrl';

export interface MemexAdmin {
  isOrgAdmin: boolean;
  /** The Memex settings page for the URL tenant, or null off a tenant route. */
  settingsHref: string | null;
}

export function useMemexAdmin(): MemexAdmin {
  const { session } = useAuth();
  const { pathname } = useLocation();
  const tenant = parseTenantFromPathname(pathname);
  if (!tenant) return { isOrgAdmin: false, settingsHref: null };
  const membership = session?.memberships.find(
    (m) => m.slug === tenant.namespace && m.memexSlug === tenant.memex,
  );
  return {
    isOrgAdmin: membership?.role === 'administrator',
    settingsHref: tenantPathFor(tenant.namespace, tenant.memex, '/settings'),
  };
}
