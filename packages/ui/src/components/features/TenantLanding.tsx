// spec-630: where a Memex's default route lands. Without a feature state nothing changes.
//
// spec-631 supplies Home as `home`: people in the new experience see it until their agent's
// first result, and land on Specs from then on. Someone already on Home when the result
// arrives stays there, because Home is where that result is shown.
//
// spec-634 issue-12: someone who hid Getting Started never lands on it. After the first
// result it lives at `getting-started` (GettingStartedRoute), reached from the sidebar,
// because `home` stays the default landing that every sign-in goes through.

import { useRef, type ReactNode } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import type { MemexFeatureState } from '@memex/shared';
import { useAuth } from '../AuthContext';
import { isNewExperienceSession } from '../../utils/featureFlags';
import { useMemexFeatures } from './MemexFeatures';
import { useMilestonesSwitch } from '../milestones/MilestonesSwitch';
import { useFirstRun, useGettingStarted, type GettingStartedVariant } from './useFirstRun';

/** The new-experience landing for a Memex with this feature state. */
export function newExperienceLanding(state: MemexFeatureState): 'home' | 'specs' {
  return state.firstAgentResultAt ? 'specs' : 'home';
}

export function TenantLanding({ fallback, home }: { fallback: ReactNode; home?: ReactNode }) {
  const { session } = useAuth();
  const { namespace, memex } = useParams<{ namespace: string; memex: string }>();
  const { status, state } = useMemexFeatures();
  const milestones = useMilestonesSwitch();
  const homeShownFor = useRef<string | null>(null);
  if (status === 'loading' || milestones.status === 'loading') return null;

  // ms-9: once Getting Started is done, a Memex with Milestones on opens on Milestones;
  // otherwise on Specs. A failed Milestones read ('unavailable') reads as off.
  const milestonesOn = milestones.status === 'ready' && milestones.enabled;
  const toDefault = <Navigate to={`/${namespace}/${memex}/${milestonesOn ? 'milestones' : 'specs'}`} replace />;
  if (status !== 'ready' || !state) return milestonesOn ? toDefault : <>{fallback}</>;

  if (isNewExperienceSession(session)) {
    const tenant = `${namespace}/${memex}`;
    const landsHome = newExperienceLanding(state) === 'home' && session?.gettingStarted !== 'hidden';
    if (home && (landsHome || homeShownFor.current === tenant)) {
      homeShownFor.current = tenant;
      return <>{home}</>;
    }
    return toDefault;
  }
  // spec-646: everyone else lands on their default too — never Trails.
  return toDefault;
}

/**
 * spec-634: the Getting Started page at its own address, for as long as this person has it.
 * Someone who hid it goes to Specs, where Hide Getting Started promises to take them; the
 * session saying hidden can render before Hide's own navigation does. Anyone else without
 * it is sent to the Memex's normal landing.
 */
export function GettingStartedRoute({ page }: { page: (variant: GettingStartedVariant) => ReactNode }) {
  const { session } = useAuth();
  const { namespace, memex } = useParams<{ namespace: string; memex: string }>();
  const firstRun = useFirstRun();
  const variant = useGettingStarted();
  if (firstRun.pending) return null;
  if (session?.gettingStarted === 'hidden') return <Navigate to={`/${namespace}/${memex}/specs`} replace />;
  if (!variant) return <Navigate to={`/${namespace}/${memex}/home`} replace />;
  return <>{page(variant)}</>;
}
