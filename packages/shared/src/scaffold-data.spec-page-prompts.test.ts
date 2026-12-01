// spec-page redesign — the Spec page's job-panel prompts are Scaffold Prompt Button nodes
// (std-23), copied in full into a coding agent. They only work if every Memex MCP call
// they name exists: this pins each `tool({ <verb>: '…' })` against the tool manifest
// (std-16), so renaming or retiring a tool or verb goes red here instead of silently
// handing agents a prompt that cannot be carried out.
import { describe, expect, it } from 'vitest';
import { BASE_SCAFFOLD, toButtonPrompt } from './index.js';
import { resolveOperation, toolManifest, verbArgOf } from './tool-manifest.js';

const SPEC_PAGE_PROMPTS = [
  'spec-find-decisions',
  'spec-settle-open',
  'spec-check-criteria',
  'spec-ready-for-build',
  'spec-fix-criterion',
  'spec-fix-issues',
  'spec-attach-asset',
  'spec-update-text',
  'spec-write-qa-report',
  'spec-mark-done',
  'spec-reopen',
] as const;

const CONTEXT = {
  specRef: 'acme/main/specs/spec-7',
  specHandle: 'spec-7',
  specTitle: 'Saved filters',
  specUrl: 'https://memex.example/acme/main/specs/spec-7',
  itemRef: 'acme/main/specs/spec-7/acs/ac-3',
  itemHandle: 'ac-3',
  itemText: 'Deleting asks once.',
};

const node = (id: string) => BASE_SCAFFOLD.promptButtons.find((b) => b.id === id);
const toolNames = new Set(toolManifest.map((t) => t.name));

/** Every `tool({ … })` call a prompt names, with the verb it passes (if any). */
function callsIn(text: string): { tool: string; args: string }[] {
  return [...text.matchAll(/\b([a-z_]+)\(\{(.*?)\}\)/g)].map((m) => ({ tool: m[1], args: m[2] }));
}

describe('the Spec page prompts in the Scaffold', () => {
  it('are all present, on the spec-page surface', () => {
    for (const id of SPEC_PAGE_PROMPTS) {
      const n = node(id);
      expect(n, id).toBeDefined();
      expect(n!.surfaces, id).toContain('spec-page');
    }
  });

  it.each(SPEC_PAGE_PROMPTS)('%s names only MCP tools and verbs that exist', (id) => {
    const calls = callsIn(node(id)!.text);
    expect(calls.length, `${id} names no MCP call`).toBeGreaterThan(0);
    for (const { tool, args } of calls) {
      expect(toolNames.has(tool), `${id}: no tool "${tool}"`).toBe(true);
      const arg = verbArgOf(tool);
      const verb = new RegExp(`\\b${arg}:\\s*'([\\w-]+)'`).exec(args)?.[1];
      const input = verb ? { [arg]: verb } : {};
      expect(resolveOperation(tool, input), `${id}: ${tool}({ ${arg}: '${verb ?? '(default)'}' }) is not an operation`).not.toBeNull();
    }
  });

  it.each(SPEC_PAGE_PROMPTS)('%s fills every token from the page context', (id) => {
    const text = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: id, context: CONTEXT });
    expect(text).not.toBeNull();
    expect(text, `${id} has an unfilled token`).not.toMatch(/\{[a-zA-Z]+\}/);
    expect(text).toContain(CONTEXT.specRef);
  });

  it.each(SPEC_PAGE_PROMPTS)('%s assumes nothing about the project (std-22)', (id) => {
    const text = node(id)!.text;
    expect(text).not.toMatch(/\b(npm|pnpm|yarn|pytest|vitest|jest|cargo|gradle)\b/i);
    expect(text).not.toMatch(/\.(ts|tsx|js|py|rb|go|java)\b/);
    // No version-control tool and no Memex-repo vocabulary: "journeys" are this repo's
    // word for end-to-end tests.
    expect(text).not.toMatch(/\bgit\b|worktree/i);
    expect(text).not.toMatch(/\bjourneys?\b/i);
  });

  it('keeps closing a Spec the person’s call', () => {
    // Memex's rule: done is a person's action. The sign-off prompt speaks in their
    // voice; the QA prompt says outright that it does not close the Spec.
    expect(node('spec-mark-done')!.text).toMatch(/I am signing this Spec off/);
    expect(node('spec-write-qa-report')!.text).toMatch(/Do not move the Spec to done/);
    expect(node('spec-ready-for-build')!.text).toMatch(/Only on my yes/);
  });
});
