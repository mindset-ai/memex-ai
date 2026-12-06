// spec-672 dec-3: a Self-Hosted Enterprise org's Billing tab shows the real offer.
//
// The old card sent people to /enterprise/self-hosted/contact, a route removed with the
// June self-hosted purchase flow. It now states Enterprise self-hosted ($6,000 a year,
// unlimited users), offers mailto:support@memex.ai, and says the Community edition is
// free to self-host (linking to the public pricing page).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { BillingTab } from './BillingTab';
import type { SubscriptionDto } from '../../api/client';

const AC5 = 'mindset-prod/memex-building-itself/specs/spec-672/acs/ac-5';
const AC9 = 'mindset-prod/memex-building-itself/specs/spec-672/acs/ac-9';

const { fetchCurrentSubscriptionMock, navigateMock } = vi.hoisted(() => ({
  fetchCurrentSubscriptionMock: vi.fn(),
  navigateMock: vi.fn(),
}));

vi.mock('../../api/client', () => ({
  fetchCurrentSubscription: fetchCurrentSubscriptionMock,
  fetchBillingPortalUrl: vi.fn(),
  previewSeatChange: vi.fn(),
  updateOrgSeats: vi.fn(),
}));

vi.mock('../AuthContext', () => ({
  useAuth: () => ({ token: 'test-token', session: { sub: 'u1', memberships: [] } }),
}));

vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigateMock,
}));

const ORG = { orgId: 'o1', name: 'Acme', namespace: 'acme', memexSlug: 'main' };

const sub = (tier: SubscriptionDto['tier']): SubscriptionDto => ({
  tier,
  seatsPurchased: tier === 'free' ? null : 5,
  activeMemberCount: 3,
  billingCycle: tier === 'free' ? null : 'annual',
  currentPeriodEnd: null,
  seatsWarning: null,
});

function renderTab() {
  return render(
    <MemoryRouter>
      <BillingTab currentOrg={ORG as never} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fetchCurrentSubscriptionMock.mockReset();
  navigateMock.mockReset();
});

describe('spec-672: Self-Hosted Enterprise billing card shows the real offer', () => {
  it('states $6,000 a year with unlimited users and offers support@memex.ai', async () => {
    tagAc(AC5);
    tagAc(AC9);
    fetchCurrentSubscriptionMock.mockResolvedValue(sub('self-hosted-enterprise'));
    renderTab();

    expect(await screen.findByRole('heading', { name: 'Enterprise self-hosted' })).toBeTruthy();
    expect(screen.getByText(/\$6,000 a year with unlimited users/)).toBeTruthy();
    const contact = screen.getByRole('link', { name: 'Contact support@memex.ai' });
    expect(contact.getAttribute('href')).toBe('mailto:support@memex.ai');
  });

  it('says the Community edition is free to self-host, linking to the pricing page', async () => {
    tagAc(AC5);
    tagAc(AC9);
    fetchCurrentSubscriptionMock.mockResolvedValue(sub('self-hosted-enterprise'));
    renderTab();

    expect(await screen.findByText(/The Community edition is free to self-host/)).toBeTruthy();
    const pricing = screen.getByRole('link', { name: 'Compare plans' });
    expect(pricing.getAttribute('href')).toBe('https://www.memex.ai/pricing');
    expect(pricing.getAttribute('rel')).toContain('noopener');
  });

  it('shows Unlimited seats and nothing points at the removed contact route', async () => {
    tagAc(AC5);
    tagAc(AC9);
    fetchCurrentSubscriptionMock.mockResolvedValue(sub('self-hosted-enterprise'));
    const { container } = renderTab();

    expect(await screen.findByText('Unlimited')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Change seats' })).toBeNull();
    expect(container.innerHTML).not.toContain('/enterprise/self-hosted/contact');
    expect(screen.queryByRole('button', { name: /contact sales/i })).toBeNull();
  });

  it('hosted tiers do not get the self-hosted card', async () => {
    tagAc(AC9);
    fetchCurrentSubscriptionMock.mockResolvedValue(sub('premium'));
    renderTab();

    expect(await screen.findByRole('heading', { name: 'Change seats' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Enterprise self-hosted' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Contact support@memex.ai' })).toBeNull();
  });
});
