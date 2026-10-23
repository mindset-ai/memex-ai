// spec-590 t-37 — why a milestone's tag can't be deleted, or renamed out of the milestone
// tag group, said in the tag dialog BEFORE the action is offered (issue-6, ac-56).
//
// The server refuses both (ac-30, dec-12); this only stops the page offering them. The
// words follow the catalogue's `milestone` field:
//   - switch on  ({ handle, title, archived }): names and links the milestone, marking
//     an archived one;
//   - switch off ({ bound: true }): names nothing (ac-38). Delete says how to resolve it,
//     with "Memex settings" a link for an org admin only — the one person who can act on
//     it, as on the switched-off Milestones page (std-34). Rename gives the way forward
//     that needs no one: rename it within the group.
//
// Every sentence lives in COPY below, in one place: the delete wording is Will's (c-69);
// the rename wording is awaiting his approval.
//
// The notice carries an id: the dialog points its accessible description at it, so a
// screen reader hears why the confirm is disabled (a disabled button takes no focus).
//
// Under components/milestones/, not hooks/ (the spec-582 vocabulary guard).

import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { TagMilestone } from '../../api/docs';
import { parseTenantFromPathname, tenantPathFor } from '../../utils/tenantUrl';
import { useMemexAdmin } from './useMemexAdmin';

type TagBindingAction = 'delete' | 'rename';

const COPY = {
  named: {
    delete: "A milestone's tag can't be deleted.",
    rename: (group: string) => `, so it can't leave the milestone tag group. You can still rename it within "${group}".`,
  },
  hidden: {
    delete: (settings: ReactNode) => (
      <>
        This tag belongs to a milestone, so it can't be deleted. Milestones can be re-enabled from {settings} in order
        to break the link.
      </>
    ),
    rename: (group: string) =>
      `This tag belongs to a milestone, so it can't leave its tag group. You can still rename it within "${group}".`,
  },
} as const;

interface TagBindingNoticeProps {
  /** The element id — the dialog's aria-describedby points here. */
  id: string;
  /** The tag as the person reads it, `scope::value`. */
  label: string;
  milestone: TagMilestone;
  action: TagBindingAction;
  /** The milestone tag group the tag may still be renamed within. */
  tagGroup: string;
}

const NOTICE_CLASS = 'text-sm text-status-warning-text';
const LINK_CLASS = 'font-medium text-accent hover:underline';

function useMilestoneHref(handle: string): string | null {
  const tenant = parseTenantFromPathname(useLocation().pathname);
  return tenant ? tenantPathFor(tenant.namespace, tenant.memex, `/milestones/${handle}`) : null;
}

function NamedBinding({
  id,
  label,
  milestone,
  action,
  tagGroup,
}: Omit<TagBindingNoticeProps, 'milestone'> & { milestone: { handle: string; title: string; archived: boolean } }) {
  const href = useMilestoneHref(milestone.handle);
  const name = `${milestone.handle} (${milestone.title})`;
  return (
    <p id={id} data-testid="tag-milestone-binding" className={NOTICE_CLASS}>
      {label} belongs to milestone{' '}
      {href ? (
        <Link to={href} className={LINK_CLASS}>
          {name}
        </Link>
      ) : (
        name
      )}
      {milestone.archived ? ' (archived)' : ''}
      {action === 'delete' ? `. ${COPY.named.delete}` : COPY.named.rename(tagGroup)}
    </p>
  );
}

function HiddenBinding({ id, action, tagGroup }: Pick<TagBindingNoticeProps, 'id' | 'action' | 'tagGroup'>) {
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
    <p id={id} data-testid="tag-milestone-binding" className={NOTICE_CLASS}>
      {action === 'delete' ? COPY.hidden.delete(settings) : COPY.hidden.rename(tagGroup)}
    </p>
  );
}

export function TagBindingNotice({ id, label, milestone, action, tagGroup }: TagBindingNoticeProps) {
  return 'handle' in milestone ? (
    <NamedBinding id={id} label={label} milestone={milestone} action={action} tagGroup={tagGroup} />
  ) : (
    <HiddenBinding id={id} action={action} tagGroup={tagGroup} />
  );
}
