import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

// spec-590 t-14 — the Milestones section of Memex settings (Design & UX § Memex
// settings, dec-12, dec-13):
//   - org admins only;
//   - the switch, worded "On · everyone in this Memex sees Milestones under Specs" /
//     "Off · nobody in this Memex sees Milestones";
//   - the tag group (once on) with Change…;
//   - switching on and Change… run the SAME check first (ac-33): "Ready" / "Renames N
//     tags (used on M Specs)", or the clash list with "Update these first" and apply
//     disabled while anything clashes; a 409 on apply shows the check it carries;
//   - settings.milestones_toggled is tracked with the new state only (ac-40, std-35).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const { state } = vi.hoisted(() => ({
  state: {
    role: 'administrator' as 'administrator' | 'member',
    enabled: false,
    group: 'milestone',
  },
}));

vi.mock('../AuthContext', () => ({
  useAuth: () => ({
    token: 't',
    session: {
      memberships: [
        {
          memexId: 'mx-1',
          slug: 'acme',
          memexSlug: 'team',
          name: 'Acme',
          kind: 'team',
          role: state.role,
        },
      ],
      currentMemexId: 'mx-1',
    },
  }),
}));
vi.mock('../MemexVisibilitySettings', () => ({ MemexVisibilitySettings: () => null }));
vi.mock('../RenameMemexSection', () => ({ RenameMemexSection: () => null }));
vi.mock('../PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));

vi.mock('../../api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: () =>
    Promise.resolve({ memexId: 'mx-1', milestonesEnabled: state.enabled, milestoneTagGroup: state.group }),
}));

const { api } = vi.hoisted(() => ({
  api: {
    check: vi.fn(),
    apply: vi.fn(),
  },
}));
vi.mock('../../api/milestones', async () => {
  const real = await vi.importActual<typeof import('../../api/milestones')>('../../api/milestones');
  return {
    ...real,
    checkMilestoneSettings: (...args: unknown[]) => api.check(...args),
    applyMilestoneSettings: (...args: unknown[]) => api.apply(...args),
  };
});

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track, optedOut: false, setOptOut: vi.fn() }),
}));

import { MemexSettings } from '../../pages/MemexSettings';
import { MilestonesSwitchProvider, useMilestonesSwitch } from '../milestones/MilestonesSwitch';
import { MilestoneSettingsClashError, type MilestoneSettingsCheck } from '../../api/milestones';

const READY: MilestoneSettingsCheck = {
  kind: 'switch_on',
  ok: true,
  summary: 'Ready',
  group: 'milestone',
  renames: { tags: 0, specs: 0 },
  clashes: [],
  clashCount: 0,
};

const TWO_TAGS: MilestoneSettingsCheck = {
  kind: 'switch_on',
  ok: false,
  summary: 'Update these first',
  group: 'milestone',
  renames: { tags: 0, specs: 0 },
  clashes: [
    {
      kind: 'two_tags',
      message: 'A Spec carries two tags from the milestone group',
      tags: [
        { id: 't1', label: 'milestone::beta', milestone: null },
        { id: 't2', label: 'milestone::ga', milestone: null },
      ],
      specs: [{ id: 'd12', handle: 'spec-12', title: 'Billing export', docType: 'spec', archived: false }],
      specCount: 1,
    },
  ],
  clashCount: 3,
};

const RENAMES: MilestoneSettingsCheck = {
  kind: 'group_change',
  ok: true,
  summary: 'Renames 2 tags (used on 5 Specs)',
  group: 'release',
  renames: { tags: 2, specs: 5 },
  clashes: [],
  clashCount: 0,
};

const NAME_TAKEN: MilestoneSettingsCheck = {
  kind: 'group_change',
  ok: false,
  summary: 'Update these first',
  group: 'release',
  renames: { tags: 0, specs: 0 },
  clashes: [
    {
      kind: 'name_taken',
      message: 'release::beta already exists',
      tags: [
        { id: 't1', label: 'milestone::beta', milestone: 'ms-1' },
        { id: 't9', label: 'release::beta', milestone: null },
      ],
      specs: [{ id: 'd4', handle: 'spec-4', title: 'Login flow', docType: 'spec', archived: false }],
      specCount: 21,
    },
  ],
  clashCount: 1,
};

function memex(enabled: boolean, group: string) {
  return {
    id: 'mx-1',
    namespaceId: 'ns-1',
    slug: 'team',
    name: 'Team',
    visibility: 'private' as const,
    milestonesEnabled: enabled,
    milestoneTagGroup: group,
  };
}

function renderSettings() {
  return render(
    <MemoryRouter initialEntries={['/acme/team/settings']}>
      <MilestonesSwitchProvider namespace="acme" memex="team">
        <MemexSettings />
      </MilestonesSwitchProvider>
    </MemoryRouter>,
  );
}

async function section() {
  renderSettings();
  return screen.findByTestId('milestones-settings');
}

