// spec-695 dec-4 (ac-13, the UI half): "Offer to plan features as Specs" in Settings mirrors
// the session, saves the flipped value through PUT /api/auth/spec-offer, and takes the session
// the server returns. The server half (the default and what the agent is served) is tested
// with the route.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

const AC13 = 'mindset-prod/memex-building-itself/specs/spec-695/acs/ac-13';

const { auth, fetchWithRetry } = vi.hoisted(() => ({
  auth: { session: { specOffer: true } as { specOffer?: boolean } | null, updateSession: vi.fn() },
  fetchWithRetry: vi.fn(),
}));

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ session: auth.session, token: 'tok', updateSession: auth.updateSession }),
}));
vi.mock('../api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/http')>()),
  fetchWithRetry,
}));

import { SpecOfferSwitch } from './SpecOfferSwitch';

const toggle = () => screen.getByRole('switch', { name: 'Offer to plan features as Specs' });

beforeEach(() => {
  vi.clearAllMocks();
  auth.session = { specOffer: true };
});

describe('spec-695: the Spec-offer switch', () => {
  it('is hidden on a session that does not carry the setting yet', () => {
    tagAc(AC13);
    auth.session = {};
    const { container } = render(<SpecOfferSwitch />);
    expect(container).toBeEmptyDOMElement();
    auth.session = null;
    render(<SpecOfferSwitch />);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it.each([true, false])('mirrors the session (specOffer %s)', (on) => {
    tagAc(AC13);
    auth.session = { specOffer: on };
    render(<SpecOfferSwitch />);
    expect(toggle()).toHaveAttribute('aria-checked', String(on));
  });

  it.each([true, false])('saves the flipped value (from %s) and takes the session the server returns', async (on) => {
    tagAc(AC13);
    auth.session = { specOffer: on };
    const returned = { specOffer: !on };
    fetchWithRetry.mockResolvedValue(new Response(JSON.stringify(returned), { status: 200 }));
    render(<SpecOfferSwitch />);
    await userEvent.setup().click(toggle());
    await waitFor(() => expect(auth.updateSession).toHaveBeenCalledWith(returned));
    expect(fetchWithRetry).toHaveBeenCalledTimes(1);
    const [url, init] = fetchWithRetry.mock.calls[0]!;
    expect(String(url)).toMatch(/\/auth\/spec-offer$/);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ on: !on });
  });

  it('says so and keeps the setting when saving fails', async () => {
    tagAc(AC13);
    fetchWithRetry.mockResolvedValue(new Response('{}', { status: 500 }));
    render(<SpecOfferSwitch />);
    await userEvent.setup().click(toggle());
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't save that. Try again.");
    expect(auth.updateSession).not.toHaveBeenCalled();
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
  });
});
