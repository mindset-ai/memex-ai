// spec-669 dec-8 (ac-30): one set of notes, one info button. The Spec page's notes move
// here unchanged, and every concept page carries the button beside its title.
import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagAc } from '@memex-ai-ac/vitest';
import { InfoButton } from './InfoButton';
import { INFO_NOTES, type InfoTopic } from './infoNotes';

const AC30 = 'mindset-prod/memex-building-itself/specs/spec-669/acs/ac-30';
// ac-25 (scope): every concept page has the info button beside its title, opening a short note.
const AC25 = 'mindset-prod/memex-building-itself/specs/spec-669/acs/ac-25';
const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..');

const PAGE_TOPICS: InfoTopic[] = [
  'specs',
  'standards',
  'inbox-drift',
  'inbox-issues',
  'drift-map',
  'milestones',
  'skills',
  'insights',
];

describe('spec-669 — one set of notes', () => {
  it('holds the Spec page notes and a note for every concept page, two short paragraphs at most', () => {
    tagAc(AC30);
    tagAc(AC25);
    for (const topic of ['decisions', 'criteria', 'tasks', 'issues', 'activity', ...PAGE_TOPICS] as InfoTopic[]) {
      const note = INFO_NOTES[topic];
      expect(note, topic).toBeDefined();
      expect(note.title.length).toBeGreaterThan(0);
      expect(note.body.length).toBeGreaterThan(0);
      expect(note.body.length).toBeLessThanOrEqual(2);
    }
    // The Spec page's notes move unchanged.
    expect(INFO_NOTES.decisions.title).toBe('What decisions are');
    expect(INFO_NOTES.activity.body).toEqual([
      'Everything that has happened on this Spec, newest first: who changed what and when, whether a person or their agent.',
    ]);
    // Drift is resolved by the coding agent, from the row's copied prompt.
    expect(INFO_NOTES['inbox-drift'].body.join(' ')).toMatch(/copies one line for your coding agent/);
    expect(INFO_NOTES['inbox-drift'].body.join(' ')).toMatch(/coding agent/);
  });

  it('says no "Drift Inbox", "drift comment" or "supersession"', () => {
    tagAc(AC30);
    tagAc(AC25);
    const all = Object.values(INFO_NOTES).map((n) => `${n.title} ${n.body.join(' ')}`).join(' ');
    expect(all).not.toMatch(/Drift Inbox|drift comment|supersession/i);
  });
});

describe('spec-669 — the info button', () => {
  it('is a named button that opens on click and closes on Escape', async () => {
    tagAc(AC30);
    tagAc(AC25);
    const user = userEvent.setup();
    render(<InfoButton topic="standards" />);
    const button = screen.getByRole('button', { name: INFO_NOTES.standards.title });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(screen.getByRole('note')).toHaveTextContent(INFO_NOTES.standards.body[0]);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('opens from the keyboard and closes on an outside click', async () => {
    tagAc(AC30);
    tagAc(AC25);
    const user = userEvent.setup();
    render(
      <div>
        <p data-testid="outside">elsewhere</p>
        <InfoButton topic="inbox-drift" />
      </div>,
    );
    await user.tab();
    expect(screen.getByRole('button', { name: INFO_NOTES['inbox-drift'].title })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('note')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('spec-669 — every concept page carries it beside its title', () => {
  const pages: Array<[string, RegExp]> = [
    ['pages/SpecList.tsx', /info="specs"/],
    ['pages/StandardList.tsx', /info="standards"/],
    ['pages/Inbox.tsx', /info=\{tab === 'drift' \? 'inbox-drift' : 'inbox-issues'\}/],
    ['pages/DriftMap.tsx', /info="drift-map"/],
    ['pages/Milestones.tsx', /info="milestones"/],
    ['pages/SkillList.tsx', /info="skills"/],
    ['pages/Insights.tsx', /info="insights"/],
  ];
  it.each(pages)('%s passes its topic to the page header', (file, pattern) => {
    tagAc(AC30);
    tagAc(AC25);
    expect(readFileSync(join(SRC, file), 'utf8')).toMatch(pattern);
  });

  it('the Spec page reads its notes from the same component, and the old one is gone', () => {
    tagAc(AC30);
    tagAc(AC25);
    const blocks = readFileSync(join(SRC, 'spec-page/SpecBlocks.tsx'), 'utf8');
    expect(blocks).toMatch(/from '\.\.\/components\/info\/InfoButton'/);
    expect(() => readFileSync(join(SRC, 'spec-page/SectionInfo.tsx'), 'utf8')).toThrow();
  });
});
