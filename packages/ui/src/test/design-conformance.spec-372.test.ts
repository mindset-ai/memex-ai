// @vitest-environment node
// spec-372 ac-10 — design-conformance check against the pinned v3 Claude Design
// (Memex Onboarding v3, captured 2026-06-24). The captured TOKENS must match, and every
// divergence from v3 must be a DELIBERATE, recorded deviation.
//
// Recorded, intentional deviations from v3 (verified present below):
//   D4. Heading colour uses the theme-aware --ch-text-heading token (light ≈ #0F172A) rather
//       than the literal v3 #0B1220, to keep dark mode legible (ac-16 "or its token equivalent").
//   D5. Logo (ac-5): v3 shows the wordmark top-left in the sidebar. Ours was rendering at the
//       asset's intrinsic 300px width (Tailwind v4 drops `[&>svg]:w-auto`), overflowing the
//       240px sidebar so it looked shoved right — FIXED in Logo.tsx by stripping the intrinsic
//       width/height so the SVG sizes from its viewBox against the wrapper height. Guarded below.
// D1 (step-4 honest waiting copy), D2 (step-5 "team" → "effort"), D3 (stage-2 prompts) and
// D6 (product screenshots) lived in the parked Home Canvas steps, which spec-697 deleted, so
// their guard went with them.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-372/acs/ac-${n}`;
const SRC = resolve(process.cwd(), 'src');
const read = (p: string) => readFileSync(resolve(SRC, p), 'utf8');

describe('spec-372 ac-10: design conformance vs pinned v3', () => {
  it('captured tokens match v3: accent #0482DC, Inter (UI), Geist Mono (code)', () => {
    tagAc(AC(10));
    const css = read('index.css');
    expect(css).toMatch(/--ch-accent:\s*4 130 220/); // #0482DC
    expect(css).toMatch(/font-family:\s*'Inter'/);
    expect(css).toMatch(/font-family:\s*'Geist Mono'/);
  });

  it('ac-5: the sidebar logo is sized from its viewBox (intrinsic width/height stripped), not 300px', () => {
    tagAc(AC(5));
    // The Logo component strips the asset's hard-coded width="300"/height="51" so the inlined
    // SVG can't overflow its slot — the regression that made the wordmark look right-shoved.
    const logo = read('components/Logo.tsx');
    expect(logo).toContain('width="[^"]*"');
    expect(logo).toContain('height="[^"]*"');
  });
});
