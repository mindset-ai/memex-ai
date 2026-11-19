// spec-634 issue-13: the prompt an invited person pastes into their agent. Their team has
// already set the direction, so it asks for no goal: it opens the work in the Memex they joined.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { invitedHomePrompt } from './home-goals.js';

const AC = 'mindset-prod/memex-building-itself/specs/spec-634/acs/ac-27';

describe('spec-634 issue-13: the invited Getting Started prompt', () => {
  it('is a Scaffold prompt button that names the Memex through tokens', () => {
    tagAc(AC);
    const node = BASE_SCAFFOLD.promptButtons.find((button) => button.id === 'home-invited');
    expect(node?.kind).toBe('prompt_button');
    expect(node?.surfaces).toContain('home-invited');
    expect(node?.text).toContain('`{memexRef}` ({memexUrl})');
    expect(node?.text).not.toMatch(/memex\.ai|localhost/);
  });

  it('names the Memex it is for, and nothing else', () => {
    tagAc(AC);
    const prompt = invitedHomePrompt({ ref: 'acme/team', url: 'https://int.example/acme/team' })!;
    expect(prompt).toContain('`acme/team` (https://int.example/acme/team)');
    expect(prompt).not.toMatch(/\{memexRef\}|\{memexUrl\}|\{goal\}/);
    expect(invitedHomePrompt({ ref: 'harbour/core', url: 'https://x.example/harbour/core' })).toContain(
      '`harbour/core`',
    );
  });

  it('assumes no language, framework, file layout or tool beyond Memex [per std-22]', () => {
    tagAc(AC);
    const prompt = invitedHomePrompt({ ref: 'acme/team', url: 'https://int.example/acme/team' })!;
    expect(prompt).not.toMatch(
      /\b(npm|pnpm|yarn|pip|cargo|git|typescript|javascript|python|react|node|package\.json|src\/|CLAUDE\.md)\b/i,
    );
    expect(prompt).not.toMatch(/what do you want to achieve/i);
  });
});
