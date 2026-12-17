import { test, expect, tenantPath, seedAc, seedOpenDecision, seedTask, seedTestEvent, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedSupersede, setDocStatus } from "./helpers/retained.js";
import { copyCard, copyCardLine, copyPromptLine, lineRe, refuseClipboardWrites, specObject } from "./helpers/copy-prompt.js";
import type { Locator, Page } from "@playwright/test";

// spec-page redesign — the PR-gate journey (std-28) for the new Spec page's job panel
// and its Copy prompt buttons (packages/ui/src/spec-page/SpecPage.tsx, CopyPrompt.tsx).
//
// The page changes nothing itself: it says what the phase needs and hands each step to
// the coding agent as a copied prompt. Through the real router and server:
//   * Specify with an open decision: `your-job` lists what waits on the person, each step
//     carries its copy-prompt button (filled while it has work waiting), and a copy puts
//     one short line naming this Spec on the clipboard. Closed, the panel keeps the same
//     list as chips, and the choice is remembered;
//   * Build: the bar's "Build this Spec" prompt is filled while tasks are left, the job
//     panel counts tasks and criteria, and the live status reads "building" once the
//     agent (MCP channel) has changed the Spec with a task in progress;
//   * Verify: a failing criterion's "Fix ac-N" prompt leads, the QA report prompt is
//     there, and the live status reads "working" with no task in progress.
//
// spec-697 (dec-4): a click copies ONE line at once ("Build spec-12") and opens a card
// anchored to the button showing exactly that line; focus stays on the button and the
// status region announces "Copied: <line>". The card closes on Escape, a press outside,
// a scroll or another copy button. A refused copy keeps the card open with an alert and
// the line selected for a manual copy (T4). The line names the Spec by its handle, with
// its URL after it when the person is in more than one Memex (promptObject), so the
// journeys match either form.
const T1 = "Specify: your-job lists what waits on you, and a copy-prompt button copies one line naming the Spec";
const T2 = "Build: the build prompt leads, the panel counts the work, and the bar shows the agent building";
const T3 = "Verify: the failing criterion's fix prompt leads, the QA prompt is there, and the bar shows the agent working";
const T4 = "A refused copy keeps the card open with an alert and the line selected for a manual copy";

const S697 = "mindset-prod/memex-building-itself/specs/spec-697/acs";
const ACS_BY_TEST: Record<string, string[]> = {
  [T1]: [`${S697}/ac-2`, `${S697}/ac-9`],
  [T4]: [`${S697}/ac-2`, `${S697}/ac-9`],
};

// Hand-rolled as journeys 100 to 111 do: installAcEmission's structural test type does
// not accept the fixture-extended `test` under --strict. A skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-125-spec-page-prompts.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

const JOB_KEY = "memex:spec-page:job-collapsed";

