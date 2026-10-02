import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import decisionPanelSource from '../components/DecisionPanel.tsx?raw';
import acPanelSource from '../components/AcPanel.tsx?raw';
import issuePanelSource from '../components/IssuePanel.tsx?raw';
import taskPanelSource from '../components/TaskPanel.tsx?raw';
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
function show(target: Target, { canEdit = true, canWrite = true, phase = 'build' as const } = {}) {
  const onChanged = vi.fn();
  render(<ItemActions target={target} canEdit={canEdit} canWrite={canWrite} phase={phase} onChanged={onChanged} />);
  return onChanged;
}

/** Every interactive control in the actions area, by testid. */
const controls = () =>
  [...document.querySelectorAll('[data-testid="item-actions"] button, [data-testid="item-actions"] input')].map(
    (el) => el.getAttribute('data-testid') ?? '(no testid)',
  );

/** The tabbed page has this control: the same testid literal, or its `${idx}` template. */
const tabbedHas = (source: string, testid: string) =>
  /-\d+$/.test(testid)
    ? source.includes(`${testid.replace(/\d+$/, '')}\${idx}`)
    : source.includes(`data-testid="${testid}"`) || source.includes(`'${testid}'`);

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockClear());
  chat.addContextChip.mockClear();
  chat.sendMessage.mockClear();
});

describe('spec-578 ac-41: every control on the map has a tabbed counterpart (testid guard)', () => {
  const cases: [string, Target, string, string[]][] = [
    ['open decision', { kind: 'decision', decision: openDec }, decisionPanelSource, ['open-option-0', 'open-option-1']],
    ['resolved decision', { kind: 'decision', decision: resolvedDec }, decisionPanelSource, ['resolved-option-0', 'resolved-option-1']],
    ['AC', { kind: 'ac', row: acRow }, acPanelSource, ['ac-accept-button']],
    ['accepted AC', { kind: 'ac', row: acceptedRow }, acPanelSource, ['ac-unaccept-button']],
    ['open issue', { kind: 'issue', issue: openIssue }, issuePanelSource, ['issue-convert', 'issue-resolve', 'issue-wontfix']],
    ['dealt-with issue', { kind: 'issue', issue: doneIssue }, issuePanelSource, []],
    ['task', { kind: 'task', task: aTask }, taskPanelSource, []],
  ];
  for (const [name, target, source, expected] of cases) {
    it(`${name}: ${expected.join(', ') || 'no action'} — and every one exists on the tabbed page`, () => {
      tagAc(`${AC}/ac-41`);
      show(target);
      const got = controls().filter((c) => c !== 'focus-chat');
      expect(got.sort()).toEqual([...expected].sort());
      for (const c of got) expect(tabbedHas(source, c), `${c} has no tabbed counterpart`).toBe(true);
    });
  }

  it('Convert to Task is a build-only action, as on the tabbed page', () => {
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
      const { unmount } = render(<ItemActions target={target} canEdit={false} canWrite={false} phase="build" onChanged={vi.fn()} />);
      expect(controls().filter((c) => c !== 'focus-chat')).toEqual([]);
      unmount();
    }
  });
});

