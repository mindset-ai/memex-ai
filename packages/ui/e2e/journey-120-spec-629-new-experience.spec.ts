// Journey 120 — spec-629: the new first run. spec-649 deleted its release switch, so this is
// the only first run. Each user is a fresh signup, and a public featured Memex is seeded so
// "never sees it" means something.

import {
  test,
  expect,
  bareUrl,
  DEV_EMAIL,
  emitAcEvents,
  ensureUser,
  getPersonalMemexByEmail,
  readUsageEvents,
  seedOrg,
  createInvite,
  seedSpecInMemex,
  setFeaturedDemo,
  setMemexVisibility,
  signupWithToken,
} from "./helpers/index.js";
import type { Page } from "@playwright/test";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-629/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";

const JOURNEY_ACS: Record<string, number[]> = {
  "new user": [1, 2, 3, 4, 16],
  "invited user": [18],
  "existing user": [2, 6],
};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const group = Object.keys(JOURNEY_ACS).find((key) => testInfo.title.startsWith(key));
  await emitAcEvents(
    [...(JOURNEY_ACS[group ?? ""] ?? []).map(AC), ...(group === "new user" ? S634_ACS : [])],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-120-spec-629-new-experience.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// spec-634 issue-5 (seven since spec-654): the new user's Memex lands with the default
// Standards, shown as Memex defaults on the list. spec-649 removed the Standards map, so
// ac-14 is not emitted here.
const S634_ACS = [
  ...[11, 13].map((n) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`),
  ...[2, 8].map((n) => `mindset-prod/memex-building-itself/specs/spec-654/acs/ac-${n}`),
];
const DEFAULT_STANDARD_TITLES = [
  "Testing — every behaviour change ships with a test that can fail",
  "Security — protect secrets, distrust input, grant least privilege",
  "Errors and logging — never hide a failure, never leak a secret",
  // spec-654 dec-4
  "Design & UX — consistent, clear interfaces that work for everyone",
  "End-to-end testing — every user-facing flow is proven the way a person uses it",
  "Architecture — small interfaces, clear ownership, deliberate structure",
  "Database migrations — versioned, reversible in practice, safe on live data",
];

type Resources = { email: (p: string, d?: string) => string; slug: (p: string) => string };

async function seedFeatured(resources: Resources) {
  const ownerEmail = resources.email("ne-featured-owner");
  await ensureUser(ownerEmail);
  const org = await seedOrg({
    ownerEmail,
    slug: resources.slug("ne-featured"),
    name: "Featured Org",
    memexName: "Featured Demo",
  });
  await setMemexVisibility({ memexId: org.memexId, visibility: "public" });
  await setFeaturedDemo({ memexId: org.memexId, isFeaturedDemo: true });
  return org;
}

async function verify(page: Page, token: string, next?: string) {
  const query = `token=${encodeURIComponent(token)}${next ? `&next=${encodeURIComponent(next)}` : ""}`;
  await page.goto(bareUrl(`/verify-email?${query}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
}

test("new user: verify, set up the workspace, land in their own Memex with no demo", async ({
  page,
  resources,
}) => {
  const featured = await seedFeatured(resources);
  const startedAt = new Date(Date.now() - 1000);
  const email = resources.email("ne-new", "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
  await verify(page, verificationToken);

  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  const orgSlug = resources.slug("ne-acme");
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Acme ${orgSlug}`);
  await expect(page.getByLabel("Memex name")).toHaveValue("Main");
  await expect(page.getByTestId("workspace-address")).toContainText("/main");
  await expect(page.locator("body")).not.toContainText(/personal/i);
  await page.getByRole("button", { name: "Create workspace" }).click();

  // spec-630 + spec-631 + spec-632: the workspace starts cut down, lands on Home, and the
  // setup steps are on the record against this user.
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home/, { timeout: 20_000 });
  await expect(page).not.toHaveURL(new RegExp(featured.namespaceSlug));
  const nav = page.getByTestId("primary-nav");
  await expect(nav.getByRole("link", { name: "Specs", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(nav.getByRole("link", { name: "Drift map", exact: true })).toHaveCount(0);
  await expect
    .poll(
      async () => {
        const { events, userId } = await readUsageEvents(email, startedAt);
        return ["setup.viewed", "setup.completed"].filter(
          (name) => events.filter((e) => e.name === name && e.actorUserId === userId).length === 1,
        );
      },
      { timeout: 15_000 },
    )
    .toEqual(["setup.viewed", "setup.completed"]);

  // spec-634 / spec-654: the seven default coding standards, each labelled as a Memex default.
  const memexBase = new URL(page.url()).pathname.replace(/\/home\/?$/, "");
  await page.goto(bareUrl(`${memexBase}/standards`), { waitUntil: "commit" });
  // spec-669: the page groups Standards by discipline, so the defaults are read one
  // discipline at a time. A Standard appears under every discipline it has a rule in.
  const tiles = page.getByTestId("discipline-tile");
  await expect(tiles.first()).toBeVisible({ timeout: 30_000 });
  const listed = new Set<string>();
  for (let i = 0, n = await tiles.count(); i < n; i += 1) {
    await tiles.nth(i).getByRole("link").click();
    const cards = page.getByTestId("standard-card");
    await expect(cards.first()).toBeVisible();
    // One label per card: every Standard shown is a Memex default, none unattributed.
    await expect(page.getByTestId("standard-memex-default")).toHaveCount(await cards.count());
    await expect(page.getByTestId("standard-unattributed")).toHaveCount(0);
    for (const name of await page.getByTestId("standard-card-name").allTextContents()) listed.add(name.trim());
    await page.getByTestId("standards-discipline-back").click();
    await expect(tiles.first()).toBeVisible();
  }
  expect([...listed].sort()).toEqual([...DEFAULT_STANDARD_TITLES].sort());
  await page.goto(bareUrl(`${memexBase}/home`), { waitUntil: "commit" });

  await page.getByTitle("Switch Memex").first().click();
  const menu = page.getByTestId("memex-switcher-menu");
  await expect(menu).toContainText("Main");
  await expect(menu).not.toContainText(/personal/i);
  await expect(menu).not.toContainText("Featured Demo");
  await expect(page.getByTestId("featured-memexes-header")).toHaveCount(0);

  await page.goto(bareUrl("/wizard"), { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\//, { timeout: 15_000 });
});

test("invited user: keeps the invite through verification, gives a name, lands in the Memex", async ({
  page,
  resources,
}) => {
  const ownerEmail = resources.email("ne-inviter");
  await ensureUser(ownerEmail);
  const org = await seedOrg({
    ownerEmail,
    slug: resources.slug("ne-team"),
    name: "Team Org",
    memexName: "Team Memex",
  });
  const { token } = await createInvite(org.orgId);
  const destination = `/invite/${token}`;
  const email = resources.email("ne-invited", "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD, destination });
  await verify(page, verificationToken, destination);

  await expect(page).toHaveURL(new RegExp(destination), { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
  await page.getByLabel("Your name").fill("Riley Example");
  await page.getByRole("button", { name: "Accept invite" }).click();

  await expect(page).toHaveURL(new RegExp(`/${org.namespaceSlug}/`), { timeout: 15_000 });
  await page.getByTitle("Switch Memex").first().click();
  const menu = page.getByTestId("memex-switcher-menu");
  await expect(menu).toContainText("Team Memex");
  await expect(menu).not.toContainText(/personal/i);
});

test("existing user: keeps the Personal Memex and Explore entry", async ({
  page,
  resources,
}) => {
  // An existing user has written a Spec. Without one, the featured Memex opens behind the
  // first-run welcome, whose backdrop covers the switcher as soon as it loads.
  const createdByUserId = await ensureUser(DEV_EMAIL);
  const personal = await getPersonalMemexByEmail(DEV_EMAIL);
  const { docId } = await seedSpecInMemex({
    memexId: personal!.memexId,
    title: "Existing work",
    createdByUserId,
  });
  resources.docIds.push(docId);

  const featured = await seedFeatured(resources);
  await page.goto(bareUrl(`/${featured.namespaceSlug}/${featured.memexSlug}/specs`), { waitUntil: "commit" });
  await page.getByTitle("Switch Memex").first().click({ timeout: 15_000 });
  const menu = page.getByTestId("memex-switcher-menu");
  await expect(menu).toContainText("Your personal Memex");
  await expect(page.getByTestId("featured-memexes-header")).toBeVisible();
  await expect(menu).toContainText("Featured Demo");
});
