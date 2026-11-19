// spec-629: the one setup step of the new experience. A verified new user names themselves,
// their organization and their Memex, and everything is created together. Default content
// follows through a retryable state on the Memex, because seeding it takes several short
// transactions and must not hold up or undo what has already committed.

import { and, eq, isNull, lt, or } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import { memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import type { Memex, Namespace, Org, User, UserExperience } from "../db/schema.js";
import { afterCommit } from "./after-commit.js";
import { seedDefaultFacetsForOwner } from "./default-facets.js";
import { seedMissingDefaultStandards } from "./default-standards.js";
import { isFreeEmailDomain } from "./free-email-domains.js";
import { recordSetupCompleted } from "./funnel-events.js";
import { isInviteTokenUsable } from "./invite-tokens.js";
import { initialiseCutDownFeatures } from "./memex-features.js";
import { mutate } from "./mutate.js";
import {
  hasOrgOnlyWorkspace,
  inviteTokenFromDestination,
  isNewExperienceEnabled,
} from "./new-experience.js";
import { acceptConsent, listPendingConsent, recordConsentDismissal } from "./org-consent.js";
import type { PendingConsentOrg } from "./org-consent.js";
import { ORG_CREATIONS_PER_24H, checkOrgCreationRateLimit } from "./orgs.js";
import { settleReturningUser } from "./returning-users.js";
import { pgError } from "./shared/pg-error.js";
import { isSlugAvailable, validateSlugFormat } from "./shared/slug.js";
import { validateSubdomainFormat } from "./shared/subdomain.js";
import { updateUserProfile } from "./users.js";

const MAX_NAME_LENGTH = 100;
const MAX_SLUG_LENGTH = 39;
const DEFAULT_MEMEX_NAME = "Main";
const DEFAULT_MEMEX_SLUG = "main";
// Long enough for a full seed; a crashed request stops blocking the retry after this.
const SEED_LEASE_MS = 2 * 60 * 1000;

export type WorkspaceField = "name" | "orgName" | "memexName" | "orgSlug" | "memexSlug";
type WorkspaceErrorCode =
  | "not_eligible"
  | "email_not_verified"
  | "invalid_name"
  | "invalid_slug"
  | "slug_taken"
  | "rate_limited"
  | "offer_unavailable";

const STATUS_BY_CODE = {
  not_eligible: 403,
  email_not_verified: 403,
  invalid_name: 400,
  invalid_slug: 400,
  slug_taken: 409,
  rate_limited: 429,
  offer_unavailable: 404,
} as const satisfies Record<WorkspaceErrorCode, number>;

/** A refusal the setup screen can show against the field that caused it. */
export class WorkspaceSetupError extends Error {
  readonly status: (typeof STATUS_BY_CODE)[WorkspaceErrorCode];
  constructor(
    readonly code: WorkspaceErrorCode,
    message: string,
    readonly field?: WorkspaceField,
    readonly suggestion?: string,
  ) {
    super(message);
    this.name = "WorkspaceSetupError";
    this.status = STATUS_BY_CODE[code];
  }
}

/**
 * The classification for an account being created now: null with the release off, `invited`
 * when the person arrived through an invite that still works, otherwise `new`.
 */
export async function signupExperience(destination: string | null): Promise<UserExperience | null> {
  if (!isNewExperienceEnabled()) return null;
  const token = inviteTokenFromDestination(destination);
  return token && (await isInviteTokenUsable(token)) ? "invited" : "new";
}

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
}

// Both namespace validators apply to an org, plus the word this experience retires.
function isValidOrgSlug(slug: string): boolean {
  return (
    slug.length <= MAX_SLUG_LENGTH &&
    slug !== "personal" &&
    validateSlugFormat(slug).valid &&
    validateSubdomainFormat(slug).valid
  );
}

function isValidMemexSlug(slug: string): boolean {
  return slug !== "personal" && !slug.endsWith("-") && validateSlugFormat(slug).valid;
}

