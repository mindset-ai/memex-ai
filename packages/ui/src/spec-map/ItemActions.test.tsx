import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';

// spec-578 t-6 — what a reader can do from the map's detail panel.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

const api = vi.hoisted(() => ({
  resolveDecisionApi: vi.fn(async () => ({})),
  acceptAc: vi.fn(async () => {}),
  unacceptAc: vi.fn(async () => {}),
  updateIssueStatusApi: vi.fn(async () => ({})),
  convertIssueToTaskApi: vi.fn(async () => ({})),
}));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...api }));
const chat = vi.hoisted(() => ({ addContextChip: vi.fn(), sendMessage: vi.fn() }));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));

import { ItemActions } from './ItemActions';
import { decisionChip, issueChip, taskChip } from '../components/specItemActions';

const openDec = {
  id: 'd1', seq: 1, title: 'Granularity', status: 'open', chosenOptionIndex: null,
  options: [{ label: 'Per invoice' }, { label: 'Per line item' }],
} as unknown as Decision;
const resolvedDec = { ...openDec, id: 'd2', seq: 2, status: 'resolved', chosenOptionIndex: 0 } as unknown as Decision;
const candidateDec = { ...openDec, id: 'd3', seq: 3, status: 'candidate' } as unknown as Decision;
const rejectedDec = { ...openDec, id: 'd4', seq: 4, status: 'rejected' } as unknown as Decision;
const acRow = { ac: { id: 'a1', seq: 1, status: 'active', acceptedAt: null }, verificationState: 'untested' } as unknown as AcWithVerification;
const acceptedRow = { ac: { id: 'a2', seq: 2, status: 'active', acceptedAt: '2026-10-01' }, verificationState: 'accepted' } as unknown as AcWithVerification;
const openIssue = { id: 'i1', seq: 1, title: 'Crash', status: 'open' } as Issue;
const doneIssue = { ...openIssue, id: 'i2', seq: 2, status: 'resolved' } as Issue;
const aTask = { id: 't1', seq: 1, title: 'Build it', status: 'in_progress' } as Task;

type Target = Parameters<typeof ItemActions>[0]['target'];
function show(target: Target, { canWrite = true, phase = 'build' as const } = {}) {
  const onChanged = vi.fn();
  render(<ItemActions target={target} canWrite={canWrite} phase={phase} onChanged={onChanged} />);
  return onChanged;
}

/** Every interactive control in the actions area, by testid. */
const controls = () =>
  [...document.querySelectorAll('[data-testid="item-actions"] button, [data-testid="item-actions"] input')].map(
    (el) => el.getAttribute('data-testid') ?? '(no testid)',
  );

describe('spec-578 ac-41: the controls each item offers a writer', () => {
  const cases: [string, Target, string[]][] = [
    ['open decision', { kind: 'decision', decision: openDec }, ['open-option-0', 'open-option-1']],
    ['resolved decision', { kind: 'decision', decision: resolvedDec }, ['resolved-option-0', 'resolved-option-1']],
    ['AC', { kind: 'ac', row: acRow }, ['ac-accept-button']],
    ['accepted AC', { kind: 'ac', row: acceptedRow }, ['ac-unaccept-button']],
    ['open issue', { kind: 'issue', issue: openIssue }, ['issue-convert', 'issue-resolve', 'issue-wontfix']],
    ['dealt-with issue', { kind: 'issue', issue: doneIssue }, []],
    ['task', { kind: 'task', task: aTask }, []],
  ];
  for (const [name, target, expected] of cases) {
    it(`${name}: ${expected.join(', ') || 'no action'}`, () => {
      tagAc(`${AC}/ac-41`);
      show(target);
      expect(controls().filter((c) => c !== 'focus-chat').sort()).toEqual([...expected].sort());
    });
  }

  it('Convert to Task is a build-only action', () => {
    tagAc(`${AC}/ac-41`);
    show({ kind: 'issue', issue: openIssue }, { phase: 'verify' });
    expect(controls()).not.toContain('issue-convert');
  });

  it('a read-only reader is offered no action', () => {
    tagAc(`${AC}/ac-41`);
    for (const target of [
      { kind: 'decision', decision: openDec },
      { kind: 'ac', row: acRow },
      { kind: 'issue', issue: openIssue },
    ] as Target[]) {
      const { unmount } = render(<ItemActions target={target} canWrite={false} phase="build" onChanged={vi.fn()} />);
      expect(controls().filter((c) => c !== 'focus-chat')).toEqual([]);
      unmount();
    }
  });
});

