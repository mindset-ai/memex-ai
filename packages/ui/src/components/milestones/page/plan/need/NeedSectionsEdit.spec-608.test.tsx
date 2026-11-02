// spec-608 t-8 (dec-4) — the need is edited on the page, one section at a time, at every
// stage before Done.
//
//   ac-6   a person who can write edits the need in place, one section at a time; the
//          save goes through the generic section write, and the page reloads so Scope
//          changes and the reasons banner show what the server recorded.
//   ac-11  (the page's part) on a Done milestone the need offers no Edit; a refusal from
//          the server (Done, archived) is shown, never swallowed.
//
// Whether an edit needs a reason is the server's call (t-4's milestone hook): the page
// sends the same write at every stage and asks for nothing, so these tests also prove
// no reason is asked for here. The client itself is proven against a stubbed fetch.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_ARCHIVED_CODE, MILESTONE_DONE_CODE, type MilestoneStage } from '@memex/shared';
import type { MilestoneSection } from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

vi.mock('../../../../ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));
vi.mock('../../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada' } }) }));

const updateNeed = vi.fn();
vi.mock('../../../../../api/milestoneNeed', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../../../api/milestoneNeed')>();
  return { ...real, updateMilestoneNeedSection: (...args: unknown[]) => updateNeed(...args) };
});

import { NeedSections } from './NeedSections';

const section = (seq: number, sectionType: string, title: string, content: string): MilestoneSection => ({
  id: `sec-${seq}`,
  seq,
  position: seq,
  sectionType,
  title,
  description: null,
  content,
});

const SECTIONS = [
  section(1, 'problem', 'Problem space', 'Teams lose track of what shipped.'),
  section(2, 'who', 'Who it’s for', 'Delivery leads.'),
];

const BEFORE_DONE: MilestoneStage[] = ['plan', 'in_progress', 'sign_off'];

function renderNeed(props: Partial<React.ComponentProps<typeof NeedSections>> = {}) {
  const onChanged = vi.fn();
  const view = render(
    <MemoryRouter>
      <NeedSections
        sections={SECTIONS}
        canWrite
        stage="in_progress"
        onChanged={onChanged}
        onAddSection={vi.fn().mockResolvedValue(undefined)}
        {...props}
      />
    </MemoryRouter>,
  );
  return { ...view, onChanged };
}

const editButtons = () => screen.queryAllByRole('button', { name: /^Edit / });

beforeEach(() => {
  updateNeed.mockReset();
});

