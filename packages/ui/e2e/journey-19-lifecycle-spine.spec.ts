// Journey 19 — the product-lifecycle spine (spec-172 t-7 / ac-13).
//
// One end-to-end story of USING Memex: open an org → create a memex in it →
// create a Spec at its canonical path [per std-10] → author + resolve a decision
// → move the Spec through its phases (draft → specify → build), asserting what
// the Spec page asks of the person at each step.
//
// The redesigned Spec page has no phase-move control and decides nothing in place:
// the coding agent resolves decisions and moves the phase through the copied prompts.
// So the phase moves go through the env-gated test surface (setDocStatus → the real
// updateDocStatus service) and the decision is resolved through the REST route with
// the page's own credentials (what the agent's call lands on); every consequence is
// asserted on the rendered page. Navigation is PATH-based on the
// single origin [per std-2]; all seeding goes over the test-only HTTP surface
// (dec-2) — no SQL, no Postmark.
//
// ── RECONCILED OVERLAP (ac-13 final criterion) ───────────────────────────────
//   - journey-14 covers candidate-decision approve/reject (propose_decision →
//     candidate → Approve → open). This spine seeds an ALREADY-OPEN decision and
//     drives only the RESOLVE half (open-option → Resolve → rationale → Save),
//     the half journey-14 stops short of.
//
// ── The signup-as-new-user leg (ac-13 criterion 2) ───────────────────────────
// ac-13 wants "a new user … signing up via native auth … landing in their
// personal memex … each step asserted in the UI … not the dev bypass". This was
// originally BLOCKED (spec-172 issue-1): resolveBearerUser() short-circuited to
// dev@memex.ai before reading the Authorization header in dev mode, so the
// browser could never BE the signed-up user. The server now honours a presented
// valid session JWT over the dev fallback (session.ts — the dev bypass applies
// only to token-less requests), so the leg runs for real: signup via the
// /signup-with-token seam (raw email-verification token, Postmark never
// contacted) → /verify-email consumes it and stores the new user's JWT →
// Onboarding name step (the explicit onboarding-screen coverage ac-10 promises)
// → personal-memex Specs board, asserted as the NEW user, not dev@memex.ai.
//
// The post-authentication arc — org → memex → Spec → decision resolve → phase
// transitions — runs as the (named) dev user in the first test below; the
// signup leg runs as its own test with a fresh browser context so the two
// identities never share storage.

import {
  test,
  expect,
  tenantPath,
  bareUrl,
  completeWorkspaceSetup,
  DEV_EMAIL,
  getPersonalMemexByEmail,
  resolveMemexId,
  seedSpecInMemex,
  seedOpenDecision,
  signupWithToken,
  emitAcEvents,
} from "./helpers/index.js";
import { setDocStatus } from "./helpers/retained.js";

const AC13 = ["mindset-prod/memex-building-itself/specs/spec-172/acs/ac-13"];

