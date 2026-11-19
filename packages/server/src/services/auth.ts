import {
  upsertUserWithOutcome,
  getUserById,
  listMemberships,
  listMembershipsMatchingDomain,
  listEmptyOrgs,
  markNewUserInvited,
  type MembershipSummary,
} from "./users.js";
import { db } from "../db/connection.js";
import { orgMemberships } from "../db/schema.js";
import { saveSignupSource } from "./attribution.js";
import { upsertVerifiedDomain } from "./verified-domains.js";
import { consumeInviteToken } from "./invite-tokens.js";
// joinByDomain (auto-join via email-domain match) is intentionally NOT imported
// here anymore — std-6 / dec-6 of doc-15 routes domain matches through the
// consent prompt at /api/consent instead.
import { createOrgWithOwner, findOrgsClaimingDomain } from "./orgs.js";
import { ensurePersonalWorkspace } from "./user-namespaces.js";
import {
  gettingStartedFor,
  hasOrgOnlyWorkspace,
  hidesFeaturedDemo,
  isInNewExperience,
  needsAgentConnectionForGettingStarted,
  toUserExperience,
  type GettingStarted,
  type UserExperience,
} from "./new-experience.js";
import { hasConnectedAgent } from "./mcp-connection.js";
import { classifyReturningUser, settleReturningUser } from "./returning-users.js";
import { ValidationError } from "../types/errors.js";
import type { Memex, OrgMembership, User } from "../db/schema.js";
import { and, eq } from "drizzle-orm";

// Subset of Google ID token claims we care about. `hd` (hosted domain) is only present
// for Google Workspace users — its presence is the "corporate SSO" signal.
export interface SsoTokenPayload {
  email: string;
  hd?: string;
  /** spec-632 dec-3: unvalidated source parameters from the signup link. */
  signupSource?: unknown;
}

export type WorkspaceSetupStep = "verify_email" | "workspace" | "name" | null;

export interface SessionPayload {
  user: {
    id: string;
    email: string;
    name: string | null;
    status: "active" | "disabled";
    emailVerified: boolean;
    /** spec-444: ISO timestamp of the first permanent welcome-video dismiss; null = not yet dismissed. */
    videoWelcomedAt: string | null;
    /** spec-574: the letters the user nominated for their avatar; null = derive from the name. */
    avatarLabel: string | null;
    /** spec-574: the palette key the user picked for their avatar; null = the neutral default. */
    avatarColor: string | null;
    /** spec-629: the new-experience classification; null = an existing user. */
    experience: UserExperience | null;
  };
  memberships: MembershipSummary[];
  // The Memex this session is currently scoped to (null when ambiguous — see std-5).
  currentMemexId: string | null;
  currentRole: "member" | "administrator" | null;
  needsOnboarding: boolean;
  /** Server-driven feature-hide list (slugs the client should suppress). Sourced
   * from the HIDDEN_FEATURES env var via getHiddenFeatures(); fail-open ([]) when
   * unset. Reusable foundation for per-feature hiding (e.g. spec-148's Pulse). */
  hiddenFeatures: string[];
  /** spec-629: true when the release switch is on and this user is new or returning. */
  newExperience: boolean;
  /** spec-629: true when the release is on and this user is not an existing user. */
  featuredDemoHidden: boolean;
  /**
   * spec-634: which Getting Started this person has (services/new-experience.ts). Per
   * person, so a teammate's never changes with theirs. Absent on sessions cached before
   * this shipped.
   */
  gettingStarted: GettingStarted;
  /**
   * spec-629: what a new or invited user still has to do before entering the app.
   * `verify_email` comes first. `workspace`: create or join one. `name`: they have a
   * workspace and only need a name.
   * Null for everyone else; absent on sessions cached before this shipped.
   */
  workspaceSetup?: WorkspaceSetupStep;
  /** Server-issued JWT the client stores as `memex-auth-token`. Omitted when the
   * session is refreshed via /api/auth/me (the caller already has the token). */
  token?: string;
  /**
   * Orgs the user is an active member of that have no Memexes yet (doc-19 dec-1:
   * new orgs start empty). These are invisible in `memberships` (which is
   * memex-keyed) but must appear in the switcher so the user can navigate to them
   * and create their first Memex. Optional for back-compat with cached sessions.
   */
  emptyOrgs?: Array<{
    orgId: string;
    slug: string;
    name: string;
    role: "member" | "administrator";
  }>;
}

// Parses the HIDDEN_FEATURES env var (comma-separated feature slugs) into a list.
// Fail-open: an unset or empty var yields [] — never throws, never hides by default.
// Kept here as the single reusable parse site for every hideable feature.
// To CHANGE what's hidden per environment, see docs/feature-hiding.md (the runbook):
// the value that survives a deploy lives in the GCP Secret Manager secret
// memex-<env>-deploy-env, NOT the live Cloud Run env var. (Until spec-518 t-6 this
// comment named the DEPLOY_ENV_FILE GitHub secret, which CI no longer reads and which
// has since been deleted.)
export function getHiddenFeatures(): string[] {
  return (process.env.HIDDEN_FEATURES ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// spec-634: only an invited user who has not hidden Getting Started needs this, so nobody
// else pays for the read. It is a primary-key read of the journey rungs [per std-39].
function agentConnectedForGettingStarted(user: User): Promise<boolean> {
  return needsAgentConnectionForGettingStarted(user) ? hasConnectedAgent(user.id) : Promise.resolve(false);
}

export class MemexAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemexAccessError";
  }
}

