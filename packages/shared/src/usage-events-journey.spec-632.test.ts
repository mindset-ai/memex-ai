import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  JOURNEY_EVENTS,
  JOURNEY_STAGES,
  REQUIRED_JOURNEY_EVENTS,
  USAGE_EVENT_REGISTRY,
  applyEventPropRules,
  forwardableEventProps,
  isReservedAnalyticsProp,
  type UsageEventDef,
} from './usage-events-registry.js';
import { normalizeRouteTemplate } from './usage-route-template.js';
import { parseSignupSource, readSignupSourceFromSearch } from './signup-source.js';

const AC = 'mindset-prod/memex-building-itself/specs/spec-632/acs';
const registry: readonly UsageEventDef[] = USAGE_EVENT_REGISTRY;
const required = new Set(REQUIRED_JOURNEY_EVENTS.map((e) => e.name));
const mapped = new Set(JOURNEY_EVENTS.map((e) => e.name));

// The journey map in the Spec (s-3), step by step. A required step with no registered
// event fails here, which is the CI check the Spec asks for.
const REQUIRED_STEPS = [
  'signup.form_viewed',
  'signup.source_captured',
  'signup.cta_clicked',
  'auth.login_started',
  'account.created',
  'auth.verification_sent',
  'auth.email_verified',
  'setup.viewed',
  'setup.completed',
  'home.landing_routed',
  'app.session_started',
  'nav.route_changed',
  'home.viewed',
  // 'home.goal_selected' left the journey with the goal cards (spec-693 dec-6).
  'experience.returning_started',
  'connect.client_selected',
  'connect.install_action',
  'connect.prompt_copied',
  'mcp.auth_started',
  'mcp.auth_completed',
  'mcp.connected',
  'mcp.tool_called',
  'activation.first_agent_result',
  'document.created',
  'activation.first_ac_verified',
  'feature.enabled',
  'invite.sent',
  'invite.accepted',
];

describe('the registry is the journey map (spec-632 dec-1)', () => {
  it('every required step maps to a registered, required journey event', () => {
    tagAc(`${AC}/ac-9`);
    expect(REQUIRED_STEPS.filter((name) => !required.has(name))).toEqual([]);
    expect([...required].filter((name) => !REQUIRED_STEPS.includes(name))).toEqual([]);
  });

  it('every entry declares its props, and journey entries their stage and check', () => {
    tagAc(`${AC}/ac-9`);
    for (const def of registry) {
      expect(def.props, def.name).toBeTypeOf('object');
      for (const key of def.internalProps ?? []) expect(def.props, `${def.name}.${key}`).toHaveProperty(key);
      if (!def.journey) continue;
      expect(JOURNEY_STAGES).toContain(def.journey.stage);
      expect(def.journey.step.length, def.name).toBeGreaterThan(0);
      expect(def.journey).toHaveProperty('reconcile');
    }
  });

  it('no event may declare a reserved analytics field', () => {
    tagAc(`${AC}/ac-10`);
    for (const def of registry) {
      expect(Object.keys(def.props).filter(isReservedAnalyticsProp), def.name).toEqual([]);
    }
  });

  it('the map covers the install funnel, first Spec without an agent, session and source', () => {
    tagAc(`${AC}/ac-15`);
    for (const name of [
      'connect.client_selected',
      'connect.install_action',
      'connect.prompt_copied',
      'activation.first_spec_without_agent',
      'app.session_started',
      'signup.source_captured',
    ]) {
      expect(mapped.has(name), name).toBe(true);
    }
  });

  it('leaves experiment exposure and wider value events to spec-477', () => {
    tagAc(`${AC}/ac-15`);
    expect(registry.filter((e) => /^experiment\./.test(e.name) && e.journey?.required)).toEqual([]);
    expect(REQUIRED_JOURNEY_EVENTS.filter((e) => /experiment|exposure/.test(e.name))).toEqual([]);
  });

  it('events owned by Specs still being built name their owner', () => {
    tagAc(`${AC}/ac-9`);
    const owners = Object.fromEntries(JOURNEY_EVENTS.map((e) => [e.name, e.journey.deliveredBy]));
    expect(owners['setup.completed']).toBe('spec-629');
    expect(owners['feature.enabled']).toBe('spec-630');
    expect(owners['home.goal_selected']).toBe('spec-631');
    expect(owners['experience.returning_started']).toBe('spec-633');
  });
});

describe('comparing experience groups without typed goals (ac-8)', () => {
  it('keeps a goal category and refuses typed goal text', () => {
    tagAc(`${AC}/ac-8`);
    expect(applyEventPropRules('home.goal_selected', { goal_category: 'custom' })).toEqual({
      goal_category: 'custom',
    });
    expect(
      applyEventPropRules('home.goal_selected', { goal_category: 'build a billing page', goal: 'secret' }),
    ).toBeUndefined();
  });

  it('keeps how a feature came on and what brought a returning user back', () => {
    tagAc(`${AC}/ac-8`);
    expect(applyEventPropRules('feature.enabled', { feature: 'milestones', how: 'unlocked' })).toEqual({
      feature: 'milestones',
      how: 'unlocked',
    });
    expect(applyEventPropRules('feature.enabled', { feature: 'milestones', how: 'magic' })).toEqual({
      feature: 'milestones',
    });
    expect(applyEventPropRules('experience.returning_started', { trigger: 'email_link' })).toEqual({
      trigger: 'email_link',
    });
  });
});

