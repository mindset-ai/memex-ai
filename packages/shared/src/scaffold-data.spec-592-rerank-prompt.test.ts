// spec-592 t-10 — the re-rank follow-up's Prompt Button (Design & UX § The re-rank
// follow-up; Architecture § The re-rank Prompt Button).
//
// The Scaffold half of ac-25 / ac-4: the prompt is a `prompt_button` node in the
// Scaffold (std-23), never inline in the page; it carries placeholders for the Memex,
// the moved milestone's canonical ref and its new position; it sends a coding agent to
// read the milestones in priority order and the board, propose a board order, wait for
// the person's go-ahead, then apply it with `spec place` (after, before or top), never a
// position or key, and never to change a milestone's rank; and it is portable (std-22):
// no language, framework, path or tool beyond Memex's own MCP tools, and no bare handle.
// The page half (the note renders <PromptButton> by id) is asserted beside the note, in
// packages/ui/src/components/milestones/list/RerankNote.spec-592.test.tsx.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { toButtonPrompt } from './scaffold-model.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { resolveOperation, toolManifest } from './tool-manifest.js';

// The note wires the button by this id (std-23: surfaces pass buttonId + context only).
const RERANK_PROMPT_BUTTON_ID = 'reorder-boards-after-rerank';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

const node = () => BASE_SCAFFOLD.promptButtons.find((b) => b.id === RERANK_PROMPT_BUTTON_ID);

const CONTEXT = {
  memexRef: 'acme/launchpad',
  milestoneRef: 'acme/launchpad/milestones/ms-4',
  position: 2,
};

/** Every `tool({ ... })` call in the prompt, its arguments read as written: a `key: 'value'`
 *  pair keeps its value, a shorthand `key` stands for a value the agent supplies. */
function toolCalls(text: string): { tool: string; args: Record<string, string> }[] {
  return [...text.matchAll(/\b([a-z_]+)\(\{(.*?)\}\)/g)].map(([, tool, body]) => ({
    tool,
    args: Object.fromEntries(
      body
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const [key, value] = part.split(':').map((x) => x.trim());
          return [key, value ? value.replace(/^'|'$/g, '') : `<${key}>`];
        }),
    ),
  }));
}

/** The argument names a manifest `args` signature declares: `spec(verb, ref, after?)` → verb, ref, after. */
function declaredArgs(signature: string): string[] {
  return signature
    .slice(signature.indexOf('(') + 1, signature.lastIndexOf(')'))
    .split(',')
    .map((a) => a.trim().replace(/\?$/, ''));
}

