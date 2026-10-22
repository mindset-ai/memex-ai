// spec-589 t-3 (review LOW-1): the confirmations `spec(verb: pause | unpause | proceed)`
// answer with live in the Scaffold, beside WORKABLE_STOP_PROSE [per std-15], and the
// handler only fills in the ref. They ship to arbitrary codebases, so they stay
// portable [per std-22]: no Spec handle, no path, no tool other than `spec`.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { PAUSE_CONFIRMATION_PROSE } from './index.js';

const AC_19 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-19';
const REF = 'acme/main/specs/spec-7';

const ALL = Object.entries(PAUSE_CONFIRMATION_PROSE) as Array<[string, (ref: string) => string]>;

describe('PAUSE_CONFIRMATION_PROSE (spec-589 ac-19)', () => {
  it('has one confirmation per outcome of the three verbs', () => {
    tagAc(AC_19);
    expect(Object.keys(PAUSE_CONFIRMATION_PROSE).sort()).toEqual(
      ['alreadyPaused', 'notPaused', 'paused', 'proceeding', 'unpaused'].sort(),
    );
  });

  it.each(ALL)('%s names the Spec by its ref, on one line', (_key, render) => {
    tagAc(AC_19);
    const text = render(REF);
    expect(text).toContain(`ref: ${REF}`);
    expect(text).not.toContain('\n');
  });

  it.each(ALL)('%s is portable: no other Spec handle, no path, no UUID', (_key, render) => {
    tagAc(AC_19);
    const text = render('acme/main/specs/x');
    expect(text).not.toMatch(/\bspec-\d+/);
    expect(text).not.toMatch(/packages\/|\.ts\b|\.md\b/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
  });

  it('pausing says what a pause does and how to end it', () => {
    tagAc(AC_19);
    const text = PAUSE_CONFIRMATION_PROSE.paused(REF);
    expect(text).toMatch(/stop and ask/);
    expect(text).toContain(`spec({ verb: "unpause", ref: "${REF}", reason })`);
    expect(PAUSE_CONFIRMATION_PROSE.alreadyPaused(REF)).toContain(`spec({ verb: "unpause", ref: "${REF}", reason })`);
  });

  it('unpausing tells the agent to retry; the no-op says nothing is blocked', () => {
    tagAc(AC_19);
    expect(PAUSE_CONFIRMATION_PROSE.unpaused(REF)).toMatch(/retry the call that stopped now/);
    expect(PAUSE_CONFIRMATION_PROSE.notPaused(REF)).toBe(
      `Spec ref: ${REF} is not paused, so nothing changed; nothing is blocked.`,
    );
  });

  it('proceeding says the pause stays and the calls go through until the next pause', () => {
    tagAc(AC_19);
    const text = PAUSE_CONFIRMATION_PROSE.proceeding(REF);
    expect(text).toMatch(/pause in place/);
    expect(text).toMatch(/until it is paused again/);
    expect(text).toMatch(/everyone still sees it/);
  });
});
