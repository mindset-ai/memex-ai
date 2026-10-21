// spec-589 t-2 (dec-1, dec-5, ac-16) — the shipped pause prose, and the
// per-block size cap that bounds it.
//
// Four pieces of agent-facing text live in scaffold-data.ts [per std-15], and
// the server only ever fills them in:
//   - the `spec-paused` GuidanceBlock (the teaching, in the footer);
//   - the header line that leads every response on a paused Spec (the state);
//   - the stop text the workable gate returns when it holds a call back;
//   - the status line's Next string.
//
// All four are on the portable surface [per std-22]: they reach agents working
// in codebases we have never seen, so they may name Memex MCP calls and nothing
// of this repository. The calls they name are the two the user chooses between,
// exactly as dec-1 words them.
//
// The size-cap guard (`maxChars`) is a population guard over every base block,
// not a check on this one block: dec-5 added the field so later blocks can use
// it too, and a cap that is only checked where it was introduced is a cap on
// one block.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  BASE_SCAFFOLD,
  PAUSED_HEADER_MAX_CHARS,
  PAUSED_NEXT_ACTION,
  WORKABLE_STOP_PROSE,
  renderPausedHeaderLine,
} from './scaffold-data.js';
import {
  toGuidanceRecovery,
  toNudgeBlocks,
  type GuidanceBlock,
  type Phase,
} from './scaffold-model.js';

const AC_16 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-16';

const PHASES: readonly Phase[] = ['draft', 'specify', 'build', 'verify', 'done'];

const UNPAUSE_CALL = "spec({verb:'unpause', ref, reason})";
const PROCEED_CALL = "spec({verb:'proceed', ref, reason})";

// A numbered handle in portable text is a citation that resolves in no
// customer's Memex [per std-22]; a path is an assumption about their layout.
const BARE_HANDLE = /\b(?:spec|std|dec|ac|cl|t|doc|s|c|b|issue)-\d+\b/;
const PATH_LIKE = /\b(?:packages|src)\/|__regression__|__smoke__/;

const PAUSED_AT = new Date('2026-10-21T09:30:00Z');

/** The guard's predicate: every block whose text is longer than its own cap. */
function overCap(blocks: readonly GuidanceBlock[]): string[] {
  return blocks
    .filter((b) => b.maxChars !== undefined && b.text.length > b.maxChars)
    .map((b) => `${b.id}: ${b.text.length} chars, cap ${b.maxChars}`);
}

function spec_paused(): GuidanceBlock {
  const found = BASE_SCAFFOLD.baseGuidance.find((b) => b.id === 'spec-paused');
  if (!found) throw new Error('no base GuidanceBlock with id spec-paused');
  return found;
}

describe('spec-589 — GuidanceBlock.maxChars guard (ac-16)', () => {
  it('no base block is longer than its own maxChars', () => {
    tagAc(AC_16);
    const offenders = overCap(BASE_SCAFFOLD.baseGuidance);
    expect(offenders, `Blocks over their cap:\n  ${offenders.join('\n  ')}`).toEqual([]);
  });

  it('the guard still flags a known-bad block (a guard that stopped looking would also be green)', () => {
    tagAc(AC_16);
    const bad: GuidanceBlock = {
      kind: 'guidance_block',
      id: 'too-long',
      source: 'base',
      target: {},
      text: 'x'.repeat(11),
      maxChars: 10,
      enabled: true,
      order: 0,
    };
    const atCap: GuidanceBlock = { ...bad, id: 'at-cap', text: 'x'.repeat(10) };
    const uncapped: GuidanceBlock = { ...bad, id: 'uncapped', maxChars: undefined };

    expect(overCap([bad, atCap, uncapped])).toEqual(['too-long: 11 chars, cap 10']);
  });

  it('at least one shipped block carries a cap, so the population guard is not vacuous', () => {
    tagAc(AC_16);
    expect(BASE_SCAFFOLD.baseGuidance.filter((b) => b.maxChars !== undefined).length).toBeGreaterThan(0);
  });
});