describe('one property rule set (spec-632)', () => {
  it('drops undeclared, reserved and email-shaped values', () => {
    tagAc(`${AC}/ac-10`);
    tagAc(`${AC}/ac-4`);
    expect(
      applyEventPropRules('signup.cta_clicked', {
        method: 'password',
        distinct_id: 'someone-else',
        $user_id: 'someone-else',
        experience_group: 'new',
        token: 'stolen',
        note: 'free text',
      }),
    ).toEqual({ method: 'password' });
    expect(applyEventPropRules('signup.cta_clicked', { method: 'person@example.com' })).toBeUndefined();
    expect(applyEventPropRules('not.registered', { method: 'password' })).toBeUndefined();
  });

  it('never forwards internal properties or tenant references', () => {
    tagAc(`${AC}/ac-4`);
    const id = '11111111-1111-4111-8111-111111111111';
    expect(forwardableEventProps('workspace.switched', { memexId: id })).toEqual({});
    expect(
      forwardableEventProps('skill.used', {
        skill_id: id,
        skill_handle: 'skill-3',
        skill_ref: 'acme/main/skills/skill-3',
        working_spec_ref: 'acme/main/specs/spec-9',
        channel: 'mcp',
      }),
    ).toEqual({ skill_handle: 'skill-3', channel: 'mcp' });
  });

  it('every property that can hold a tenant id or ref is internal', () => {
    tagAc(`${AC}/ac-4`);
    for (const def of registry) {
      for (const [key, rule] of Object.entries(def.props)) {
        if (rule === 'uuid' || /_ref$/.test(key)) {
          expect(def.internalProps ?? [], `${def.name}.${key}`).toContain(key);
        }
      }
    }
  });
});

describe('tenant-free route templates', () => {
  it.each([
    ['/acme/main/specs/spec-7', '/specs/:id'],
    ['/acme/main/specs/spec-7/decisions/dec-2', '/specs/:id/decisions/:id'],
    ['/acme/main/docs/quarterly-plan', '/docs/:id'],
    ['/acme/main', '/:memex'],
    ['/acme', '/:namespace'],
    ['/acme/settings', '/:namespace/settings'],
    ['/settings/integrations', '/settings/integrations'],
    ['/setup', '/setup'],
    ['/invite/4f2c', '/invite/:id'],
    ['/acme/main/specs?x=person@example.com#y', '/specs'],
    ['/', '/'],
  ])('%s becomes %s', (input, expected) => {
    tagAc(`${AC}/ac-10`);
    tagAc(`${AC}/ac-4`);
    expect(normalizeRouteTemplate(input)).toBe(expected);
  });

  it('is idempotent, so an already clean route is unchanged by the server', () => {
    tagAc(`${AC}/ac-10`);
    for (const path of ['/acme/main/specs/spec-7', '/acme/main', '/acme', '/acme/settings', '/org', '/']) {
      const once = normalizeRouteTemplate(path);
      expect(normalizeRouteTemplate(once)).toBe(once);
    }
  });

  it('is applied by the shared rules, so an older client cannot bypass it', () => {
    tagAc(`${AC}/ac-10`);
    expect(applyEventPropRules('nav.route_changed', { route: '/acme/main/specs/:id' })).toEqual({
      route: '/specs/:id',
    });
  });
});

describe('approved signup source parameters', () => {
  it('keeps approved campaign labels and ignores everything else', () => {
    tagAc(`${AC}/ac-12`);
    expect(
      readSignupSourceFromSearch('?utm_source=google&utm_campaign=brand_1&gclid=abc&li_fat_id=d&oppref=e&x=1'),
    ).toEqual({ utm_source: 'google', utm_campaign: 'brand_1' });
  });

  it('keeps a search term with spaces', () => {
    tagAc(`${AC}/ac-12`);
    expect(readSignupSourceFromSearch('?utm_term=memex+ai')).toEqual({ utm_term: 'memex ai' });
  });

  it('rejects over-long, multi-line and email-shaped values', () => {
    tagAc(`${AC}/ac-12`);
    expect(
      parseSignupSource({
        utm_source: 'a'.repeat(101),
        utm_medium: 'line\nbreak',
        utm_term: 'person@example.com',
        utm_content: 42,
      }),
    ).toBeNull();
    expect(parseSignupSource('utm_source=google')).toBeNull();
    expect(parseSignupSource(null)).toBeNull();
  });
});