test.afterEach(async ({}, testInfo) => {
  // Emit on pass AND fail per the ac-emission discipline. A skipped (fixme)
  // test reports status "skipped" and emits nothing — the signup leg stays
  // visibly unverified until the server-side blocker is resolved, rather than
  // silently passing.
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    AC13,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-19-lifecycle-spine.spec.ts::${testInfo.title}`,
    testInfo.duration
  );
});

test("lifecycle spine: org → memex → Spec → decision resolved → phases draft→specify→build on the Spec page", async ({
  page,
  resources,
}) => {
  // ── 1. From the personal context, open an Org ──────────────────────────────
  // The dev user starts on their personal memex's Specs board (globalSetup
  // names them so a cold DB doesn't route to Onboarding — ac-10). Navigate to
  // the personal namespace home, which renders "Create an Org →".
  const personal = await getPersonalMemexByEmail(DEV_EMAIL);
  expect(personal, "dev user's personal memex should be provisioned").not.toBeNull();
  const orgSlug = resources.slug("spine-org"); // tracked → afterEach tears it down

  await page.goto(bareUrl(`/${personal!.namespaceSlug}`), { waitUntil: "commit" });
  await page.getByRole("button", { name: /Create an Org/i }).click();

  // CreateOrgDialog → CreateOrgForm: type a slug, wait for the debounced
  // availability check (✓ Available), submit.
  await page.getByPlaceholder("acme").fill(orgSlug);
  await expect(page.getByLabel("slug available")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /^Create Org$/ }).click();

  // Post-create the form navigates to the new Org's namespace home (path-based,
  // /<org-namespace>). The Manage Orgs view shows the org card with "+ Add Memex".
  await expect(page).toHaveURL(new RegExp(`/${orgSlug}(/|\\?|#|$)`), { timeout: 15_000 });
  await expect(page.getByRole("button", { name: /\+ Add Memex/ }).first()).toBeVisible({
    timeout: 15_000,
  });

  // ── 2. Create a memex in the org ───────────────────────────────────────────
  const memexSlug = "spine-mx";
  await page.getByRole("button", { name: /\+ Add Memex/ }).first().click();
  // AddMemexDialog → AddMemexForm: slug + debounced availability + Add Memex.
  await page.getByPlaceholder("main").fill(memexSlug);
  await expect(page.getByLabel("slug available")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /^Add Memex$/ }).click();

  // The dialog closes and the new memex appears in its org card (Manage Orgs
  // stays put per onCreated). Then navigate into the memex's Specs board
  // path-based [per std-2].
  await expect(
    page.getByRole("link", { name: new RegExp(`${orgSlug} / ${memexSlug}`) })
  ).toBeVisible({ timeout: 15_000 });

  await page.goto(tenantPath(orgSlug, memexSlug, "/specs"), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
    timeout: 15_000,
  });

  // ── 3. Create a Spec, see it at its canonical path [per std-10] ────────────
  // NewSpecModal drives the in-app agent to author the Spec; that path needs the
  // Anthropic fake queued turn-by-turn (journey-8/9's surface), a heavier
  // dependency than this spine's "a Spec renders at its canonical path" assert
  // requires. We seed the Spec through the real createDocDraft service
  // (bus-emitted, SSE-visible — dec-2/std-8), then assert it renders at
  // /<ns>/<mx>/specs/<handle>. The memexId comes from the slug→id test lookup
  // (the UI org-create flow only gave us slugs).
  const memexId = await resolveMemexId(orgSlug, memexSlug);
  expect(memexId, "the created memex should resolve to an id").not.toBeNull();

  const seeded = await seedSpecInMemex({
    memexId: memexId!,
    title: "Lifecycle Spine Spec",
    purpose: "Drive this Spec through its phases.",
  });
  resources.docIds.push(seeded.docId);

  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "0"));
  await page.goto(tenantPath(orgSlug, memexSlug, `/specs/${seeded.handle}`), {
    waitUntil: "commit",
  });
  // The Spec page renders its title in the page <h1>.
  await expect(
    page.getByRole("heading", { level: 1, name: /Lifecycle Spine Spec/ })
  ).toBeVisible({ timeout: 15_000 });

  const current = page
    .getByTestId("spec-control-bar")
    .getByRole("list", { name: "Phase" })
    .locator('li[aria-current="step"]');
  const job = page.locator("#your-job");

  // ── 4. DRAFT reads as Specify: the job is to agree what gets built ─────────
  await expect(current).toHaveText("Specify", { timeout: 15_000 });
  await expect(job).toContainText("Your job: agree what gets built");
  await expect(job).toContainText("No decisions yet");
  await setDocStatus({ memexId: memexId!, docId: seeded.docId, status: "specify" });
  await page.reload();
  await expect(current).toHaveText("Specify", { timeout: 15_000 });
  await expect(job).toContainText("No acceptance criteria yet");

  // ── 5. A decision arrives, and is resolved ─────────────────────────────────
  const decision = await seedOpenDecision({
    memexId: memexId!,
    docId: seeded.docId,
    title: "Pick the spine's datastore",
    context: "Two options on the table.",
    options: [
      { label: "Postgres", trade_offs: "Familiar; relational." },
      { label: "SQLite", trade_offs: "Zero-ops; single-file." },
    ],
  });
  // The decision arrives over SSE as one waiting on the person.
  const card = page.locator("#dec-1");
  await expect(card).toContainText(/Pick the spine's datastore/, { timeout: 15_000 });
  await expect(card).toContainText("Needs a decision");
  await expect(job).toContainText("1 of 1 decision unresolved");

  const resolved = await page.evaluate(
    async ([path]) => {
      const token = window.localStorage.getItem("memex-auth-token");
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ chosenOptionIndex: 0 }),
      });
      return res.status;
    },
    [`/api/${orgSlug}/${memexSlug}/decisions/${decision.decisionId}/resolve`],
  );
  expect(resolved).toBe(200);

  // Resolved: the decision reads Decided, live. ACs still aren't created, so the job
  // still names them.
  await expect(card).toContainText("Decided", { timeout: 15_000 });
  await expect(card).toContainText("Chosen");
  await expect(job).toContainText("No acceptance criteria yet");

  // ── 6. specify → build: the page turns to the build job ────────────────────
  await setDocStatus({ memexId: memexId!, docId: seeded.docId, status: "build" });
  await expect(current).toHaveText("Build", { timeout: 15_000 });
  await expect(job).toContainText("Your job: let your agent build it");
  await expect(
    page.getByTestId("spec-control-bar").getByRole("button", { name: "Copy prompt: Build this Spec" })
  ).toBeVisible();
});

