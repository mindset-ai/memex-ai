// spec-590 t-37 — why a milestone's tag can't be deleted, or renamed out of the milestone
// tag group, said in the tag dialog BEFORE the action is offered (issue-6, ac-56).
//
// The server refuses both (ac-30, dec-12); this only stops the page offering them. The
// words follow the catalogue's `milestone` field:
//   - switch on  ({ handle, title, archived }): names and links the milestone;
//   - switch off ({ bound: true }): names nothing (ac-38) and says how to resolve it,
//     with "Memex settings" a link for an org admin only — the one person who can act on
//     it, as on the switched-off Milestones page (std-34).
//
// Under components/milestones/, not hooks/ (the spec-582 vocabulary guard).

import { Link, useLocation } from 'react-router-dom';
import type { TagMilestone } from '../../api/docs';
import { parseTenantFromPathname, tenantPathFor } from '../../utils/tenantUrl';
import { useMemexAdmin } from './useMemexAdmin';

export type TagBindingAction = 'delete' | 'rename';

interface TagBindingNoticeProps {
  /** The tag as the person reads it, `scope::value`. */
  label: string;
  milestone: TagMilestone;
  action: TagBindingAction;
  /** The milestone tag group, named in the rename refusal while the switch is on. */
  tagGroup: string;
}

const NOTICE_CLASS = 'text-sm text-status-warning-text';
const LINK_CLASS = 'font-medium text-accent hover:underline';

function useMilestoneHref(handle: string): string | null {
  const tenant = parseTenantFromPathname(useLocation().pathname);
  return tenant ? tenantPathFor(tenant.namespace, tenant.memex, `/milestones/${handle}`) : null;
}

function NamedBinding({
  label,
  milestone,
  action,
  tagGroup,
}: Omit<TagBindingNoticeProps, 'milestone'> & { milestone: { handle: string; title: string } }) {
  const href = useMilestoneHref(milestone.handle);
  const name = `${milestone.handle} (${milestone.title})`;
  return (
    <p data-testid="tag-milestone-binding" className={NOTICE_CLASS}>
      {label} belongs to milestone{' '}
      {href ? (
        <Link to={href} className={LINK_CLASS}>
          {name}
        </Link>
      ) : (
        name
      )}
      .{' '}
      {action === 'delete'
        ? "A milestone's tag can't be deleted."
        : `A milestone's tag can't be renamed out of the milestone tag group "${tagGroup}".`}
    </p>
  );
}

function HiddenBinding({ action }: { action: TagBindingAction }) {
  const { isOrgAdmin, settingsHref } = useMemexAdmin();
  const settings =
    isOrgAdmin && settingsHref ? (
      <Link to={settingsHref} className={LINK_CLASS}>
        Memex settings
      </Link>
    ) : (
      'Memex settings'
    );
  return (
    <p data-testid="tag-milestone-binding" className={NOTICE_CLASS}>
      {action === 'delete'
        ? "This tag belongs to a milestone, so it can't be deleted."
        : "This tag belongs to a milestone, so it can't be renamed out of its tag group."}{' '}
      Milestones can be re-enabled from {settings} in order to break the link.
    </p>
  );
}

export function TagBindingNotice({ label, milestone, action, tagGroup }: TagBindingNoticeProps) {
  return 'handle' in milestone ? (
    <NamedBinding label={label} milestone={milestone} action={action} tagGroup={tagGroup} />
  ) : (
    <HiddenBinding action={action} />
  );
}
