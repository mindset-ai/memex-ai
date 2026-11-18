// spec-630: where a Memex's default route lands. Without a feature state nothing changes.
//
// spec-631 supplies Home: pass it as `home` and people in the new experience see it until
// their agent's first result. Until then they land on Specs throughout.

import type { ReactNode } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { isFeatureOn, type MemexFeatureState } from '@memex/shared';
import { useAuth } from '../AuthContext';
import { isNewExperienceSession } from '../../utils/featureFlags';
import { useMemexFeatures } from './MemexFeatures';

/** The new-experience landing for a Memex with this feature state. */
export function newExperienceLanding(state: MemexFeatureState): 'home' | 'specs' {
  return state.firstAgentResultAt ? 'specs' : 'home';
}

export function TenantLanding({ fallback, home }: { fallback: ReactNode; home?: ReactNode }) {
  const { session } = useAuth();
  const { namespace, memex } = useParams<{ namespace: string; memex: string }>();
  const { status, state } = useMemexFeatures();
  if (status === 'loading') return null;
  if (status !== 'ready' || !state) return <>{fallback}</>;

  const toSpecs = <Navigate to={`/${namespace}/${memex}/specs`} replace />;
  if (isNewExperienceSession(session)) {
    return newExperienceLanding(state) === 'home' && home ? <>{home}</> : toSpecs;
  }
  // Someone else in a cut-down Memex keeps Trails only while Trails is on.
  return isFeatureOn(state, 'trails') ? <>{fallback}</> : toSpecs;
}