describe('editing the need in place (dec-4)', () => {
  it.each(BEFORE_DONE)('offers Edit on every section in %s, and the chips stay (ac-6, ac-11)', (stage) => {
    tagAc(AC(6));
    tagAc(AC(11));
    renderNeed({ stage });
    expect(editButtons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Edit Problem space',
      'Edit Who it’s for',
    ]);
    expect(screen.getByTestId('milestone-section-chips')).toBeInTheDocument();
  });

  it('opens in place with the section text, Cancel and Save; Cancel writes nothing (ac-6)', async () => {
    tagAc(AC(6));
    const user = userEvent.setup();
    const { onChanged } = renderNeed();
    await user.click(screen.getByRole('button', { name: 'Edit Who it’s for' }));

    const form = screen.getByRole('form', { name: 'Edit Who it’s for' });
    const box = within(form).getByRole('textbox', { name: 'Who it’s for' });
    expect(box).toHaveValue('Delivery leads.');
    expect(within(form).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    // In place: the form sits where the section was, between its neighbours.
    const need = screen.getByTestId('milestone-need-sections');
    const order = Array.from(need.querySelectorAll('[data-testid^="milestone-need-section-"]')).map((n) =>
      n.getAttribute('data-testid'),
    );
    expect(order).toEqual(['milestone-need-section-sec-1', 'milestone-need-section-sec-2']);
    expect(within(screen.getByTestId('milestone-need-section-sec-2')).getByRole('form')).toBe(form);
    // One section at a time: no other Edit while this one is open.
    expect(editButtons()).toHaveLength(0);

    await user.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form', { name: 'Edit Who it’s for' })).not.toBeInTheDocument();
    expect(screen.getByText('Delivery leads.')).toBeInTheDocument();
    expect(updateNeed).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it.each(BEFORE_DONE)(
    'saves through the section write in %s, asks for no reason, and reloads the milestone (ac-6, ac-11)',
    async (stage) => {
      tagAc(AC(6));
      tagAc(AC(11));
      updateNeed.mockResolvedValue({ id: 'sec-2', content: 'Delivery leads and their managers.' });
      const user = userEvent.setup();
      const { onChanged } = renderNeed({ stage });
      await user.click(screen.getByRole('button', { name: 'Edit Who it’s for' }));
      const form = screen.getByRole('form', { name: 'Edit Who it’s for' });
      // The UI never decides that a reason is needed: there is no reason to give here.
      expect(within(form).queryByRole('textbox', { name: /reason/i })).not.toBeInTheDocument();
      const box = within(form).getByRole('textbox', { name: 'Who it’s for' });
      await user.clear(box);
      await user.type(box, 'Delivery leads and their managers.');
      await user.click(within(form).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
      expect(updateNeed).toHaveBeenCalledTimes(1);
      expect(updateNeed).toHaveBeenCalledWith('sec-2', 'Delivery leads and their managers.');
      expect(screen.queryByRole('form', { name: 'Edit Who it’s for' })).not.toBeInTheDocument();
      // Until the reload lands, the section shows what was saved, not the old text.
      expect(screen.getByText('Delivery leads and their managers.')).toBeInTheDocument();
    },
  );

  it('does not save an edit that changed nothing (ac-6)', async () => {
    tagAc(AC(6));
    const user = userEvent.setup();
    renderNeed();
    await user.click(screen.getByRole('button', { name: 'Edit Problem space' }));
    const form = screen.getByRole('form', { name: 'Edit Problem space' });
    expect(within(form).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('is read-only on a Done milestone: no Edit, no chips (ac-11)', () => {
    tagAc(AC(11));
    renderNeed({ stage: 'done' });
    expect(screen.getByText('Teams lose track of what shipped.')).toBeInTheDocument();
    expect(editButtons()).toHaveLength(0);
    expect(screen.queryByTestId('milestone-section-chips')).not.toBeInTheDocument();
  });

  it('is read-only for a visitor who cannot write (an archived milestone arrives this way) (ac-6)', () => {
    tagAc(AC(6));
    renderNeed({ canWrite: false, stage: 'in_progress' });
    expect(screen.getByText('Delivery leads.')).toBeInTheDocument();
    expect(editButtons()).toHaveLength(0);
  });

  it.each([
    [MILESTONE_DONE_CODE, 409, "ms-4 is Done, so its need can't change. Reopen the milestone to change this."],
    [MILESTONE_ARCHIVED_CODE, 400, 'ms-4 is archived. Restore it to change it.'],
  ])('shows the server refusal (%s) and keeps what was typed (ac-11)', async (code, status, words) => {
    tagAc(AC(11));
    updateNeed.mockRejectedValue(new ApiError(status, words, code));
    const user = userEvent.setup();
    const { onChanged } = renderNeed();
    await user.click(screen.getByRole('button', { name: 'Edit Problem space' }));
    const form = screen.getByRole('form', { name: 'Edit Problem space' });
    const box = within(form).getByRole('textbox', { name: 'Problem space' });
    await user.type(box, ' More.');
    await user.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(words);
    expect(box).toHaveValue('Teams lose track of what shipped. More.');
    expect(within(form).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe('updateMilestoneNeedSection — the generic section write', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockFetch(status: number, body: unknown) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response);
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('posts the content to the section route once, and surfaces a refusal with its code (ac-6, ac-11)', async () => {
    tagAc(AC(6));
    tagAc(AC(11));
    const { updateMilestoneNeedSection } = await vi.importActual<typeof import('../../../../../api/milestoneNeed')>(
      '../../../../../api/milestoneNeed',
    );
    let f = mockFetch(200, { id: 'sec-2', content: 'New words' });
    await expect(updateMilestoneNeedSection('sec-2', 'New words')).resolves.toMatchObject({ id: 'sec-2' });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/docs\/sections\/sec-2$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ content: 'New words' });

    f = mockFetch(409, { error: 'ms-4 is Done, so its need can’t change.', code: MILESTONE_DONE_CODE });
    await expect(updateMilestoneNeedSection('sec-2', 'x')).rejects.toMatchObject({
      message: 'ms-4 is Done, so its need can’t change.',
      code: MILESTONE_DONE_CODE,
    });

    // Single-shot: a 503 is not retried, so a committed edit is never recorded twice.
    f = mockFetch(503, { error: 'Service unavailable' });
    await expect(updateMilestoneNeedSection('sec-2', 'x')).rejects.toBeInstanceOf(ApiError);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
