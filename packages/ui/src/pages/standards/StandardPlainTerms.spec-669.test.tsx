// spec-669 ac-6: a person changes a Standard's short name and plain-language sentence
// in the web app, on the Standard's own page.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { StandardPlainTerms } from './StandardPlainTerms';

const AC6 = 'mindset-prod/memex-building-itself/specs/spec-669/acs/ac-6';

const updateMock = vi.fn();
vi.mock('../../api/standards', () => ({
  updateStandardPlainTerms: (...args: unknown[]) => updateMock(...args),
}));

beforeEach(() => vi.clearAllMocks());

function mount(props: Partial<React.ComponentProps<typeof StandardPlainTerms>> = {}) {
  const onSaved = vi.fn();
  render(
    <StandardPlainTerms
      docId="doc-1"
      shortName="Hide what you may not see"
      plainSummary="A caller with no access is told the thing does not exist."
      canEdit
      onSaved={onSaved}
      {...props}
    />,
  );
  return { onSaved };
}

describe('spec-669: editing a Standard’s plain terms', () => {
  it('saves both fields and hands back what the server stored', async () => {
    tagAc(AC6);
    updateMock.mockResolvedValue({ shortName: 'Hide it', plainSummary: 'Say it does not exist.' });
    const { onSaved } = mount();

    // The page shows the sentence; the short name is in the form (and on the card).
    expect(screen.getByTestId('standard-plain-terms')).toHaveTextContent('A caller with no access is told the thing does not exist.');
    fireEvent.click(screen.getByTestId('standard-plain-terms-edit'));
    const name = screen.getByLabelText('Short name');
    const sentence = screen.getByLabelText('In plain language');
    expect(name).toHaveValue('Hide what you may not see');
    expect(name).toHaveAttribute('maxlength', '60');
    expect(sentence).toHaveAttribute('maxlength', '240');

    fireEvent.change(name, { target: { value: 'Hide it' } });
    fireEvent.change(sentence, { target: { value: 'Say it does not exist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(updateMock).toHaveBeenCalledWith('doc-1', { shortName: 'Hide it', plainSummary: 'Say it does not exist.' });
    expect(onSaved).toHaveBeenCalledWith({ shortName: 'Hide it', plainSummary: 'Say it does not exist.' });
    expect(screen.queryByTestId('standard-plain-terms-form')).not.toBeInTheDocument();
  });

  it('says why a save was refused and keeps what was typed', async () => {
    tagAc(AC6);
    updateMock.mockRejectedValue(new Error('shortName must be a single line'));
    const { onSaved } = mount();
    fireEvent.click(screen.getByTestId('standard-plain-terms-edit'));
    fireEvent.change(screen.getByLabelText('Short name'), { target: { value: 'Typed and kept' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('shortName must be a single line');
    expect(screen.getByLabelText('Short name')).toHaveValue('Typed and kept');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('offers to add them when a Standard has neither', () => {
    tagAc(AC6);
    mount({ shortName: null, plainSummary: null });
    expect(screen.getByTestId('standard-plain-terms')).toHaveTextContent('No plain-language summary yet.');
    expect(screen.getByTestId('standard-plain-terms-edit')).toHaveTextContent('Add one');
  });

  it('shows a reader who cannot write the words and no control', () => {
    tagAc(AC6);
    mount({ canEdit: false });
    expect(screen.getByTestId('standard-plain-terms')).toHaveTextContent('A caller with no access is told the thing does not exist.');
    expect(screen.queryByTestId('standard-plain-terms-edit')).not.toBeInTheDocument();
  });

  it('shows such a reader nothing at all when there is nothing to read', () => {
    tagAc(AC6);
    mount({ canEdit: false, shortName: null, plainSummary: null });
    expect(screen.queryByTestId('standard-plain-terms')).not.toBeInTheDocument();
  });
});
