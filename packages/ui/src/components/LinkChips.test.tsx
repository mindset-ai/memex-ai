import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { LinkChips } from './LinkChips';

// spec-579 t-4 — the read-only chips that show a task's served ACs and an AC's tasks.
const AC2 = 'mindset-prod/memex-building-itself/specs/spec-579/acs/ac-2';

describe('spec-579 ac-2: link chips', () => {
  it('renders one chip per linked handle, under a label', () => {
    tagAc(AC2);
    render(<LinkChips label="Serves" handles={['ac-1', 'ac-3']} testId="task-serves" />);
    const group = screen.getByTestId('task-serves');
    expect(group).toHaveTextContent('Serves');
    expect(screen.getAllByTestId('link-chip').map((c) => c.textContent)).toEqual(['ac-1', 'ac-3']);
  });

  it('renders nothing when there is no link', () => {
    tagAc(AC2);
    const { container } = render(<LinkChips label="Serves" handles={[]} testId="task-serves" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('offers no control: the chips are read-only', () => {
    render(<LinkChips label="Served by" handles={['t-2']} testId="ac-served-by" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