describe('spec-589 — the spec-paused GuidanceBlock (ac-16)', () => {
  it('is a static base block targeted at paused Specs, capped at 600', () => {
    tagAc(AC_16);
    const b = spec_paused();
    expect(b).toMatchObject({
      kind: 'guidance_block',
      source: 'base',
      enabled: true,
      maxChars: 600,
    });
    // Exactly `{ paused: true }`: any other dimension would hide the teaching in
    // some phase or on some tool, and dec-1's stop applies on every one of them.
    expect(b.target).toEqual({ paused: true });
    expect(b.text.length).toBeLessThanOrEqual(600);
  });

  it('projects in every phase when the Spec is paused, and never when it is not or is unknown', () => {
    tagAc(AC_16);
    for (const phase of PHASES) {
      const ids = (paused: boolean | undefined) =>
        toNudgeBlocks({ dataset: BASE_SCAFFOLD, tool: 'get_doc', phase, grounding: 'grounded', paused }).map(
          (b) => b.id,
        );
      expect(ids(true), phase).toContain('spec-paused');
      expect(ids(false), phase).not.toContain('spec-paused');
      expect(ids(undefined), phase).not.toContain('spec-paused');
    }
  });

  it('adds only itself: a paused footer is the unpaused footer plus spec-paused', () => {
    tagAc(AC_16);
    for (const phase of PHASES) {
      const input = { dataset: BASE_SCAFFOLD, tool: 'task', phase, grounding: 'not_grounded' as const };
      const unpaused = toNudgeBlocks({ ...input, paused: false }).map((b) => b.id);
      const paused = toNudgeBlocks({ ...input, paused: true }).map((b) => b.id);
      expect(paused.filter((id) => id !== 'spec-paused'), phase).toEqual(unpaused);
      expect(toNudgeBlocks({ ...input }).map((b) => b.id), phase).toEqual(unpaused);
    }
  });

  it('is recoverable from the phase guidance topic, like every block the cadence can suppress', () => {
    tagAc(AC_16);
    const text = spec_paused().text;
    for (const phase of PHASES) {
      expect(toGuidanceRecovery(BASE_SCAFFOLD, phase), phase).toContain(text);
    }
  });

  it('teaches the two choices with the real calls, the retry, and what stays open', () => {
    tagAc(AC_16);
    const text = spec_paused().text;
    expect(text).toContain(UNPAUSE_CALL);
    expect(text).toContain(PROCEED_CALL);
    expect(text).toMatch(/retry/i);
    // What stops (dec-1): task writes, the QA report, forward moves.
    expect(text).toMatch(/task/);
    expect(text).toMatch(/QA report/);
    expect(text).toMatch(/build, verify or done/);
    // What stays open.
    expect(text).toMatch(/decisions/);
    expect(text).not.toMatch(BARE_HANDLE);
    expect(text).not.toMatch(PATH_LIKE);
  });

  it('pins the shipped text (a change here is a change to what every paused footer teaches)', () => {
    tagAc(AC_16);
    expect(spec_paused().text).toMatchInlineSnapshot(`"This Spec is paused: someone set it aside on purpose, and the line at the top of this response says who, when and why. Before any call that does work on it (creating, updating or deleting a task, writing the QA report, or moving it forward into build, verify or done), stop and ask the person you are working with to choose: end the pause with spec({verb:'unpause', ref, reason}), or carry on with it in place with spec({verb:'proceed', ref, reason}). Then retry. Reading and thinking need no ask: sections, decisions, acceptance criteria and comments stay open."`);
  });
});

describe('spec-589 — the paused header line (ac-16, dec-5)', () => {
  it('renders the template exactly for a short reason', () => {
    tagAc(AC_16);
    expect(
      renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: 'waiting on the pricing review' }),
    ).toBe(
      '⏸ PAUSED by Sam Placeholder on 21 Oct 2026: waiting on the pricing review. Ask before working: unpause or proceed.',
    );
  });

  it('truncates a long reason with an ellipsis so the line is at most 200 characters', () => {
    tagAc(AC_16);
    expect(PAUSED_HEADER_MAX_CHARS).toBe(200);
    const reason = 'r'.repeat(280);
    const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason });

    expect(line.length).toBeLessThanOrEqual(200);
    expect(line.length).toBe(200); // uses the room it has, not less
    expect(line.startsWith('⏸ PAUSED by Sam Placeholder on 21 Oct 2026: rrr')).toBe(true);
    // The ask survives truncation: it is the part the agent acts on.
    expect(line.endsWith('…. Ask before working: unpause or proceed.')).toBe(true);
  });

  it('keeps the line to one line: a multi-line reason is collapsed', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: '  first\n\nsecond\tthird  ' });
    expect(line).toContain(': first second third. Ask before working');
    expect(line).not.toMatch(/\n/);
  });

  it('says so when no name is recorded, rather than naming nobody as somebody', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: null, at: PAUSED_AT, reason: 'parked' });
    expect(line).toBe(
      '⏸ PAUSED on 21 Oct 2026 (no name recorded): parked. Ask before working: unpause or proceed.',
    );
  });

  it('holds the cap even when the name alone would break it', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: 'N'.repeat(400), at: PAUSED_AT, reason: 'r'.repeat(280) });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line.endsWith('. Ask before working: unpause or proceed.')).toBe(true);
  });

  it('never splits a surrogate pair when it truncates', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: '😀'.repeat(200) });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });
});

describe('spec-589 — the paused stop text and status string (ac-16, dec-1)', () => {
  const REF = 'acme/main/specs/spec-7';

  it('names who, when and why, both calls on this ref, and the retry', () => {
    tagAc(AC_16);
    const text = WORKABLE_STOP_PROSE.paused({ by: 'Sam Placeholder', at: PAUSED_AT, reason: 'waiting on legal', ref: REF });

    expect(text).toContain('Sam Placeholder');
    expect(text).toContain('21 Oct 2026');
    expect(text).toContain('waiting on legal');
    expect(text).toContain(`spec({ verb: "unpause", ref: "${REF}", reason })`);
    expect(text).toContain(`spec({ verb: "proceed", ref: "${REF}", reason })`);
    expect(text).toMatch(/retry this call/);
    expect(text).toMatch(/Nothing was written/);
    // Ask first: nothing in code can check consent, so the text has to ask for it.
    expect(text).toMatch(/Ask the user/);
  });

  it('handles an unattributed pause without inventing a name', () => {
    tagAc(AC_16);
    const text = WORKABLE_STOP_PROSE.paused({ by: null, at: PAUSED_AT, reason: 'parked', ref: REF });
    expect(text).toContain('no name recorded');
    expect(text).not.toContain('null');
  });

  it('carries no repository detail and no bare handle in its fixed prose', () => {
    tagAc(AC_16);
    // A ref without a numbered handle, so any handle found came from the prose.
    const text = WORKABLE_STOP_PROSE.paused({ by: 'Sam Placeholder', at: PAUSED_AT, reason: 'parked', ref: 'acme/main/specs/x' });
    expect(text).not.toMatch(BARE_HANDLE);
    expect(text).not.toMatch(PATH_LIKE);
  });

  it('the status line Next string is the one dec-5 settled', () => {
    tagAc(AC_16);
    expect(PAUSED_NEXT_ACTION).toBe('paused — ask the user to unpause or proceed');
  });
});