export class DisabledUserError extends Error {
  constructor(email: string) {
    super(`User ${email} is disabled and cannot sign in`);
    this.name = "DisabledUserError";
  }
}

function pickCurrentMemex(
  memberships: MembershipSummary[],
  requestedMemexId?: string | null
): MembershipSummary | null {
  if (requestedMemexId) {
    const match = memberships.find((m) => m.memexId === requestedMemexId);
    if (!match) {
      throw new MemexAccessError(
        `User is not a member of memex ${requestedMemexId}`
      );
    }
    return match;
  }
  // Default to the personal memex when no specific memex is requested. A user has at most
  // one personal (enforced by unique(namespace_id)), so this is deterministic.
  const personal = memberships.find((m) => m.kind === "personal");
  if (personal) return personal;
  // spec-629: with no personal Memex, one writable Memex is the unambiguous choice; read-only
  // public rows do not make it ambiguous [per std-5].
  const writable = memberships.filter((m) => m.accessLevel !== "read");
  if (writable.length === 1) return writable[0];
  return memberships.length === 1 ? memberships[0] : null;
}

function workspaceSetupStep(
  user: User,
  memberships: MembershipSummary[],
  emptyOrgCount: number,
): WorkspaceSetupStep {
  if (!hasOrgOnlyWorkspace(user)) return null;
  if (!user.emailVerifiedAt) return "verify_email";
  // spec-633: the Personal Memex a returning user is leaving does not count as their workspace.
  const countsAsWorkspace = (m: MembershipSummary) =>
    m.accessLevel !== "read" && !(user.experience === "returning" && m.kind === "personal");
  const hasWorkspace = emptyOrgCount > 0 || memberships.some(countsAsWorkspace);
  if (!hasWorkspace) return "workspace";
  return user.name ? null : "name";
}

export async function handleSsoLogin(
  payload: SsoTokenPayload,
  requestedMemexId?: string | null,
  // spec-629: the classification for an account this sign-in creates.
  opts: { experience?: UserExperience | null } = {},
): Promise<SessionPayload> {
  if (!payload.email) {
    throw new ValidationError("SSO token has no email claim");
  }

  const outcome = await upsertUserWithOutcome(payload.email, "google", {
    experience: opts.experience,
  });
  const { created } = outcome;

  if (outcome.user.status === "disabled") {
    throw new DisabledUserError(outcome.user.email);
  }
  // spec-633: before this sign-in records anything of its own.
  const user = created ? outcome.user : await classifyReturningUser(outcome.user, "google");
  if (created) await saveSignupSource(user.id, payload.signupSource);

  // Provision the personal memex on first sign-in (idempotent); spec-629: not for new or
  // invited users, who work in org Memexes.
  await ensurePersonalWorkspace(user);

  // Auto-verify domain for corporate Workspace SSO (dec-5):
  //   1. For orgs the user is ALREADY a member of where the email_domains list contains
  //      the hd claim → upsert verified_domain (existing behavior from t-2).
  //   2. For orgs that claim the hd in email_domains regardless of membership → also
  //      upsert verified_domain. This is what makes auto-grouping work end-to-end: the
  //      corporate SSO proof verifies the domain even before the user is a member.
  if (payload.hd) {
    // (1) member-org verification — match.orgId is the org id (not the memex id).
    // verified_domains.org_id wants the org, so use orgId here.
    const matches = await listMembershipsMatchingDomain(user.id, payload.hd);
    for (const match of matches) {
      if (match.orgId) {
        await upsertVerifiedDomain(payload.hd, match.orgId, "sso");
      }
    }
    // (2) non-member orgs that claim the domain — verify but only if not already
    // claimed by a different org (ConflictError swallowed silently; existing claim wins).
    const claimingOrgs = await findOrgsClaimingDomain(payload.hd);
    for (const org of claimingOrgs) {
      if (matches.some((m) => m.orgId === org.id)) continue; // already handled in (1)
      try {
        await upsertVerifiedDomain(payload.hd, org.id, "sso");
      } catch {
        // Cross-org claim conflict — first verifier wins, ignore.
      }
    }
  }

  // Slack-style explicit join: we do NOT silently auto-join zero-membership users here.
  // The domain-match + auto-grouping memex is surfaced via /api/consent/pending and
  // the user chooses to join on the consent dialog. Historically this was automatic
  // (joinByDomain on login), but that hid the memex decision from new corporate users.
  const [memberships, agentConnected] = await Promise.all([
    listMemberships(user.id),
    agentConnectedForGettingStarted(user),
  ]);
  const emptyOrgCount = hasOrgOnlyWorkspace(user) ? (await listEmptyOrgs(user.id)).length : 0;

  const current = pickCurrentMemex(memberships, requestedMemexId);

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? null,
      status: user.status as "active" | "disabled",
      emailVerified: !!user.emailVerifiedAt,
      videoWelcomedAt: user.videoWelcomedAt?.toISOString() ?? null,
      avatarLabel: user.avatarLabel ?? null,
      avatarColor: user.avatarColor ?? null,
      experience: toUserExperience(user.experience),
    },
    memberships,
    currentMemexId: current?.memexId ?? null,
    currentRole: current?.role ?? null,
    needsOnboarding: !user.identityConfirmedAt, // spec-305 dec-2/dec-4: gate on the identity step, not just a name (SSO users arrive named)
    hiddenFeatures: getHiddenFeatures(),
    newExperience: isInNewExperience(user),
    featuredDemoHidden: hidesFeaturedDemo(user),
    gettingStarted: gettingStartedFor(user, agentConnected),
    workspaceSetup: workspaceSetupStep(user, memberships, emptyOrgCount),
  };
}

