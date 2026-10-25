// spec-592 t-9 — the line under the Paused pill (dec-6; ac-21): the member Specs not Done
// and not paused, named, in the singular or plural, with Pause them only for a writer.

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { NotPausedLine } from './MilestonePausedLine';

const AC_21 = 'mindset-prod/memex-building-itself/specs/spec-592/acs/ac-21';

describe('spec-592 t-9: NotPausedLine (ac-21)', () => {
  it('names several Specs in the plural, with Pause them', async () => {
    tagAc(AC_21);
    const onPauseThem = vi.fn();
    render(<NotPausedLine handles={['spec-441', 'spec-442']} onPauseThem={onPauseThem} />);
    expect(screen.getByTestId('milestone-header-unpaused')).toHaveTextContent("2 Specs aren't paused: spec-441, spec-442");
    await userEvent.click(screen.getByRole('button', { name: 'Pause them' }));
    expect(onPauseThem).toHaveBeenCalledTimes(1);
  });

  it('names one Spec in the singular', () => {
    tagAc(AC_21);
    render(<NotPausedLine handles={['spec-441']} onPauseThem={null} />);
    expect(screen.getByTestId('milestone-header-unpaused')).toHaveTextContent("1 Spec isn't paused: spec-441");
    expect(screen.queryByRole('button', { name: 'Pause them' })).toBeNull();
  });

  it('renders nothing when every Spec is Done or paused', () => {
    tagAc(AC_21);
    const { container } = render(<NotPausedLine handles={[]} onPauseThem={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