function withSuffix(base: string, suffix: string): string {
  return `${base.slice(0, MAX_SLUG_LENGTH - suffix.length).replace(/-+$/, "")}${suffix}`;
}

async function firstAvailableOrgSlug(base: string): Promise<string> {
  if (await isSlugAvailable(base)) return base;
  for (let attempt = 2; attempt < 100; attempt += 1) {
    const candidate = withSuffix(base, `-${attempt}`);
    if (await isSlugAvailable(candidate)) return candidate;
  }
  return withSuffix(base, `-${crypto.randomUUID().slice(0, 8)}`);
}

async function deriveOrgSlug(orgName: string): Promise<string> {
  let base = slugify(orgName).replace(/^personal(-|$)/, "") || "workspace";
  if (base.length < 3) base = `${base}-workspace`;
  if (!isValidOrgSlug(base)) base = withSuffix(base, "-org");
  return firstAvailableOrgSlug(base);
}

function deriveMemexSlug(memexName: string): string {
  const base = slugify(memexName);
  if (!base || base === "personal") return DEFAULT_MEMEX_SLUG;
  return isValidMemexSlug(base) ? base : withSuffix(base, "-memex");
}

export interface WorkspaceAddressPreview {
  orgSlug: string;
  memexSlug: string;
  path: string;
  orgSlugError: "invalid" | "taken" | null;
  memexSlugError: "invalid" | null;
}

/** The address these names produce. Chosen slugs are checked rather than altered. */
export async function previewWorkspaceAddress(input: {
  orgName: string;
  memexName: string;
  orgSlug?: string;
  memexSlug?: string;
}): Promise<WorkspaceAddressPreview> {
  const chosenOrg = input.orgSlug?.trim().toLowerCase();
  const chosenMemex = input.memexSlug?.trim().toLowerCase();
  const orgSlug = chosenOrg || (await deriveOrgSlug(input.orgName));
  const memexSlug = chosenMemex || deriveMemexSlug(input.memexName);
  let orgSlugError: WorkspaceAddressPreview["orgSlugError"] = null;
  if (chosenOrg) {
    if (!isValidOrgSlug(chosenOrg)) orgSlugError = "invalid";
    else if (!(await isSlugAvailable(chosenOrg))) orgSlugError = "taken";
  }
  return {
    orgSlug,
    memexSlug,
    path: `${orgSlug}/${memexSlug}`,
    orgSlugError,
    memexSlugError: chosenMemex && !isValidMemexSlug(chosenMemex) ? "invalid" : null,
  };
}

function suggestedOrgName(email: string): string {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (!domain || isFreeEmailDomain(domain)) return "";
  const label = domain.split(".")[0] ?? "";
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "";
}

export interface WorkspaceSetupOptions {
  name: string;
  orgName: string;
  memexName: string;
  pendingOrgs: PendingConsentOrg[];
}

/** What the setup screen starts from, including organizations to offer first. */
export async function workspaceSetupOptions(user: User): Promise<WorkspaceSetupOptions> {
  const { pending } = await listPendingConsent(user.id);
  return {
    name: user.name ?? "",
    orgName: suggestedOrgName(user.email),
    memexName: DEFAULT_MEMEX_NAME,
    pendingOrgs: pending,
  };
}

function requireName(value: unknown, field: WorkspaceField, label: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new WorkspaceSetupError("invalid_name", `${label} is required`, field);
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new WorkspaceSetupError(
      "invalid_name",
      `${label} must be ${MAX_NAME_LENGTH} characters or fewer`,
      field,
    );
  }
  return trimmed;
}

async function requireEligibleUser(userId: string): Promise<User> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user || user.status === "disabled" || !hasOrgOnlyWorkspace(user)) {
    throw new WorkspaceSetupError("not_eligible", "Workspace setup is not available for this account");
  }
  if (!user.emailVerifiedAt) {
    throw new WorkspaceSetupError("email_not_verified", "Verify your email before setting up a workspace");
  }
  return user;
}