export class NoMemexAvailableError extends Error {
  constructor() {
    super(
      "Sign-up requires an invite link or a matching verified domain — ask your admin to send one"
    );
    this.name = "NoMemexAvailableError";
  }
}

// Signup helper: creates a brand-new org with the calling user as the first administrator,
// then returns the updated session payload. Per dec-1 of doc-19 the new org has no
// Memex; resolveSession returns the user's personal Memex as currentMemexId until
// they add a Memex inside the org.
export async function createOrgAndSession(
  userId: string,
  _email: string,
  // referralShareTokenId is dropped per dec-10 of doc-15. Kept in the interface as a
  // no-op so callers that still pass it compile cleanly.
  input: { slug: string; name?: string; referralShareTokenId?: string | null },
): Promise<{ session: SessionPayload; membership: OrgMembership }> {
  const { membership } = await createOrgWithOwner({
    slug: input.slug,
    name: input.name,
    ownerUserId: userId,
  });
  const session = await resolveSession(userId);
  return { session, membership };
}

// Signup helper: joins an existing org via invite token only.
// Per std-6 / dec-6 of doc-15, domain-based auto-join is REMOVED from this
// path — users with a matching verified domain see a consent prompt via
// /api/consent/pending and explicitly accept. Without an invite token, this
// helper throws NoMemexAvailableError; the React UI is expected to land the
// user in their personal namespace instead.
export async function joinExistingOrg(
  userId: string,
  _email: string,
  token?: string | null
): Promise<{ session: SessionPayload; membership: OrgMembership }> {
  let membership: OrgMembership | null = null;

  if (token) {
    membership = await consumeInviteToken(token, userId);
  }
  // No token → no auto-join. Caller routes the user to the consent flow or
  // their personal namespace.

  if (!membership) {
    throw new NoMemexAvailableError();
  }

  // spec-629: someone who signed up directly and joins through an invite before creating a
  // workspace is an invited user from here on. Only `new` moves, so nobody else is touched.
  const activeOrgs = await db
    .select({ orgId: orgMemberships.orgId })
    .from(orgMemberships)
    .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.status, "active")))
    .limit(2);
  if (activeOrgs.length === 1) await markNewUserInvited(userId);
  await settleReturningUser(userId); // spec-633: they now have somewhere else to work

  // membership.orgId points at the org; resolveSession picks the appropriate memex
  // (the user's chosen workspace inside that org). Pass null to defer the choice to
  // pickCurrentMemex's defaults.
  const session = await resolveSession(userId, null);
  return { session, membership };
}

// Used by switch-memex: re-resolve session for an existing user, validating the new memex.
export async function resolveSession(
  userId: string,
  requestedMemexId?: string | null
): Promise<SessionPayload> {
  const user = await getUserById(userId);
  if (!user) {
    throw new ValidationError(`User ${userId} not found`);
  }
  if (user.status === "disabled") {
    throw new DisabledUserError(user.email);
  }

  const [memberships, emptyOrgs, agentConnected] = await Promise.all([
    listMemberships(user.id),
    listEmptyOrgs(user.id),
    agentConnectedForGettingStarted(user),
  ]);
  const current = pickCurrentMemex(memberships, requestedMemexId);

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? null,
      status: user.status as "active" | "disabled",
      emailVerified: !!user.emailVerifiedAt,
      videoWelcomedAt: user.videoWelcomedAt?.toISOString() ?? null,
      avatarLabel: user.avatarLabel ?? null,
      avatarColor: user.avatarColor ?? null,
      experience: toUserExperience(user.experience),
    },
    memberships,
    emptyOrgs,
    currentMemexId: current?.memexId ?? null,
    currentRole: current?.role ?? null,
    needsOnboarding: !user.identityConfirmedAt, // spec-305 dec-2/dec-4: gate on the identity step, not just a name (SSO users arrive named)
    hiddenFeatures: getHiddenFeatures(),
    newExperience: isInNewExperience(user),
    featuredDemoHidden: hidesFeaturedDemo(user),
    gettingStarted: gettingStartedFor(user, agentConnected),
    workspaceSetup: workspaceSetupStep(user, memberships, emptyOrgs.length),
  };
}
