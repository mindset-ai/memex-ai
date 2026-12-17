// spec-438 t-2: the cold-start standards-bootstrap Prompt Button (dec-1).
//
// The manual initiation doorbell. Asserts the button's kickoff lives in the
// Scaffold (std-23/std-15, ac-7), never embeds the protocol body (ac-8/ac-9: the
// ONE shared artifact is the `standards-bootstrap` get_information topic, which
// the server serves), is portable per std-22, and composes through toButtonPrompt.
// spec-697 made the kickoff one line in the person's voice; it no longer names the
// topic, because a copied line names no MCP call (std-34).

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { toButtonPrompt } from './scaffold-model.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-438/acs/ac-${n}`;
const BUTTON_ID = 'bootstrap-standards';

const node = () => BASE_SCAFFOLD.promptButtons.find((b) => b.id === BUTTON_ID);

describe('spec-438 standards-bootstrap Prompt Button', () => {
  it('exists in the Scaffold, on the standards-empty surface, with Scaffold-sourced kickoff prose (ac-7)', () => {
    tagAc(AC(7));
    const b = node();
    expect(b, `Scaffold must carry the '${BUTTON_ID}' Prompt Button`).toBeTruthy();
    expect(b!.surfaces).toContain('standards-empty');
    expect(b!.label.length).toBeGreaterThan(0);
    expect(b!.text.length).toBeGreaterThan(0);
  });

  it('does NOT inline the protocol body (ac-9)', () => {
    tagAc(AC(9));
    // The protocol's markers live only in the guidance topic, the single artifact.
    const b = node()!;
    for (const protocolMarker of ['STEP 1', 'two registers', 'INTERNAL', 'READ THE CODE SILENTLY']) {
      expect(b.text, `kickoff must not inline the protocol body ("${protocolMarker}")`).not.toContain(protocolMarker);
    }
    // ...and no other button carries the bootstrap protocol either.
    for (const x of BASE_SCAFFOLD.promptButtons) {
      expect(x.text, x.id).not.toContain('READ THE CODE SILENTLY');
    }
    expect(b.text.length).toBeLessThanOrEqual(100);
  });

  it('composes through toButtonPrompt into a copyable kickoff for the coding agent (ac-4)', () => {
    tagAc(AC(4));
    const one = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: BUTTON_ID, context: { inMemex: '' } });
    expect(one).toBe('Bootstrap our Memex standards from this codebase');
    // spec-697 dec-1: a person in several Memexes says which one.
    const several = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: BUTTON_ID, context: { inMemex: ' in acme/main' } });
    expect(several).toBe('Bootstrap our Memex standards from this codebase in acme/main');
  });

  it('is portable per std-22 — no language / framework / path / tooling assumptions (ac-4)', () => {
    tagAc(AC(4));
    const { text } = node()!;
    for (const token of ['packages/', 'src/', 'pnpm', 'vitest', 'npm ', 'React', 'TypeScript', 'Hono']) {
      expect(text, `kickoff must not hardcode "${token}"`).not.toContain(token);
    }
  });
});
