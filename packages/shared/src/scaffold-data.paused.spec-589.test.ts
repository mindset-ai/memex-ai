// spec-589 t-2 (dec-1, dec-5, ac-16) — the shipped pause prose.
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
// The size cap that bounds the block is a general guard over every base block,
// in scaffold-data.max-chars.test.ts.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  BASE_SCAFFOLD,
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

// One call style in the block and the stop text.
const UNPAUSE_CALL = 'spec({ verb: "unpause", ref, reason })';
const PROCEED_CALL = 'spec({ verb: "proceed", ref, reason })';

// A numbered handle in portable text is a citation that resolves in no
// customer's Memex [per std-22]; a path is an assumption about their layout.
const BARE_HANDLE = /\b(?:spec|std|dec|ac|cl|t|doc|s|c|b|issue)-\d+\b/;
const PATH_LIKE = /\b(?:packages|src)\/|__regression__|__smoke__/;

const PAUSED_AT = new Date('2026-10-21T09:30:00Z');
const ASK = '. Ask before working: unpause or proceed.';

function spec_paused(): GuidanceBlock {
  const found = BASE_SCAFFOLD.baseGuidance.find((b) => b.id === 'spec-paused');
  if (!found) throw new Error('no base GuidanceBlock with id spec-paused');
  return found;
}

/** The text between the first ': ' and the ellipsis — the kept part of a truncated reason. */
function keptReason(line: string): string {
  const start = line.indexOf(': ') + 2;
  return line.slice(start, line.indexOf('…', start));
}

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

  it('reads true in the recovery topic too: conditional, never asserting this Spec is paused', () => {
    tagAc(AC_16);
    // The recovery topic serves this block to agents on Specs that are NOT
    // paused, where "This Spec is paused" and "the line at the top of this
    // response" would both be false.
    const text = spec_paused().text;
    expect(text).not.toMatch(/This Spec is paused/);
    expect(text).not.toMatch(/top of this response/);
    expect(text).toMatch(/^When a Spec is paused, every response about it opens with a ⏸ PAUSED line/);
  });

  it('teaches the two choices with the real calls, the retry, the stop-list and what stays open', () => {
    tagAc(AC_16);
    const text = spec_paused().text;
    expect(text).toContain(UNPAUSE_CALL);
    expect(text).toContain(PROCEED_CALL);
    expect(text).toContain('carry on with the pause in place');
    expect(text).toMatch(/retry/i);
    // What stops (dec-1), exactly.
    expect(text).toContain(
      '(creating, updating or deleting a task, writing the QA report, or moving it forward into build, verify or done)',
    );
    // What stays open, writes included.
    expect(text).toContain(
      'Everything else needs no ask: reading, and writing sections, decisions, acceptance criteria and comments.',
    );
    expect(text).not.toMatch(BARE_HANDLE);
    expect(text).not.toMatch(PATH_LIKE);
  });

  it('pins the shipped text (a change here is a change to what every paused footer teaches)', () => {
    tagAc(AC_16);
    expect(spec_paused().text).toMatchInlineSnapshot(`"When a Spec is paused, every response about it opens with a ⏸ PAUSED line naming who, when and why. Before any call that does work on it (creating, updating or deleting a task, writing the QA report, or moving it forward into build, verify or done), stop and ask the person you are working with to choose: end the pause with spec({ verb: "unpause", ref, reason }), or carry on with the pause in place with spec({ verb: "proceed", ref, reason }). Then retry. Everything else needs no ask: reading, and writing sections, decisions, acceptance criteria and comments."`);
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
    const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: 'r'.repeat(280) });

    expect(line.length).toBeLessThanOrEqual(200);
    expect(line.length).toBe(200); // uses the room it has, not less
    expect(line.startsWith('⏸ PAUSED by Sam Placeholder on 21 Oct 2026: rrr')).toBe(true);
    // The ask survives truncation: it is the part the agent acts on.
    expect(line.endsWith(`…${ASK}`)).toBe(true);
  });

  it('keeps the line to one line: a multi-line reason is collapsed', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: '  first\n\nsecond\tthird  ' });
    expect(line).toContain(`: first second third${ASK}`);
    expect(line).not.toMatch(/\n/);
  });

  it('does not double the full stop when the reason already ends in punctuation', () => {
    tagAc(AC_16);
    for (const reason of ['waiting on legal.', 'waiting on legal!?', 'waiting on legal…', 'waiting on legal...']) {
      const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason });
      expect(line, reason).toContain(`: waiting on legal${ASK}`);
    }
  });

  it('renders a blank reason as "(no reason given)", never ": ."', () => {
    tagAc(AC_16);
    for (const reason of ['', '   ', '\n\t', '...']) {
      const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason });
      expect(line, JSON.stringify(reason)).toBe(
        `⏸ PAUSED by Sam Placeholder on 21 Oct 2026: (no reason given)${ASK}`,
      );
    }
  });

  it('says so when no name is recorded, rather than naming nobody as somebody', () => {
    tagAc(AC_16);
    expect(renderPausedHeaderLine({ by: null, at: PAUSED_AT, reason: 'parked' })).toBe(
      `⏸ PAUSED on 21 Oct 2026 (no name recorded): parked${ASK}`,
    );
  });

  it('omits the date rather than printing an invalid one', () => {
    tagAc(AC_16);
    const bad = new Date('not a date');
    expect(renderPausedHeaderLine({ by: 'Sam Placeholder', at: bad, reason: 'parked' })).toBe(
      `⏸ PAUSED by Sam Placeholder: parked${ASK}`,
    );
    expect(renderPausedHeaderLine({ by: null, at: bad, reason: 'parked' })).toBe(
      `⏸ PAUSED (no name recorded): parked${ASK}`,
    );
  });

  it('holds the cap even when the name alone would break it', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: 'N'.repeat(400), at: PAUSED_AT, reason: 'r'.repeat(280) });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line.endsWith(ASK)).toBe(true);
  });

  it('shortens a long name only as far as a SHORT reason needs', () => {
    tagAc(AC_16);
    // 130 Ns fill the line exactly with an empty reason; "parked" needs 6 more.
    const line = renderPausedHeaderLine({ by: 'N'.repeat(130), at: PAUSED_AT, reason: 'parked' });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line).toContain(`: parked${ASK}`);
    expect((line.match(/N/g) ?? []).length).toBeGreaterThanOrEqual(120);
  });

  it('never splits a surrogate pair when it truncates', () => {
    tagAc(AC_16);
    const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: '😀'.repeat(200) });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('truncates by grapheme: a ZWJ emoji or a combining mark is kept whole or dropped whole', () => {
    tagAc(AC_16);
    for (const unit of ['👩‍👩‍👧', 'é']) {
      const line = renderPausedHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: unit.repeat(200) });
      expect(line.length).toBeLessThanOrEqual(200);
      const kept = keptReason(line);
      expect(kept.length % unit.length, JSON.stringify(unit)).toBe(0);
      expect(kept).toBe(unit.repeat(kept.length / unit.length));
    }
  });
});

