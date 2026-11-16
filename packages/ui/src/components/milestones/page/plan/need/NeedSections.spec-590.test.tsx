// spec-590 t-16 — the need's sections and the suggested-section chips (dec-3).
//
//   ac-15  the suggested sections are one constant, in the decided order, with the
//          decided type keys. The chips' behaviour is proven here through an injected
//          write, so it carries no ac-15 tag: the page-level test in
//          pages/MilestonePage.spec-590.test.tsx proves it through the real client.
//   ac-2   the need is written in sections, rendered as on a Spec.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneSection } from '../../../../../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

vi.mock('../../../../ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));
vi.mock('../../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada' } }) }));

import { NeedSections } from './NeedSections';
import { SUGGESTED_SECTIONS, unusedSuggestions } from './suggestedSections';

const section = (seq: number, sectionType: string, title: string, content: string): MilestoneSection => ({
  id: `sec-${seq}`,
  seq,
  position: seq,
  sectionType,
  title,
  description: null,
  content,
});

function renderNeed(props: Partial<React.ComponentProps<typeof NeedSections>> = {}) {
  return render(
    <MemoryRouter>
      <NeedSections
        sections={[]}
        canWrite
        stage="plan"
        onChanged={vi.fn()}
        onAddSection={vi.fn().mockResolvedValue(undefined)}
        {...props}
      />
    </MemoryRouter>,
  );
}

const chipNames = () =>
  within(screen.getByTestId('milestone-section-chips'))
    .getAllByRole('button')
    .map((b) => b.textContent);

describe('suggested sections (dec-3)', () => {
  it('is one constant, in the decided order, with the decided type keys (ac-15)', () => {
    tagAc(AC(15));
    expect(SUGGESTED_SECTIONS.map((s) => [s.title, s.sectionType])).toEqual([
      ['Problem space', 'problem'],
      ['Who it’s for', 'who'],
      ['Design goals', 'goals'],
      ['Use cases', 'use-cases'],
      ['Out of scope', 'out-of-scope'],
      ['Open questions', 'open-questions'],
    ]);
  });

  it('offers every suggestion as a chip, in order, plus "+ Your own section"', () => {
    renderNeed();
    expect(chipNames()).toEqual([
      '+ Problem space',
      '+ Who it’s for',
      '+ Design goals',
      '+ Use cases',
      '+ Out of scope',
      '+ Open questions',
      '+ Your own section',
    ]);
  });

  it('reads as optional adds: dashed chips with a "+ " the name leaves out (t-30 item 18, ac-15)', () => {
    tagAc(AC(15));
    renderNeed();
    const chip = screen.getByRole('button', { name: 'Problem space' });
    expect(chip).toHaveTextContent('+ Problem space');
    expect(chip.className).toContain('border-dashed');
    expect(screen.getByRole('button', { name: '+ Your own section' }).className).toContain('border-dashed');
  });

  it('says nothing is written yet, and how to start, while there are no sections (t-30 item 17, ac-15)', () => {
    tagAc(AC(15));
    const { unmount } = renderNeed();
    expect(screen.getByTestId('milestone-need-sections')).toHaveTextContent(
      'Nothing written yet. Start with a suggested section, or add your own.',
    );
    unmount();
    // A reader who cannot add one is not told to.
    renderNeed({ canWrite: false });
    expect(screen.getByTestId('milestone-need-sections')).toHaveTextContent('Nothing written yet.');
    expect(screen.getByTestId('milestone-need-sections')).not.toHaveTextContent('Start with a suggested section');
  });

  it('drops a chip once its section exists, and always keeps "+ Your own section"', () => {
    const all = SUGGESTED_SECTIONS.map((s, i) => section(i + 1, s.sectionType, s.title, 'Written.'));
    expect(unusedSuggestions([all[0]!, all[3]!]).map((s) => s.sectionType)).toEqual([
      'who',
      'goals',
      'out-of-scope',
      'open-questions',
    ]);

    // The server numbers a key a deleted section still holds; that counts as used too.
    expect(unusedSuggestions([{ sectionType: 'problem-2' }]).map((s) => s.sectionType)).not.toContain('problem');

    renderNeed({ sections: all });
    expect(chipNames()).toEqual(['+ Your own section']);
    expect(screen.getByTestId('milestone-need-sections')).not.toHaveTextContent('Nothing written yet');
  });

  it('never nags about a missing section', () => {
    renderNeed();
    expect(screen.queryByText(/missing|required|should add|no problem space/i)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('choosing a chip writes an ordinary section with its type key and title', async () => {
    const onAddSection = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderNeed({ onAddSection });

    await user.click(screen.getByRole('button', { name: 'Use cases' }));
    const form = screen.getByRole('form', { name: 'New section: Use cases' });
    await user.type(within(form).getByLabelText('Content'), 'A launch lead checks the plan each morning.');
    await user.click(within(form).getByRole('button', { name: 'Add section' }));

    await waitFor(() =>
      expect(onAddSection).toHaveBeenCalledWith({
        sectionType: 'use-cases',
        title: 'Use cases',
        content: 'A launch lead checks the plan each morning.',
      }),
    );
  });

  it('"+ Your own section" asks for a title and writes a custom section', async () => {
    const onAddSection = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderNeed({ onAddSection });

    await user.click(screen.getByRole('button', { name: '+ Your own section' }));
    const form = screen.getByRole('form', { name: 'New section' });
    await user.type(within(form).getByLabelText('Title'), 'Rollout risks');
    await user.type(within(form).getByLabelText('Content'), 'Two regions go first.');
    await user.click(within(form).getByRole('button', { name: 'Add section' }));

    await waitFor(() =>
      expect(onAddSection).toHaveBeenCalledWith({ sectionType: 'custom', title: 'Rollout risks', content: 'Two regions go first.' }),
    );
  });

  it('shows a refused write as the server returned it', async () => {
    const onAddSection = vi.fn().mockRejectedValue(new Error('Section content cannot be empty'));
    const user = userEvent.setup();
    renderNeed({ onAddSection });

    await user.click(screen.getByRole('button', { name: 'Problem space' }));
    const form = screen.getByRole('form', { name: 'New section: Problem space' });
    await user.type(within(form).getByLabelText('Content'), ' x');
    await user.click(within(form).getByRole('button', { name: 'Add section' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Section content cannot be empty');
  });
});

describe('the need sections', () => {
  it('renders each section as on a Spec, in order (ac-2)', () => {
    tagAc(AC(2));
    renderNeed({
      sections: [section(1, 'problem', 'Problem space', 'Teams copy **numbers** by hand.'), section(2, 'who', 'Who it’s for', 'Launch leads.')],
    });
    const cards = screen.getAllByTestId('section-card');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByRole('heading', { name: /Problem space/ })).toBeInTheDocument();
    // Section content is the ordinary markdown a Spec's sections are.
    expect(within(cards[0]!).getByText('numbers').tagName).toBe('STRONG');
  });

  it('offers no chips to a read-only visitor, or where no write path is wired', () => {
    const { unmount } = renderNeed({ canWrite: false });
    expect(screen.queryByTestId('milestone-section-chips')).toBeNull();
    unmount();
    renderNeed({ onAddSection: undefined });
    expect(screen.queryByTestId('milestone-section-chips')).toBeNull();
  });
});
