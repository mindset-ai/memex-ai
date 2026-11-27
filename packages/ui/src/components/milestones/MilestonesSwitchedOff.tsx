// spec-590 t-14 — what a milestones URL shows while the switch is off (ac-38, std-34).
//
// A bookmark or a shared ms-N link lands here instead of on a bare not-found. The
// sentence is the server's own refusal (MILESTONES_DISABLED_MESSAGE in @memex/shared),
// so the page and the MCP/REST surfaces can never word it differently. The settings
// link shows only to an org admin, the one person who can act on it.
//
// The route gate renders this; a milestone page that meets a MilestonesDisabledError
// from its own REST call (the switch was turned off while it was open) renders it too.

import { Link } from 'react-router-dom';
import { MILESTONES_DISABLED_MESSAGE } from '@memex/shared';
import { PageHeader } from '../PageHeader';
import { useMemexAdmin } from './useMemexAdmin';

export function MilestonesSwitchedOff() {
  const { isOrgAdmin, settingsHref } = useMemexAdmin();
  return (
    <div className="max-w-2xl mx-auto px-6 py-6 space-y-4" data-testid="milestones-switched-off">
      <PageHeader title="Milestones" />
      <p className="text-sm text-secondary">{MILESTONES_DISABLED_MESSAGE}</p>
      {isOrgAdmin && settingsHref && (
        <Link
          to={`${settingsHref}?tab=features`}
          className="inline-block text-sm font-medium text-accent hover:underline"
          data-testid="milestones-switched-off-settings-link"
        >
          Open Memex settings
        </Link>
      )}
    </div>
  );
}
