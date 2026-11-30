import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { Onboarding } from './Onboarding';
import { ThemeProvider } from '../components/ThemeContext';
import { WorkspaceSetupApiError } from '../api/client';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-629/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  getWorkspaceSetupOptionsApi: vi.fn(),
  previewWorkspaceAddressApi: vi.fn(),
  createWorkspaceApi: vi.fn(),
  joinOfferedOrgApi: vi.fn(),
  provisionPersonalMemex: vi.fn(),
}));
const updateSession = vi.fn();

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getWorkspaceSetupOptionsApi: api.getWorkspaceSetupOptionsApi,
  previewWorkspaceAddressApi: api.previewWorkspaceAddressApi,
  createWorkspaceApi: api.createWorkspaceApi,
  joinOfferedOrgApi: api.joinOfferedOrgApi,
}));
const telemetry = vi.hoisted(() => ({ trackAnonymous: vi.fn() }));
vi.mock('../hooks/useTelemetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useTelemetry')>()),
  trackAnonymous: telemetry.trackAnonymous,
}));
vi.mock('../api/provision', () => ({ provisionPersonalMemex: api.provisionPersonalMemex }));
const sessionUser = vi.hoisted(() => ({ name: null as string | null, experience: null as string | null }));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({
    token: 't',
    user: { name: '' },
    session: { workspaceSetup: 'workspace', user: sessionUser },
    updateSession,
  }),
}));

const session = { workspaceSetup: null };

function renderSetup(entry = '/onboarding') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/onboarding" element={<Onboarding />} />
        <Route path="/acme/main/home" element={<div>landed home</div>} />
        <Route path="/acme/main/specs/spec-1" element={<div>landed deep link</div>} />
        <Route path="/" element={<div>landed root</div>} />
      </Routes>
    </MemoryRouter>,
    // spec-662: the screen now carries the ThemeSwitch, which reads ThemeContext.
    { wrapper: ThemeProvider },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getWorkspaceSetupOptionsApi.mockResolvedValue({
    name: '',
    orgName: 'Acme',
    memexName: 'Main',
    pendingOrgs: [],
  });
  api.previewWorkspaceAddressApi.mockResolvedValue({
    orgSlug: 'acme',
    memexSlug: 'main',
    path: 'acme/main',
    orgSlugError: null,
    memexSlugError: null,
  });
  api.createWorkspaceApi.mockResolvedValue({ session, landing: '/acme/main/home', provisioned: true });
  api.provisionPersonalMemex.mockResolvedValue(undefined);
});

async function fillName() {
  fireEvent.change(await screen.findByLabelText('Your name'), { target: { value: 'Sam' } });
}