// WHEN each control is offered, by item state and write access (spec-645 dec-2: write
// access is the one permission level). (#756 review: candidates and rejected decisions
// must not get live radios.)
describe('spec-578 ac-41: each control is offered under its conditions', () => {
  const rows: [string, Target, { canWrite: boolean; phase?: 'build' | 'verify' }, string[]][] = [
    ['open decision, writer', { kind: 'decision', decision: openDec }, { canWrite: true }, ['open-option-0', 'open-option-1']],
    ['open decision, reader', { kind: 'decision', decision: openDec }, { canWrite: false }, []],
    ['resolved decision, writer', { kind: 'decision', decision: resolvedDec }, { canWrite: true }, ['resolved-option-0', 'resolved-option-1']],
    ['resolved decision, reader', { kind: 'decision', decision: resolvedDec }, { canWrite: false }, []],
    // spec-247 dec-6: candidates are view-only on the web; rejected ones are history.
    ['candidate decision, writer', { kind: 'decision', decision: candidateDec }, { canWrite: true }, []],
    ['rejected decision, writer', { kind: 'decision', decision: rejectedDec }, { canWrite: true }, []],
    ['open issue, writer, build', { kind: 'issue', issue: openIssue }, { canWrite: true, phase: 'build' }, ['issue-convert', 'issue-resolve', 'issue-wontfix']],
    ['open issue, writer, verify', { kind: 'issue', issue: openIssue }, { canWrite: true, phase: 'verify' }, ['issue-resolve', 'issue-wontfix']],
    ['open issue, reader', { kind: 'issue', issue: openIssue }, { canWrite: false }, []],
    ['dealt-with issue, writer', { kind: 'issue', issue: doneIssue }, { canWrite: true }, []],
    ['task, writer', { kind: 'task', task: aTask }, { canWrite: true }, []],
    ['AC, writer', { kind: 'ac', row: acRow }, { canWrite: true }, ['ac-accept-button']],
    ['accepted AC, writer', { kind: 'ac', row: acceptedRow }, { canWrite: true }, ['ac-unaccept-button']],
    ['AC, read-only', { kind: 'ac', row: acRow }, { canWrite: false }, []],
  ];
  for (const [name, target, { canWrite, phase = 'build' }, expected] of rows) {
    it(`${name}: ${expected.join(', ') || 'nothing'}`, () => {
      tagAc(`${AC}/ac-41`);
      tagAc('mindset-prod/memex-building-itself/specs/spec-645/acs/ac-8');
      render(<ItemActions target={target} canWrite={canWrite} phase={phase} onChanged={vi.fn()} />);
      expect(controls().filter((c) => c !== 'focus-chat').sort()).toEqual([...expected].sort());
    });
  }
});

