// spec-589 t-8 (ac-10, ac-3; dec-2) — a paused Spec's board card carries an amber
// "Paused" pill in its tags row, after any tag chips.
//
// What is pinned (Design & UX "Board card", "Which date shows"):
//   - the pill is a plain marker inside the card's <Link>, never a control;
//   - its accessible name is just "Paused", so a screen reader does not read a
//     280-character reason on every card it focuses;
//   - its hover tooltip is the shared pauseSummary line the Spec page banner also
//     shows (utils/pause-summary.ts), so card and banner never disagree: "Paused
//     by {name} on {date}: {reason}", the date being the LATEST pause's, the
//     reason cut to 100;
//   - the tags row renders for a paused Spec with no tags;
//   - the card is not dimmed and its title row is unchanged (its place on the
//     board is pinned at the SpecList level, where the order is decided);
//   - an unpaused card shows no pill, and a read-only reader sees the pill too.

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { KanbanColumn } from './KanbanColumn';
import type { DocSummary, Tag } from '../../api/types';
import { formatWhen } from '../../utils/format';
import { pauseSummary } from '../../utils/pause-summary';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const PAUSED_AT = '2026-10-01T12:00:00.000Z';
const LATEST_AT = '2026-10-20T12:00:00.000Z';

function summary(over: Partial<DocSummary> & Pick<DocSummary, 'id' | 'handle' | 'title'>): DocSummary {
  return {
    docType: 'spec',
    status: 'specify',
    parentDocId: null,
    createdAt: '2026-06-25T00:00:00.000Z',
    statusChangedAt: '2026-06-25T00:00:00.000Z',
    sectionCount: 0,
    archivedAt: null,
    pausedAt: null,
    pausedByName: null,
    pauseReason: null,
    pausedLatestAt: null,
    ...over,
  } as DocSummary;
}

function paused(over: Partial<DocSummary> & Pick<DocSummary, 'id' | 'handle' | 'title'>): DocSummary {
  return summary({
    pausedAt: PAUSED_AT,
    pausedByName: 'Ada',
    pauseReason: 'Waiting on the design review',
    pausedLatestAt: LATEST_AT,
    ...over,
  });
}

function tag(id: string, scope: string | null, value: string): Tag {
  return { id, memexId: 'm1', scope, value, createdAt: '2026-01-01T00:00:00.000Z' };
}

function renderColumn(docs: DocSummary[], canWrite = true) {
  return render(
    <MemoryRouter>
      <KanbanColumn
        id="specify"
        label="Specify"
        docs={docs}
        docsById={new Map(docs.map((d) => [d.id, d]))}
        isOver={false}
        draggingId={null}
        buildMenuItems={() => []}
        canWrite={canWrite}
        onDragStart={() => {}}
        onDragEnd={() => {}}
        onDragOver={() => {}}
        onDragLeave={() => {}}
        onDrop={() => {}}
      />
    </MemoryRouter>,
  );
}

const cardOf = (title: string) => screen.getByText(title).closest('[data-testid="spec-card"]') as HTMLElement;

