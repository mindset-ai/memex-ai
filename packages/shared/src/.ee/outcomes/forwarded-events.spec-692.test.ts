// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 ac-13: the usage events Memex forwards to its Outcome events address are one
// exported list of exactly eight names, and each is a registered usage event. The registry
// belongs to another change (spec-693 is editing it); this test is what tells either side
// when a name here stops existing there.

import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { USAGE_EVENT_REGISTRY } from '../../usage-events-registry.js';
import {
  OUTCOME_EVENT_KEY_PATTERN,
  OUTCOME_FORWARDED_USAGE_EVENT_NAMES,
  OUTCOME_FORWARDED_USAGE_EVENT_NAMES as FROM_PACKAGE_ENTRY,
} from '../../index.js';

const AC_13 = 'mindset-prod/memex-building-itself/specs/spec-692/acs/ac-13';

/** The forwarded names that `registered` does not hold. */
const missingFrom = (registered: readonly string[]) =>
  OUTCOME_FORWARDED_USAGE_EVENT_NAMES.filter((name) => !registered.includes(name));

describe('spec-692 ac-13: the forwarded usage events', () => {
  it('are exactly the eight onboarding steps, in order, exported from the package entry', () => {
    tagAc(AC_13);
    expect([...FROM_PACKAGE_ENTRY]).toEqual([
      'account.created',
      'auth.email_verified',
      'setup.completed',
      'connect.install_action',
      'mcp.connected',
      'mcp.tool_called',
      'activation.first_agent_result',
      'task.created',
    ]);
  });

  it('are each a name in USAGE_EVENT_REGISTRY', () => {
    tagAc(AC_13);
    const registered = USAGE_EVENT_REGISTRY.map((e) => e.name as string);
    expect(registered.length).toBeGreaterThan(8);
    expect(missingFrom(registered)).toEqual([]);
  });

  it('the check reports a name the registry has lost', () => {
    tagAc(AC_13);
    const registered = USAGE_EVENT_REGISTRY.map((e) => e.name as string);
    expect(missingFrom(registered.filter((n) => n !== 'setup.completed'))).toEqual(['setup.completed']);
  });

  it('are each a valid event key, since the name is sent as the key', () => {
    tagAc(AC_13);
    expect(OUTCOME_FORWARDED_USAGE_EVENT_NAMES.filter((n) => !OUTCOME_EVENT_KEY_PATTERN.test(n))).toEqual([]);
  });
});
