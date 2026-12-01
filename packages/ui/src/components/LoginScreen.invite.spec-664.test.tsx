// spec-664 (ac-14): an invite link opened while signed out names the org being joined
// above the sign-in form — and only for a link that still works.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ReactNode } from 'react';

vi.mock('@react-oauth/google', () => ({
  GoogleOAuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  GoogleLogin: () => <button data-testid="google-login">Mock Google Login</button>,
}));

const fetchInviteOrgName = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, fetchInviteOrgName: (...a: unknown[]) => fetchInviteOrgName(...a) };
});

import { LoginScreen } from './LoginScreen';

const AC14 = 'mindset-prod/memex-building-itself/specs/spec-664/acs/ac-14';

const props = {
  authError: null,
  googleClientId: null,
  onSignup: vi.fn(),
  onLogin: vi.fn(),
  onMagicLink: vi.fn(),
  onMagicLinkVerified: vi.fn(),
  onPasswordReset: vi.fn(),
  onGoogleCredential: vi.fn(),
};

beforeEach(() => fetchInviteOrgName.mockReset());
afterEach(() => window.history.replaceState({}, '', '/'));

describe('LoginScreen on an invite link', () => {
  it('names the org a working link joins', async () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    window.history.replaceState({}, '', '/invite/tok_abc123');
    fetchInviteOrgName.mockResolvedValue('Northwind Labs');
    render(<LoginScreen {...props} />);
    expect(await screen.findByTestId('invite-join-heading')).toHaveTextContent('Sign in or sign up to join Northwind Labs');
    expect(fetchInviteOrgName).toHaveBeenCalledWith('tok_abc123');
  });

  it('says nothing for a link that does not work', async () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    window.history.replaceState({}, '', '/invite/tok_gone');
    fetchInviteOrgName.mockResolvedValue(null);
    render(<LoginScreen {...props} />);
    await waitFor(() => expect(fetchInviteOrgName).toHaveBeenCalled());
    expect(screen.queryByTestId('invite-join-heading')).toBeNull();
  });

  it('does not ask on an ordinary sign-in page', () => {
    tagAc(AC14);
    tagAc(AC14.replace(/ac-14$/, 'ac-19'));
    window.history.replaceState({}, '', '/login');
    render(<LoginScreen {...props} />);
    expect(fetchInviteOrgName).not.toHaveBeenCalled();
    expect(screen.queryByTestId('invite-join-heading')).toBeNull();
  });
});