export interface WorkspaceSetupInput {
  name: unknown;
  orgName: unknown;
  memexName: unknown;
  orgSlug?: unknown;
  memexSlug?: unknown;
}

export interface CreatedWorkspace {
  org: Org;
  namespace: Namespace;
  memex: Memex;
  /** False when the user already had a workspace and this call changed nothing. */
  created: boolean;
  /** False while default content is still to come; POST /api/me/provision retries it. */
  provisioned: boolean;
}

async function findExistingWorkspace(userId: string) {
  const [row] = await db
    .select({ org: orgs, namespace: namespaces, memex: memexes })
    .from(orgMemberships)
    .innerJoin(orgs, eq(orgMemberships.orgId, orgs.id))
    .innerJoin(namespaces, eq(orgs.namespaceId, namespaces.id))
    .innerJoin(memexes, eq(memexes.namespaceId, namespaces.id))
    .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.status, "active")))
    .limit(1);
  return row;
}

class WorkspaceAlreadyExists extends Error {}

async function resolveOrgSlug(input: WorkspaceSetupInput, orgName: string): Promise<string> {
  if (typeof input.orgSlug !== "string" || !input.orgSlug.trim()) return deriveOrgSlug(orgName);
  const slug = input.orgSlug.trim().toLowerCase();
  if (!isValidOrgSlug(slug)) {
    throw new WorkspaceSetupError("invalid_slug", "That address can't be used", "orgSlug");
  }
  if (!(await isSlugAvailable(slug))) throw await slugTaken(slug);
  return slug;
}

function resolveMemexSlug(input: WorkspaceSetupInput, memexName: string): string {
  if (typeof input.memexSlug !== "string" || !input.memexSlug.trim()) return deriveMemexSlug(memexName);
  const slug = input.memexSlug.trim().toLowerCase();
  if (!isValidMemexSlug(slug)) {
    throw new WorkspaceSetupError("invalid_slug", "That address can't be used", "memexSlug");
  }
  return slug;
}

async function slugTaken(slug: string): Promise<WorkspaceSetupError> {
  return new WorkspaceSetupError(
    "slug_taken",
    "That address is already taken",
    "orgSlug",
    await firstAvailableOrgSlug(slug),
  );
}

/**
 * Where later setup work attaches. It runs after the workspace has committed and before
 * default content is seeded, and again on a readiness retry, so everything here must be safe
 * to repeat. spec-630: a new workspace starts with most features off.
 */
export async function prepareNewWorkspaceMemex(workspace: {
  memexId: string;
  orgId: string;
  userId: string;
}): Promise<void> {
  await initialiseCutDownFeatures(workspace.memexId, {
    channel: "rest_ui",
    actorUserId: workspace.userId,
  });
}

// Prepares the Memex, then seeds it. A failed preparation leaves the Memex pending, so the
// readiness retry repeats it: seeding first would mark setup done with every feature showing.
async function finishWorkspaceSetup(ids: {
  memexId: string;
  orgId: string;
  userId: string;
}): Promise<boolean> {
  const prepared = await afterCommit("workspace setup: prepare Memex", () =>
    prepareNewWorkspaceMemex(ids),
  );
  if (!prepared.ok) return false;
  const seeded = await afterCommit("workspace setup: default content", () =>
    seedWorkspaceContent(ids.memexId, ids.orgId),
  );
  return seeded.ok && seeded.value;
}

/**
 * Creates the user's name, org namespace, org, administrator membership and Memex in one
 * transaction. A repeated submit returns the workspace already there.
 */
