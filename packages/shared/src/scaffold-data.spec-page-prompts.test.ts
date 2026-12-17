// spec-page redesign — the Spec page's job-panel prompts are Scaffold Prompt Button nodes
// (std-23). spec-697 made each one line in the person's voice ("Move spec-12 into build"),
// naming the Spec through the `{spec}` token: the procedure each step once spelled out
// (which MCP calls, in which order) is served by the MCP server, not copied. The one-line
// rule over every copy prompt lives in the spec-697 copy-lines test beside this one; this
// file pins what is particular to the Spec page.
import { describe, expect, it } from 'vitest';
import { BASE_SCAFFOLD, toButtonPrompt } from './index.js';

const SPEC_PAGE_PROMPTS = [
  'spec-find-decisions',
  'spec-settle-open',
  'spec-check-criteria',
  'spec-ready-for-build',
  'spec-fix-criterion',
  'spec-fix-issues',
  'spec-update-text',
  'spec-write-qa-report',
  'spec-mark-done',
  'spec-reopen',
] as const;

const CONTEXT = { spec: 'spec-7', ac: 'ac-3' };

const node = (id: string) => BASE_SCAFFOLD.promptButtons.find((b) => b.id === id);
const line = (id: string) => toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: id, context: CONTEXT });

describe('the Spec page prompts in the Scaffold', () => {
  it('are all present, on the spec-page surface', () => {
    for (const id of SPEC_PAGE_PROMPTS) {
      const n = node(id);
      expect(n, id).toBeDefined();
      expect(n!.surfaces, id).toContain('spec-page');
    }
  });

  it.each(SPEC_PAGE_PROMPTS)('%s names the Spec and fills every token from the page context', (id) => {
    const text = line(id);
    expect(text).not.toBeNull();
    expect(text, `${id} has an unfilled token`).not.toMatch(/\{\w+\}/);
    expect(text).toContain('spec-7');
  });

  it('names the failing criterion beside its Spec, and labels the button with it', () => {
    expect(line('spec-fix-criterion')).toBe("Fix ac-3 on spec-7, it's failing");
    expect(node('spec-fix-criterion')!.label).toBe('Fix {itemHandle}');
  });

  it('keeps closing a Spec the person’s call', () => {
    // Memex's rule: done is a person's action. The sign-off line carries their permission.
    expect(line('spec-mark-done')).toMatch(/^I've read the QA report\. Mark spec-7 done$/);
    expect(line('spec-write-qa-report')).not.toMatch(/done/i);
  });

  it('no longer offers an Assets copy prompt: the agent attaches unasked (spec-697)', () => {
    expect(node('spec-attach-asset')).toBeUndefined();
  });
});