// ── The signup-as-new-user leg (see file header) ─────────────────────────────
// Runs as the NEW user end-to-end: the server honours the presented session JWT
// over the dev-mode fallback (spec-172 issue-1 fix), so every assertion below is
// made as `email`, not dev@memex.ai. Also the suite's explicit walk of the
// Onboarding profile screen (ac-10's second clause): a freshly signed-up user is
// nameless, so the name step renders for real — no clearUserName crutch needed.
test(
  "new user signs up via native auth, verifies email, sets up a workspace, lands in its memex",
  async ({ page, resources }) => {
    const email = resources.email("spine-newuser");
    const { verificationToken } = await signupWithToken({
      email,
      password: "correct-horse-battery-staple-9",
    });
    resources.emails.push(email);

    // Real verification — consumes the token, stamps email_verified_at, and the
    // page stores the returned session JWT client-side (acceptSession). Postmark
    // never contacted (token came from the /signup-with-token seam).
    await page.goto(
      bareUrl(`/verify-email?token=${encodeURIComponent(verificationToken)}`),
      { waitUntil: "commit" }
    );
    await expect(
      page.getByRole("heading", { name: /You're all set!/ })
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(email)).toBeVisible();

    // Continue — spec-441: the user has no name, so the name-capture gate fires before
    // they reach the app. The user is intercepted at /onboarding and fills in a name.
    await page.getByRole("button", { name: /Continue to your Memex/ }).click();

    // spec-649: the new first run is the only one — the name is given while setting up
    // the workspace, and the user lands in that workspace's Memex (no Personal Memex).
    const memex = await completeWorkspaceSetup(page, {
      name: "Spine User",
      orgName: `Spine ${resources.slug("j19")}`,
    });

    // Navigate to the new Memex's Specs board as the NEW user (not dev@memex.ai).
    await page.goto(tenantPath(memex.namespaceSlug, memex.memexSlug, "/specs"));
    await page.getByRole("heading", { name: "Specs" }).waitFor({ state: "visible", timeout: 15_000 });
    // Use .first() — the email appears in both the sidebar user button and demo-spec metadata rows.
    // The sidebar user button is first in DOM order and is the identity proof we care about.
    await expect(page.getByText(email).first()).toBeVisible();
    await expect(page.getByText(DEV_EMAIL)).toHaveCount(0);
  }
);
