// spec-649 — Memex settings: one page for everything about this Memex, reached from the
// gear beside the Memex switcher. Tabs, selected by ?tab=:
//
//   general             name, URL, visibility (admins; everyone else is told who can)
//   features            which optional features show (spec-630), Milestones in the same list
//   members             who can open this Memex (the org's members; a Personal Memex is yours)
//   keys                emission keys (spec-129), for any writing member
//   agent-instructions  the Scaffold (b-68): every member reads it, admins edit (dec-3)
//
// It replaces three destinations: this page's old single column, /keys and /scaffold, which
// now forward here. The server's gates are unchanged; this page only decides what to offer.

import { lazy, Suspense, useCallback } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../components/AuthContext';
import { parseTenantFromPathname } from '../utils/tenantUrl';
import { MemexVisibilitySettings } from '../components/MemexVisibilitySettings';
import { RenameMemexSection } from '../components/RenameMemexSection';
import { PageHeader } from '../components/PageHeader';
import { FeaturesSettings } from '../components/settings/FeaturesSettings';
import { MembersSettings } from '../components/settings/MembersSettings';
import { EmissionKeysSection } from '../components/EmissionKeysSection';
import { Tabs } from '../components/ui/Tabs';
import { useMemexAccess } from '../hooks/useMemexAccess';

// The Scaffold inspector is the heaviest page in the app; load it only when its tab opens.
const ScaffoldInspect = lazy(() =>
  import('./ScaffoldInspect').then((m) => ({ default: m.ScaffoldInspect })),
);

const TABS = [
  { id: 'general', label: 'General' },
  { id: 'features', label: 'Features' },
  { id: 'members', label: 'Members' },
  { id: 'keys', label: 'Keys' },
  { id: 'agent-instructions', label: 'Agent instructions' },
] as const;

type SettingsTab = (typeof TABS)[number]['id'];

/** The tab a `?tab=` value names; anything else is General. */
function tabFrom(value: string | null): SettingsTab {
  return TABS.find((tab) => tab.id === value)?.id ?? 'general';
}

export function MemexSettings() {
  const { session } = useAuth();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const tab = tabFrom(params.get('tab'));
  const tenant = parseTenantFromPathname(location.pathname);
  const { canWrite } = useMemexAccess(location.pathname);
  const currentMembership = tenant
    ? session?.memberships.find((m) => m.slug === tenant.namespace && m.memexSlug === tenant.memex)
    : session?.memberships.find((m) => m.memexId === session?.currentMemexId);
  const memexId = currentMembership?.memexId ?? session?.currentMemexId ?? null;
  // Personal-Memex owners come back as role 'administrator', so they keep access to their
  // own Memex; a visited read-only row comes back as 'member'.
  const isAdmin = currentMembership?.role === 'administrator';

  const selectTab = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params);
      next.set('tab', tabFrom(id));
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  const header = (
    <>
      <PageHeader title="Memex settings" />
      <Tabs tabs={[...TABS]} activeTab={tab} onChange={selectTab} />
    </>
  );

  // The Scaffold docks its agent rail and scrolls internally, so it takes the full height
  // under the tabs rather than the reading column the other tabs use.
  if (tab === 'agent-instructions') {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="memex-settings" data-tab={tab}>
        <div className="shrink-0 px-6 pt-6">{header}</div>
        <div className="flex-1 min-h-0 border-t border-edge">
          <Suspense fallback={null}>
            <ScaffoldInspect />
          </Suspense>
        </div>
      </div>
    );
  }

  return (
    // max-w-5xl: the data-rich page width (spec-308), so the keys table has room.
    <div className="max-w-5xl mx-auto px-6 py-6" data-testid="memex-settings" data-tab={tab}>
      {header}
      <div className="max-w-3xl space-y-6">
        {tab === 'general' &&
          (!memexId ? (
            <p className="text-sm text-muted">No Memex selected.</p>
          ) : isAdmin ? (
            <>
              <MemexVisibilitySettings memexId={memexId} />
              {tenant?.namespace && <RenameMemexSection memexId={memexId} namespaceSlug={tenant.namespace} />}
            </>
          ) : (
            <p className="text-sm text-secondary" data-testid="memex-settings-admin-only">
              Only administrators can change this Memex's name, address and visibility.
            </p>
          ))}
        {tab === 'features' && <FeaturesSettings canManage={isAdmin} memexId={memexId} />}
        {tab === 'members' && <MembersSettings membership={currentMembership} />}
      </div>
      {tab === 'keys' &&
        (canWrite ? (
          <EmissionKeysSection />
        ) : (
          <p className="text-sm text-secondary" data-testid="memex-settings-keys-members-only">
            You need to be a member of this Memex to manage its emission keys.
          </p>
        ))}
    </div>
  );
}
