// spec-651 ac-3: no agent prompt or guidance teaches per-Spec roles or a posture.
//
// spec-651 removed the editor/reviewer roles: everyone in a Memex can do everything on
// every Spec. Every piece of prose an agent reads ships from this package — the
// Scaffold (prompt blocks, phase text, tool descriptions, guidance, prompt buttons) and
// the tool manifest — so a scan of it is the place a stray "you are reviewing" or a
// `role(verb: ...)` call would surface. The word "review" alone is fine (a QA report
// is written for a reader, a Standard evolves through review); what may not appear is
// a role, a posture, or a call to the removed tool.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { toolManifest } from './tool-manifest.js';

const AC_3 = 'mindset-prod/memex-building-itself/specs/spec-651/acs/ac-3';

/** Phrases that only make sense while per-Spec roles exist. */
const ROLE_PHRASES: readonly RegExp[] = [
  /\brole\(\s*\{?\s*verb/i,
  /view:\s*['"]roles['"]/,
  /\bget_spec_roles\b/,
  /\bset_spec_role\b/,
  /\bimplicit reviewer\b/i,
  /\breviewer (posture|mode|role)\b/i,
  /\breview(ing)? posture\b/i,
  /\beditor (posture|role)\b/i,
  /\byou are (reviewing|editing)\b/i,
  /\breviewers? (can(not|'t)?|may)\b/i,
  /\beditor or reviewer\b/i,
];

function agentFacingText(): Array<{ where: string; text: string }> {
  const out: Array<{ where: string; text: string }> = [];
  for (const b of BASE_SCAFFOLD.promptBlocks) out.push({ where: `promptBlock:${b.id}`, text: b.text });
  for (const b of BASE_SCAFFOLD.baseGuidance) out.push({ where: `guidance:${b.id}`, text: b.text });
  for (const b of BASE_SCAFFOLD.promptButtons) out.push({ where: `promptButton:${b.id}`, text: b.text });
  for (const t of BASE_SCAFFOLD.tools) out.push({ where: `tool:${t.name}`, text: JSON.stringify(t) });
  for (const p of BASE_SCAFFOLD.phases) out.push({ where: `phase:${p.id}`, text: JSON.stringify(p) });
  for (const r of BASE_SCAFFOLD.transitions) out.push({ where: 'transition', text: JSON.stringify(r) });
  for (const e of toolManifest) out.push({ where: `manifest:${e.name}`, text: `${e.summary} ${e.args}` });
  return out;
}

describe('spec-651 ac-3: no agent prose mentions per-Spec roles or posture', () => {
  it('the Scaffold and the tool manifest carry no role or posture phrase', () => {
    tagAc(AC_3);
    const hits = agentFacingText().flatMap(({ where, text }) =>
      ROLE_PHRASES.filter((re) => re.test(text)).map((re) => `${where}: ${re}`),
    );
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('the scan catches a stray role phrase', () => {
    tagAc(AC_3);
    for (const stray of ["role({ verb: 'set' })", 'You are reviewing this Spec', 'an implicit reviewer', "get({ view: 'roles' })"]) {
      expect(ROLE_PHRASES.some((re) => re.test(stray)), stray).toBe(true);
    }
  });
});
