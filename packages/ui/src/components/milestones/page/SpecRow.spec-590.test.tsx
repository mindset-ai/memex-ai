// spec-590 t-30 item 23 — one Spec as a row on the milestone page, in the new Spec UI's
// visual language: the phase glyph at the front (MapGlyph's square, its state mapped
// from the phase, coloured by the global .map-fill-* tokens), the handle above the
// title, and the phase as a pill on the right, in the product's phase colours.
//
//   ac-2  the milestone's own page shows its Specs.
//   ac-3  the search results (Add / Move here) are the same row.

import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecPhase } from '@memex/shared';
import { SpecRow } from './SpecRow';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

function renderRow(phase: SpecPhase, extra: Partial<Parameters<typeof SpecRow>[0]> = {}) {
  render(
    <MemoryRouter>
      <ul>
        <SpecRow handle="spec-7" title="Billing export" phase={phase} testId="row" {...extra} />
      </ul>
    </MemoryRouter>,
  );
  return screen.getByTestId('row');
}

describe('a Spec row', () => {
  it.each<[SpecPhase, string, string]>([
    ['draft', 'pending', '○'],
    ['specify', 'pending', '○'],
    ['build', 'active', '●'],
    ['verify', 'active', '●'],
    ['done', 'settled', '✓'],
  ])('a %s Spec shows the square glyph in the %s state (%s)', (phase, state, symbol) => {
    tagAc(AC(2));
    const row = renderRow(phase);
    const glyph = row.querySelector('svg[data-glyph]');
    expect(glyph).toHaveAttribute('data-shape', 'square');
    expect(glyph?.querySelector('[data-fill]')).toHaveAttribute('data-fill', state);
    expect(glyph?.querySelector(`.map-fill-${state}`)).not.toBeNull();
    expect(glyph).toHaveTextContent(symbol);
  });

  it('puts the handle above the title, and the phase in a phase-coloured pill', () => {
    tagAc(AC(2));
    const row = renderRow('build');
    expect(within(row).getByTestId('spec-row-handle')).toHaveTextContent('spec-7');
    expect(within(row).getByTestId('spec-row-title')).toHaveTextContent('Billing export');
    const pill = within(row).getByTestId('spec-row-phase');
    expect(pill).toHaveTextContent('Build');
    expect(pill.className).toContain('bg-phase-build-bg');
    expect(row).toHaveAttribute('data-handle', 'spec-7');
  });

  it('links the title to the Spec when given a link', () => {
    tagAc(AC(2));
    const row = renderRow('specify', { linkTo: '/acme/launchpad/specs/spec-7' });
    expect(within(row).getByRole('link', { name: 'Billing export' })).toHaveAttribute(
      'href',
      '/acme/launchpad/specs/spec-7',
    );
  });

  it('shows a detail beside the handle and the caller actions after the pill', () => {
    tagAc(AC(3));
    const row = renderRow('draft', {
      detail: 'in ms-2 Autumn billing',
      actions: <button type="button">Move here</button>,
    });
    expect(within(row).getByTestId('spec-row-handle').parentElement).toHaveTextContent('spec-7 · in ms-2 Autumn billing');
    expect(within(row).getByRole('button', { name: 'Move here' })).toBeInTheDocument();
  });

  it('lets a long detail wrap rather than cutting it off (ac-14)', () => {
    tagAc(AC(14));
    const row = renderRow('done', { detail: 'Done before this milestone started, not counted' });
    const line = within(row).getByTestId('spec-row-handle').parentElement!;
    expect(line).toHaveTextContent('Done before this milestone started, not counted');
    expect(line.className).not.toContain('truncate');
    expect(line.className).toContain('wrap-break-word');
  });
});

describe('a Spec row with drag (t-31, Order of work)', () => {
  it('makes the whole row the drag source and keeps the title link from starting its own drag', () => {
    tagAc(AC(5));
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    const row = renderRow('build', { linkTo: '/specs/spec-7', drag: { onDragStart, onDragEnd } });
    expect(row).toHaveAttribute('draggable', 'true');
    const link = within(row).getByRole('link', { name: 'Billing export' });
    expect(link).toHaveAttribute('draggable', 'false');
    fireEvent.dragStart(link);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    fireEvent.dragEnd(row);
    expect(onDragEnd).toHaveBeenCalledTimes(1);
  });

  it('without drag, neither the row nor its link carries a draggable attribute', () => {
    tagAc(AC(2));
    const row = renderRow('build', { linkTo: '/specs/spec-7' });
    expect(row).not.toHaveAttribute('draggable');
    expect(within(row).getByRole('link', { name: 'Billing export' })).not.toHaveAttribute('draggable');
  });
});