// The testid guard above proves each control EXISTS on the tabbed page; this table pins
// WHEN it is offered — the tabbed page's conditions, by item state and reader role.
// (#756 review: candidates and rejected decisions passed the testid guard with live radios.)
describe('spec-578 ac-41: each control is offered under the tabbed page\'s conditions', () => {
  // canEdit = write access AND the editor posture; canWrite = write access (any posture).
  const rows: [string, Target, { canEdit: boolean; canWrite?: boolean; phase?: 'build' | 'verify' }, string[]][] = [
    ['open decision, editor', { kind: 'decision', decision: openDec }, { canEdit: true }, ['open-option-0', 'open-option-1']],
    ['open decision, reader', { kind: 'decision', decision: openDec }, { canEdit: false }, []],
    ['resolved decision, editor', { kind: 'decision', decision: resolvedDec }, { canEdit: true }, ['resolved-option-0', 'resolved-option-1']],
    ['resolved decision, reader', { kind: 'decision', decision: resolvedDec }, { canEdit: false }, []],
    // spec-247 dec-6: candidates are view-only on the web; rejected ones are history.
    ['candidate decision, editor', { kind: 'decision', decision: candidateDec }, { canEdit: true }, []],
    ['rejected decision, editor', { kind: 'decision', decision: rejectedDec }, { canEdit: true }, []],
    ['open issue, editor, build', { kind: 'issue', issue: openIssue }, { canEdit: true, phase: 'build' }, ['issue-convert', 'issue-resolve', 'issue-wontfix']],
    ['open issue, editor, verify', { kind: 'issue', issue: openIssue }, { canEdit: true, phase: 'verify' }, ['issue-resolve', 'issue-wontfix']],
    ['open issue, reader', { kind: 'issue', issue: openIssue }, { canEdit: false }, []],
    ['dealt-with issue, editor', { kind: 'issue', issue: doneIssue }, { canEdit: true }, []],
    ['task, editor', { kind: 'task', task: aTask }, { canEdit: true }, []],
    // AcPanel shows the accept toggle whatever the posture (the server needs only a
    // signed-in writer), so a reviewer accepts from the map too; read-only gets nothing.
    ['AC, editor', { kind: 'ac', row: acRow }, { canEdit: true }, ['ac-accept-button']],
    ['AC, reviewer with write access', { kind: 'ac', row: acRow }, { canEdit: false, canWrite: true }, ['ac-accept-button']],
    ['accepted AC, reviewer with write access', { kind: 'ac', row: acceptedRow }, { canEdit: false, canWrite: true }, ['ac-unaccept-button']],
    ['AC, read-only', { kind: 'ac', row: acRow }, { canEdit: false, canWrite: false }, []],
  ];
  for (const [name, target, { canEdit, canWrite = canEdit, phase = 'build' }, expected] of rows) {
    it(`${name}: ${expected.join(', ') || 'nothing'}`, () => {
      tagAc(`${AC}/ac-41`);
      render(<ItemActions target={target} canEdit={canEdit} canWrite={canWrite} phase={phase} onChanged={vi.fn()} />);
      expect(controls().filter((c) => c !== 'focus-chat').sort()).toEqual([...expected].sort());
    });
  }
});

describe('spec-578 ac-20: every action calls the tabbed page\'s API, then refreshes', () => {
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

describe('spec-578 ac-21: focus chat, where the tabbed page offers it', () => {
  it('resolved decisions, tasks and issues add the same chip as the panels, and send nothing', () => {
    tagAc(`${AC}/ac-21`);
    for (const [target, chip] of [
      [{ kind: 'decision', decision: resolvedDec }, decisionChip(resolvedDec)],
      [{ kind: 'task', task: aTask }, taskChip(aTask)],
      [{ kind: 'issue', issue: openIssue }, issueChip(openIssue)],
    ] as [Target, ReturnType<typeof taskChip>][]) {
      const { unmount } = render(<ItemActions target={target} canEdit canWrite phase="build" onChanged={vi.fn()} />);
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

describe('spec-578 ac-45: "What you can do here" wears the prototype\'s actions box (t-14)', () => {
  it('Focus chat is the dashed act button with its icon, followed by what it does', () => {
    tagAc(`${AC}/ac-45`);
    show({ kind: 'issue', issue: openIssue });
    const focus = screen.getByTestId('focus-chat');
    expect(focus).toHaveClass('verify-chip', 'act-focus');
    expect(focus.querySelector('svg')).not.toBeNull();
    expect(screen.getByText('Adds this item to the assistant as context. It sends nothing.')).toBeInTheDocument();
  });

  it('the issue actions are act buttons, Resolve the filled one', () => {
    tagAc(`${AC}/ac-45`);
    show({ kind: 'issue', issue: openIssue });
    for (const id of ['issue-convert', 'issue-resolve', 'issue-wontfix']) expect(screen.getByTestId(id)).toHaveClass('verify-chip');
    expect(screen.getByTestId('issue-resolve')).toHaveClass('verify-chip-primary');
    expect(screen.getByTestId('issue-wontfix')).not.toHaveClass('verify-chip-primary');
  });
});
