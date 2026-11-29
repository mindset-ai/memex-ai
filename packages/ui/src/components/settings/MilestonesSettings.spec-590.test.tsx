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
//   - t-36 (ac-55): a clean switch-on check applies at once with no dialog; only a
//     clash (from the check or a 409 on apply) opens the switch-on dialog;
//   - settings.milestones_toggled is tracked with the new state only (ac-40, std-35).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const { state } = vi.hoisted(() => ({
  state: {
    role: 'administrator' as 'administrator' | 'member',
    enabled: false,
    group: 'milestone',
    fetchFails: false,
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
    state.fetchFails
      ? Promise.reject(new Error('network down'))
      : Promise.resolve({ memexId: 'mx-1', milestonesEnabled: state.enabled, milestoneTagGroup: state.group }),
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
    <MemoryRouter initialEntries={['/acme/team/settings?tab=features']}>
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
  state.fetchFails = false;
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
    // spec-649: a member reads the same Features list, Milestones as a plain row with no switch.
    expect(await screen.findByTestId('feature-row-milestones')).toBeInTheDocument();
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
    expect(within(s).getByTestId('milestones-tag-group')).toHaveValue('milestone');
    expect(within(s).getByRole('button', { name: 'Change…' })).toBeInTheDocument();
    expect(within(s).getByText(/carries a tag from this group, like/)).toHaveTextContent(
      'A Spec belongs to a milestone when it carries a tag from this group, like milestone::checkout-v2, so it can be in only one.',
    );
  });
});