describe('spec-592 — the re-rank follow-up Prompt Button (ac-25, ac-4)', () => {
  it('is a prompt_button node in the Scaffold, offered on the re-rank note, with its label (ac-25)', () => {
    tagAc(AC(25));
    const b = node();
    expect(b, `the Scaffold must carry the '${RERANK_PROMPT_BUTTON_ID}' Prompt Button`).toBeTruthy();
    expect(b!.kind).toBe('prompt_button');
    expect(b!.surfaces).toEqual(['milestones-rerank']);
    // Task-name style, as the other nodes: PromptButton titles its dialog "<label> prompt".
    expect(b!.label).toBe('Reorder the boards to match');
    expect(b!.rationale.length).toBeGreaterThan(0);
  });

  it('carries placeholders for the Memex, the milestone ref and its new position (ac-25)', () => {
    tagAc(AC(25));
    const { text } = node()!;
    expect(text).toContain('{memexRef}');
    expect(text).toContain('{milestoneRef}');
    expect(text).toContain('{position}');
  });

  it('composes into a prompt naming the Memex, the moved milestone and its position, nothing unresolved (ac-25, ac-4)', () => {
    tagAc(AC(25));
    tagAc(AC(4));
    const composed = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: RERANK_PROMPT_BUTTON_ID, context: CONTEXT });
    expect(composed).toBeTruthy();
    expect(composed!).toContain('Memex (acme/launchpad)');
    expect(composed!).toContain('acme/launchpad/milestones/ms-4');
    expect(composed!).toMatch(/moved to priority 2\b/);
    expect(composed!).not.toMatch(/\{(memexRef|milestoneRef|position)\}/);
  });

  it('says the Specs did not move, and asks the agent to read the milestones in priority order and the board (ac-25, ac-4)', () => {
    tagAc(AC(25));
    tagAc(AC(4));
    const { text } = node()!;
    expect(text).toMatch(/Specs kept their places on the boards/);
    // Both listings name the Memex: with more than one Memex, an unscoped list is refused.
    expect(text).toContain("list({ of: 'milestones', memex: '{memexRef}' })");
    expect(text).toMatch(/priority order/);
    expect(text).toMatch(/Read the board/);
    expect(text).toContain("list_docs({ memex: '{memexRef}' })");
  });

  it('proposes an order grouped by milestone priority, keeping each milestone\'s own order and leaving the rest (ac-25)', () => {
    tagAc(AC(25));
    const { text } = node()!;
    expect(text).toMatch(/Propose a board order/);
    expect(text).toMatch(/not Done/);
    expect(text).toMatch(/milestone priority order/);
    expect(text).toMatch(/keep its Specs in the order they have now/);
    expect(text).toMatch(/in no milestone where it is/);
  });

  it('shows the proposal and waits for the go-ahead before applying it with spec place (after, before or top) (ac-25)', () => {
    tagAc(AC(25));
    const { text } = node()!;
    const propose = text.indexOf('Propose a board order');
    const wait = text.search(/wait for my go-ahead/);
    const apply = text.indexOf("spec({ verb: 'place'");
    expect(propose).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(propose);
    expect(apply).toBeGreaterThan(wait);
    expect(text).toMatch(/Change nothing before/);
    for (const arg of ['`after`', '`before`', '`top: true`']) expect(text).toContain(arg);
    expect(text).toMatch(/give exactly one of the three/);
    // A group is the lead Spec plus the ones after it; the lead is never repeated in refs.
    expect(text).toContain('`ref` is the first Spec of the group and `refs` the Specs that follow it, in order');
  });

  it('never passes a position or key, and leaves milestone ranks alone (ac-25)', () => {
    tagAc(AC(25));
    const { text } = node()!;
    expect(text).toMatch(/Never pass a position or a key/);
    expect(text).toMatch(/Do not change any milestone's rank/);
    // The one milestone tool call the agent may make is the read; no milestone write.
    expect(text).not.toMatch(/milestone\(\{/);
  });

  it('every tool call it names is a Memex tool on the manifest, with a verb and arguments that tool declares (ac-25)', () => {
    tagAc(AC(25));
    const calls = toolCalls(node()!.text);
    expect(calls.map((c) => c.tool)).toEqual(['list', 'get', 'list_docs', 'spec']);
    for (const { tool, args } of calls) {
      const entry = toolManifest.find((t) => t.name === tool);
      expect(entry, `${tool} is not a tool on the manifest`).toBeTruthy();
      expect(resolveOperation(tool, args), `${tool}(${JSON.stringify(args)}) names no verb ${tool} declares`).not.toBeNull();
      const declared = declaredArgs(entry!.args);
      for (const arg of Object.keys(args)) expect(declared, `${tool} declares no argument "${arg}"`).toContain(arg);
    }
    expect(resolveOperation('list', calls[0].args)!.key).toBe('list:milestones');
    expect(resolveOperation('spec', calls[3].args)!.key).toBe('spec:place');
    // The arguments step 5 offers in place of `after` are declared too.
    for (const arg of ['before', 'top']) expect(declaredArgs(toolManifest.find((t) => t.name === 'spec')!.args)).toContain(arg);
  });

  it('names no language, framework, path or tool beyond the Memex tools, and no bare handle (std-22, ac-25)', () => {
    tagAc(AC(25));
    const { text, label } = node()!;
    for (const token of [
      'packages/',
      'src/',
      '.ts',
      '__',
      'pnpm',
      'npm ',
      'yarn',
      'vitest',
      'jest',
      'make ',
      'React',
      'TypeScript',
      'JavaScript',
      'Python',
      'Hono',
      'git ',
      'Claude Code',
    ]) {
      expect(text, `the prompt must not name "${token}"`).not.toContain(token);
      expect(label, `the label must not name "${token}"`).not.toContain(token);
    }
    // No bare entity handle: only the placeholders carry refs, and they are interpolated qualified.
    expect(text).not.toMatch(/\b(std|spec|dec|ac|doc|cl|t|ms)-\d+\b/i);
    expect(label).not.toMatch(/\b(std|spec|dec|ac|doc|cl|t|ms)-\d+\b/i);
  });
});
