// spec-590 t-14 — the Memex's Milestones switch, as the whole tenant shell sees it.
//
// TenantLayout mounts one provider per tenant (App.tsx); the sidebar (AppShell), the
// milestones route gate and the Memex settings section all read it from here, so the
// switch is fetched once and an admin's change shows in the sidebar at once.
//
//   status 'loading'     — the read is in flight: draw no Milestones surface yet.
//   status 'ready'       — `enabled` and `tagGroup` are the Memex's settings.
//   status 'unavailable' — no provider (a flat page) or the read failed. Reads as off for
//                          the sidebar; the route gate lets the page's own REST call
//                          decide, so a failed read never shows a false "not enabled".
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { fetchMilestonesSwitch } from '../../api/milestonesSwitch';

export type MilestonesSwitchStatus = 'loading' | 'ready' | 'unavailable';

/** The two settings an admin can change, as the settings routes return them. */
export interface MilestonesSwitchUpdate {
  milestonesEnabled: boolean;
  milestoneTagGroup: string;
}

export interface MilestonesSwitchValue {
  status: MilestonesSwitchStatus;
  /** True only once the server has said the switch is on. */
  enabled: boolean;
  /** The milestone tag group, or null until read. */
  tagGroup: string | null;
  /**
   * Reflect settings an admin just applied, so every reader follows without a refetch.
   * Bound to the tenant it was handed out for: an apply that lands after a Memex switch
   * is ignored, never written over the new Memex's state. Returns whether it landed,
   * so a caller can skip what belongs to the change alone, such as its adoption event
   * (spec-590 t-36 review L3).
   */
  update: (settings: MilestonesSwitchUpdate) => boolean;
}

const UNAVAILABLE: MilestonesSwitchValue = {
  status: 'unavailable',
  enabled: false,
  tagGroup: null,
  update: () => false,
};

const MilestonesSwitchContext = createContext<MilestonesSwitchValue>(UNAVAILABLE);

interface SwitchState {
  /** The tenant this state was read for: a state for another tenant reads as loading. */
  tenant: string | null;
  status: MilestonesSwitchStatus;
  enabled: boolean;
  tagGroup: string | null;
}

export function MilestonesSwitchProvider({
  namespace,
  memex,
  children,
}: {
  namespace: string | undefined;
  memex: string | undefined;
  children: ReactNode;
}) {
  const tenant = namespace && memex ? `${namespace}/${memex}` : null;
  const [state, setState] = useState<SwitchState>({ tenant: null, status: 'loading', enabled: false, tagGroup: null });

  useEffect(() => {
    if (!namespace || !memex || !tenant) return;
    let cancelled = false;
    fetchMilestonesSwitch(namespace, memex)
      .then((settings) => {
        if (cancelled) return;
        setState({ tenant, status: 'ready', enabled: settings.milestonesEnabled, tagGroup: settings.milestoneTagGroup });
      })
      .catch(() => {
        // A failed read hides the sidebar item; the gate falls back to the page's own call.
        if (!cancelled) setState({ tenant, status: 'unavailable', enabled: false, tagGroup: null });
      });
    return () => {
      cancelled = true;
    };
  }, [namespace, memex, tenant]);

  // The tenant the provider serves NOW. An `update` handed out for an earlier tenant (an
  // apply that finished after the admin switched Memex) checks it and drops its write.
  const tenantRef = useRef(tenant);
  useLayoutEffect(() => {
    tenantRef.current = tenant;
  }, [tenant]);

  const update = useCallback(
    (settings: MilestonesSwitchUpdate) => {
      if (!tenant || tenantRef.current !== tenant) return false;
      const next: SwitchState = {
        tenant,
        status: 'ready',
        enabled: settings.milestonesEnabled,
        tagGroup: settings.milestoneTagGroup,
      };
      // Checked again as the state applies, in case the tenant moves before it does.
      setState((prev) => (tenantRef.current === tenant ? next : prev));
      return true;
    },
    [tenant],
  );

  const value = useMemo<MilestonesSwitchValue>(() => {
    if (!tenant) return UNAVAILABLE;
    // Until this tenant's read lands (first mount, or right after a Memex switch), never
    // serve another tenant's switch.
    if (state.tenant !== tenant) return { status: 'loading', enabled: false, tagGroup: null, update };
    return { status: state.status, enabled: state.enabled, tagGroup: state.tagGroup, update };
  }, [state, tenant, update]);

  return <MilestonesSwitchContext.Provider value={value}>{children}</MilestonesSwitchContext.Provider>;
}

/** The current tenant's Milestones switch. Outside a provider it reads as unavailable (off). */
export function useMilestonesSwitch(): MilestonesSwitchValue {
  return useContext(MilestonesSwitchContext);
}
