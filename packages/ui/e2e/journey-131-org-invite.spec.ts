// Journey 131 — adding people to an organisation, end to end, as the two people involved.
//
// The owner works in one browser (the dev user, an administrator of a seeded org with a Spec
// in its Memex). The person joining works in a second, signed-out browser and signs up for
// real, so the two identities never share storage.
//
//   1. Invite link: the owner opens Memex settings → Members → Invite teammates, makes a link
//      (there is no role to pick since spec-651), and the newcomer opens it signed out, signs
//      up through the real form, verifies, gives a name and accepts. They land on the org's
//      Specs (not the brand-new Getting Started, not a workspace setup of their own, no
//      Personal Memex), can read and work on the org's Spec, and show up in the owner's
//      Members list as a Member.
//   2. Domain auto-join (std-6): the owner verifies the org's email domain and turns on
//      auto-grouping in Organisation settings. A newcomer at that domain is OFFERED the org on
//      "Set up your workspace" and joins only by choosing Join; a second newcomer who chooses
//      "Create a new organization instead" gets their own workspace and is not added.
//
// Seeding is the env-gated test surface only (std-28): the org, its Spec, and the tokens a
// browser would otherwise read from an email (verification, domain verification).

import type { Browser, BrowserContext, Page } from "@playwright/test";
import {
  test,
  expect,
  bareUrl,
  tenantPath,
  DEV_EMAIL,
  DEV_NAME,
  createDomainVerification,
  issueVerificationToken,
  seedOrg,
  seedSpecInMemex,
  signupWithToken,
} from "./helpers/index.js";

const PASSWORD = "correct-horse-battery-staple-9";
const SPEC_TITLE = "Shared roadmap";

test.describe.configure({ timeout: 180_000 });

// The sign-up form is limited to 5 accounts an hour per address (AUTH_LIMITS.signup), and every
// journey's browser comes from localhost. Each newcomer here is a different person, so each gets
// an address of its own; otherwise a repeat run or the full suite trips "Too many signup attempts".
const newcomerAddress = () =>
  `10.${Array.from({ length: 3 }, () => Math.floor(Math.random() * 254) + 1).join(".")}`;

/** A second, signed-out browser: the dev harness would otherwise sign it in as the dev user. */
async function newcomerBrowser(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": newcomerAddress() } });
  await context.addInitScript(() => {
    try {
      window.sessionStorage.setItem("memex-dev-logout", "1");
    } catch {
      // Without storage the sign-in screen does not show and the first assertion says so.
    }
  });
  return { context, page: await context.newPage() };
}

async function signUpThroughTheForm(page: Page, email: string) {
  const input = page.getByPlaceholder("you@company.com");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill(email);
  await page.getByRole("button", { name: /continue/i }).click();
  await expect(page.getByRole("heading", { name: /^sign up$/i })).toBeVisible({ timeout: 15_000 });
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible({ timeout: 15_000 });
}

