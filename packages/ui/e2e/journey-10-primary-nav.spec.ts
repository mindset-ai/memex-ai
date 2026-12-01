import {
  test,
  expect,
  gotoSpecsBoard,
  getPersonalMemexByEmail,
  installAcEmission,
  tenantPath,
  DEV_EMAIL,
} from "./helpers/index.js";

// Journey 10 — primary navigation (spec-646: a short, flat sidebar; every Memex opens on
// Specs; old addresses land on the new home of their content).
//
// The sidebar (AppShell.tsx, data-testid="primary-nav") is one flat list with no group
// headings: Specs (then Milestones when on), Inbox, Standards, then Skills / the Drift map (spec-650, was Trails) as each is on.
// QA Reports, Insights, Scaffold, Pulse, Drift and Build Issues have no item. Each link
// routes PATH-BASED [per std-2] under the active tenant (`/<ns>/<mx>/...`).

const AC646 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-646/acs/ac-${n}`;

const T_NAV = "primary nav routes to the always-present list pages";
const T_LANDING = "a bare Memex URL and the /home landing open on Specs, never Trails";
const T_OLD_URLS = "old /pulse, /qa-reports and /scaffold links land on the new home of their content";

installAcEmission(test, import.meta.url, {
  [T_NAV]: [AC646(2), AC646(3), AC646(9)],
  [T_LANDING]: [AC646(1), AC646(10)],
  [T_OLD_URLS]: [AC646(4), AC646(5), AC646(11)],
});

// spec-664 (ac-13): Insights has its own item again while it is on.
const KNOWN = ["Getting Started", "Specs", "Inbox", "Standards", "Milestones", "Insights", "Skills", "Drift map"];

test(T_NAV, async ({ page }) => {
  await gotoSpecsBoard(page);

  // Bare-domain landing auto-resolves to the dev user's personal-memex Specs
  // board. Wait for the Specs heading before clicking around.
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
    timeout: 15_000,
  });

  const nav = page.getByTestId("primary-nav");
  await expect(nav).toBeVisible();
  const item = (name: string) => nav.getByRole("link", { name, exact: true });

  // One flat list, in the agreed order, with nothing else in it.
  await expect(item("Specs")).toBeVisible();
  const labels = (await nav.locator("nav").getByRole("link").allTextContents())
    .map((t) => t.replace(/\d+$/, "").trim())
    .filter((t) => t && t !== "More features");
  expect(labels.every((l) => KNOWN.includes(l))).toBe(true);
  expect(labels.slice(0, 3)).toEqual(["Specs", "Inbox", "Standards"]);
  for (const heading of ["Natives", "In-boxes", "Operations"]) {
    await expect(nav.getByText(heading, { exact: true })).toHaveCount(0);
  }
  for (const name of ["Drift", "Build Issues", "QA Reports", "Pulse", "Scaffold"]) {
    await expect(item(name)).toHaveCount(0);
  }

  // Inbox points at this Memex's Inbox.
  await expect(item("Inbox")).toHaveAttribute("href", /^\/[^/]+\/[^/]+\/inbox$/);

  // Inbox — path-based `/<ns>/<mx>/inbox` (spec-648 merged Drift and Issues into it).
  await nav.getByRole("link", { name: /^Inbox/ }).click();
  await expect(page).toHaveURL(/\/inbox(\?|#|$)/);
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();

  // Standards — path-based `/<ns>/<mx>/standards`. `exact` so the page H1 doesn't
  // also match the docked "Standards agent" panel heading (spec-389).
  await item("Standards").click();
  await expect(page).toHaveURL(/\/standards(\?|#|$)/);
  await expect(page.getByRole("heading", { name: "Standards", exact: true })).toBeVisible();

  // Back to Specs.
  await item("Specs").click();
  await expect(page).toHaveURL(/\/specs(\?|#|$)/);
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible();
});

test(T_LANDING, async ({ page }) => {
  const memex = await getPersonalMemexByEmail(DEV_EMAIL);
  expect(memex).not.toBeNull();
  const base = tenantPath(memex!.namespaceSlug, memex!.memexSlug, "");

  await page.goto(tenantPath(memex!.namespaceSlug, memex!.memexSlug, "/"));
  await expect(page).toHaveURL(new RegExp(`${base}/specs$`), { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({ timeout: 15_000 });

  // /home is the landing every sign-in and every Memex switch passes through.
  await page.goto(tenantPath(memex!.namespaceSlug, memex!.memexSlug, "/home"));
  await expect(page).toHaveURL(new RegExp(`${base}/specs$`), { timeout: 15_000 });
});

test(T_OLD_URLS, async ({ page }) => {
  const memex = await getPersonalMemexByEmail(DEV_EMAIL);
  expect(memex).not.toBeNull();
  const at = (path: string) => tenantPath(memex!.namespaceSlug, memex!.memexSlug, path);
  const base = at("");

  await page.goto(at("/pulse"));
  await expect(page).toHaveURL(new RegExp(`${base}/specs$`), { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({ timeout: 15_000 });

  await page.goto(at("/qa-reports"));
  await expect(page).toHaveURL(new RegExp(`${base}/specs\\?qa=1$`), { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({ timeout: 15_000 });

  await page.goto(at("/scaffold"));
  await expect(page).toHaveURL(new RegExp(`${base}/settings\\?tab=agent-instructions$`), { timeout: 15_000 });

  // Insights keeps its address; it just has no sidebar item.
  await page.goto(at("/insights"));
  await expect(page).toHaveURL(new RegExp(`${base}/insights$`), { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Insights" })).toBeVisible({ timeout: 15_000 });
});

test("primary nav is hidden when viewing a single Spec", async ({
  page,
  resources,
}) => {
  // Seed a Spec into the dev user's personal memex so there is a doc to open.
  const { seedSpecInMemex } = await import("./helpers/index.js");
  const memex = await getPersonalMemexByEmail(DEV_EMAIL);
  expect(memex).not.toBeNull();
  const { docId, handle } = await seedSpecInMemex({
    memexId: memex!.memexId,
    title: `Nav probe ${resources.uniq}`,
  });
  resources.docIds.push(docId);

  await gotoSpecsBoard(page);
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
    timeout: 15_000,
  });

  // Open the seeded Spec via its canonical path. The primary nav hides on a
  // single-doc view; the "All specs" back link replaces it.
  await page.goto(
    tenantPath(memex!.namespaceSlug, memex!.memexSlug, `/specs/${handle}`)
  );
  await expect(page.getByTestId("primary-nav")).not.toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("link", { name: /All specs/i })).toBeVisible();
});