describe('spec-578 ac-20: every action calls its API, then refreshes', () => {
  it('choosing an option resolves through resolveDecisionApi(id, undefined, index)', async () => {
    tagAc(`${AC}/ac-20`);
    const onChanged = show({ kind: 'decision', decision: openDec });
    fireEvent.click(screen.getByTestId('open-option-1'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.resolveDecisionApi).toHaveBeenCalledWith('d1', undefined, 1);
  });

  it('accepting and un-accepting an AC call acceptAc / unacceptAc', async () => {
    tagAc(`${AC}/ac-20`);
    show({ kind: 'ac', row: acRow });
    fireEvent.click(screen.getByTestId('ac-accept-button'));
    await waitFor(() => expect(api.acceptAc).toHaveBeenCalledWith('a1'));
    document.body.innerHTML = '';
    show({ kind: 'ac', row: acceptedRow });
    fireEvent.click(screen.getByTestId('ac-unaccept-button'));
    await waitFor(() => expect(api.unacceptAc).toHaveBeenCalledWith('a2'));
  });

  it('resolve, won\'t fix and convert call the issue APIs', async () => {
    tagAc(`${AC}/ac-20`);
    show({ kind: 'issue', issue: openIssue });
    fireEvent.click(screen.getByTestId('issue-resolve'));
    await waitFor(() => expect(api.updateIssueStatusApi).toHaveBeenCalledWith('i1', 'resolved'));
    fireEvent.click(screen.getByTestId('issue-wontfix'));
    await waitFor(() => expect(api.updateIssueStatusApi).toHaveBeenCalledWith('i1', 'wont_fix'));
    fireEvent.click(screen.getByTestId('issue-convert'));
    await waitFor(() => expect(api.convertIssueToTaskApi).toHaveBeenCalledWith('i1'));
  });
});

describe('spec-578 ac-21: focus chat on resolved decisions, tasks and issues', () => {
  it('resolved decisions, tasks and issues add the same chip as the panels, and send nothing', () => {
    tagAc(`${AC}/ac-21`);
    for (const [target, chip] of [
      [{ kind: 'decision', decision: resolvedDec }, decisionChip(resolvedDec)],
      [{ kind: 'task', task: aTask }, taskChip(aTask)],
      [{ kind: 'issue', issue: openIssue }, issueChip(openIssue)],
    ] as [Target, ReturnType<typeof taskChip>][]) {
      const { unmount } = render(<ItemActions target={target} canWrite phase="build" onChanged={vi.fn()} />);
      fireEvent.click(screen.getByTestId('focus-chat'));
      expect(chat.addContextChip).toHaveBeenLastCalledWith(chip);
      unmount();
    }
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });

  it('is not offered on ACs or open decisions', () => {
    tagAc(`${AC}/ac-21`);
    show({ kind: 'ac', row: acRow });
    expect(screen.queryByTestId('focus-chat')).toBeNull();
    document.body.innerHTML = '';
    show({ kind: 'decision', decision: openDec });
    expect(screen.queryByTestId('focus-chat')).toBeNull();
  });
});

describe('spec-578 ac-22: the human action is labelled beside the test-derived state', () => {
  it('an AC says its state comes from the coding agent\'s tests and the button is the human action', () => {
    tagAc(`${AC}/ac-22`);
    show({ kind: 'ac', row: acRow });
    expect(screen.getByText(/set by tests from your coding agent/i)).toBeInTheDocument();
    expect(screen.getByTestId('ac-accept-button')).toHaveAttribute('title', expect.stringMatching(/^Human action/));
  });
});

describe('spec-578 ac-52: "What you can do here" wears the prototype\'s actions box (t-14)', () => {
  it('Focus chat is the dashed act button with its icon, followed by what it does', () => {
    tagAc(`${AC}/ac-52`);
    show({ kind: 'issue', issue: openIssue });
    const focus = screen.getByTestId('focus-chat');
    expect(focus).toHaveClass('verify-chip', 'act-focus');
    expect(focus.querySelector('svg')).not.toBeNull();
    expect(screen.getByText('Adds this item to the assistant as context. It sends nothing.')).toBeInTheDocument();
  });

  it('the issue actions are act buttons, Resolve the filled one', () => {
    tagAc(`${AC}/ac-52`);
    show({ kind: 'issue', issue: openIssue });
    for (const id of ['issue-convert', 'issue-resolve', 'issue-wontfix']) expect(screen.getByTestId(id)).toHaveClass('verify-chip');
    expect(screen.getByTestId('issue-resolve')).toHaveClass('verify-chip-primary');
    expect(screen.getByTestId('issue-wontfix')).not.toHaveClass('verify-chip-primary');
  });
});

describe('spec-247 ac-21: a candidate decision says where it is reviewed', () => {
  it('shows the coding-agent handoff for a candidate, and nothing for an open decision', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-247/acs/ac-21');
    const handoff = { context: { namespace: 'ns', memex: 'mx', handle: 'spec-7', title: 'A Spec', url: 'https://x/ns/mx/specs/spec-7' }, orgBlocks: [] };
    const { unmount } = render(<ItemActions target={{ kind: 'decision', decision: candidateDec }} canWrite phase="specify" onChanged={vi.fn()} handoff={handoff} />);
    const marker = screen.getByTestId('candidate-mcp-marker');
    expect(marker).toHaveTextContent(/Review the candidate decisions/);
    expect(marker).toHaveTextContent(/not in the browser/i);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    unmount();
    render(<ItemActions target={{ kind: 'decision', decision: openDec }} canWrite phase="specify" onChanged={vi.fn()} handoff={handoff} />);
    expect(screen.queryByTestId('candidate-mcp-marker')).toBeNull();
  });
});