describe('spec-589 — the paused stop text and status string (ac-16, dec-1)', () => {
  const REF = 'acme/main/specs/spec-7';
  const stop = (reason: string, by: string | null = 'Sam Placeholder', at: Date = PAUSED_AT) =>
    WORKABLE_STOP_PROSE.paused({ by, at, reason, ref: REF });

  it('names who, when and why, both calls on this ref, and the retry', () => {
    tagAc(AC_16);
    const text = stop('waiting on legal');

    expect(text).toContain('Sam Placeholder paused this Spec on 21 Oct 2026: waiting on legal. ');
    expect(text).toContain(`spec({ verb: "unpause", ref: "${REF}", reason })`);
    expect(text).toContain(`spec({ verb: "proceed", ref: "${REF}", reason })`);
    expect(text).toContain('carry on with the pause in place');
    expect(text).toMatch(/retry this call/);
    expect(text).toMatch(/Nothing was written/);
    // Ask first: nothing in code can check consent, so the text has to ask for it.
    expect(text).toMatch(/Ask the user/);
  });

  it('handles an unattributed pause without inventing a name', () => {
    tagAc(AC_16);
    const text = stop('parked', null);
    expect(text).toContain('no name recorded');
    expect(text).not.toContain('null');
  });

  it('shares the header line rules for punctuation, a blank reason and a bad date', () => {
    tagAc(AC_16);
    expect(stop('waiting on legal.')).toContain(': waiting on legal. Nothing was written.');
    expect(stop('   ')).toContain(': (no reason given). Nothing was written.');
    expect(stop('parked', 'Sam Placeholder', new Date('nope'))).toMatch(/^Sam Placeholder paused this Spec: parked\. /);
  });

  it('caps the reason at 280 characters, by grapheme, with an ellipsis', () => {
    tagAc(AC_16);
    const long = stop('w'.repeat(400));
    expect(keptReason(long).length + 1).toBe(280);
    expect(long).toContain('…. Nothing was written.');
    expect(stop('w'.repeat(280))).toContain(`: ${'w'.repeat(280)}. Nothing was written.`);

    const unit = '👩‍👩‍👧';
    const kept = keptReason(stop(unit.repeat(300)));
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).toBe(unit.repeat(kept.length / unit.length));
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
