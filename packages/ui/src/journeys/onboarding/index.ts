// spec-303 — the onboarding journey module. Bundles this journey's step views +
// its server-derived step order behind the engine's JourneyModule contract.
import type { JourneyModule } from '../types';
import { ONBOARDING_STEP_VIEWS, ONBOARDING_JOURNEY_MILESTONE_STEP_IDS } from './steps';

export const onboardingJourney: JourneyModule = {
  id: 'onboarding',
  views: ONBOARDING_STEP_VIEWS,
  journeyMilestoneStepIds: ONBOARDING_JOURNEY_MILESTONE_STEP_IDS,
  // Internal v1: the map is a talking point and makes the non-linear, state-driven
  // skipping tangible. The Home Canvas kept it off on the cold welcome step (both were
  // deleted in spec-697).
  showProgressMap: true,
};
