// spec-585 QA 2026-11-18: "+ New Spec" clicked before the engine switch had loaded drew
// nothing — the modal returned null while useMindsetConfig was undefined, so the click
// looked dead and a second click closed what had not yet opened. It now draws the modal
// frame with a loading state until the engine is known.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../mindset/useMindsetConfig', () => ({ useMindsetConfig: () => undefined }));

import { NewSpecModal } from './NewSpecModal';

describe('NewSpecModal while the engine is still loading', () => {
  it('opens the dialog at once with a loading state, never nothing', () => {
    render(
      <MemoryRouter>
        <NewSpecModal open onClose={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('dialog', { name: 'New Spec' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/loading/i);
  });

  it('draws nothing when closed', () => {
    const { container } = render(
      <MemoryRouter>
        <NewSpecModal open={false} onClose={() => {}} />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
