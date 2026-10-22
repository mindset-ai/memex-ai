// spec-590 t-16 — the need's references (dec-5, c-30).
//
//   ac-17  a reference is {kind, label, url, note?}; label and note are plain text, never
//          rendered as markdown or HTML; links are http(s) only, open in a new tab with
//          rel="noopener noreferrer"; label ≤ 200, note ≤ 1,000, at most 50 — the client
//          checks the server's own caps (std-50) and shows the server's refusals.
//   ac-2   the need is written in sections with references.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_REFERENCE_LIMITS } from '@memex/shared';
import type { MilestoneReference } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({ updateMilestone: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { ADD_REFERENCE, MilestoneReferences } from './MilestoneReferences';
import { validateReference } from './referenceForm';
import { ApiError } from '../../../../../api/errors';

const ref = (label: string, url: string, note?: string): MilestoneReference => ({
  kind: 'link',
  label,
  url,
  ...(note ? { note } : {}),
});

function renderRefs(references: MilestoneReference[] = [], canWrite = true, onChanged = vi.fn()) {
  render(<MilestoneReferences handle="ms-4" references={references} canWrite={canWrite} onChanged={onChanged} />);
  return { onChanged };
}

beforeEach(() => {
  api.updateMilestone.mockReset();
});

describe('rendering references as plain text', () => {
  it('shows the label and note as text, never markdown or HTML (ac-17)', () => {
    tagAc(AC(17));
    tagAc(AC(2));
    renderRefs([
      ref('**Bold** <img src=x onerror=alert(1)>', 'https://example.test/research', '[click](javascript:alert(1)) _note_'),
    ]);
    const item = screen.getByTestId('milestone-reference');
    expect(item).toHaveTextContent('**Bold** <img src=x onerror=alert(1)>');
    expect(item).toHaveTextContent('[click](javascript:alert(1)) _note_');
    expect(item.querySelector('img')).toBeNull();
    expect(item.querySelector('strong')).toBeNull();
    expect(item.querySelector('em')).toBeNull();
    // The only link is the stored URL itself.
    const links = within(item).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://example.test/research');
  });

  it('opens a link in a new tab with rel="noopener noreferrer" (ac-17)', () => {
    tagAc(AC(17));
    renderRefs([ref('Research notes', 'https://example.test/notes')]);
    const link = screen.getByRole('link', { name: /Research notes/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('never renders a non-http(s) URL as a link, even if one arrives (ac-17)', () => {
    tagAc(AC(17));
    renderRefs([ref('Sneaky', 'javascript:alert(1)')]);
    const item = screen.getByTestId('milestone-reference');
    expect(within(item).queryByRole('link')).toBeNull();
    expect(item).toHaveTextContent('Sneaky');
  });
});

describe('references as quiet rows (t-30 item 19)', () => {
  it('lists each reference as kind · linked label · note, under the REFERENCES label (ac-2)', () => {
    tagAc(AC(2));
    tagAc(AC(17));
    renderRefs([
      { kind: 'claude_artifact', label: 'Interview synthesis', url: 'https://example.test/a', note: 'Five launch leads' },
    ]);
    const box = screen.getByTestId('milestone-references');
    expect(within(box).getByRole('heading', { name: 'References' })).toBeInTheDocument();
    const row = within(box).getByTestId('milestone-reference');
    expect(within(row).getByTestId('milestone-reference-kind')).toHaveTextContent('Claude artifact');
    expect(within(row).getByRole('link', { name: 'Interview synthesis' })).toBeInTheDocument();
    const note = within(row).getByTestId('milestone-reference-note');
    expect(note).toHaveTextContent('Five launch leads');
    expect(note.className).toContain('text-right');
    // A row, not a card: no border box around it.
    expect(row.className).not.toMatch(/border/);
  });

  it('offers the add as a text link naming what can be referenced (ac-2)', () => {
    tagAc(AC(2));
    renderRefs([]);
    expect(ADD_REFERENCE).toBe('+ Add a reference: a Claude artifact, a Markdown file, a doc or a link');
    const add = screen.getByRole('button', { name: ADD_REFERENCE });
    expect(add.className).toContain('text-accent');
  });
});

describe('client validation mirrors the server (std-50)', () => {
  it('accepts http(s) only (ac-17)', () => {
    tagAc(AC(17));
    const base = { kind: 'link' as const, label: 'Notes', note: '' };
    expect(validateReference({ ...base, url: 'javascript:alert(1)' }, 0).url).toBe('Only http and https links are accepted.');
    expect(validateReference({ ...base, url: 'data:text/html,hi' }, 0).url).toBe('Only http and https links are accepted.');
    expect(validateReference({ ...base, url: 'not a link' }, 0).url).toBeDefined();
    expect(validateReference({ ...base, url: 'https://example.test/a' }, 0)).toEqual({});
  });

  it('caps the label and the note at the shared limits, and the count (ac-17)', () => {
    tagAc(AC(17));
    const url = 'https://example.test/a';
    expect(MILESTONE_REFERENCE_LIMITS.label).toBe(200);
    expect(MILESTONE_REFERENCE_LIMITS.note).toBe(1000);
    expect(validateReference({ kind: 'link', label: 'x'.repeat(201), url, note: '' }, 0).label).toMatch(/200/);
    expect(validateReference({ kind: 'link', label: 'x'.repeat(200), url, note: '' }, 0).label).toBeUndefined();
    expect(validateReference({ kind: 'link', label: 'Notes', url, note: 'y'.repeat(1001) }, 0).note).toMatch(/1,000/);
    expect(validateReference({ kind: 'link', label: '  ', url, note: '' }, 0).label).toBeDefined();
    expect(validateReference({ kind: 'link', label: 'Two\nlines', url, note: '' }, 0).label).toBeDefined();
    expect(validateReference({ kind: 'link', label: 'Notes', url, note: '' }, 50).form).toMatch(/50/);
  });

  it('shows the field errors in the dialog and sends nothing (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    await user.click(screen.getByRole('button', { name: ADD_REFERENCE }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a reference' });
    await user.type(within(dialog).getByLabelText('Label'), 'Notes');
    await user.type(within(dialog).getByLabelText('Link'), 'javascript:alert(1)');
    await user.click(within(dialog).getByRole('button', { name: 'Add reference' }));
    expect(within(dialog).getByText('Only http and https links are accepted.')).toBeInTheDocument();
    expect(api.updateMilestone).not.toHaveBeenCalled();
  });

  it('adds a reference by sending the whole list, and shows a server refusal as returned (ac-17)', async () => {
    tagAc(AC(17));
    tagAc(AC(2));
    const existing = ref('Earlier', 'https://example.test/earlier');
    api.updateMilestone
      .mockRejectedValueOnce(new ApiError(400, 'Reference 2: only http and https links are accepted'))
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'T', changed: ['references'] });
    const user = userEvent.setup();
    const { onChanged } = renderRefs([existing]);

    await user.click(screen.getByRole('button', { name: ADD_REFERENCE }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a reference' });
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'claude_artifact');
    await user.type(within(dialog).getByLabelText('Label'), 'Prototype');
    await user.type(within(dialog).getByLabelText('Link'), 'https://example.test/proto');
    await user.type(within(dialog).getByLabelText('Note (optional)'), 'Story one.');
    await user.click(within(dialog).getByRole('button', { name: 'Add reference' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Reference 2: only http and https links are accepted');
    await user.click(within(dialog).getByRole('button', { name: 'Add reference' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', {
      references: [
        existing,
        { kind: 'claude_artifact', label: 'Prototype', url: 'https://example.test/proto', note: 'Story one.' },
      ],
    });
  });

  it('two quick removes each build on the last list written, never on stale props (ac-17)', async () => {
    tagAc(AC(17));
    tagAc(AC(2));
    let resolveFirst: (v: unknown) => void = () => {};
    api.updateMilestone
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'T', changed: ['references'] });
    const a = ref('Alpha', 'https://example.test/a');
    const b = ref('Bravo', 'https://example.test/b');
    const c = ref('Charlie', 'https://example.test/c');
    const user = userEvent.setup();
    // The page's reload has not landed: the props stay [a, b, c] throughout.
    renderRefs([a, b, c]);

    await user.click(screen.getByRole('button', { name: 'Remove reference Alpha' }));
    // While the first write is in flight, every reference write is held back.
    expect(screen.getByRole('button', { name: 'Remove reference Bravo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: ADD_REFERENCE })).toBeDisabled();
    resolveFirst({ id: 'id-4', handle: 'ms-4', title: 'T', changed: ['references'] });
    await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Remove reference Bravo' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(2));
    expect(api.updateMilestone).toHaveBeenNthCalledWith(1, 'ms-4', { references: [b, c] });
    expect(api.updateMilestone).toHaveBeenNthCalledWith(2, 'ms-4', { references: [c] });
  });

  it('stops offering "+ Add a reference" at 50, saying why (ac-17)', () => {
    tagAc(AC(17));
    renderRefs(Array.from({ length: 50 }, (_, i) => ref(`R${i}`, `https://example.test/${i}`)));
    expect(screen.queryByRole('button', { name: ADD_REFERENCE })).toBeNull();
    expect(screen.getByText(/at most 50 references/)).toBeInTheDocument();
  });

  it('offers no write controls to a read-only visitor', () => {
    tagAc(AC(17));
    renderRefs([ref('Earlier', 'https://example.test/earlier')], false);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
