// spec-697 dec-1: how a copy prompt names the thing it acts on, for the person signed in.
//
// A copy line reads like something a person types ("Build spec-12"). The handle stands
// alone when the person belongs to one Memex; when they belong to more than one, the
// object's URL follows the handle so the agent never has to ask which Memex (std-5).
// `promptObject` in @memex/shared makes that call; this hook supplies its two inputs for
// the page in view: whether the person is "multi-Memex", and the object's URL under the
// Memex the page is showing (std-2 path URL). Every copy-prompt surface fills its
// {spec} / {std} / {ms} tokens through it, so the rule cannot differ between pages.
import { promptObject } from '@memex/shared';
import { useAuth } from '../components/AuthContext';
import { getCurrentTenant } from '../utils/tenantUrl';

type Membership = { slug: string; memexSlug?: string; source?: 'org' | 'visited' | 'featured' };

function useMemberships(): readonly Membership[] {
  // Public readers (the /share pattern) render outside AuthProvider, where useAuth
  // throws: no session means no memberships, which is what we return. useContext has
  // already run inside useAuth, so the hook order is the same either way.
  try {
    return useAuth().session?.memberships ?? [];
  } catch {
    return [];
  }
}

/** Whether the line must carry the object's URL: the person belongs to more than one
 *  Memex, or the Memex in view is not one they belong to (a visited or featured public
 *  Memex, or no session at all), so a bare handle would leave the agent guessing. */
export function useMultiMemex(): boolean {
  const memberships = useMemberships();
  const belongs = memberships.filter((m) => m.source === undefined || m.source === 'org');
  const distinct = new Set(belongs.map((m) => `${m.slug}/${m.memexSlug ?? ''}`));
  if (distinct.size > 1) return true;
  const tenant = getCurrentTenant();
  if (!tenant) return false;
  return !distinct.has(`${tenant.namespace}/${tenant.memex}`);
}

/** Returns `objectOf(handle, path)`: the handle alone, or "handle URL" where `path` is
 *  the object's page under the Memex in view (e.g. `specs/spec-12`, `standards/std-4`). */
export function usePromptObject(): (handle: string, path: string) => string {
  const multiMemex = useMultiMemex();
  return (handle, path) => {
    const tenant = getCurrentTenant();
    const url = tenant ? `${window.location.origin}/${tenant.namespace}/${tenant.memex}/${path}` : null;
    return promptObject({ handle, url, multiMemex });
  };
}

/** The Memex in view as `<namespace>/<memex>`, or '' off a tenant URL. */
export function currentMemexRef(): string {
  const tenant = getCurrentTenant();
  return tenant ? `${tenant.namespace}/${tenant.memex}` : '';
}
