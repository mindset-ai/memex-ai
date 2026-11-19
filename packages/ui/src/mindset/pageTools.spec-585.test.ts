// spec-585 t-4: the page tools a Mindset agent may call — the set is the server's,
// and every handler validates its own (model-chosen, injectable) arguments.
import { describe, it, expect, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { buildPageTools, type PageToolDeps } from './pageTools';
import type { AgentToolDefinition } from './api';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-585';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const DEFS: AgentToolDefinition[] = [
  { name: 'get_doc', description: 'Read a doc', inputSchema: { type: 'object' } },
  { name: 'section', description: 'Edit a section', inputSchema: { type: 'object' } },
  { name: 'render_confirmation', description: 'legacy text', inputSchema: { type: 'object' } },
  { name: 'render_navigate', description: 'legacy text', inputSchema: { type: 'object' } },
  { name: 'render_handoff', description: 'legacy text', inputSchema: { type: 'object' } },
];

function deps(over: Partial<PageToolDeps> = {}): PageToolDeps {
  return {
    execute: vi.fn(async (name) => `ran ${name}`),
    confirm: vi.fn(async () => true),
    navigate: vi.fn(),
    handoff: vi.fn(),
    ...over,
  };
}

const tool = (tools: ReturnType<typeof buildPageTools>, name: string) => tools.find((t) => t.name === name)!;

// QA 2026-11-18: the element's activity rows read the bare tool name ("Section ×2"), where
// the legacy chat said what happened. Each tool now carries person-facing labels.
describe('activity-row labels', () => {
  it('every served tool has a running and a done label, kept apart from the model description', () => {
    for (const t of buildPageTools(DEFS, deps())) {
      expect(t.runningDescription, t.name).toBeTruthy();
      expect(t.completedDescription, t.name).toBeTruthy();
    }
  });

  it('a tool with no label falls back to the element default rather than inventing one', () => {
    const [t] = buildPageTools([{ name: 'brand_new_tool', description: 'x', inputSchema: {} }], deps());
    expect(t.runningDescription).toBeUndefined();
  });
});

// The Memex-wide reads (server mindset/host-reads.ts): a definition marked hostRead is
// answered by the page through GET /read, never through /execute.
describe('host reads', () => {
  const defs: AgentToolDefinition[] = [
    { name: 'read_scaffold', description: 'x', inputSchema: { type: 'object' }, hostRead: true },
    { name: 'all_open_issues', description: 'x', inputSchema: { type: 'object' }, hostRead: true },
  ];
  it('runs through hostRead with the tool name and section, never execute', async () => {
    const hostRead = vi.fn(async (name: string, s?: string) => `${name}:${s ?? 'all'}`);
    const d = deps({ hostRead });
    const tools = buildPageTools(defs, d);
    expect(await tool(tools, 'read_scaffold').execute({ section: 'build' })).toBe('read_scaffold:build');
    expect(await tool(tools, 'all_open_issues').execute({})).toBe('all_open_issues:all');
    expect(d.execute).not.toHaveBeenCalled();
    expect(tool(tools, 'all_open_issues').completedDescription).toBe('Listed the open Issues');
  });
  it('refuses a non-string section, and a page with no host read', async () => {
    const tools = buildPageTools(defs, deps({ hostRead: vi.fn(async () => 'x') }));
    expect(await tool(tools, 'read_scaffold').execute({ section: 42 })).toMatch(/^Error:/);
    expect(await tool(buildPageTools(defs, deps()), 'read_scaffold').execute({})).toMatch(/not available/);
  });
});

describe('the page-tool set is exactly what the server served for the mode', () => {
  it('one page tool per definition, no more, no fewer', () => {
    tagAc(AC(25));
    expect(buildPageTools(DEFS, deps()).map((t) => t.name)).toEqual(DEFS.map((d) => d.name));
  });

  it('host tools carry the Mindset contract, not the legacy display-only wording', () => {
    tagAc(AC(25));
    const tools = buildPageTools(DEFS, deps());
    expect(tool(tools, 'render_confirmation').description).toMatch(/Returns "confirmed" or "cancelled"/);
    expect(tool(tools, 'get_doc').description).toBe('Read a doc');
  });
});