// spec-590 t-36 (issue-4, ac-55): pressing the switch runs the switch-on check (ac-33)
// itself. A clean Memex (ok, no clash) turns on at once, with no dialog; only a Memex
// with something to show opens the check dialog, seeded with the answer it already has.
describe('spec-590 t-36: switching on runs the check, and a clean Memex applies at once (ac-55, ac-33)', () => {
  it('a clean check turns Milestones on with no dialog, and tracks on:true exactly once', async () => {
    tagAc(AC(55));
    tagAc(AC(33));
    tagAc(AC(1));
    api.check.mockResolvedValue(READY);
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);

    // The same check runs first, then the apply follows with no confirm step.
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('mx-1', { milestonesEnabled: true }));
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(api.check).toHaveBeenCalledWith('mx-1', { milestonesEnabled: true });
    // No dialog, even while the apply is still in flight.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await act(async () => {
      finishApply({ memex: memex(true, 'milestone'), check: READY });
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(within(s).getByText('On · everyone in this Memex sees Milestones under Specs')).toBeInTheDocument();
    expect(within(s).getByTestId('milestones-tag-group')).toHaveValue('milestone');
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: true });
  });

  // t-36 review M1: a natively disabled button drops focus to <body>, so the flip goes
  // unannounced and the dialog's trap would store <body> as its opener. While a toggle
  // runs the switch is aria-disabled instead: still focusable, and the in-flight guard
  // ignores a second press.
  it('the switch is busy and aria-disabled, but stays focused and enabled, while the check and the apply run', async () => {
    tagAc(AC(55));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check.mockReturnValue(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    sw.focus();
    fireEvent.click(sw);

    // Checking: busy and aria-disabled, never natively disabled, and still focused.
    await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBe('true'));
    expect(sw).toBeEnabled();
    expect(sw).toHaveFocus();
    expect(sw.getAttribute('aria-busy')).toBe('true');
    expect(within(s).getByText('Turning on…')).toBeInTheDocument();
    // A second press while busy runs nothing more.
    fireEvent.click(sw);
    expect(api.check).toHaveBeenCalledTimes(1);

    // Applying: still busy, still focused.
    await act(async () => finishCheck(READY));
    await waitFor(() => expect(api.apply).toHaveBeenCalledTimes(1));
    expect(sw.getAttribute('aria-disabled')).toBe('true');
    expect(sw).toBeEnabled();
    expect(sw).toHaveFocus();
    expect(sw.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(sw);
    expect(api.apply).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishApply({ memex: memex(true, 'milestone'), check: READY });
    });
    expect(sw).toHaveFocus();
    expect(sw.getAttribute('aria-disabled')).not.toBe('true');
    expect(sw.getAttribute('aria-busy')).toBe('false');
    expect(within(s).queryByText('Turning on…')).not.toBeInTheDocument();
  });

  it('after a clash opens the dialog, Escape returns focus to the switch', async () => {
    tagAc(AC(55));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check.mockReturnValue(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    sw.focus();
    fireEvent.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-busy')).toBe('true'));
    expect(sw).toHaveFocus();

    await act(async () => finishCheck(TWO_TAGS));
    await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sw).toHaveFocus();
  });

  it('the state line is an always-mounted polite live region, so Turning on… and the result are heard', async () => {
    tagAc(AC(55));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check.mockReturnValue(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));
    api.apply.mockResolvedValue({ memex: memex(true, 'milestone'), check: READY });
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    const line = s.querySelector('#milestones-settings-state') as HTMLElement;
    expect(line.getAttribute('aria-live')).toBe('polite');

    fireEvent.click(sw);
    await waitFor(() => expect(line.textContent).toBe('Turning on…'));
    await act(async () => finishCheck(READY));
    await waitFor(() => expect(line.textContent).toBe('On · everyone in this Memex sees Milestones under Specs'));
    // The same node throughout: a region that mounts with its text is often not announced.
    expect(s.querySelector('#milestones-settings-state')).toBe(line);
  });

  it('a check with clashes opens the dialog with the list, Turn on disabled, and runs no second check', async () => {
    tagAc(AC(55));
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
    expect(within(dialog).getByRole('button', { name: 'Check again' })).toBeInTheDocument();
    // The dialog shows the answer the switch already has; it does not ask again.
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(api.apply).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(within(s).getByRole('switch', { name: 'Milestones' }).getAttribute('aria-checked')).toBe('false');
  });

  it('a check that says ok but still counts a clash is not clean: the dialog opens', async () => {
    tagAc(AC(55));
    api.check.mockResolvedValue({ ...READY, clashCount: 1 });
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    expect(await screen.findByRole('dialog', { name: 'Turn on Milestones' })).toBeInTheDocument();
    expect(api.apply).not.toHaveBeenCalled();
  });

  it('a clean check followed by a 409 on apply opens the dialog showing the returned check', async () => {
    tagAc(AC(55));
    tagAc(AC(33));
    api.check.mockResolvedValue(READY);
    api.apply.mockRejectedValue(new MilestoneSettingsClashError('Update these first', TWO_TAGS));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));

    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    const clashes = within(dialog).getByTestId('milestones-clash-list');
    expect(within(clashes).getByText('milestone::ga')).toBeInTheDocument();
    expect(within(dialog).getByText('Update these first')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeDisabled();
    // The returned check is shown as is: no fresh check replaces it.
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(track).not.toHaveBeenCalled();
    expect(within(s).getByRole('switch', { name: 'Milestones' }).getAttribute('aria-checked')).toBe('false');
  });

  it('a failed check shows its error in the section, opens no dialog, and leaves the switch off', async () => {
    tagAc(AC(55));
    api.check.mockRejectedValueOnce(new Error('The check could not run.')).mockResolvedValueOnce(READY);
    api.apply.mockResolvedValue({ memex: memex(true, 'milestone'), check: READY });
    const s = await section();
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);

    const alert = await within(s).findByRole('alert');
    expect(alert.textContent).toContain('The check could not run.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.apply).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await waitFor(() => expect(sw).toBeEnabled());

    // Pressing again retries, and the error clears.
    fireEvent.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    expect(within(s).queryByText('The check could not run.')).not.toBeInTheDocument();
  });

  it('a failed apply (not a clash) shows its error, opens no dialog, and leaves the switch off', async () => {
    tagAc(AC(55));
    api.check.mockResolvedValue(READY);
    api.apply.mockRejectedValue(new Error('The server is busy. Try again.'));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));

    const alert = await within(s).findByRole('alert');
    expect(alert.textContent).toContain('The server is busy. Try again.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(track).not.toHaveBeenCalled();
    expect(within(s).getByRole('switch', { name: 'Milestones' }).getAttribute('aria-checked')).toBe('false');
  });

  it('from the dialog, Turn on applies once the check is clean, and tracks on:true once', async () => {
    tagAc(AC(33));
    tagAc(AC(1));
    api.check.mockResolvedValueOnce(TWO_TAGS).mockResolvedValueOnce(READY);
    api.apply.mockResolvedValue({ memex: memex(true, 'milestone'), check: READY });
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: true });
    expect(await within(s).findByText('On · everyone in this Memex sees Milestones under Specs')).toBeInTheDocument();
  });

  it('Escape closes the dialog without applying', async () => {
    tagAc(AC(33));
    api.check.mockResolvedValue(TWO_TAGS);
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
    await waitFor(() => expect(within(s).getByTestId('milestones-tag-group')).toHaveValue('release'));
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

  function harness(showSettings: boolean, tenantMemex = 'team') {
    return (
      <MemoryRouter initialEntries={['/acme/team/settings?tab=features']}>
        <MilestonesSwitchProvider namespace="acme" memex={tenantMemex}>
          {showSettings && <MemexSettings />}
          <SwitchProbe />
        </MilestonesSwitchProvider>
      </MemoryRouter>
    );
  }

  // t-36 review L1: the press is the admin's request, so a clean check that lands after
  // the section has gone still applies, once; a clash that lands then changes nothing.
  it('a clean check resolving after the section unmounted still applies once and tracks once', async () => {
    tagAc(AC(55));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check.mockReturnValue(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));
    api.apply.mockResolvedValue({ memex: memex(true, 'milestone'), check: READY });

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);
    await waitFor(() => expect(api.check).toHaveBeenCalledTimes(1));

    rerender(harness(false));
    await act(async () => finishCheck(READY));
    await waitFor(() => expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('true'));
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: true });
  });

  it('a clash resolving after the section unmounted opens no dialog, applies nothing and tracks nothing', async () => {
    tagAc(AC(55));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check.mockReturnValue(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);
    await waitFor(() => expect(api.check).toHaveBeenCalledTimes(1));

    rerender(harness(false));
    await act(async () => finishCheck(TWO_TAGS));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.apply).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('false');
  });

  // t-36 review L3: an apply that lands after the admin switched Memex is dropped by the
  // provider (it is bound to the tenant it was pressed in), and is not tracked either.
  it('a switch-on that lands after the tenant changed is neither reflected nor tracked', async () => {
    tagAc(AC(55));
    api.check.mockResolvedValue(READY);
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);
    await waitFor(() => expect(api.apply).toHaveBeenCalled());

    // The admin switches to another Memex mid-apply.
    rerender(harness(false, 'other'));
    await waitFor(() => expect(screen.getByTestId('switch-probe').dataset.status).toBe('ready'));
    await act(async () => {
      finishApply({ memex: memex(true, 'milestone'), check: READY });
    });
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('false');
    expect(track).not.toHaveBeenCalled();
  });

  it('a clean switch-on resolving after the section unmounted still updates the provider', async () => {
    tagAc(AC(1));
    tagAc(AC(55));
    api.check.mockResolvedValue(READY);
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    const sw = await within(s).findByRole('switch', { name: 'Milestones' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);
    await waitFor(() => expect(api.apply).toHaveBeenCalled());

    // The admin navigates away mid-apply: the settings page unmounts.
    rerender(harness(false));
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('false');

    await act(async () => {
      finishApply({ memex: memex(true, 'milestone'), check: READY });
    });
    expect(screen.getByTestId('switch-probe').dataset.enabled).toBe('true');
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('settings.milestones_toggled', { on: true });
  });

  it('Turn on resolving after the dialog and section unmounted still updates the provider', async () => {
    tagAc(AC(1));
    api.check.mockResolvedValueOnce(TWO_TAGS).mockResolvedValueOnce(READY);
    let finishApply: (v: unknown) => void = () => {};
    api.apply.mockReturnValue(new Promise((resolve) => (finishApply = resolve)));

    const { rerender } = render(harness(true));
    const s = await screen.findByTestId('milestones-settings');
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    await within(dialog).findByText('Ready');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));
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
    // Nor is a group or an example pill shown before the server has answered.
    expect(within(s).queryByTestId('milestones-tag-group')).not.toBeInTheDocument();
    expect(within(s).queryByTestId('tag-chip')).not.toBeInTheDocument();
    expect(await within(s).findByText('Off · nobody in this Memex sees Milestones')).toBeInTheDocument();
  });

  it('when the switch cannot be read, the section says so and shows no group or example pill', async () => {
    tagAc(AC(1));
    state.enabled = true;
    state.fetchFails = true;
    const s = await section();
    expect(
      await within(s).findByText('Could not read the Milestones settings. Reload the page to try again.'),
    ).toBeInTheDocument();
    expect(within(s).getByRole('switch', { name: 'Milestones' })).toBeDisabled();
    expect(within(s).queryByTestId('milestones-tag-group')).not.toBeInTheDocument();
    expect(within(s).queryByTestId('tag-chip')).not.toBeInTheDocument();
    expect(within(s).queryByRole('button', { name: 'Change…' })).not.toBeInTheDocument();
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
    tagAc(AC(55));
    api.check.mockResolvedValueOnce(READY).mockResolvedValueOnce(READY);
    api.apply.mockRejectedValueOnce(new MilestoneSettingsClashError('Update these first', TWO_TAGS));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    await within(dialog).findByTestId('milestones-clash-list');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Turn on' })).toBeEnabled();
  });

  it('a failed Check again is announced as an alert in the dialog, with Check again', async () => {
    tagAc(AC(33));
    api.check
      .mockResolvedValueOnce(TWO_TAGS)
      .mockRejectedValueOnce(new Error('The check could not run.'))
      .mockResolvedValueOnce(READY);
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('The check could not run.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(await within(dialog).findByText('Ready')).toBeInTheDocument();
  });

  it('one always-mounted polite live region carries Checking… and then the result', async () => {
    tagAc(AC(33));
    let finishCheck: (v: MilestoneSettingsCheck) => void = () => {};
    api.check
      .mockResolvedValueOnce(TWO_TAGS)
      .mockReturnValueOnce(new Promise<MilestoneSettingsCheck>((resolve) => (finishCheck = resolve)));
    const s = await section();
    fireEvent.click(await within(s).findByRole('switch', { name: 'Milestones' }));
    const dialog = await screen.findByRole('dialog', { name: 'Turn on Milestones' });

    const live = within(dialog).getByTestId('milestones-check-status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toContain('Update these first');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check again' }));
    expect(live.textContent).toContain('Checking…');
    await act(async () => finishCheck(READY));
    // The same node, now holding the result.
    expect(within(dialog).getByTestId('milestones-check-status')).toBe(live);
    expect(live.textContent).toContain('Ready');
    expect(dialog.querySelectorAll('[aria-live]')).toHaveLength(1);
  });
});

