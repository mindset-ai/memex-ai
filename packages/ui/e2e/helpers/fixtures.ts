// E2E test fixtures — unique-per-test factories, resource tracking, and cleanup.
// Each test file imports `test` from here instead of "@playwright/test" to get
// per-test dev-user baseline reset + automatic teardown of seeded resources.
//
// Per spec-172 dec-2/dec-3 the fixture talks ONLY to the server's test-only HTTP
// surface (helpers/seed.ts) — no Postgres, no SQL. Navigation is PATH-based on
// the single origin [per std-2]: `/<namespace>/<memex>/...`, never subdomains.

import { test as base, expect as pwExpect, type Page } from "@playwright/test";
import {
  ensureUser,
  setUserName,
  setUserAvatar,
  setIdentityConfirmed,
  clearOrgMemberships,
  clearUserSpecs,
  cleanup,
  getPersonalMemexByEmail,
} from "./seed.js";

export const DEV_EMAIL = "dev@memex.ai";
export const DEV_NAME = "Dev User";

export interface TestResources {
  /** Namespace slugs a test created — torn down (with everything under them) in afterEach. */
  namespaceSlugs: string[];
  /** Loose doc ids a test created outside a tracked namespace. */
  docIds: string[];
  /** Emails a test created — for symmetry with namespace cleanup; dev is never deleted. */
  emails: string[];
  /** Per-test unique suffix so slugs/emails don't collide across runs. */
  uniq: string;
  /** Build a per-test-unique slug: `${prefix}-${uniq}` (lowercased). Auto-tracked for cleanup. */
  slug: (prefix: string) => string;
  /** Build a per-test-unique email: `${prefix}-${uniq}@${domain}`. Auto-tracked. */
  email: (prefix: string, domain?: string) => string;
}

export const test = base.extend<{ resources: TestResources }>({
  // spec-367 retired the anonymous consent banner entirely (no popup is ever
  // mounted), so the old `seedConsent` pre-seed of a 'denied' choice is gone — there
  // is nothing to suppress. Anonymous pre-signup capture is now identifier-less
  // volume with no banner and no cookie.
  resources: async ({ page }, use) => {
    // Baseline reset of the dev user BEFORE each test (the schema-current
    // equivalent of the old clearMembershipsForEmail + named seedUser):
    //   1. ensure dev@memex.ai exists with its personal namespace + memex,
    //   2. drop every org membership so a stale team row can't alter the
    //      switcher/router decision,
    //   3. re-set the display name so a journey that cleared it (onboarding)
    //      can't leak a nameless dev user into the next test.
    await ensureUser(DEV_EMAIL);
    await clearOrgMemberships(DEV_EMAIL);
    // Reset the dev user's authored specs each test so every journey starts from a clean,
    // predictable baseline — a real spec leaked by an earlier journey would otherwise show
    // up on the board / graph. (Demo specs are left intact.) spec-498: the landing itself is
    // now uniform (Trails) and no longer varies by `journeyMilestones.hasSpec`.
    await clearUserSpecs(DEV_EMAIL);
    await setUserName(DEV_EMAIL, DEV_NAME);
    // spec-574: the dev user starts every test with the automatic avatar, so a journey
    // that chose letters or a colour can't change the initials the next journey reads.
    await setUserAvatar(DEV_EMAIL, { avatarLabel: null, avatarColor: null });
    // spec-305: needsOnboarding now keys off identity_confirmed_at (not !name), so
    // confirm the dev user each test — otherwise every journey is redirected to /onboarding.
    await setIdentityConfirmed(DEV_EMAIL, true);
    // spec-507 + spec-508: the welcome-video and voice-greeting suppressions that used
    // to sit here are gone — both first-run gates were removed, so there is nothing to
    // dodge, and a fixture that suppresses nothing only misleads the next author.

    const uniq = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const namespaceSlugs: string[] = [];
    const docIds: string[] = [];
    const emails: string[] = [];

    const resources: TestResources = {
      namespaceSlugs,
      docIds,
      emails,
      uniq,
      slug: (prefix) => {
        const s = `${prefix}-${uniq}`.toLowerCase();
        namespaceSlugs.push(s);
        return s;
      },
      email: (prefix, domain = "example.com") => {
        const e = `${prefix}-${uniq}@${domain}`;
        emails.push(e);
        return e;
      },
    };

    await use(resources);

    // Teardown: drop tracked namespaces (cascading memexes/orgs/docs) and any
    // loose docs. Best-effort — a failed cleanup never fails the test.
    try {
      if (namespaceSlugs.length || docIds.length) {
        await cleanup({ namespaceSlugs, docIds });
      }
    } catch {
      // Swallow — cleanup is best-effort; the next test re-asserts dev baseline.
    }
  },
});

export { expect } from "@playwright/test";

// Default tracks E2E_UI_PORT so a port override moves the URL helpers with the
// Vite server (overriding one without the other pointed journeys at a dead port).
const BASE_URL =
  process.env.E2E_BASE_URL ??
  `http://localhost:${process.env.E2E_UI_PORT ?? 5173}`;

/**
 * Path-based tenant URL [per std-2]: resolves `/<namespace>/<memex>${path}` on
 * the single origin. There is NO subdomain form — the account-era tenantUrl
 * (which built `<sub>.host`) was removed with the account-era journeys (dec-1).
 */
