// spec-634 issue-9: the sidebar Getting started card is gone for everyone, so every
// getting_started.* event loses its emitter. The names stay registered as `retired`
// (not deleted) so the historical series stays readable in the catalogue and Mixpanel.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tagAc } from '@memex-ai-ac/vitest';
import { USAGE_EVENT_REGISTRY } from './usage-events-registry.js';

const AC_CARD_REMOVED = 'mindset-prod/memex-building-itself/specs/spec-634/acs/ac-17';

const CARD_EVENTS = [
  'getting_started.card_shown',
  'getting_started.app_row_clicked',
  'getting_started.call_row_clicked',
  'getting_started.call_row_dismissed',
  'getting_started.card_dismissed',
  'getting_started.app_row_retired',
] as const;

const markdown = readFileSync(
  fileURLToPath(new URL('../EVENT-STANDARD.md', import.meta.url)),
  'utf8',
);

describe('spec-634 issue-9: the Getting started card events are retired, not deleted', () => {
  it('registers the six card events, every one retired', () => {
    tagAc(AC_CARD_REMOVED);
    // spec-693 added new, distinct getting_started.* events for the rewritten page, so this
    // checks the card's six by name rather than the whole namespace.
    const byName = new Map(USAGE_EVENT_REGISTRY.map((e) => [e.name, e]));
    for (const name of CARD_EVENTS) expect(byName.get(name)?.status, name).toBe('retired');
  });

  it('the generated catalogue marks each one [retired]', () => {
    tagAc(AC_CARD_REMOVED);
    for (const name of CARD_EVENTS) {
      expect(markdown, name).toContain(`- \`${name}\` **[retired]**`);
    }
  });
});