beforeEach(() => {
  state.role = 'administrator';
  state.enabled = false;
  state.group = 'milestone';
  api.check.mockReset();
  api.apply.mockReset();
  track.mockReset();
});

describe('spec-590 t-14: who sees the Milestones section', () => {
  it('a member sees no Milestones settings at all', async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    state.role = 'member';
    renderSettings();
    expect(await screen.findByText('Only administrators can configure this Memex.')).toBeInTheDocument();
    expect(screen.queryByTestId('milestones-settings')).not.toBeInTheDocument();
  });

  it('an org admin sees the switch, labelled and off by default, with no tag group yet', async () => {
    tagAc(AC(1));
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(within(s).getByText('Off · nobody in this Memex sees Milestones')).toBeInTheDocument();
    expect(within(s).queryByRole('button', { name: 'Change…' })).not.toBeInTheDocument();
  });

  it('once on, the tag group shows with Change… and the one-milestone line', async () => {
    tagAc(AC(1));
    state.enabled = true;
    const s = await section();
    expect(await within(s).findByText('On · everyone in this Memex sees Milestones under Specs')).toBeInTheDocument();
    expect(within(s).getByTestId('milestones-tag-group').textContent).toBe('milestone');
    expect(within(s).getByRole('button', { name: 'Change…' })).toBeInTheDocument();
    expect(within(s).getByText(/carries a tag from this group, and so can be in only one/)).toBeInTheDocument();
  });
});

describe('spec-590 t-14: switching on runs the check first (ac-33)', () => {
  it('Ready → Turn on applies, tracks the new state and the section follows', async () => {
    tagAc(AC(33));
    tagAc(AC(1));
    api.check.mockResolvedValue(READY);
    api.apply.mockResolvedValue({ memex: memex(true, 'milestone'), check: READY });
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));

    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    expect(api.check).toHaveBeenCalledWith('mx-1', { milestonesEnabled: true });
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
    // Nothing applied before the person confirms.
    expect(api.apply).not.toHaveBeenCalled();

    const apply = within(dialog).getByRole('button', { name: 'Turn on' });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('mx-1', { milestonesEnabled: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: true });
    expect(await within(s).findByText('On · everyone in this Memex sees Milestones under Specs')).toBeInTheDocument();
  });

  it('clashes → the list with Update these first, and Turn on stays disabled', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValue(TWO_TAGS);
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));

    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    expect(await within(dialog).findByText('Update these first')).toBeInTheDocument();
    const clashes = within(dialog).getByTestId('milestones-clash-list');
    expect(within(clashes).getByText('milestone::beta')).toBeInTheDocument();
    expect(within(clashes).getByText('milestone::ga')).toBeInTheDocument();
    expect(within(clashes).getByText(/spec-12/)).toBeInTheDocument();
    expect(within(clashes).getByText(/Billing export/)).toBeInTheDocument();
    // clashCount 3, one listed: the rest are counted, never silently dropped.
    expect(within(dialog).getByText('and 2 more clashes')).toBeInTheDocument();

    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeDisabled();
    expect(api.apply).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it('a 409 on apply shows the check it carries and leaves the switch off', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValue(READY);
    api.apply.mockRejectedValue(new MilestoneSettingsClashError('Update these first', TWO_TAGS));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Turn on' }));

    expect(await within(dialog).findByTestId('milestones-clash-list')).toBeInTheDocument();
    expect(within(dialog).getByText('Update these first')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeDisabled();
    expect(track).not.toHaveBeenCalled();
    expect(within(s).getByRole('switch', { name: 'Milestones' }).getAttribute('aria-checked')).toBe('false');
  });

  it('Escape closes the dialog without applying', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValue(READY);
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.apply).not.toHaveBeenCalled();
  });
});

describe('spec-590 t-14: switching off', () => {
  it('applies straight away (no check) and tracks on:false', async () => {
    tagAc(AC(1));
    state.enabled = true;
    api.apply.mockResolvedValue({ memex: memex(false, 'milestone'), check: { ...READY, kind: 'switch_off' } });
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(sw);

    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('mx-1', { milestonesEnabled: false }));
    expect(api.check).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: false });
    expect(await within(s).findByText('Off · nobody in this Memex sees Milestones')).toBeInTheDocument();
  });
});