export async function createWorkspaceForUser(
  userId: string,
  input: WorkspaceSetupInput,
): Promise<CreatedWorkspace> {
  const user = await requireEligibleUser(userId);
  const existing = await findExistingWorkspace(userId);
  if (existing) return existingResult(userId, existing);

  const name = requireName(input.name, "name", "Your name");
  const orgName = requireName(input.orgName, "orgName", "Organization name");
  const memexName = requireName(input.memexName, "memexName", "Memex name");
  const memexSlug = resolveMemexSlug(input, memexName);
  const orgSlug = await resolveOrgSlug(input, orgName);

  const breach = await checkOrgCreationRateLimit(userId);
  if (breach) {
    throw new WorkspaceSetupError(
      "rate_limited",
      `You can create up to ${ORG_CREATIONS_PER_24H} organizations in 24 hours`,
    );
  }

  let workspace: { org: Org; namespace: Namespace; memex: Memex };
  try {
    workspace = await mutate(
      { channel: "rest_ui", actorUserId: userId, actorName: name },
      [
        (r: { memex: Memex }) => ({ memexId: r.memex.id, userId, entity: "org" as const, action: "created" as const }),
        (r: { memex: Memex }) => ({
          memexId: r.memex.id,
          userId,
          entity: "org_membership" as const,
          action: "created" as const,
        }),
        (r: { memex: Memex }) => ({ memexId: r.memex.id, userId, entity: "memex" as const, action: "created" as const }),
      ],
      () =>
        db.transaction(async (tx) => {
          // Serialises double submits: the second waits here, then finds the first's row.
          await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
          const [member] = await tx
            .select({ orgId: orgMemberships.orgId })
            .from(orgMemberships)
            .where(and(eq(orgMemberships.userId, userId), eq(orgMemberships.status, "active")))
            .limit(1);
          if (member) throw new WorkspaceAlreadyExists();

          const now = new Date();
          await tx
            .update(users)
            .set({ name, identityConfirmedAt: now, updatedAt: now })
            .where(eq(users.id, userId));
          const [namespace] = await tx.insert(namespaces).values({ slug: orgSlug, kind: "org" }).returning();
          const [org] = await tx
            .insert(orgs)
            .values({ namespaceId: namespace.id, name: orgName, createdByUserId: userId })
            .returning();
          const [ownedNamespace] = await tx
            .update(namespaces)
            .set({ ownerOrgId: org.id })
            .where(eq(namespaces.id, namespace.id))
            .returning();
          await tx.insert(orgMemberships).values({ orgId: org.id, userId, role: "administrator" });
          const [memex] = await tx
            .insert(memexes)
            .values({
              namespaceId: namespace.id,
              slug: memexSlug,
              name: memexName,
              setupSeedState: "pending",
            })
            .returning();
          return { org, namespace: ownedNamespace, memex };
        }),
    );
  } catch (err) {
    if (err instanceof WorkspaceAlreadyExists) {
      const raced = await findExistingWorkspace(userId);
      if (raced) return existingResult(userId, raced);
    }
    if (pgError(err)?.code === "23505") throw await slugTaken(orgSlug);
    throw err;
  }

  void recordSetupCompleted(userId, workspace.memex.id);
  await afterCommit("workspace setup: settle domain offers", () => skipPendingOffers(user.id));
  await settleReturningUser(userId); // spec-633: moves them off an empty Personal Memex
  const provisioned = await finishWorkspaceSetup({
    memexId: workspace.memex.id,
    orgId: workspace.org.id,
    userId,
  });
  return { ...workspace, created: true, provisioned };
}

async function existingResult(
  userId: string,
  workspace: { org: Org; namespace: Namespace; memex: Memex },
): Promise<CreatedWorkspace> {
  const { provisioned } = await getWorkspaceProvisionState(userId);
  return { ...workspace, created: false, provisioned };
}

// Having chosen to create an organization, the person is not asked again [per std-6].
async function skipPendingOffers(userId: string): Promise<void> {
  const { pending } = await listPendingConsent(userId);
  for (const offer of pending) await recordConsentDismissal(userId, offer.orgId, "skipped");
}

/** Joins an offered domain organization in place of creating one [per std-6]. */
export async function acceptDomainOrgOffer(
  userId: string,
  input: { orgId: unknown; name: unknown },
): Promise<void> {
  await requireEligibleUser(userId);
  const name = requireName(input.name, "name", "Your name");
  const { pending } = await listPendingConsent(userId);
  const offer = pending.find((candidate) => candidate.orgId === input.orgId);
  if (!offer) throw new WorkspaceSetupError("offer_unavailable", "That organization is no longer available");
  await acceptConsent(userId, offer.orgId);
  await updateUserProfile(userId, { name, confirmIdentity: true });
  await settleReturningUser(userId); // spec-633: moves them off an empty Personal Memex
}