async function verify(page: Page, token: string, next?: string) {
  const query = `token=${encodeURIComponent(token)}${next ? `&next=${encodeURIComponent(next)}` : ""}`;
  await page.goto(bareUrl(`/verify-email?${query}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
}

async function seedOwnedOrg(slug: string, name: string) {
  const org = await seedOrg({ ownerEmail: DEV_EMAIL, slug, name, memexName: "Main" });
  const spec = await seedSpecInMemex({ memexId: org.memexId, title: SPEC_TITLE, purpose: "What we ship next." });
  return { org, spec };
}

async function membersOf(page: Page, namespace: string, memex: string) {
  await page.goto(tenantPath(namespace, memex, "/settings?tab=members"));
  const list = page.getByTestId("members-list");
  await expect(list).toContainText(DEV_NAME, { timeout: 15_000 });
  return list;
}

test("invite link: the owner invites from Members, the newcomer signs up through it and lands in the org's Memex", async ({
  page,
  browser,
  resources,
}) => {
  const { org, spec } = await seedOwnedOrg(resources.slug("j131-inv"), "Harbour Invite Org");
  const ns = org.namespaceSlug;
  const mx = org.memexSlug;

  // ── The owner makes an invite link from Memex settings → Members ────────────
  await membersOf(page, ns, mx);
  await page.getByTestId("members-invite").click();
  const dialog = page.getByRole("heading", { name: "Invite members to Harbour Invite Org" });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  // spec-651: one permission level, so an invite carries no role to choose.
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0);
  await page.getByRole("button", { name: "New invite link" }).click();
  const link = page.locator("code", { hasText: "/invite/" });
  await expect(link).toBeVisible({ timeout: 10_000 });
  const inviteUrl = new URL((await link.textContent())!.trim());
  const destination = inviteUrl.pathname;
  expect(destination).toMatch(/^\/invite\/[^/]+$/);
  await page.getByRole("button", { name: "Close" }).click();

  // ── The newcomer opens it signed out and signs up ───────────────────────────
  const newcomer = await newcomerBrowser(browser);
  try {
    const np = newcomer.page;
    const email = resources.email("j131-invitee", "memex.ai");
    await np.goto(bareUrl(destination));
    await signUpThroughTheForm(np, email);
    // The emailed link carries the invite back (the token is the one the email would hold).
    await verify(np, await issueVerificationToken(email), destination);

    // The invite, not a workspace of their own: a name, then Accept.
    await expect(np).toHaveURL(new RegExp(destination), { timeout: 15_000 });
    await expect(np.getByRole("heading", { name: "Accept your invite" })).toBeVisible({ timeout: 15_000 });
    await expect(np.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
    await np.getByLabel("Your name").fill("Riley Example");
    await np.getByRole("button", { name: "Accept invite" }).click();
    await expect(np.getByRole("heading", { name: "You're in!" })).toBeVisible({ timeout: 15_000 });

    // They land on the org's Specs, with the org's Spec there to work on.
    await expect(np).toHaveURL(new RegExp(`/${ns}/${mx}/specs$`), { timeout: 15_000 });
    await expect(np.getByTestId("first-run-home")).toHaveCount(0);
    const row = np.locator(`[data-testid="spec-row"][data-handle="${spec.handle}"]`);
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(np.getByTestId("readonly-sidebar-badge")).toHaveCount(0);
    await expect(np.getByRole("button", { name: "+ New Spec" })).toBeVisible();

    // The org's Memex is theirs; there is no Personal Memex beside it.
    await np.getByTitle("Switch Memex").first().click();
    const switcher = np.getByTestId("memex-switcher-menu");
    await expect(switcher).toContainText("Harbour Invite Org");
    await expect(switcher).not.toContainText(/personal/i);
    await np.keyboard.press("Escape");

    // The Spec opens for them with the work prompt a member gets (a reader gets none).
    await row.click();
    await expect(np).toHaveURL(new RegExp(`/${ns}/${mx}/specs/${spec.handle}`), { timeout: 15_000 });
    await expect(np.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
    await expect(np.getByRole("heading", { level: 1, name: SPEC_TITLE })).toBeVisible();
    await expect(np.getByTestId("copy-prompt").first()).toBeVisible({ timeout: 15_000 });

    // A later visit to the bare Memex URL opens Specs, not the brand-new Getting Started.
    await np.goto(tenantPath(ns, mx, "/"));
    await expect(np).toHaveURL(new RegExp(`/${ns}/${mx}/specs$`), { timeout: 15_000 });
    await expect(np.getByTestId("first-run-home")).toHaveCount(0);
  } finally {
    await newcomer.context.close();
  }

  // ── The owner sees them in Members ──────────────────────────────────────────
  const list = await membersOf(page, ns, mx);
  const joined = list.getByTestId("members-row").filter({ hasText: "Riley Example" });
  await expect(joined).toBeVisible({ timeout: 15_000 });
  await expect(joined).toContainText("Member");
  await expect(list.getByTestId("members-row")).toHaveCount(2);
});

/** The owner verifies the org's domain and turns auto-grouping on, through Organisation settings. */
async function openOrgToDomain(page: Page, org: { orgId: string; namespaceSlug: string; memexSlug: string }, domain: string) {
  await page.goto(tenantPath(org.namespaceSlug, org.memexSlug, "/org?tab=settings"));
  await expect(page.getByRole("heading", { name: "Email domains" })).toBeVisible({ timeout: 15_000 });
  await page.getByPlaceholder("acme.com").fill(domain);
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.locator("code", { hasText: domain })).toBeVisible({ timeout: 10_000 });

  // The postmaster@ email's link, minted on the test surface.
  const { token } = await createDomainVerification({ orgId: org.orgId, domain });
  await page.goto(bareUrl(`/verify-domain/${token}`));
  await expect(page.getByRole("heading", { name: "Confirm domain verification" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("heading", { name: "Verified" })).toBeVisible({ timeout: 15_000 });

  await page.goto(tenantPath(org.namespaceSlug, org.memexSlug, "/org?tab=settings"));
  const toggle = page.getByTestId("autogrouping-toggle");
  await expect(toggle).toBeEnabled({ timeout: 15_000 });
  await toggle.click();
  await expect(toggle).toBeChecked({ timeout: 10_000 });
}

test("domain auto-join: a newcomer at the org's domain is offered it at setup and joins only by choosing to", async ({
  page,
  browser,
  resources,
}) => {
  const slug = resources.slug("j131-dom");
  const domain = `${slug}.test`;
  const { org, spec } = await seedOwnedOrg(slug, "Harbour Domain Org");
  const ns = org.namespaceSlug;
  const mx = org.memexSlug;
  await openOrgToDomain(page, org, domain);

  // ── One newcomer chooses Join ───────────────────────────────────────────────
  const joiner = await newcomerBrowser(browser);
  try {
    const np = joiner.page;
    const email = resources.email("j131-joiner", domain);
    const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
    await verify(np, verificationToken);

    await expect(np).toHaveURL(/\/onboarding/, { timeout: 15_000 });
    await expect(np.getByRole("heading", { name: "Set up your workspace" })).toBeVisible({ timeout: 15_000 });
    await expect(np.getByText("People from your company are already using Memex.")).toBeVisible({ timeout: 15_000 });
    await expect(np.getByText("Harbour Domain Org")).toBeVisible();
    await expect(np.getByText(`Open to ${domain} email addresses`)).toBeVisible();
    // std-6: nothing has joined them yet — the org is an offer, and Join waits for a name.
    const join = np.getByRole("button", { name: "Join" });
    await np.getByLabel("Your name").fill("");
    await expect(join).toBeDisabled();
    await np.getByLabel("Your name").fill("Jordan Example");
    await join.click();

    await expect(np).toHaveURL(new RegExp(`/${ns}/${mx}/`), { timeout: 20_000 });
    await expect(np.getByTestId("first-run-home")).toHaveCount(0);
    await np.goto(tenantPath(ns, mx, "/specs"));
    await expect(np.locator(`[data-testid="spec-row"][data-handle="${spec.handle}"]`)).toBeVisible({ timeout: 15_000 });
    await expect(np.getByTestId("readonly-sidebar-badge")).toHaveCount(0);
  } finally {
    await joiner.context.close();
  }

  // ── Another chooses to create their own organisation instead ────────────────
  const decliner = await newcomerBrowser(browser);
  try {
    const np = decliner.page;
    const email = resources.email("j131-decliner", domain);
    const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
    await verify(np, verificationToken);
    await expect(np.getByText("Harbour Domain Org")).toBeVisible({ timeout: 15_000 });
    await np.getByRole("button", { name: "Create a new organization instead" }).click();
    await np.getByLabel("Your name").fill("Casey Example");
    await np.getByLabel("Organization name").fill(`Casey ${resources.slug("j131-own")}`);
    await np.getByRole("button", { name: "Create workspace" }).click();
    await expect(np).toHaveURL(/\/[a-z0-9-]+\/main\/home$/, { timeout: 20_000 });
    expect(new URL(np.url()).pathname.startsWith(`/${ns}/`)).toBe(false);
    await np.getByTitle("Switch Memex").first().click();
    await expect(np.getByTestId("memex-switcher-menu")).not.toContainText("Harbour Domain Org");
  } finally {
    await decliner.context.close();
  }

  // ── The owner sees the one who joined, and only them ────────────────────────
  const list = await membersOf(page, ns, mx);
  await expect(list.getByTestId("members-row").filter({ hasText: "Jordan Example" })).toBeVisible({ timeout: 15_000 });
  await expect(list.getByTestId("members-row").filter({ hasText: "Casey Example" })).toHaveCount(0);
  await expect(list.getByTestId("members-row")).toHaveCount(2);
});
