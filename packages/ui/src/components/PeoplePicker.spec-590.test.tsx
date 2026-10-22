// spec-590 t-28 item 11 — the people picker, extracted from the Spec byline's assign
// control (BylineAssignees) so the New milestone dialog and, next, the milestone page
// pick people the same way. Presentational: the caller owns the value and every write.
//   - each chosen person is a chip (avatar, name, ×);
//   - an "+ Assign"-style pill opens a roster dropdown with a type-to-filter field;
//   - roster rows show avatar and name, the email only where no name exists;
//   - "Assign me" comes first where the caller asks for it;
//   - single mode (an owner) holds one person; multi mode (assignees) holds many;
//   - the roster is either held by the caller or loaded lazily on first open.

import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { PeoplePicker, type PickerPerson, type PeopleRoster } from './PeoplePicker';

const AC_2 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-2';

// Made-up people (std-31).
const ada: PickerPerson = { userId: 'u-ada', name: 'Ada Quill', email: 'ada@example.test' };
const bo: PickerPerson = { userId: 'u-bo', name: 'Bo Lindqvist', email: 'bo@example.test' };
const cy: PickerPerson = { userId: 'u-cy', name: null, email: 'cy@example.test' };
const ready = (people: PickerPerson[]): PeopleRoster => ({ status: 'ready', people });

function renderPicker(props: Partial<React.ComponentProps<typeof PeoplePicker>> = {}) {
  const onChange = vi.fn();
  render(
    <PeoplePicker
      mode="multi"
      value={[]}
      onChange={onChange}
      roster={ready([ada, bo, cy])}
      testId="picker"
      {...props}
    />,
  );
  return { onChange, root: screen.getByTestId('picker') };
}

/** The options' accessible names, in order (the decorative avatar is not part of them). */
const optionNames = (scope: HTMLElement = document.body) =>
  within(scope)
    .queryAllByRole('option')
    .map((o) => computeName(o));
const computeName = (el: HTMLElement) =>
  Array.from(el.childNodes)
    .filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden') === 'true'))
    .map((n) => n.textContent)
    .join('')
    .trim();

const open = async (user: ReturnType<typeof userEvent.setup>, name: RegExp | string = /\+ Assign/) =>
  user.click(screen.getByRole('button', { name }));

describe('spec-590 t-28: the people picker — chips', () => {
  it('shows each chosen person as a chip with avatar and name, and × removes them', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { onChange, root } = renderPicker({ value: [ada, bo] });
    expect(within(root).getByText('Ada Quill')).toBeInTheDocument();
    expect(within(root).getByText('Bo Lindqvist')).toBeInTheDocument();
    expect(within(root).getAllByTestId('avatar')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Remove Ada Quill' }));
    expect(onChange).toHaveBeenCalledWith([bo], { kind: 'removed', person: ada });
  });

  it('a chip falls back to the email when the person has no name', () => {
    tagAc(AC_2);
    const { root } = renderPicker({ value: [cy] });
    expect(within(root).getByText('cy@example.test')).toBeInTheDocument();
  });

  it('read-only: chips without ×, and no pill', () => {
    tagAc(AC_2);
    renderPicker({ value: [ada], readOnly: true });
    expect(screen.getByText('Ada Quill')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /\+ Assign/ })).not.toBeInTheDocument();
  });

  it('moves focus to the pill once × has removed a chip, so it is never lost (t-30)', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker({ value: [ada, bo] });
    await user.click(screen.getByRole('button', { name: 'Remove Ada Quill' }));
    expect(screen.getByRole('button', { name: '+ Assign' })).toHaveFocus();
  });

  it('the caller can give the pill an accessible name; its visible text stays the label (t-30)', () => {
    tagAc(AC_2);
    renderPicker({ value: [ada], addLabel: 'Edit', addAriaLabel: 'Edit assignees' });
    const pill = screen.getByRole('button', { name: 'Edit assignees' });
    expect(pill).toHaveTextContent('Edit');
  });

  it('the caller can name the remove button', () => {
    tagAc(AC_2);
    renderPicker({ value: [ada], removeLabel: (n) => `Unassign ${n}` });
    expect(screen.getByRole('button', { name: 'Unassign Ada Quill' })).toBeInTheDocument();
  });
});