describe('spec-590 t-14: Change… runs the same check (ac-1, ac-33)', () => {
  async function openChange() {
    state.enabled = true;
    const s = await section();
    fireEvent.click(await within(s).findByRole('button', { name: 'Change…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the milestone tag group' });
    const input = within(dialog).getByLabelText('New tag group');
    fireEvent.change(input, { target: { value: 'release' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check' }));
    return { s, dialog, input };
  }

  it('Renames N tags (used on M Specs) → Apply moves the group', async () => {
    tagAc(AC(1));
    tagAc(AC(33));
    api.check.mockResolvedValue(RENAMES);
    api.apply.mockResolvedValue({ memex: memex(true, 'release'), check: RENAMES });
    const { s, dialog } = await openChange();

    expect(await within(dialog).findByText('Renames 2 tags (used on 5 Specs)')).toBeInTheDocument();
    expect(api.check).toHaveBeenCalledWith('mx-1', { milestoneTagGroup: 'release' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('mx-1', { milestoneTagGroup: 'release' }));
    await waitFor(() => expect(within(s).getByTestId('milestones-tag-group').textContent).toBe('release'));
    // A group change is not a toggle: nothing tracked.
    expect(track).not.toHaveBeenCalled();
  });

  it('a name clash → Update these first, Apply disabled, the Specs counted', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValue(NAME_TAKEN);
    const { dialog } = await openChange();

    expect(await within(dialog).findByText('Update these first')).toBeInTheDocument();
    const clashes = within(dialog).getByTestId('milestones-clash-list');
    expect(within(clashes).getByText('release::beta')).toBeInTheDocument();
    expect(within(clashes).getByText(/spec-4/)).toBeInTheDocument();
    expect(within(clashes).getByText('and 20 more Specs')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeDisabled();
  });

  it('editing the group after a clean check disables Apply until checked again', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValue(RENAMES);
    const { dialog, input } = await openChange();
    await within(dialog).findByText('Renames 2 tags (used on 5 Specs)');
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeEnabled();

    fireEvent.change(input, { target: { value: 'releases' } });
    expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(within(dialog).queryByText('Renames 2 tags (used on 5 Specs)')).not.toBeInTheDocument();
  });
});

describe('spec-590 t-14: an apply that finishes after the admin leaves still reaches the shell', () => {
  function SwitchProbe() {
    const { status, enabled } = useMilestonesSwitch();
    return <div data-testid="switch-probe" data-status={status} data-enabled={String(enabled)} />;
  }

  function harness(showSettings: boolean) {
    return (
      <MemoryRouter initialEntries={['/acme/team/settings']}>
        <MilestonesSwitchProvider namespace="acme" memex="team">
          {showSettings && <MemexSettings />}
          <SwitchProbe />
        </MilestonesSwitchProvider>
      </MemoryRouter>
    );
  }

  it('Turn on resolving after the dialog and section unmounted still updates the provider', async () => {
    tagAc(AC(1));
    api.check.mockResolvedValue(READY);
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(api.apply).toHaveBeenCalled());

    // The admin navigates away mid-apply: settings page and dialog unmount.
    rerender(harness(false));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('false');

    await act(async () => {
      finishApply({ memex: memex(true, 'milestone'), check: READY });
    });
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('true');
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: true });
  });

  it('Switch off resolving after the section unmounted still updates the provider', async () => {
    tagAc(AC(1));
    state.enabled = true;
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(sw);
    await waitFor(() => expect(api.apply).toHaveBeenCalled());

    rerender(harness(false));
    await act(async () => {
      finishApply({ memex: memex(false, 'milestone'), check: { ...READY, kind: 'switch_off' } });
    });
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('false');
    expect(screen.getByTestId('switch-probe').dataset.status).toBe('ready');
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: false });
  });
});

describe('spec-590 t-14: review follow-ups on the section and dialog', () => {
  it('while the switch is still being read, no Off line is claimed', async () => {
    tagAc(AC(1));
    renderSettings();
    const s = screen.getByTestId('milestones-settings');
    // Synchronously after render the read is still in flight.
    expect(within(s).queryByText('Off · nobody in this Memex sees Milestones')).not.toBeInTheDocument();
    expect(within(s).getByText('Loading…')).toBeInTheDocument();
    expect(await within(s).findByText('Off · nobody in this Memex sees Milestones')).toBeInTheDocument();
  });

  it('Check again re-runs the switch-on check after a clash, and Turn on enables once clean', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValueOnce(TWO_TAGS).mockResolvedValueOnce(READY);
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    await within(dialog).findByText('Update these first');
    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
    expect(api.check).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
  });

  it('Check again is offered after a 409 clash on apply', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValueOnce(READY).mockResolvedValueOnce(READY);
    api.apply.mockRejectedValueOnce(new MilestoneSettingsClashError('Update these first', TWO_TAGS));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Turn on' }));
    await within(dialog).findByTestId('milestones-clash-list');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeEnabled();
  });

  it('a failed check is announced as an alert, with Check again', async () => {
    tagAc(AC(33));
    api.check.mockRejectedValueOnce(new Error('The check could not run.')).mockResolvedValueOnce(READY);
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('The check could not run.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
  });

  it('one always-mounted polite live region carries Checking… and then the result', async () => {
    tagAc(AC(33));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check.mockReturnValue(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });

    const live = within(dialog).getByTestId('milestones-check-status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toContain('Checking…');
    await act(async () => finishCheck(READY));
    // The same node, now holding the result.
    expect(within(dialog).getByTestId('milestones-check-status')).toBe(live);
    expect(live.textContent).toContain('Ready');
    expect(dialog.querySelectorAll('[aria-live]')).toHaveLength(1);
  });
});