// spec-590 t-32 — the section aligned with the prototype's layout (Will's visual
// review, 2026-10-22, items 30–33): one short description, the switch in its own
// bordered row, the tag group as a full-width read-only field with Change… beside
// it, and one helper sentence whose example pill is built from the CURRENT group.
describe('spec-590 t-32: the section layout (items 30–33)', () => {
  it('item 30: the heading carries one short description, and no admin-only or applies-to-all line', async () => {
    tagAc(AC(1));
    const s = await section();
    const heading = within(s).getByRole('heading', { name: 'Milestones', level: 3 });
    expect(heading).toBeInTheDocument();
    expect(
      within(s).getByText('Group the Specs that deliver one outcome, on a page with its need, ACs and progress.'),
    ).toBeInTheDocument();
    expect(within(s).queryByText(/Applies to everyone in this Memex/)).not.toBeInTheDocument();
    expect(within(s).queryByText(/Only org admins can change these/)).not.toBeInTheDocument();
    // The page's own section convention: a border-t divider above the section.
    expect(s.className).toContain('border-t');
  });

  it('item 31: the switch sits in its own bordered row with the title and the state line', async () => {
    tagAc(AC(1));
    const s = await section();
    const row = within(s).getByTestId('milestones-switch-row');
    expect(row.className).toContain('border');
    expect(row.className).toContain('rounded-lg');
    const sw = await within(row).findByRole('switch', { name: 'Milestones' });
    expect(sw).toBe(within(s).getByTestId('milestones-switch'));
    expect(within(row).getByText('Off · nobody in this Memex sees Milestones')).toBeInTheDocument();
    expect(sw.getAttribute('aria-describedby')).toBe('milestones-settings-state');
  });

  it('item 32: the tag group is a full-width read-only mono field with a md Change… button beside it', async () => {
    tagAc(AC(1));
    tagAc(AC(31));
    state.enabled = true;
    const s = await section();
    const field = await within(s).findByTestId('milestones-tag-group');
    expect(field).toHaveValue('milestone');
    expect(field.className).toContain('font-mono');
    // A native read-only input named by its label: the edit happens in the dialog.
    expect(within(s).getByRole('textbox', { name: 'Milestone tag group' })).toBe(field);
    expect(field).toHaveAttribute('readonly');
    // A long group can still be read in full.
    expect(field).toHaveAttribute('title', 'milestone');
    // Typing does not change it.
    fireEvent.change(field, { target: { value: 'something-else' } });
    expect(field).toHaveValue('milestone');

    const change = within(s).getByRole('button', { name: 'Change…' });
    // Beside the field, in the same row, and the default md size (never sm).
    expect(change.parentElement).toBe(field.parentElement);
    expect(change.className).toContain('px-3 py-1.5 text-sm');
    expect(change.className).not.toContain('text-xs');
  });

  it('item 32: Change… opens the same check dialog as before', async () => {
    tagAc(AC(31));
    tagAc(AC(33));
    state.enabled = true;
    const s = await section();
    fireEvent.click(await within(s).findByRole('button', { name: 'Change…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the milestone tag group' });
    expect(within(dialog).getByLabelText('New tag group')).toBeInTheDocument();
  });

  it('item 33: the helper sentence carries an example TagChip built from the current group', async () => {
    tagAc(AC(1));
    state.enabled = true;
    state.group = 'release';
    const s = await section();
    await within(s).findByTestId('milestones-tag-group');
    const chip = within(s).getByTestId('tag-chip');
    expect(within(chip).getByTestId('tag-chip-scope').textContent).toBe('release');
    expect(within(chip).getByTestId('tag-chip-value').textContent).toBe('checkout-v2');
  });

  it('item 33: after a group change applies, the example pill follows the new group', async () => {
    tagAc(AC(31));
    tagAc(AC(33));
    state.enabled = true;
    api.check.mockResolvedValue(RENAMES);
    api.apply.mockResolvedValue({ memex: memex(true, 'release'), check: RENAMES });
    const s = await section();
    fireEvent.click(await within(s).findByRole('button', { name: 'Change…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the milestone tag group' });
    fireEvent.change(within(dialog).getByLabelText('New tag group'), { target: { value: 'release' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check' }));
    await within(dialog).findByText('Renames 2 tags (used on 5 Specs)');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(within(s).getByTestId('milestones-tag-group')).toHaveValue('release'));
    expect(within(within(s).getByTestId('tag-chip')).getByTestId('tag-chip-scope').textContent).toBe('release');
  });

  it('with Milestones off there is no tag group field and no example pill', async () => {
    tagAc(AC(1));
    const s = await section();
    await within(s).findByText('Off · nobody in this Memex sees Milestones');
    expect(within(s).queryByTestId('milestones-tag-group')).not.toBeInTheDocument();
    expect(within(s).queryByTestId('tag-chip')).not.toBeInTheDocument();
  });
});
