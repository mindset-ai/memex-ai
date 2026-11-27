import { test, expect, tenantPath, bareUrl, emitAcEvents, sendChat } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { agentSaid, agentToolCalls, openAgent, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// Journey 59 — spec-416 (std-28): the in-app standards agent can CREATE a brand-new
// standard from scratch (not just edit existing ones), gated by render_confirmation.
//
// It drives the FULL in-app flow that no unit test can: Standards-page agent →
// render_confirmation gate → the user confirms → the `create_standard` page tool mints
// a real standard through /agent-tools/execute (standards mode) → it appears on the
// Standards list, live. Mirrors journey-55's skills-agent drive.
//
// spec-585: the standards agent is a Mindset agent; the e2e server mounts the fake
// element, which plays a SCRIPTED turn and really calls the page tools. The confirm is
// Memex's own dialog (mindset-confirm-dialog) — the legacy in-chat confirmation widget
// is gone, so the journey clicks the dialog's buttons instead. The claims are
// unchanged: confirm → minted; cancel → nothing minted.
//
//   ac-1 — a user on the Standards page asks the standards agent to create a
//           brand-new standard and it does so (title + opening rule), WITHOUT
//           handing off to another agent.
//   ac-2 — creation goes through the render_confirmation gate: cancelling the
//           proposal mints NOTHING (a standard is never created without an
//           explicit user confirmation).

const SPEC = "mindset-prod/memex-building-itself/specs/spec-416";
const AC_1 = `${SPEC}/acs/ac-1`;
const AC_2 = `${SPEC}/acs/ac-2`;
const AC_MINDSET = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18";

const ACS_BY_TEST: Record<string, string[]> = {};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-59-spec-416-standards-agent-create.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

const TITLE =
  "a user asks the Standards-page agent to create a new standard — it proposes via render_confirmation, and on confirm mints it via create_standard (ac-1)";
ACS_BY_TEST[TITLE] = [AC_1, AC_MINDSET];

test(TITLE, async ({ page, resources }) => {
  // Fresh org tenant owned by the auto-authed dev user, so dev opens the Memex as a
  // writing administrator and the Standards list starts empty (org Memexes seed no
  // default standards — spec-438 dec-4 is personal-only). Torn down in afterEach.
  const tenant = await seedOrgTenant({
    slug: resources.slug("spec416-std-agent"),
    ownerEmail: "dev@memex.ai",
    memexSlug: "standards",
  });
  const memexRef = `${tenant.namespaceSlug}/${tenant.memexSlug}`;
  const STANDARD_TITLE = "API responses expose keys in camelCase";

  // Land on the Standards page — the standards agent docks in the left rail and takes
  // no turn on arrival.
  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards"));
  // spec-648: the agent arrives closed; Ask opens it.
  await openAgent(page);
  await expect(page.getByTestId("standards-assistant-panel")).toBeVisible({ timeout: 15_000 });
  await waitForAgent(page);
  // The list starts genuinely empty (org tenant, no default standards).
  await expect(page.getByTestId("standard-card")).toHaveCount(0);

  // ── ASK THE AGENT TO CREATE ────────────────────────────────────────────────
  // The standards agent's create is gated behind render_confirmation (dec-2 / ac-2):
  // propose, and only on "confirmed" call create_standard.
  await queueAgentTurn(page, [
    { tool: "render_confirmation", args: { message: `Create a new standard "${STANDARD_TITLE}"?`, confirmLabel: "Create it" } },
    {
      tool: "create_standard",
      onlyIfConfirmed: true,
      args: {
        memex: memexRef,
        title: STANDARD_TITLE,
        purpose: "All JSON API responses expose object keys in camelCase, never snake_case.",
      },
    },
    { say: `Created the "${STANDARD_TITLE}" standard.` },
  ]);
  await sendChat(page, `Create a standard: ${STANDARD_TITLE}`);

  // ac-2 gate: the agent proposes the create behind the confirm dialog. Confirm it.
  const dialog = page.getByTestId("mindset-confirm-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(dialog).toContainText(STANDARD_TITLE);
  await dialog.getByRole("button", { name: "Create it" }).click();

  // The agent confirms in prose once create_standard has run.
  await agentSaid(page, /Created the .* standard\./).toBeVisible({ timeout: 15_000 });
  const calls = await agentToolCalls(page);
  expect(calls.map((c) => c.name)).toEqual(["render_confirmation", "create_standard"]);
  expect(calls[1].result).not.toMatch(/^Error:/);

  // ac-1: the standard REALLY landed via the create_standard path (not a handoff) —
  // it appears on the Standards list, live via the doc-change SSE the list subscribes
  // to. (No reload: proving the agent's write reached the real service.)
  const card = page.getByTestId("standard-card").filter({ hasText: STANDARD_TITLE });
  await expect(card).toHaveCount(1, { timeout: 15_000 });
});

const TITLE_CANCEL =
  "cancelling the render_confirmation proposal mints NOTHING — the standards agent never creates a standard without explicit confirmation (ac-2)";
ACS_BY_TEST[TITLE_CANCEL] = [AC_2, AC_MINDSET];

test(TITLE_CANCEL, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({
    slug: resources.slug("spec416-std-cancel"),
    ownerEmail: "dev@memex.ai",
    memexSlug: "standards",
  });
  const memexRef = `${tenant.namespaceSlug}/${tenant.memexSlug}`;
  const REJECTED_TITLE = "Never-created standard";

  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards"));
  // spec-648: the agent arrives closed; Ask opens it.
  await openAgent(page);
  await expect(page.getByTestId("standards-assistant-panel")).toBeVisible({ timeout: 15_000 });
  await waitForAgent(page);
  await expect(page.getByTestId("standard-card")).toHaveCount(0);

  // The agent proposes the create via render_confirmation; create_standard runs ONLY if
  // the user confirms — after a cancel it acknowledges and writes nothing.
  await queueAgentTurn(page, [
    {
      tool: "render_confirmation",
      args: { message: `Create a new standard "${REJECTED_TITLE}"?`, confirmLabel: "Create it", cancelLabel: "Cancel" },
    },
    {
      tool: "create_standard",
      onlyIfConfirmed: true,
      args: { memex: memexRef, title: REJECTED_TITLE, purpose: "This standard must never be minted." },
    },
    { say: "Okay, I won't create it." },
  ]);
  await sendChat(page, `Create a standard: ${REJECTED_TITLE}`);

  // ac-2 gate: the proposal renders — CANCEL it.
  const dialog = page.getByTestId("mindset-confirm-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("mindset-confirm-cancel").click();
  await expect(dialog).toHaveCount(0);

  // The agent acknowledges the cancellation…
  await agentSaid(page, /won't create it\./).toBeVisible({ timeout: 15_000 });
  const calls = await agentToolCalls(page);
  expect(calls.map((c) => c.name)).toEqual(["render_confirmation"]);
  expect(calls[0].result).toBe("cancelled");

  // …and NOTHING was minted — the Standards list is still empty, also after a reload
  // (which reads the API, not React state).
  await expect(page.getByTestId("standard-card")).toHaveCount(0);
  await page.reload();
  // spec-648: the agent arrives closed; Ask opens it.
  await openAgent(page);
  await expect(page.getByTestId("standards-assistant-panel")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("standard-card")).toHaveCount(0);
});
