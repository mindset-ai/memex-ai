import { test, expect, tenantPath, seedAc, seedOpenDecision, seedTask, seedTestEvent } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedSupersede, setDocStatus } from "./helpers/retained.js";
import type { Locator, Page } from "@playwright/test";

// spec-page redesign — the PR-gate journey (std-28) for the new Spec page's job panel
// and its Copy prompt buttons (packages/ui/src/spec-page/SpecPage.tsx, CopyPrompt.tsx).
//
// The page changes nothing itself: it says what the phase needs and hands each step to
// the coding agent as a copied prompt. Through the real router and server:
//   * Specify with an open decision: `your-job` lists what waits on the person, each step
//     carries its Copy prompt (filled while it has work waiting), and a copy puts a prompt
//     naming this Spec's ref on the clipboard. Closed, the panel keeps the same list as
//     chips, and the choice is remembered;
//   * Build: the bar's "Build this Spec" prompt is filled while tasks are left, the job
//     panel counts tasks and criteria, and the live status reads "building" once the
//     agent (MCP channel) has changed the Spec with a task in progress;
//   * Verify: a failing criterion's "Fix ac-N" prompt leads, the QA report prompt is
//     there, and the live status reads "working" with no task in progress.
//
// No AC tags yet: the redesign has no Memex Spec of its own to tag against.
const T1 = "Specify: your-job lists what waits on you, and a Copy prompt copies a prompt naming the Spec";
const T2 = "Build: the build prompt leads, the panel counts the work, and the bar shows the agent building";
const T3 = "Verify: the failing criterion's fix prompt leads, the QA prompt is there, and the bar shows the agent working";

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

const prompt = (scope: Locator | Page, label: string) => scope.getByRole("button", { name: `Copy prompt: ${label}`, exact: true });
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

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
  const specRef = `${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${spec.handle}`;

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

  // Copying puts the full prompt, naming this Spec, on the clipboard.
  await settle.click();
  await expect(settle).toContainText("Copied");
  await expect(page.getByRole("status").filter({ hasText: /Prompt copied/ })).toBeVisible();
  const settleText = await clipboard(page);
  expect(settleText).toContain(specRef);
  expect(settleText).toBe(await settle.getAttribute("title"));

  await prompt(bar, "Work through this Spec").click();
  await expect.poll(() => clipboard(page)).toContain(specRef);
  expect(await clipboard(page)).not.toBe(settleText);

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
  await build.click();
  await expect.poll(() => clipboard(page)).toContain(`${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${spec.handle}`);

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

  await fix.click();
  const text = await clipboard(page);
  expect(text).toContain(`${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${spec.handle}/acs/ac-${bad.seq}`);
});
