// spec-590 t-16 — the need's references (dec-5, c-30).
//
//   ac-17  a reference is {kind, label, url, note?}; label and note are plain text, never
//          rendered as markdown or HTML; links are http(s) only, open in a new tab with
//          rel="noopener noreferrer"; label ≤ 200, note ≤ 1,000, at most 50 — the server
//          checks them, and its refusals show inline on the add row (t-33).
//   ac-2   the need is written in sections with references.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneReference } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({ updateMilestone: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneReferences } from './MilestoneReferences';

const ADD_REFERENCE = '+ Add a reference: a Claude artifact, a Markdown file, a doc or a link';
import { ApiError } from '../../../../../api/errors';

const ref = (label: string, url: string, note?: string): MilestoneReference => ({
  kind: 'link',
  label,
  url,
  ...(note ? { note } : {}),
});

function renderRefs(references: MilestoneReference[] = [], canWrite = true, onChanged = vi.fn()) {
  render(<MilestoneReferences handle="ms-4" references={references} revision={0} canWrite={canWrite} onChanged={onChanged} />);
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
    const add = screen.getByRole('button', { name: ADD_REFERENCE });
    expect(add.className).toContain('text-accent');
  });
});

describe('adding a reference by pasting a link, inline (t-33)', () => {
  const OK = { id: 'id-4', handle: 'ms-4', title: 'T', changed: ['references'] };

  async function openRow(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: ADD_REFERENCE }));
    return screen.getByTestId('milestone-reference-new');
  }

  it('opens one inline row with the link field focused, and no dialog (ac-2)', async () => {
    tagAc(AC(2));
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs([ref('Earlier', 'https://example.test/earlier')]);
    const row = await openRow(user);
    const field = within(row).getByLabelText('Link');
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('placeholder', 'Paste a link');
    expect(screen.queryByRole('dialog')).toBeNull();
    // The row sits at the end of the list, after the existing reference.
    const items = within(screen.getByTestId('milestone-references')).getAllByRole('listitem');
    expect(items[items.length - 1]).toBe(row);
    // While the row is open, the add link is not offered a second time.
    expect(screen.queryByRole('button', { name: ADD_REFERENCE })).toBeNull();
  });

  it('pre-fills the kind and the label from a pasted link, and saves it with Enter (ac-17)', async () => {
    tagAc(AC(17));
    tagAc(AC(2));
    api.updateMilestone.mockResolvedValueOnce(OK);
    const existing = ref('Earlier', 'https://example.test/earlier');
    const user = userEvent.setup();
    const { onChanged } = renderRefs([existing]);
    const row = await openRow(user);
    const doc = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit';
    await user.click(within(row).getByLabelText('Link'));
    await user.paste(doc);

    expect(within(row).getByRole('button', { name: 'Kind: document, change' })).toHaveTextContent('Document');
    const label = within(row).getByLabelText('Label');
    expect(label).toHaveValue('Google Doc');
    expect(label).toHaveAttribute('placeholder', 'Label');
    // A screen reader hears what the paste filled in.
    expect(within(row).getByRole('status')).toHaveTextContent('Document · Google Doc');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', {
        expectedRevision: 0,
      references: [existing, { kind: 'document', label: 'Google Doc', url: doc }],
    });
    expect(screen.queryByTestId('milestone-reference-new')).toBeNull();
    expect(screen.getByRole('button', { name: ADD_REFERENCE })).toHaveFocus();
  });

  it('keeps a label edited in place, and saves with the Add button (ac-17)', async () => {
    tagAc(AC(17));
    api.updateMilestone.mockResolvedValueOnce(OK);
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/lantern/depot-survey');
    const label = within(row).getByLabelText('Label');
    expect(label).toHaveValue('depot-survey');
    await user.clear(label);
    await user.type(label, 'Depot survey notes');
    // A later change to the link leaves the person's label alone.
    await user.type(within(row).getByLabelText('Link'), '-2');
    expect(label).toHaveValue('Depot survey notes');
    await user.click(within(row).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', {
        expectedRevision: 0,
        references: [{ kind: 'link', label: 'Depot survey notes', url: 'https://example.test/lantern/depot-survey-2' }],
      }),
    );
  });

  it('changes the kind from the chip, a real button (ac-17)', async () => {
    tagAc(AC(17));
    api.updateMilestone.mockResolvedValueOnce(OK);
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.click(within(row).getByLabelText('Link'));
    await user.paste('https://example.test/research');
    const chip = within(row).getByRole('button', { name: 'Kind: link, change' });
    await user.click(chip);
    const menu = within(row).getByRole('menu', { name: 'Kind' });
    expect(within(menu).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual([
      'Claude artifact',
      'Markdown file',
      'Document',
      'Link',
    ]);
    expect(within(menu).getByRole('menuitemradio', { name: 'Link' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(menu).getByRole('menuitemradio', { name: 'Claude artifact' }));
    expect(within(row).queryByRole('menu')).toBeNull();
    expect(within(row).getByRole('button', { name: 'Kind: Claude artifact, change' })).toHaveFocus();
    // A chosen kind stays chosen when the link changes.
    await user.type(within(row).getByLabelText('Link'), '.md');
    expect(within(row).getByRole('button', { name: 'Kind: Claude artifact, change' })).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Add' }));
    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', {
        expectedRevision: 0,
        references: [{ kind: 'claude_artifact', label: 'research', url: 'https://example.test/research.md' }],
      }),
    );
  });

  it('picks a kind from the keyboard, and Esc closes the menu without discarding the row (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.click(within(row).getByLabelText('Link'));
    await user.paste('https://example.test/research');
    within(row).getByRole('button', { name: 'Kind: link, change' }).focus();
    await user.keyboard('{Enter}');
    // Focus starts on the kind already chosen.
    expect(within(row).getByRole('menuitemradio', { name: 'Link' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(within(row).queryByRole('menu')).toBeNull();
    expect(screen.getByTestId('milestone-reference-new')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Kind: link, change' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.keyboard('{ArrowUp}');
    expect(within(row).getByRole('menuitemradio', { name: 'Document' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(within(row).getByRole('button', { name: 'Kind: document, change' })).toHaveFocus();
    expect(api.updateMilestone).not.toHaveBeenCalled();
  });

  it('adds a note from the collapsed "+ Add a note" link (ac-17)', async () => {
    tagAc(AC(17));
    tagAc(AC(2));
    api.updateMilestone.mockResolvedValueOnce(OK);
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.click(within(row).getByLabelText('Link'));
    await user.paste('https://example.test/proto');
    expect(within(row).queryByLabelText('Note')).toBeNull();
    await user.click(within(row).getByRole('button', { name: '+ Add a note' }));
    const note = within(row).getByLabelText('Note');
    expect(note).toHaveFocus();
    await user.type(note, 'Story one.{Enter}');
    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', {
        expectedRevision: 0,
        references: [{ kind: 'link', label: 'proto', url: 'https://example.test/proto', note: 'Story one.' }],
      }),
    );
  });

  it("shows the server's refusal inline on the row, keeping what was typed (ac-17)", async () => {
    tagAc(AC(17));
    api.updateMilestone
      .mockRejectedValueOnce(new ApiError(400, 'Reference 1: only http and https links are accepted'))
      .mockResolvedValueOnce(OK);
    const user = userEvent.setup();
    const { onChanged } = renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'ftp://example.test/notes{Enter}');

    // The row is the reference's own place: no "Reference 1:" prefix, and a capital.
    expect(await within(row).findByRole('alert')).toHaveTextContent(/^Only http and https links are accepted$/);
    expect(within(row).getByLabelText('Link')).toHaveValue('ftp://example.test/notes');
    expect(within(row).getByLabelText('Link')).toHaveAttribute('aria-invalid', 'true');
    expect(within(row).getByLabelText('Link')).toHaveAccessibleDescription('Only http and https links are accepted');
    expect(within(row).getByLabelText('Label')).not.toHaveAttribute('aria-invalid');
    expect(onChanged).not.toHaveBeenCalled();

    // Editing clears the refusal.
    await user.clear(within(row).getByLabelText('Link'));
    expect(within(row).queryByRole('alert')).toBeNull();
    expect(within(row).getByLabelText('Link')).not.toHaveAttribute('aria-invalid');
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/notes{Enter}');
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('marks only the field a refusal is about: the label, or the note (ac-17)', async () => {
    tagAc(AC(17));
    api.updateMilestone
      .mockRejectedValueOnce(new ApiError(400, 'Reference 1: the label cannot be empty'))
      .mockRejectedValueOnce(new ApiError(400, 'Reference 1: the note must be at most 1,000 characters'));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/notes');
    await user.clear(within(row).getByLabelText('Label'));
    await user.type(within(row).getByLabelText('Link'), '{Enter}');
    expect(await within(row).findByRole('alert')).toHaveTextContent(/^The label cannot be empty$/);
    expect(within(row).getByLabelText('Label')).toHaveAttribute('aria-invalid', 'true');
    expect(within(row).getByLabelText('Link')).not.toHaveAttribute('aria-invalid');

    await user.type(within(row).getByLabelText('Label'), 'Notes');
    await user.click(within(row).getByRole('button', { name: '+ Add a note' }));
    await user.type(within(row).getByLabelText('Note'), 'y{Enter}');
    expect(await within(row).findByRole('alert')).toHaveTextContent(/^The note must be at most 1,000 characters$/);
    expect(within(row).getByLabelText('Note')).toHaveAttribute('aria-invalid', 'true');
    expect(within(row).getByLabelText('Label')).not.toHaveAttribute('aria-invalid');
  });

  it('guesses afresh once the link is cleared, even after a kind was chosen or the label edited (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    const link = within(row).getByLabelText('Link');
    await user.type(link, 'https://example.test/first');
    await user.click(within(row).getByRole('button', { name: 'Kind: link, change' }));
    await user.click(within(row).getByRole('menuitemradio', { name: 'Document' }));
    await user.clear(within(row).getByLabelText('Label'));
    await user.type(within(row).getByLabelText('Label'), 'Mine');
    await user.clear(link);
    await user.click(link);
    await user.paste('https://example.test/notes/PLAN.md');
    expect(within(row).getByRole('button', { name: 'Kind: markdown file, change' })).toBeInTheDocument();
    expect(within(row).getByLabelText('Label')).toHaveValue('PLAN');
  });

  it('a label cleared by hand is filled again from the next link (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/first');
    await user.clear(within(row).getByLabelText('Label'));
    await user.type(within(row).getByLabelText('Link'), '-draft');
    expect(within(row).getByLabelText('Label')).toHaveValue('first-draft');
  });

  it('Esc and Cancel wait while the add is in flight, so its refusal is still shown (ac-17)', async () => {
    tagAc(AC(17));
    let reject: (e: unknown) => void = () => {};
    api.updateMilestone.mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/notes{Enter}');
    expect(within(row).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('milestone-reference-new')).toBe(row);
    reject(new ApiError(400, 'Reference 1: the label must be plain text'));
    expect(await within(row).findByRole('alert')).toHaveTextContent('The label must be plain text');
    expect(within(row).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('Esc while the add is in flight does not lose the save: the row closes when it lands (ac-17)', async () => {
    tagAc(AC(17));
    let resolve: (v: unknown) => void = () => {};
    api.updateMilestone.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    const { onChanged } = renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/notes{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('milestone-reference-new')).toBe(row);
    resolve(OK);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    // The row closes and focus moves in the commit after onChanged fires; under
    // full-suite load that can be a tick later, so wait for the end state.
    await waitFor(() => expect(screen.queryByTestId('milestone-reference-new')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: ADD_REFERENCE })).toHaveFocus());
  });

  it('Esc discards the row, writes nothing and gives focus back to the add link (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/notes');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('milestone-reference-new')).toBeNull();
    expect(api.updateMilestone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: ADD_REFERENCE })).toHaveFocus();
  });

  it('Cancel discards the row too (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/notes');
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('milestone-reference-new')).toBeNull();
    expect(api.updateMilestone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: ADD_REFERENCE })).toHaveFocus();
  });

  it('offers no Add until a link is pasted (ac-17)', async () => {
    tagAc(AC(17));
    const user = userEvent.setup();
    renderRefs();
    const row = await openRow(user);
    expect(within(row).getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(api.updateMilestone).not.toHaveBeenCalled();
  });

  it('holds one write at a time: while the add is in flight, nothing else writes (ac-17)', async () => {
    tagAc(AC(17));
    let resolve: (v: unknown) => void = () => {};
    api.updateMilestone.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    renderRefs([ref('Alpha', 'https://example.test/a')]);
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/b{Enter}');
    expect(within(row).getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove reference Alpha' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(api.updateMilestone).toHaveBeenCalledTimes(1);
    resolve(OK);
    await waitFor(() => expect(screen.queryByTestId('milestone-reference-new')).toBeNull());
  });

  it('after the save that reaches 50, focus goes to the line saying why there is no add (ac-17)', async () => {
    tagAc(AC(17));
    api.updateMilestone.mockResolvedValueOnce(OK);
    const user = userEvent.setup();
    renderRefs(Array.from({ length: 49 }, (_, i) => ref(`R${i}`, `https://example.test/${i}`)));
    const row = await openRow(user);
    await user.type(within(row).getByLabelText('Link'), 'https://example.test/fiftieth{Enter}');
    await waitFor(() => expect(screen.queryByTestId('milestone-reference-new')).toBeNull());
    expect(screen.queryByRole('button', { name: ADD_REFERENCE })).toBeNull();
    expect(screen.getByText(/at most 50 references/)).toHaveFocus();
  });
});

describe('removing and the cap', () => {
  it('two quick removes each build on the last list written, never on stale props (ac-17)', async () => {
    tagAc(AC(17));
    tagAc(AC(2));
    let resolveFirst: (v: unknown) => void = () => {};
    api.updateMilestone
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'T', changed: ['references'], revision: 2 });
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
    resolveFirst({ id: 'id-4', handle: 'ms-4', title: 'T', changed: ['references'], revision: 1 });
    await waitFor(() => expect(screen.queryByText('Alpha')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Remove reference Bravo' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(2));
    // spec-603: the second write builds on the revision the first one returned.
    expect(api.updateMilestone).toHaveBeenNthCalledWith(1, 'ms-4', { references: [b, c], expectedRevision: 0 });
    expect(api.updateMilestone).toHaveBeenNthCalledWith(2, 'ms-4', { references: [c], expectedRevision: 1 });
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
