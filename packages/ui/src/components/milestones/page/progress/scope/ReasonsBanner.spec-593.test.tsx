// spec-593 (dec-6; Design & UX § Milestone page banner) — the banner itself:
//
//   ac-14  one banner with the count and a "Show them" link while the count is above zero;
//          it lists no individual change and is gone once the count is zero.
//   ac-2   (scope) the milestone page shows a banner with that count that takes you to
//          those changes, while the milestone is In progress or at Sign off.
// role="status", the existing warn tokens, plain words with no MCP instruction (std-34).

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneStage } from '../../../../../api/milestones';
import { ReasonsBanner } from './ReasonsBanner';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

function renderBanner(count: number, stage: MilestoneStage = 'in_progress') {
  const onShow = vi.fn();
  const view = render(<ReasonsBanner count={count} stage={stage} onShow={onShow} />);
  return { onShow, rerender: (c: number) => view.rerender(<ReasonsBanner count={c} stage={stage} onShow={onShow} />) };
}

const banner = () => screen.queryByTestId('milestone-reasons-banner');

describe('spec-593: the milestone page banner', () => {
  it('says how many changes need a reason, and that it stays until someone says why', () => {
    tagAc(AC(14));
    tagAc(AC(2));
    renderBanner(3);
    expect(banner()).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('milestone-reasons-banner-text').textContent).toBe(
      '3 changes need a reason. This stays here, and on the Milestones list, until someone says why.',
    );
    expect(banner()!.className).toContain('bg-status-warning-bg');
  });

  it('says "1 change needs a reason" for one', () => {
    tagAc(AC(14));
    renderBanner(1);
    expect(screen.getByTestId('milestone-reasons-banner-text')).toHaveTextContent(/^1 change needs a reason\. /);
  });

  it('"Show them" is a link to the Scope changes section that hands over to the page', async () => {
    tagAc(AC(14));
    tagAc(AC(2));
    const user = userEvent.setup();
    const { onShow } = renderBanner(2);
    const link = screen.getByRole('link', { name: 'Show them' });
    expect(link).toHaveAttribute('href', '#milestone-scope-heading');
    await user.click(link);
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it('lists no change and offers nothing else: one link, no buttons, no list', () => {
    tagAc(AC(14));
    renderBanner(30);
    expect(banner()!.querySelectorAll('a')).toHaveLength(1);
    expect(banner()!.querySelector('button, ul, ol, li')).toBeNull();
    expect(banner()!.textContent).not.toMatch(/spec-\d|MCP|milestone\(/);
  });

  it('shows nothing at zero, and goes when the count reaches zero', () => {
    tagAc(AC(14));
    const { rerender } = renderBanner(1);
    expect(banner()).not.toBeNull();
    rerender(0);
    expect(banner()).toBeNull();
  });

  it.each<MilestoneStage>(['plan', 'done'])('never shows in %s, whatever the count', (stage) => {
    tagAc(AC(2));
    renderBanner(2, stage);
    expect(banner()).toBeNull();
  });
});