describe('Memex data tools go to the server as the user', () => {
  it('passes the call through unchanged', async () => {
    tagAc(AC(20));
    const d = deps();
    const result = await tool(buildPageTools(DEFS, d), 'section').execute({ ref: 'x', content: 'y' });
    expect(result).toBe('ran section');
    expect(d.execute).toHaveBeenCalledWith('section', { ref: 'x', content: 'y' });
  });

  it('refuses non-object arguments without calling the server', async () => {
    tagAc(AC(20));
    const d = deps();
    const result = await tool(buildPageTools(DEFS, d), 'get_doc').execute([] as unknown as Record<string, unknown>);
    expect(result).toMatch(/^Error:/);
    expect(d.execute).not.toHaveBeenCalled();
  });
});

describe('render_confirmation — propose, then confirm', () => {
  it('resolves only with the user\'s answer: confirmed or cancelled', async () => {
    tagAc(AC(13));
    let answer!: (ok: boolean) => void;
    const d = deps({ confirm: vi.fn(() => new Promise<boolean>((r) => (answer = r))) });
    const pending = tool(buildPageTools(DEFS, d), 'render_confirmation').execute({ message: 'Rename the Spec?' });
    let settled = false;
    void Promise.resolve(pending).then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBe(false);
    answer(false);
    expect(await pending).toBe('cancelled');
    expect(d.confirm).toHaveBeenCalledWith({ message: 'Rename the Spec?', confirmLabel: undefined, cancelLabel: undefined });
  });

  it('confirmed only on Confirm, and an empty message is refused without a dialog', async () => {
    tagAc(AC(13));
    const d = deps();
    const t = tool(buildPageTools(DEFS, d), 'render_confirmation');
    expect(await t.execute({ message: 'Go?' })).toBe('confirmed');
    expect(await t.execute({ message: '' })).toMatch(/^Error:/);
    expect(d.confirm).toHaveBeenCalledTimes(1);
  });
});

describe('render_navigate', () => {
  it('moves the surface and answers navigated', async () => {
    tagAc(AC(14));
    const d = deps();
    expect(await tool(buildPageTools(DEFS, d), 'render_navigate').execute({ surface: 'spec', ref: 'dec-3' })).toBe('navigated');
    expect(d.navigate).toHaveBeenCalledWith(expect.objectContaining({ surface: 'spec', ref: 'dec-3' }));
  });

  it('returns an error string — never throws — for a bad surface, a missing ref or an oversized ref', async () => {
    tagAc(AC(14));
    const d = deps();
    const t = tool(buildPageTools(DEFS, d), 'render_navigate');
    expect(await t.execute({ surface: 'elsewhere' })).toMatch(/^Error:/);
    expect(await t.execute({ surface: 'spec' })).toMatch(/^Error:.*needs a `ref`/);
    expect(await t.execute({ surface: 'spec', ref: 'x'.repeat(500) })).toMatch(/^Error:/);
    expect(d.navigate).not.toHaveBeenCalled();
  });

  it('drops a scaffold phase that is not a phase', async () => {
    tagAc(AC(14));
    const d = deps();
    await tool(buildPageTools(DEFS, d), 'render_navigate').execute({ surface: 'scaffold', phase: 'rm -rf', transition: 'draft' });
    expect(d.navigate).toHaveBeenCalledWith(expect.objectContaining({ phase: undefined, transition: undefined }));
  });
});

describe('render_handoff', () => {
  it('opens the copy dialog with the prompt, and refuses a handoff with no prompt', async () => {
    tagAc(AC(25));
    const d = deps();
    const t = tool(buildPageTools(DEFS, d), 'render_handoff');
    expect(await t.execute({ target: 'coding agent', prompt: 'Build t-3', reason: 'code work' })).toBe('shown');
    expect(d.handoff).toHaveBeenCalledWith({ target: 'coding agent', prompt: 'Build t-3', reason: 'code work' });
    expect(await t.execute({ target: 'coding agent' })).toMatch(/^Error:/);
  });
});