describe('KanbanColumn Paused pill (spec-589 ac-10)', () => {
  it('a paused Spec with tags: the pill sits in the tags row, after the tag chips', () => {
    tagAc(AC(10));
    tagAc(AC(3));
    renderColumn([
      paused({ id: 'p1', handle: 'spec-1', title: 'Paused tagged', tags: [tag('t1', 'area', 'ui'), tag('t2', null, 'bug')] }),
    ]);
    const row = within(cardOf('Paused tagged')).getByTestId('spec-card-tags');
    const pill = within(row).getByTestId('spec-card-paused');
    // Last child of the row: after every tag chip.
    expect(row.lastElementChild).toBe(pill);
    expect(row.children.length).toBe(3);
    // The amber marker uses the warning status tokens.
    expect(pill.className).toMatch(/status-warning-bg/);
    expect(pill.className).toMatch(/status-warning-text/);
    expect(pill.className).toMatch(/status-warning-border/);
  });

  it('a paused Spec with no tags still renders the tags row, holding only the pill', () => {
    tagAc(AC(10));
    tagAc(AC(3));
    renderColumn([paused({ id: 'p2', handle: 'spec-2', title: 'Paused untagged', tags: [] })]);
    const row = within(cardOf('Paused untagged')).getByTestId('spec-card-tags');
    expect(row.children.length).toBe(1);
    expect(within(row).getByTestId('spec-card-paused')).toBeInTheDocument();
  });

  it('is a plain marker named just "Paused": no control, no reason in the accessible name', () => {
    tagAc(AC(10));
    renderColumn([paused({ id: 'p3', handle: 'spec-3', title: 'Named' })]);
    const pill = screen.getByTestId('spec-card-paused');
    expect(pill).toHaveTextContent(/^Paused$/);
    expect(pill.tagName).toBe('SPAN');
    expect(pill).not.toHaveAttribute('role');
    expect(pill).not.toHaveAttribute('tabindex');
    expect(pill).not.toHaveAttribute('aria-label');
    expect(pill).not.toHaveAttribute('aria-describedby');
    expect(within(pill).queryByRole('button')).toBeNull();
    // It lives inside the card's link (a button there would be invalid), and the
    // link's name carries "Paused" but never the reason.
    const link = screen.getByRole('link', { name: /Named/ });
    expect(link).toContainElement(pill);
    expect(link).toHaveAccessibleName(expect.stringContaining('Paused'));
    expect(link).not.toHaveAccessibleName(expect.stringContaining('design review'));
  });

  it('tooltip is the shared pause summary: "Paused by {name} on {latest pause date}: {reason}"', () => {
    tagAc(AC(10));
    const doc = paused({ id: 'p4', handle: 'spec-4', title: 'Tooltip' });
    renderColumn([doc]);
    const title = screen.getByTestId('spec-card-paused').getAttribute('title');
    expect(title).toBe(pauseSummary(doc, { maxReasonChars: 100 }));
    expect(title).toBe(`Paused by Ada on ${formatWhen(LATEST_AT)}: Waiting on the design review`);
    // The date is the latest pause's, never the start of the open pause.
    expect(formatWhen(LATEST_AT)).not.toBe(formatWhen(PAUSED_AT));
  });

  it('cuts a long reason to about 100 characters with an ellipsis, without splitting an emoji', () => {
    tagAc(AC(10));
    // 98 plain characters, then a ZWJ family emoji (11 UTF-16 units) that would
    // straddle the cut, then more text.
    const reason = `${'a'.repeat(98)}👨‍👩‍👧‍👦${'b'.repeat(150)}`;
    const doc = paused({ id: 'p5', handle: 'spec-5', title: 'Long', pauseReason: reason });
    renderColumn([doc]);
    const title = screen.getByTestId('spec-card-paused').getAttribute('title')!;
    expect(title).toBe(pauseSummary(doc, { maxReasonChars: 100 }));
    const shown = title.slice(title.indexOf(': ') + 2);
    expect(shown.endsWith('…')).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(100);
    expect(shown.length).toBeGreaterThanOrEqual(90);
    // Either the whole emoji survived or none of it did — never a fragment.
    const body = shown.slice(0, -1);
    expect(body === 'a'.repeat(98) || body === `${'a'.repeat(98)}👨‍👩‍👧‍👦`).toBe(true);
  });

  it('keeps a short reason whole, and says so when no name was recorded', () => {
    tagAc(AC(10));
    renderColumn([paused({ id: 'p6', handle: 'spec-6', title: 'Anon', pausedByName: null, pauseReason: 'Hot fix first' })]);
    expect(screen.getByTestId('spec-card-paused')).toHaveAttribute(
      'title',
      `Paused on ${formatWhen(LATEST_AT)} (no name recorded): Hot fix first`,
    );
  });

  it('falls back to the pause start when the latest pause date is missing', () => {
    tagAc(AC(10));
    renderColumn([paused({ id: 'p7', handle: 'spec-7', title: 'No latest', pausedLatestAt: null })]);
    expect(screen.getByTestId('spec-card-paused').getAttribute('title')).toBe(
      `Paused by Ada on ${formatWhen(PAUSED_AT)}: Waiting on the design review`,
    );
  });

  it('a blank reason reads "(no reason given)", as on the Spec page banner', () => {
    tagAc(AC(10));
    renderColumn([paused({ id: 'p9', handle: 'spec-13', title: 'Blank', pauseReason: '   ' })]);
    expect(screen.getByTestId('spec-card-paused')).toHaveAttribute(
      'title',
      `Paused by Ada on ${formatWhen(LATEST_AT)}: (no reason given)`,
    );
  });

  it('does not dim the card and leaves the title row as an unpaused card has it', () => {
    tagAc(AC(10));
    tagAc(AC(3));
    renderColumn([
      paused({ id: 'p8', handle: 'spec-8', title: 'Paused one' }),
      summary({ id: 'u8', handle: 'spec-9', title: 'Plain one' }),
    ]);
    const pausedLink = within(cardOf('Paused one')).getByRole('link');
    const plainLink = within(cardOf('Plain one')).getByRole('link');
    expect(pausedLink.className).not.toMatch(/opacity/);
    expect(pausedLink.className).toBe(plainLink.className);
    const pausedTitleRow = within(cardOf('Paused one')).getByRole('heading', { level: 3 }).parentElement!;
    const plainTitleRow = within(cardOf('Plain one')).getByRole('heading', { level: 3 }).parentElement!;
    expect(pausedTitleRow.className).toBe(plainTitleRow.className);
    expect(pausedTitleRow.children.length).toBe(plainTitleRow.children.length);
    expect(within(pausedTitleRow).queryByTestId('spec-card-paused')).toBeNull();
  });

  it('an unpaused card shows no pill, and with no tags no tags row', () => {
    tagAc(AC(10));
    renderColumn([
      summary({ id: 'u1', handle: 'spec-10', title: 'Unpaused bare' }),
      summary({ id: 'u2', handle: 'spec-11', title: 'Unpaused tagged', tags: [tag('t3', null, 'bug')] }),
    ]);
    expect(screen.queryByTestId('spec-card-paused')).toBeNull();
    expect(within(cardOf('Unpaused bare')).queryByTestId('spec-card-tags')).toBeNull();
    expect(within(cardOf('Unpaused tagged')).getByTestId('spec-card-tags')).toBeInTheDocument();
  });

  it('a read-only reader sees the pill too', () => {
    tagAc(AC(10));
    tagAc(AC(3));
    renderColumn([paused({ id: 'r1', handle: 'spec-12', title: 'Read only' })], false);
    expect(within(cardOf('Read only')).getByTestId('spec-card-paused')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
  });
});
