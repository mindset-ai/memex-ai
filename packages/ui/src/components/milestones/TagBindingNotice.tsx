// spec-590 t-37 — why a milestone's tag can't be renamed out of the milestone tag group,
// said in the Rename dialog BEFORE the action is offered (issue-6, ac-56).
//
// The server refuses it (ac-30, dec-12); this only stops the page offering it. The words
// follow the catalogue's `milestone` field:
//   - switch on  ({ handle, title, archived }): names and links the milestone, marking
//     an archived one;
//   - switch off ({ bound: true }): names nothing (ac-38).
// Either way the way forward needs no one: rename it within the group.
//
// spec-599 t-5: Delete (and Archive) of a milestone's tag no longer reach a confirm with
// this notice beside it; they open TagMilestoneDialog (components/TagArchiveDialogs.tsx),
// so this notice is the Rename dialog's only.
//
// The notice carries an id: the dialog points its accessible description at it, so a
// screen reader hears why the confirm is disabled (a disabled button takes no focus).
//
// Under components/milestones/, not hooks/ (the spec-582 vocabulary guard).

import { Link } from 'react-router-dom';
import type { TagMilestone } from '../../api/docs';
import { useMilestoneHref } from '../tagLinks';

const COPY = {
  named: (group: string) => `, so it can't leave the milestone tag group. You can still rename it within "${group}".`,
  hidden: (group: string) =>
    `This tag belongs to a milestone, so it can't leave its tag group. You can still rename it within "${group}".`,
} as const;

interface TagBindingNoticeProps {
  /** The element id — the dialog's aria-describedby points here. */
  id: string;
  /** The tag as the person reads it, `scope::value`. */
  label: string;
  milestone: TagMilestone;
  /** The milestone tag group the tag may still be renamed within. */
  tagGroup: string;
}

const NOTICE_CLASS = 'text-sm text-status-warning-text';
const LINK_CLASS = 'font-medium text-accent hover:underline';

function NamedBinding({
  id,
  label,
  milestone,
  tagGroup,
}: Omit<TagBindingNoticeProps, 'milestone'> & { milestone: { handle: string; title: string; archived: boolean } }) {
  const href = useMilestoneHref(milestone.handle);
  return (
    <p id={id} data-testid="tag-milestone-binding" className={NOTICE_CLASS}>
      {label} belongs to milestone{' '}
      <Link to={href} className={LINK_CLASS}>
        {`${milestone.handle} (${milestone.title})`}
      </Link>
      {milestone.archived ? ' (archived)' : ''}
      {COPY.named(tagGroup)}
    </p>
  );
}

export function TagBindingNotice({ id, label, milestone, tagGroup }: TagBindingNoticeProps) {
  return 'handle' in milestone ? (
    <NamedBinding id={id} label={label} milestone={milestone} tagGroup={tagGroup} />
  ) : (
    <p id={id} data-testid="tag-milestone-binding" className={NOTICE_CLASS}>
      {COPY.hidden(tagGroup)}
    </p>
  );
}