export function tenantPath(
  namespace: string,
  memex: string,
  path: string = "/"
): string {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return new URL(`/${namespace}/${memex}${suffix === "/" ? "" : suffix}`, BASE_URL).toString();
}

/** A bare (non-tenant) URL on the single origin — login, signup, invite-accept, etc. */
export function bareUrl(path: string = "/"): string {
  return new URL(path, BASE_URL).toString();
}

/**
 * Navigate to a user's personal-memex Specs board and wait for it to render.
 *
 * spec-498: the bare origin `/` now lands every authenticated user on their personal-memex
 * Trails (via the `/home` canonical redirect), not the default-tenant Specs board. Journeys
 * that need to start ON the Specs board navigate to it explicitly via this helper instead of relying on
 * the old `/` → Specs hop. Defaults to the shared dev user.
 */
export async function gotoSpecsBoard(
  page: Page,
  email: string = DEV_EMAIL,
): Promise<void> {
  const memex = await getPersonalMemexByEmail(email);
  if (!memex) throw new Error(`gotoSpecsBoard: no personal memex for ${email}`);
  await page.goto(tenantPath(memex.namespaceSlug, memex.memexSlug, "/specs"));
  await page
    .getByRole("heading", { name: "Specs" })
    .waitFor({ state: "visible", timeout: 15_000 });
}

/**
 * spec-649: the new first run is the only first run, so a fresh signup meets "Set up your
 * workspace" at /onboarding (spec-629), not the old name step and Personal Memex. Fill it
 * in through the real screen and wait for the landing in the new Memex. Returns its slugs.
 * Call once the page is on (or heading to) /onboarding.
 */
export async function completeWorkspaceSetup(
  page: Page,
  opts: { name: string; orgName: string },
): Promise<{ namespaceSlug: string; memexSlug: string }> {
  await pwExpect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await pwExpect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible({
    timeout: 30_000,
  });
  // The form can remount while boot-time queries settle; re-fill until Create is enabled.
  await pwExpect(async () => {
    await page.getByLabel("Your name").fill(opts.name);
    await page.getByLabel("Organization name").fill(opts.orgName);
    await pwExpect(page.getByRole("button", { name: "Create workspace" })).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await page.getByRole("button", { name: "Create workspace" }).click();
  await pwExpect(page).toHaveURL(/\/[a-z0-9-]+\/[a-z0-9-]+\/home/, { timeout: 30_000 });
  const [namespaceSlug, memexSlug] = new URL(page.url()).pathname.split("/").filter(Boolean);
  return { namespaceSlug: namespaceSlug!, memexSlug: memexSlug! };
}

/**
 * Switch the viewer's posture on the open Spec from Reviewing → Editing.
 *
 * Post the spec-118/159/182 role redesign, opening a Spec the dev user merely
 * has memex access to (no doc_members editor row) lands them in REVIEW posture:
 * forward-driving controls and agent tools (add_section, etc.) are blocked. The
 * header carries a "You are reviewing" pill (PostureDropdown) whose menu has an
 * "Editing" radio item. Journeys that need to make edits (or drive editor-only
 * agent tools) call this once after the doc renders. Idempotent: if already
 * editing, it's a no-op.
 */
/**
 * Type a message into the doc's Private Agent chat and submit it deterministically.
 *
 * Pressing Enter immediately after `fill()` can race React's controlled-input
 * onChange (the keydown handler reads stale empty state and no-ops, leaving the
 * message unsent). Instead we fill, wait for the Send button to enable (proof the
 * input state committed), and click it. Use for any journey driving the chat.
 */
export async function sendChat(page: Page, text: string): Promise<void> {
  // spec-585: on Mindset (the e2e server runs MEMEX_MINDSET_FAKE=1) the user types into
  // the agent element's own composer — here the fake element's.
  const fakeInput = page.getByTestId("mindset-fake-input");
  if (await fakeInput.count().then((n) => n > 0, () => false)) {
    await fakeInput.first().fill(text);
    await page.getByTestId("mindset-fake-send").first().click();
    return;
  }
  // Target the input by testid, not by placeholder. ChatPanel varies its placeholder by
  // scoped mode ("Ask about the drift…", "Ask about the Standards…", …), so a
  // placeholder match only ever worked on Spec pages — every scoped-mode surface was
  // undrivable from a journey until spec-530 t-10 needed the drift agent. Same element,
  // strictly wider reach.
  const input = page.getByTestId("chat-input");
  await input.waitFor({ state: "visible", timeout: 15_000 });
  await input.fill(text);
  // Wait for Send to enable (its disabled gate is `!input.trim()`), proving the
  // controlled-input state committed, then click it — deterministic vs Enter.
  const send = page.getByRole("button", { name: "Send", exact: true });
  await pwExpect(send).toBeEnabled({ timeout: 10_000 });
  await send.click();
}

export async function switchToEditing(page: Page): Promise<void> {
  const editingPill = page.getByRole("button", { name: /You are editing/i });
  if (await editingPill.count()) return;
  const reviewingPill = page.getByRole("button", { name: /You are reviewing/i });
  await reviewingPill.click();
  await page.getByRole("menuitemradio", { name: /Editing/i }).click();
  // The pill flips to "You are editing" once useDocRole re-resolves the promotion.
  await editingPill.waitFor({ state: "visible", timeout: 10_000 });
}

// spec-507: dismissWelcomeVideo() is gone. Signup journeys no longer pass through
// /welcome on their way to the board, so there is nothing to dismiss.
