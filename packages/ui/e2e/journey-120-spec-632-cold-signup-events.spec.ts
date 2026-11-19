// std-28 journey for spec-632: a cold signup from a tracked link produces the required
// journey events in order, and the source is recorded against the account. Drives the
// real login form and reads the evidence through the env-gated test surface, no raw SQL.

import {
  test,
  expect,
  bareUrl,
  emitAcEvents,
  issueVerificationToken,
  readUsageEvents,
} from "./helpers/index.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-632/acs";

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [`${AC}/ac-2`, `${AC}/ac-3`],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-120-spec-632-cold-signup-events.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test("a cold signup from a tracked link fires the required events in order", async ({
  page,
  resources,
}) => {
  const startedAt = new Date(Date.now() - 1000);
  const email = resources.email("journey-632", "memex.ai");

  await page.addInitScript(() => {
    try {
      window.sessionStorage.setItem("memex-dev-logout", "1");
    } catch {
      // Without storage the anonymous assertions below report the problem.
    }
  });

  // The dev harness attributes anonymous requests to its dev user, so the pre-signup
  // steps are checked at the ingress the browser actually calls.
  const preSignup: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/api/telemetry")) return;
    const name = (request.postDataJSON() as { name?: string } | null)?.name;
    if (name) preSignup.push(name);
  });

  await page.goto(bareUrl("/login?utm_source=newsletter&utm_campaign=launch&gclid=not-kept"));
  const input = page.getByPlaceholder("you@company.com");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill(email);
  await page.getByRole("button", { name: /continue/i }).click();
  await expect(page.getByRole("heading", { name: /^sign up$/i })).toBeVisible({ timeout: 15_000 });
  await page.locator('input[type="password"]').fill("correct-horse-battery-staple-9");
  await page.locator('button[type="submit"]').click();
  await expect
    .poll(async () => (await readUsageEvents(email, startedAt)).userId, { timeout: 15_000 })
    .not.toBeNull();

  const token = await issueVerificationToken(email);
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(token)}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });

  const ordered = [
    "account.created",
    "signup.source_captured",
    "auth.email_verified",
    "app.session_started",
    "nav.route_changed",
  ];

  await expect
    .poll(
      async () => {
        const { events, userId } = await readUsageEvents(email, startedAt);
        const mine = events.filter((e) => e.actorUserId === userId).map((e) => e.name);
        return ordered.filter((name) => mine.includes(name));
      },
      { timeout: 20_000 },
    )
    .toEqual(ordered);

  const { events, userId, source } = await readUsageEvents(email, startedAt);
  const mine = events.filter((e) => e.actorUserId === userId);
  const firstAt = (name: string) => mine.findIndex((e) => e.name === name);
  // The funnel steps are strictly ordered. The session and page signals are sent together
  // once the signed-in app settles, so each only has to follow verification.
  const funnel = ["account.created", "signup.source_captured", "auth.email_verified"].map(firstAt);
  expect(funnel).toEqual([...funnel].sort((a, b) => a - b));
  expect(firstAt("app.session_started")).toBeGreaterThan(firstAt("auth.email_verified"));
  expect(firstAt("nav.route_changed")).toBeGreaterThan(firstAt("auth.email_verified"));

  // The form was seen, then its button used, before the account existed.
  expect(preSignup.indexOf("signup.form_viewed")).toBeGreaterThanOrEqual(0);
  expect(preSignup.indexOf("signup.cta_clicked")).toBeGreaterThan(preSignup.indexOf("signup.form_viewed"));

  expect(mine[firstAt("account.created")]!.props).toEqual({ method: "password" });
  expect(mine[firstAt("auth.email_verified")]!.props).toEqual({ method: "email_link" });
  expect(mine[firstAt("account.created")]!.experienceGroup).toBeTruthy();
  await expect
    .poll(async () => (await readUsageEvents(email, startedAt)).events.some((e) => e.name === "auth.verification_sent" && e.actorUserId === userId))
    .toBe(true);

  // Flat pages report tenant-free templates; nothing identifying reaches a route.
  for (const event of mine.filter((e) => e.name === "nav.route_changed")) {
    expect(String(event.props?.route)).not.toContain(email.split("@")[0]!);
  }
  expect(source).toEqual({ utmSource: "newsletter", utmCampaign: "launch", capturedVia: "signup_link" });
});
