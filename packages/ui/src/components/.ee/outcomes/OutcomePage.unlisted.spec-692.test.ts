// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
// @vitest-environment node
//
// spec-692 t-5 — the hidden Outcome page is UNLISTED (dec-5; ac-14, web half), on the
// pattern of live-unlisted.spec-458.test.ts.
//
// The page is reached only by typing its address. So no source file in the web app may
// name its path segment except the three that must: App.tsx, which registers the route
// (and only there, in the route's path), the client call for its read, and the page's own
// directory. A link, a navigate() call, a tenantPath(...) or a nav entry anywhere else
// names the segment and fails here. The page carries the robots noindex directive.
//
// What it cannot see: a link built from pieces at run time (`'measured-' + 'outcomes'`),
// or one in content the server sends. The scan proves it can see what it looks for with a
// planted positive control.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { OUTCOME_PAGE_SEGMENT } from '@memex/shared';

const AC14 = 'mindset-prod/memex-building-itself/specs/spec-692/acs/ac-14';
// vitest runs with cwd = packages/ui.
const SRC = join(process.cwd(), 'src');

const PAGE_DIR = join('components', '.ee', 'outcomes') + sep;
const CLIENT_DIR = join('api', '.ee', 'outcomes') + sep;
/** The route registration, exactly as App.tsx must write it. */
const ROUTE_REGISTRATION = `<Route path="${OUTCOME_PAGE_SEGMENT}/:handle" element={<OutcomePage />} />`;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|jsx?|html|json|md)$/.test(name)) out.push(p);
  }
  return out;
}

/** Whether a source text names the page: its segment, or the contract constant for it. */
function namesThePage(text: string): boolean {
  return text.includes(OUTCOME_PAGE_SEGMENT) || /\bOUTCOME_PAGE_SEGMENT\b/.test(text);
}

describe('the hidden Outcome page is unlisted (spec-692 dec-5)', () => {
  it('the scan sees a link to the page when one is there (positive control)', () => {
    tagAc(AC14);
    expect(namesThePage(`<Link to={tenantPath('/${OUTCOME_PAGE_SEGMENT}/ms-11')}>Outcome</Link>`)).toBe(true);
    expect(namesThePage(`navigate(\`/\${ns}/\${mx}/\${OUTCOME_PAGE_SEGMENT}/\${h}\`)`)).toBe(true);
    expect(namesThePage(`<Link to={tenantPath('/milestones/ms-11')}>Milestone</Link>`)).toBe(false);
  });

  it('no source file outside the route, the client call and the page itself names the page', () => {
    tagAc(AC14);
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of walk(SRC)) {
      const rel = relative(SRC, file);
      if (rel.startsWith(PAGE_DIR) || rel.startsWith(CLIENT_DIR)) continue;
      scanned++;
      let text = readFileSync(file, 'utf8');
      if (rel === 'App.tsx') {
        // The registration must exist; with it taken out, App.tsx must not name the page.
        expect(text).toContain(ROUTE_REGISTRATION);
        text = text.replace(ROUTE_REGISTRATION, '');
      }
      if (namesThePage(text)) offenders.push(rel);
    }
    expect(scanned).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
  });

  it('the page itself never links to its own address', () => {
    tagAc(AC14);
    const page = readFileSync(join(SRC, PAGE_DIR, 'OutcomePage.tsx'), 'utf8');
    expect(page).not.toMatch(/\b(?:to|href)=|navigate\(|tenantPath\(/);
  });

  it('the page injects the robots noindex directive', () => {
    tagAc(AC14);
    const page = readFileSync(join(SRC, PAGE_DIR, 'OutcomePage.tsx'), 'utf8');
    expect(page).toContain("meta.name = 'robots'");
    expect(page).toContain("meta.content = 'noindex'");
  });
});