async function openSpec(page: Page, ns: string, mx: string, handle: string, collapsed = false) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(
    ([key, value]) => {
      try {
        // Only the first load is pinned; a choice made on the page then survives a reload.
        if (!sessionStorage.getItem("j125-pinned")) {
          localStorage.setItem(key, value);
          sessionStorage.setItem("j125-pinned", "1");
        }
      } catch {
        /* storage blocked: the panel defaults to open */
      }
    },
    [JOB_KEY, collapsed ? "1" : "0"] as const,
  );
  await page.goto(tenantPath(ns, mx, `/specs/${handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
}

// The button's name is the Scaffold node's label alone: the `>_` mark is hidden from
// assistive tech, and no label is "Copy prompt" (spec-697 ac-3).
const prompt = (scope: Locator | Page, label: string) => scope.getByRole("button", { name: label, exact: true });

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j125s") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Prompted Spec" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  const dec = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Where the cache lives",
    options: [{ label: "Redis" }, { label: "In-memory" }],
  });
  await openSpec(page, tenant.namespaceSlug, tenant.memexSlug, spec.handle);

  // The job panel: the head, the three steps, and what is waiting.
  const job = page.locator("#your-job");
  await expect(job.getByRole("heading", { level: 2 })).toHaveText("Your job: agree what gets built");
  await expect(job).toContainText("1. Shape the Spec and bring out its decisions");
  await expect(job).toContainText("2. Resolve the decisions and comments");
  await expect(job).toContainText("1 of 1 decision unresolved.");
  await expect(job).toContainText("3. Cover the work with acceptance criteria");
  await expect(job).toContainText("No acceptance criteria yet.");

  // Every step has its Copy prompt; the steps with work waiting are filled.
  const find = prompt(job, "Bring out the decisions");
  const settle = prompt(job, "Resolve decisions & comments");
  const criteria = prompt(job, "Check the criteria");
  await expect(find).toBeVisible();
  await expect(settle).toBeVisible();
  await expect(criteria).toBeVisible();
  await expect(find).not.toHaveClass(/spec-cp-need/);
  await expect(settle).toHaveClass(/spec-cp-need/);
  await expect(criteria).toHaveClass(/spec-cp-need/);
  await expect(job.getByTestId("copy-prompt")).toHaveCount(3);
  // The step links to the open decision.
  await expect(job.getByRole("link", { name: "2. Resolve the decisions and comments" })).toHaveAttribute("href", `#dec-${dec.seq}`);

  // The bar has the phase's own prompt and Share; the Decisions heading repeats its prompt.
  const bar = page.getByTestId("spec-control-bar");
  await expect(prompt(bar, "Work through this Spec")).toBeVisible();
  await expect(bar.getByRole("button", { name: "Share: copy a link to this Spec" })).toBeVisible();
  await expect(prompt(page.locator("#decisions"), "Resolve decisions & comments")).toHaveClass(/spec-cp-need/);
  await expect(page.locator(`#dec-${dec.seq}`)).toContainText("Needs a decision");

  // A click copies one line at once, naming this Spec; the card beside the button shows
  // exactly what the clipboard holds, and no dialog stands in between.
  const ns = tenant.namespaceSlug;
  const mx = tenant.memexSlug;
  const specObj = specObject(spec.handle, ns, mx);
  const settleLine = await copyPromptLine(page, settle);
  expect(settleLine).toMatch(lineRe("Help me resolve the decisions and comments on ", specObj));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The card closes on Escape, and focus is still on the button.
  await page.keyboard.press("Escape");
  await expect(copyCard(page)).toHaveCount(0);
  await expect(settle).toBeFocused();
  // It closes on a press outside it.
  await copyPromptLine(page, settle);
  await job.getByRole("heading", { level: 2 }).click();
  await expect(copyCard(page)).toHaveCount(0);

  // Another copy button takes the one card: the phase's own prompt, with its own line.
  await copyPromptLine(page, settle);
  const planLine = await copyPromptLine(page, prompt(bar, "Work through this Spec"));
  expect(planLine).toMatch(lineRe("Help me plan ", specObj));
  await expect(copyCard(page)).toHaveCount(1);
  await expect(copyCardLine(page)).toHaveText(planLine);
  await page.keyboard.press("Escape");
  await expect(copyCard(page)).toHaveCount(0);

  // Closed, the panel still says what is waiting, as links; the choice is remembered.
  await job.getByRole("button", { name: "Hide steps" }).click();
  const waiting = job.getByRole("list", { name: "Waiting on you" });
  await expect(waiting.getByRole("link", { name: "1 open decision" })).toHaveAttribute("href", `#dec-${dec.seq}`);
  await expect(waiting.getByRole("link", { name: "No acceptance criteria yet" })).toHaveAttribute("href", "#criteria");
  await expect(job.getByTestId("copy-prompt")).toHaveCount(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), JOB_KEY)).toBe("1");
  await page.reload();
  await expect(page.locator("#your-job").getByRole("button", { name: "Show steps" })).toBeVisible({ timeout: 15_000 });
  await page.locator("#your-job").getByRole("button", { name: "Show steps" }).click();
  await expect(prompt(page.locator("#your-job"), "Resolve decisions & comments")).toBeVisible();
  expect(await page.evaluate((k) => localStorage.getItem(k), JOB_KEY)).toBe("0");

  // The card closes on a scroll. A short window makes sure the page has room to scroll;
  // the resize happens before the card opens (a resize closes it too).
  await page.setViewportSize({ width: 1280, height: 420 });
  await copyPromptLine(page, prompt(page.locator("#your-job"), "Resolve decisions & comments"));
  await page.mouse.move(640, 300);
  await page.mouse.wheel(0, 400);
  await expect(copyCard(page)).toHaveCount(0);
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j125b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Building Spec" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const passing = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports reconcile" });
  await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports are idempotent" });
  await seedTestEvent({ subjectRef: passing.subjectRef!, status: "pass" });
  const doing = await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the exporter", status: "in_progress", servesAcIds: [passing.acId] });
  await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Write the docs", status: "complete" });

  await openSpec(page, tenant.namespaceSlug, tenant.memexSlug, spec.handle);
  const bar = page.getByTestId("spec-control-bar");
  await expect(bar.getByRole("list", { name: "Phase" }).locator('li[aria-current="step"]')).toHaveText("Build");

  // The job panel counts the work; nothing in it is waiting on the person.
  const job = page.locator("#your-job");
  await expect(job.getByRole("heading", { level: 2 })).toHaveText("Your job: let your agent build it, and unblock it");
  await expect(job).toContainText("1 of 2 done");
  await expect(job).toContainText("1 of 2 passing");
  await expect(job).toContainText("Nothing waiting on you");

  // The phase prompt leads: filled while tasks are left. It names the Spec.
  const build = prompt(bar, "Build this Spec");
  await expect(build).toHaveClass(/spec-cp-need/);
  await expect(prompt(page.locator("#tasks"), "Build this Spec")).toBeVisible();
  const buildLine = await copyPromptLine(page, build);
  expect(buildLine).toMatch(lineRe("Build ", specObject(spec.handle, tenant.namespaceSlug, tenant.memexSlug)));
  await page.keyboard.press("Escape");

  // The task list shows the agent on t-N, serving the criterion it proves.
  const task = page.locator(`#t-${doing.seq}`);
  await expect(task).toContainText("Your agent is on it");
  await expect(task.getByRole("link", { name: `ac-${passing.seq}` })).toBeVisible();
  await expect(page.locator(`#ac-${passing.seq}`)).toContainText("Passing");

  // No agent change on record yet: the bar offers the connection, not a live status.
  await expect(bar.getByText(/Your agent is building/)).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Connect your agent" })).toBeVisible({ timeout: 10_000 });

  // The coding agent changes the Spec over MCP: the bar goes live, without a reload.
  await seedSupersede({ memexId: tenant.memexId, docId: spec.docId, supersededByDocId: null });
  await expect(bar.getByRole("status")).toContainText(`Your agent is building t-${doing.seq}`, { timeout: 15_000 });
  await expect(bar.getByRole("status")).toContainText("last change just now");
  // Activity names it as an agent's change.
  await page.locator("#activity").getByRole("button", { name: "Agent", exact: true }).click();
  await expect(page.locator("#activity li").first()).toContainText(/agent/);
});