describe('Set up your workspace', () => {
  // spec-662 dec-6: the light/dark switch sits inside the form card, under an
  // "Appearance" heading, in the same card as the name field (not in the page corner).
  it('shows the light/dark switch in the form card under "Appearance" [spec-662]', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-662/acs/ac-7');
    tagAc('mindset-prod/memex-building-itself/specs/spec-662/acs/ac-13');
    tagAc('mindset-prod/memex-building-itself/specs/spec-662/acs/ac-2');
    renderSetup();
    const name = await screen.findByLabelText('Your name');
    const form = name.closest('form');
    expect(form).toBeTruthy();
    const group = within(form as HTMLElement).getByRole('group', { name: 'Appearance' });
    expect(within(group).getByRole('switch', { name: 'Dark mode' })).toBeTruthy();
    expect(screen.getAllByTestId('theme-switch')).toHaveLength(1);
  });

  it('welcomes a returning user back and nobody else', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-633/acs/ac-1');
    sessionUser.experience = 'returning';
    const { unmount } = renderSetup();
    expect(await screen.findByText(/^Welcome back\. Your organization holds your team/)).toBeTruthy();
    unmount();
    sessionUser.experience = 'new';
    renderSetup();
    expect(await screen.findByText(/^Your organization holds your team/)).toBeTruthy();
    sessionUser.experience = null;
  });

  it('asks for all three names, previews the address and lands in the Memex', async () => {
    tagAc(AC(4));
    tagAc(AC(14));
    tagAc(AC(1));
    renderSetup();
    await fillName();
    expect(screen.getByLabelText('Organization name')).toHaveValue('Acme');
    expect(screen.getByLabelText('Memex name')).toHaveValue('Main');
    expect(await screen.findByTestId('workspace-address')).toHaveTextContent('/acme/main');
    expect(document.body.textContent?.toLowerCase()).not.toContain('personal');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText('landed home')).toBeInTheDocument();
    expect(api.createWorkspaceApi).toHaveBeenCalledWith(
      't',
      expect.objectContaining({ name: 'Sam', orgName: 'Acme', memexName: 'Main', orgSlug: 'acme' }),
    );
    expect(updateSession).toHaveBeenCalledWith(session);
    expect(api.provisionPersonalMemex).not.toHaveBeenCalled();
  });

  it('never submits the address of a name that has since changed', async () => {
    api.createWorkspaceApi.mockResolvedValue({ provisioned: true, session, landing: '/acme/main/home' });
    renderSetup();
    expect(await screen.findByTestId('workspace-address')).toHaveTextContent('/acme/main');
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Sam' } });
    fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: 'Harbour' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await screen.findByText('landed home');
    const sent = api.createWorkspaceApi.mock.calls[0][1];
    expect(sent.orgName).toBe('Harbour');
    expect(sent.orgSlug).toBeUndefined();
    expect(sent.memexSlug).toBeUndefined();
  });

  it('records the screen being shown once', async () => {
    const { rerender } = renderSetup();
    await fillName();
    expect(telemetry.trackAnonymous).toHaveBeenCalledTimes(1);
    expect(telemetry.trackAnonymous).toHaveBeenCalledWith('setup.viewed');
    rerender(
      <MemoryRouter initialEntries={['/onboarding']}>
        <Routes>
          <Route path="/onboarding" element={<Onboarding />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(telemetry.trackAnonymous).toHaveBeenCalledTimes(1);
  });

  it('keeps the page the person was heading for and retries unfinished content', async () => {
    tagAc(AC(18));
    tagAc(AC(11));
    api.createWorkspaceApi.mockResolvedValue({ session, landing: '/acme/main/home', provisioned: false });
    renderSetup(`/onboarding?next=${encodeURIComponent('/acme/main/specs/spec-1')}`);
    await fillName();
    await screen.findByTestId('workspace-address');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText('landed deep link')).toBeInTheDocument();
    expect(api.provisionPersonalMemex).toHaveBeenCalledTimes(1);
  });

  it('ignores a destination outside the app', async () => {
    tagAc(AC(18));
    renderSetup(`/onboarding?next=${encodeURIComponent('//elsewhere.example')}`);
    await fillName();
    await screen.findByTestId('workspace-address');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByText('landed home')).toBeInTheDocument();
  });

  it('shows a taken address against its field with the suggestion filled in', async () => {
    tagAc(AC(14));
    api.createWorkspaceApi.mockRejectedValue(
      new WorkspaceSetupApiError('That address is already taken', 'slug_taken', 'orgSlug', 'acme-2'),
    );
    renderSetup();
    await fillName();
    await screen.findByTestId('workspace-address');
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That address is already taken');
    expect(screen.getByLabelText('Organization address')).toHaveValue('acme-2');
    expect(screen.getByRole('button', { name: 'Create workspace' })).toBeEnabled();
  });

  it('offers an eligible organization first, with creating one as the alternative', async () => {
    tagAc(AC(13));
    api.getWorkspaceSetupOptionsApi.mockResolvedValue({
      name: 'Sam',
      orgName: 'Acme',
      memexName: 'Main',
      pendingOrgs: [{ orgId: 'o1', name: 'Acme Corp', slug: 'acme', domain: 'acme.com' }],
    });
    api.joinOfferedOrgApi.mockResolvedValue({ session });
    renderSetup();
    expect(await screen.findByText('Acme Corp')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create workspace' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create a new organization instead' }));
    expect(await screen.findByRole('button', { name: 'Create workspace' })).toBeInTheDocument();
  });

  it('joins the offered organization with the name given', async () => {
    tagAc(AC(13));
    api.getWorkspaceSetupOptionsApi.mockResolvedValue({
      name: 'Sam',
      orgName: '',
      memexName: 'Main',
      pendingOrgs: [{ orgId: 'o1', name: 'Acme Corp', slug: 'acme', domain: 'acme.com' }],
    });
    api.joinOfferedOrgApi.mockResolvedValue({ session });
    renderSetup();
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }));
    await waitFor(() =>
      expect(api.joinOfferedOrgApi).toHaveBeenCalledWith('t', { orgId: 'o1', name: 'Sam' }),
    );
    expect(await screen.findByText('landed root')).toBeInTheDocument();
  });
});
