// spec-649: the Members tab of Memex settings. Org membership grants access to every
// Memex in the org (std-4), so a team Memex's members are its org's active members. A
// Personal Memex has no org and so no one else to list; it says so instead of calling
// the org API (the "List members failed: 404" the old Org configuration showed).

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { listTeamMembersApi, type TeamMemberDto } from '../../api/org';
import type { MembershipSummary } from '../../api/client';
import { useAuth } from '../AuthContext';
import { Alert } from '../ui/Alert';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { Spinner } from '../Spinner';
import { InviteMembersDialog } from '../InviteMembersDialog';
import { tenantPath } from '../../utils/tenantUrl';

export function MembersSettings({ membership }: { membership: MembershipSummary | undefined }) {
  const { token } = useAuth();
  const isTeam = membership?.kind === 'team';
  const isAdmin = membership?.role === 'administrator';
  const [members, setMembers] = useState<TeamMemberDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);

  useEffect(() => {
    if (!isTeam) return;
    let cancelled = false;
    listTeamMembersApi(token)
      .then((list) => {
        if (!cancelled) setMembers(list);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [isTeam, token]);

  if (!isTeam) {
    return (
      <section className="space-y-2" data-testid="members-settings">
        <h3 className="text-sm font-semibold text-heading">Members</h3>
        <p className="text-sm text-secondary" data-testid="members-personal-empty">
          This is your Personal Memex, so you are its only member. To work with teammates, create
          an organisation from the Memex switcher.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-4" data-testid="members-settings">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-heading">Members</h3>
          <p className="text-sm text-secondary mt-1">
            Everyone in {membership?.name ?? 'this organisation'} can open every Memex in it.
            {isAdmin && (
              <>
                {' '}
                Change roles or remove people in{' '}
                <Link to={tenantPath('/org')} className="font-medium text-accent hover:underline">
                  Organisation
                </Link>
                .
              </>
            )}
          </p>
        </div>
        {isAdmin && (
          <Button type="button" size="sm" onClick={() => setInviteOpen(true)} data-testid="members-invite">
            Invite teammates
          </Button>
        )}
      </div>
      {error && (
        <Alert variant="danger" size="md">
          Could not read this Memex's members. Reload the page to try again.
        </Alert>
      )}
      {!members && !error && <Spinner />}
      {members && (
        <ul className="divide-y divide-edge rounded-lg border border-edge" data-testid="members-list">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 px-3 py-2 text-sm" data-testid="members-row">
              <Avatar person={{ name: m.name ?? m.email, email: m.email, avatarLabel: m.avatarLabel, avatarColor: m.avatarColor }} size="sm" decorative />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-primary">{m.name || m.email}</span>
                {m.name && <span className="block truncate text-xs text-muted">{m.email}</span>}
              </span>
              <span className="text-xs text-muted">{m.role === 'administrator' ? 'Administrator' : 'Member'}</span>
            </li>
          ))}
        </ul>
      )}
      {inviteOpen && membership && (
        <InviteMembersDialog
          namespaceSlug={membership.slug}
          memexSlug={membership.memexSlug}
          orgName={membership.name}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </section>
  );
}