describe('spec-590 t-28: the people picker — the roster dropdown', () => {
  it('opens with the filter field focused; rows show names, the email only where no name exists', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await open(user);
    expect(screen.getByRole('textbox', { name: 'Filter people' })).toHaveFocus();
    expect(optionNames(screen.getByRole('listbox'))).toEqual(['Ada Quill', 'Bo Lindqvist', 'cy@example.test']);
    expect(screen.queryByText('ada@example.test')).not.toBeInTheDocument();
  });

  it('typing filters by name or email, case-insensitively', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker();
    await open(user);
    await user.type(screen.getByRole('textbox', { name: 'Filter people' }), 'LIND');
    expect(optionNames()).toEqual(['Bo Lindqvist']);
    await user.clear(screen.getByRole('textbox', { name: 'Filter people' }));
    await user.type(screen.getByRole('textbox', { name: 'Filter people' }), 'ada@');
    expect(optionNames()).toEqual(['Ada Quill']);
    await user.type(screen.getByRole('textbox', { name: 'Filter people' }), 'zzz');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No one matches')).toBeInTheDocument();
  });

  it('multi: picking adds the person, and already-chosen people are not offered', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { onChange } = renderPicker({ value: [ada] });
    await open(user);
    expect(screen.queryByRole('option', { name: 'Ada Quill' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Bo Lindqvist' }));
    expect(onChange).toHaveBeenCalledWith([ada, bo], { kind: 'added', person: bo, viaAssignMe: false });
  });

  it('Enter in the filter picks the first match', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { onChange } = renderPicker();
    await open(user);
    await user.type(screen.getByRole('textbox', { name: 'Filter people' }), 'bo{Enter}');
    expect(onChange).toHaveBeenCalledWith([bo], { kind: 'added', person: bo, viaAssignMe: false });
  });

  it('single: an owner is one person; picking another replaces them and closes the dropdown', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { onChange, root } = renderPicker({ mode: 'single', value: [ada], addLabel: 'Change' });
    expect(within(root).queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument();
    await open(user, 'Change');
    expect(screen.queryByRole('option', { name: 'Ada Quill' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Bo Lindqvist' }));
    expect(onChange).toHaveBeenCalledWith([bo], { kind: 'added', person: bo, viaAssignMe: false });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('"Assign me" comes first, says how it was picked, and is hidden once I am chosen', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const { onChange } = renderPicker({ assignMe: { person: bo, testId: 'picker-me' } });
    await open(user);
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('Assign me');
    await user.click(screen.getByTestId('picker-me'));
    expect(onChange).toHaveBeenCalledWith([bo], { kind: 'added', person: bo, viaAssignMe: true });
  });

  it('"Assign me" is not offered when I am already chosen', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker({ value: [bo], assignMe: { person: bo, testId: 'picker-me' } });
    await open(user);
    expect(screen.queryByTestId('picker-me')).not.toBeInTheDocument();
  });

  it('Escape closes the dropdown without reaching a dialog behind it, and focus returns to the pill', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const behind = vi.fn();
    document.addEventListener('keydown', behind, true);
    try {
      renderPicker();
      await open(user);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(behind).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: /\+ Assign/ })).toHaveFocus();
    } finally {
      document.removeEventListener('keydown', behind, true);
    }
  });

  it('an outside click closes the dropdown', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker();
    await open(user);
    await user.click(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});

