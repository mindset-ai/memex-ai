import { test, expect } from "@playwright/test";
import { emitAcEvents } from "../e2e/helpers/emit-ac.js";

// spec-585 t-9 (ac-38): one real read-only turn on memex-skills through the REAL
// `<mindset-agent>` — the element loads from the Mindset host, the session mints, the
// model runs on Mindset and calls a Memex READ page tool, which the Memex server
// answers through /agent-tools/execute as the signed-in user.

const NAMESPACE = process.env.LIVE_NAMESPACE ?? "";
const TOKEN = process.env.LIVE_SESSION_TOKEN ?? "";

test.skip(!process.env.LIVE_BASE_URL || !NAMESPACE, "LIVE_BASE_URL and LIVE_NAMESPACE are required");

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    ["mindset-prod/memex-building-itself/specs/spec-585/acs/ac-38"],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e-live/mindset-skills.live.spec.ts::${testInfo.title}`,
    testInfo.duration ?? 0,
  );
});

test("the Skills agent answers a real turn by calling a Memex read page tool", async ({ page }) => {
  if (TOKEN) {
    await page.addInitScript((t) => window.localStorage.setItem("memex-auth-token", t), TOKEN);
  }
  await page.goto(`/${NAMESPACE}/skills`);

  // The real element, loaded from the Mindset host.
  const agent = page.locator('mindset-agent[agent="memex-skills"]');
  await expect(agent).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId("mindset-agent-unavailable")).toHaveCount(0);

  // Its composer lives in an open shadow root, which Playwright's CSS pierces.
  const composer = agent.locator("textarea").first();
  await expect(composer).toBeVisible({ timeout: 60_000 });

  const toolCall = page.waitForResponse(
    (res) => res.url().includes("/agent-tools/execute") && res.request().method() === "POST",
    { timeout: 110_000 },
  );
  await composer.fill("Use your list_skills tool to list the skills in this Memex, then tell me how many there are.");
  await composer.press("Enter");

  const res = await toolCall;
  expect(res.status()).toBe(200);
  const sent = JSON.parse(res.request().postData() ?? "{}") as { mode?: string; toolName?: string };
  expect(sent.mode).toBe("skills");
  expect(["list_skills", "get_skill", "search_memex"]).toContain(sent.toolName);
});