test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j125v") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Verifying Spec" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });
  const ok = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports reconcile" });
  const bad = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports are idempotent" });
  await seedTestEvent({ subjectRef: ok.subjectRef!, status: "pass" });
  await seedTestEvent({ subjectRef: bad.subjectRef!, status: "fail" });
  await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the exporter", status: "complete" });
  // The agent has been at it recently (over MCP).
  await seedSupersede({ memexId: tenant.memexId, docId: spec.docId, supersededByDocId: null });

  await openSpec(page, tenant.namespaceSlug, tenant.memexSlug, spec.handle);
  const bar = page.getByTestId("spec-control-bar");
  await expect(bar.getByRole("list", { name: "Phase" }).locator('li[aria-current="step"]')).toHaveText("Verify");
  await expect(prompt(bar, "Verify this Spec")).toBeVisible();
  // Every task is done: the agent is working, not building a task.
  await expect(bar.getByRole("status")).toContainText("Your agent is working", { timeout: 15_000 });

  const job = page.locator("#your-job");
  await expect(job.getByRole("heading", { level: 2 })).toHaveText("Your job: check it really works, then close it");
  await expect(job).toContainText(`ac-${bad.seq} is failing: Exports are idempotent`);
  // The fix leads (filled); the QA report prompt is there but waits for it.
  const fix = prompt(job, `Fix ac-${bad.seq}`);
  await expect(fix).toHaveClass(/spec-cp-need/);
  const qa = prompt(job, "Write the QA report");
  await expect(qa).toBeVisible();
  await expect(qa).not.toHaveClass(/spec-cp-need/);
  await expect(prompt(bar, "Verify this Spec")).not.toHaveClass(/spec-cp-need/);
  await expect(page.locator(`#ac-${bad.seq}`)).toContainText("Failing");

  // The fix line names the criterion by its bare handle, beside the Spec.
  const fixLine = await copyPromptLine(page, fix);
  expect(fixLine).toMatch(lineRe(`Fix ac-${bad.seq} on `, specObject(spec.handle, tenant.namespaceSlug, tenant.memexSlug), ", it's failing"));
});

test(T4, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j125r") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Refused Spec" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the exporter", status: "not_started" });
  // The browser refuses every clipboard write, as it does on a blocked or insecure page.
  await refuseClipboardWrites(page);
  await openSpec(page, tenant.namespaceSlug, tenant.memexSlug, spec.handle);

  const build = prompt(page.getByTestId("spec-control-bar"), "Build this Spec");
  await expect(build).toBeVisible();
  await build.click();

  // The same card opens, says the copy was blocked (an alert), and shows the line.
  const card = copyCard(page);
  await expect(card).toBeVisible();
  await expect(card.getByRole("alert")).toHaveText("Your browser blocked the copy. It's selected: press Cmd+C or Ctrl+C");
  await expect(card).not.toContainText("Copied. Paste this into your coding agent:");
  const line = (await copyCardLine(page).textContent()) ?? "";
  expect(line).toMatch(lineRe("Build ", specObject(spec.handle, tenant.namespaceSlug, tenant.memexSlug)));
  // The line is selected, ready for a manual copy; focus stays on the button.
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe(line);
  await expect(build).toBeFocused();
  // Nothing announced it as copied.
  await expect(page.getByTestId("copy-prompt-status")).not.toHaveText(/Copied:/);
  // No timer closes it: it is still there, still selected, a while later.
  await page.waitForTimeout(3_000);
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe(line);
  // The person dismisses it.
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
});