describe('spec-590 t-28: the people picker — where the roster comes from', () => {
  it('a roster loader runs only when the dropdown first opens, and once', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const load = vi.fn().mockResolvedValue([ada, bo]);
    renderPicker({ roster: load });
    expect(load).not.toHaveBeenCalled();
    await open(user);
    expect(await screen.findByRole('option', { name: 'Ada Quill' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await open(user);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows loading, then an error the loader threw, never a silent empty list', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    let fail!: (e: unknown) => void;
    const load = vi.fn().mockReturnValue(new Promise((_, reject) => (fail = reject)));
    renderPicker({ roster: load });
    await open(user);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    fail(new Error('Members are unavailable'));
    expect(await screen.findByText('Could not load people: Members are unavailable')).toBeInTheDocument();
  });

  it("a caller-held roster shows the caller's loading and error states", async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker({ roster: { status: 'error', message: 'Members are unavailable' } });
    await open(user);
    expect(screen.getByText('Could not load people: Members are unavailable')).toBeInTheDocument();
  });

  it('says so when everyone is already chosen', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker({ value: [ada, bo, cy] });
    await open(user);
    await waitFor(() => expect(screen.getByText('Everyone is assigned')).toBeInTheDocument());
  });
});

describe('spec-590 t-28 review: the picker among other controls', () => {
  it('an Escape from outside the picker is left alone: it reaches the page and the dropdown stays open', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    const behind = vi.fn();
    renderPicker();
    await open(user);
    document.addEventListener('keydown', behind);
    try {
      // Focus left for nothing in particular (a layer opened over the page, say): the
      // dropdown stays open, and an Escape pressed there belongs to the page.
      act(() => screen.getByRole('textbox', { name: 'Filter people' }).blur());
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(behind).toHaveBeenCalled();
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    } finally {
      document.removeEventListener('keydown', behind);
    }
  });

  it('focus leaving the picker closes the dropdown', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    render(<button type="button">elsewhere</button>);
    renderPicker();
    await open(user);
    act(() => screen.getByRole('button', { name: 'elsewhere' }).focus());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('two open pickers: Escape closes only the one holding focus', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    render(
      <>
        <PeoplePicker mode="multi" value={[]} onChange={vi.fn()} roster={ready([ada])} testId="first" />
        <PeoplePicker mode="multi" value={[]} onChange={vi.fn()} roster={ready([bo])} testId="second" />
      </>,
    );
    await user.click(within(screen.getByTestId('first')).getByRole('button', { name: '+ Assign' }));
    await user.keyboard('{Escape}');
    expect(within(screen.getByTestId('first')).getByRole('button', { name: '+ Assign' })).toHaveFocus();
  });

  it('describes the group by the caller’s error and marks it invalid', () => {
    tagAc(AC_2);
    render(<p id="owner-error">Choose an owner.</p>);
    const { root } = renderPicker({ labelledBy: 'nope', describedBy: 'owner-error', invalid: true });
    expect(root).toHaveAttribute('aria-describedby', 'owner-error');
    expect(root).toHaveAttribute('aria-invalid', 'true');
  });

  it('loading, error and "No one matches" are a status, outside the listbox; the pill controls the listbox', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker();
    await open(user);
    const listbox = screen.getByRole('listbox');
    expect(screen.getByRole('button', { name: /\+ Assign/ })).toHaveAttribute('aria-controls', listbox.id);
    await user.type(screen.getByRole('textbox', { name: 'Filter people' }), 'zzz');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('No one matches');
    expect(listbox).not.toContainElement(status);
  });

  it('the arrow keys move from the filter through the options and back', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker();
    await open(user);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Ada Quill' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Bo Lindqvist' })).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('textbox', { name: 'Filter people' })).toHaveFocus();
  });

  it('while disabled the pill stays focusable (aria-disabled) and does not open', async () => {
    tagAc(AC_2);
    const user = userEvent.setup();
    renderPicker({ disabled: true });
    const pill = screen.getByRole('button', { name: /\+ Assign/ });
    expect(pill).not.toBeDisabled();
    expect(pill).toHaveAttribute('aria-disabled', 'true');
    await user.click(pill);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(pill).toHaveFocus();
  });
});