// Takes the seed lease. Only one request at a time gets it, and an expired one can be retaken.
async function claimSeed(memexId: string): Promise<boolean> {
  const expired = new Date(Date.now() - SEED_LEASE_MS);
  const claimed = await mutate(
    { channel: "rest_ui" },
    { memexId, entity: "memex", action: "updated" },
    () =>
      db
        .update(memexes)
        .set({ setupSeedClaimedAt: new Date() })
        .where(
          and(
            eq(memexes.id, memexId),
            eq(memexes.setupSeedState, "pending"),
            or(isNull(memexes.setupSeedClaimedAt), lt(memexes.setupSeedClaimedAt, expired)),
          ),
        )
        .returning({ id: memexes.id }),
    { silent: true },
  );
  return claimed.length > 0;
}

// Seeds whatever is missing, then records completion. A failure releases the lease and
// rethrows, leaving the Memex pending so the next readiness check retries it. Returns whether
// the content is now complete; false also means another request is seeding it.
async function seedWorkspaceContent(memexId: string, orgId: string): Promise<boolean> {
  if (!(await claimSeed(memexId))) return false;
  try {
    await runWithMemexId(memexId, async () => {
      // Facets first, so each default clause's facet verdicts have a vocabulary to land on.
      if (process.env.MEMEX_DEFAULT_FACETS_SEED !== "off") {
        await seedDefaultFacetsForOwner({ ownerType: "org", ownerId: orgId });
      }
      if (process.env.MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED !== "off") {
        await seedMissingDefaultStandards(memexId);
      }
    });
  } catch (err) {
    await mutate(
      { channel: "rest_ui" },
      { memexId, entity: "memex", action: "updated" },
      () => db.update(memexes).set({ setupSeedClaimedAt: null }).where(eq(memexes.id, memexId)),
      { silent: true },
    );
    throw err;
  }
  await mutate({ channel: "rest_ui" }, { memexId, entity: "memex", action: "updated" }, () =>
    db
      .update(memexes)
      .set({ setupSeedState: "done", setupSeedClaimedAt: null, provisionedAt: new Date() })
      .where(eq(memexes.id, memexId)),
  );
  return true;
}

async function findPendingWorkspace(userId: string) {
  const [row] = await db
    .select({ memexId: memexes.id, orgId: orgs.id })
    .from(orgMemberships)
    .innerJoin(orgs, eq(orgMemberships.orgId, orgs.id))
    .innerJoin(memexes, eq(memexes.namespaceId, orgs.namespaceId))
    .where(
      and(
        eq(orgMemberships.userId, userId),
        eq(orgMemberships.status, "active"),
        eq(orgMemberships.role, "administrator"),
        eq(memexes.setupSeedState, "pending"),
      ),
    )
    .limit(1);
  return row;
}

/** Whether the caller's workspace still awaits default content. No workspace means no wait. */
export async function getWorkspaceProvisionState(
  userId: string,
): Promise<{ memexId: string | null; provisioned: boolean }> {
  const pending = await findPendingWorkspace(userId);
  return pending ? { memexId: pending.memexId, provisioned: false } : { memexId: null, provisioned: true };
}

/** The readiness retry: finishes the caller's pending default content, if there is any. */
export async function provisionWorkspaceForUser(
  userId: string,
): Promise<{ provisioned: boolean; memexId: string | null; seeded: boolean }> {
  const pending = await findPendingWorkspace(userId);
  if (!pending) return { provisioned: true, memexId: null, seeded: false };
  const done = await finishWorkspaceSetup({ ...pending, userId });
  return { provisioned: done, memexId: pending.memexId, seeded: done };
}
