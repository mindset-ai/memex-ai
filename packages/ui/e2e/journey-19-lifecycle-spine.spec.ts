// Journey 19 — the product-lifecycle spine (spec-172 t-7 / ac-13).
//
// One end-to-end story of USING Memex: open an org → create a memex in it →
// create a Spec at its canonical path [per std-10] → author + resolve a decision
// → move the Spec through its phases (draft → specify → build), asserting the
// phase-gated affordances change at each step. Navigation is PATH-based on the
// single origin [per std-2]; all seeding goes over the test-only HTTP surface
// (dec-2) — no SQL, no Postmark.
//
// ── RECONCILED OVERLAP (ac-13 final criterion) ───────────────────────────────
//   - journey-11 covers the plan-submit-approve slice (execution-plan READY →
//     Approve). This spine does NOT re-walk plans; it drives the DECISION
//     resolve flow and the PHASE-TAB transitions journey-11 doesn't touch.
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
  gotoSpecsBoard,
  openBuildItem,
  buildItem,
  DEV_EMAIL,
  getPersonalMemexByEmail,
  resolveMemexId,
  seedSpecInMemex,
  seedOpenDecision,
  signupWithToken,
  emitAcEvents,
} from "./helpers/index.js";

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

test("lifecycle spine: org → memex → Spec → resolve decision → phase moves draft→specify→build", async ({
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

  await page.goto(tenantPath(orgSlug, memexSlug, `/specs/${seeded.handle}`), {
    waitUntil: "commit",
  });
  // The Spec page renders its title in the page <h1>.
  await expect(
    page.getByRole("heading", { level: 1, name: /Lifecycle Spine Spec/ })
  ).toBeVisible({ timeout: 15_000 });

  // ── 4. Phase-gated affordance #1: in DRAFT, draft→specify is ungated ──────
  // spec-645: the stepper marks the phase; the gate box moves it forward.
  const stepper = page.getByRole("navigation", { name: /phase levels/i });
  await expect(stepper.locator('[data-level="draft"]')).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  await page.getByTestId("gate-move").click();
  const dialog = page.getByTestId("phase-move-dialog");
  // draft→specify carries NO rubric blocker.
  await expect(dialog.getByTestId("phase-move-warnings")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Move to Specify" }).click();

  // After the move the Spec is in `specify`, and the gate box now states the
  // specify→Build blockers (Decisions + ACs).
  await expect(stepper.locator('[data-level="specify"]')).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  await expect(page.getByTestId("gate-box").getByTestId("phase-directive")).toContainText(
    /must be (created|resolved)[\s\S]*before this spec can move to Build/i,
    { timeout: 15_000 }
  );

  // ── 5. Author + resolve a decision (Build view drawer) ─────────────────────
  await seedOpenDecision({
    memexId: memexId!,
    docId: seeded.docId,
    title: "Pick the spine's datastore",
    context: "Two options on the table.",
    options: [
      { label: "Postgres", trade_offs: "Familiar; relational." },
      { label: "SQLite", trade_offs: "Zero-ops; single-file." },
    ],
  });
  // The decision arrives over SSE; picking an option IS the answer (spec-247 dec-1/dec-5).
  const panel = await openBuildItem(page, "dec-1");
  await expect(panel).toContainText(/Pick the spine's datastore/, { timeout: 15_000 });
  await panel.getByTestId("open-option-0").check();

  // Resolved: the decision settles. The Decisions blocker is satisfied — but ACs
  // still aren't created, so the gate STILL names them.
  await expect(buildItem(page, "dec-1")).toHaveAttribute("data-state", "settled", { timeout: 15_000 });
  await expect(page.getByTestId("gate-box").getByTestId("phase-directive")).toContainText(
    /Acceptance Criteria \(ACs\)[\s\S]*must be created[\s\S]*before this spec can move to Build/i,
    { timeout: 15_000 }
  );

  // ── 6. specify → build: the gate holds, but a writer may move it deliberately;
  // the confirmation repeats what still blocks it (spec-258/dec-5). ───────────
  await page.getByTestId("gate-move").click();
  await expect(dialog.getByTestId("phase-move-warnings")).toContainText(/Acceptance Criteria \(ACs\)[\s\S]*must be created/i);
  await dialog.getByRole("button", { name: "Move to Build" }).click();
  await expect(stepper.locator('[data-level="build"]')).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
});

// ── The signup-as-new-user leg (see file header) ─────────────────────────────
// Runs as the NEW user end-to-end: the server honours the presented session JWT
// over the dev-mode fallback (spec-172 issue-1 fix), so every assertion below is
// made as `email`, not dev@memex.ai. Also the suite's explicit walk of the
// Onboarding profile screen (ac-10's second clause): a freshly signed-up user is
// nameless, so the name step renders for real — no clearUserName crutch needed.
test(
  "new user signs up via native auth, verifies email, onboards, lands in personal memex",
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

    await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
    await page.getByPlaceholder("Your display name").fill("Spine User");
    await page.getByRole("button", { name: /^Continue$/ }).click();

    // spec-498: every cohort now lands on their personal-memex Trails (the /home
    // canonical redirect forwards to /:ns/:mx/trails). The Specs board stays reachable
    // by explicit nav (gotoSpecsBoard below).
    await expect(page).toHaveURL(/\/trails(\?|#|$)/, { timeout: 15_000 });

    // Navigate to the personal-memex Specs board as the NEW user (not dev@memex.ai).
    await gotoSpecsBoard(page, email);
    // Use .first() — the email appears in both the sidebar user button and demo-spec metadata rows.
    // The sidebar user button is first in DOM order and is the identity proof we care about.
    await expect(page.getByText(email).first()).toBeVisible();
    await expect(page.getByText(DEV_EMAIL)).toHaveCount(0);
  }
);
