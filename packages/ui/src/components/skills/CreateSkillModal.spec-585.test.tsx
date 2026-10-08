// spec-585 t-6 (ac-30, dec-6): on Mindset, "Describe it" hands the description to the
// Skills agent docked on the page. The legacy /skills/draft LLM call is never made.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

const sendMessage = vi.hoisted(() => vi.fn());
const draftSkill = vi.hoisted(() => vi.fn());

vi.mock('../../mindset/useMindsetConfig', () => ({
  useMindsetConfig: () => ({ status: 'on', host: 'eu.mindset.ai', engines: { skills: 'mindset' } }),
}));
vi.mock('../ChatContext', () => ({ useOptionalChat: () => ({ sendMessage }) }));
vi.mock('../../api/skills', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/skills')>()),
  draftSkill,
}));

import { CreateSkillModal } from './CreateSkillModal';

describe('CreateSkillModal — Describe it on Mindset', () => {
  it('sends the description to the Skills agent and makes no Memex LLM call', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-585/acs/ac-30');
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <CreateSkillModal onClose={onClose} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByTestId('skill-mode-describe'));
    await userEvent.type(screen.getByTestId('skill-describe-input'), 'Review a PR for missing tests');
    const draft = screen.getByTestId('skill-draft-submit');
    expect(draft.textContent).toMatch(/Skills agent/);
    await userEvent.click(draft);
    expect(draftSkill).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith(expect.stringContaining('Review a PR for missing tests'));
    expect(onClose).toHaveBeenCalled();
  });
});
