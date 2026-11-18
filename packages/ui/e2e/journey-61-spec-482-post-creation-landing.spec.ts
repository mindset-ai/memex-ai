import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { agentContext, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// Journey 61 (spec-482): the post-creation landing (std-28 gate).
//
// After a user creates a Spec through the in-app creation flow they land DIRECTLY
// on the newly-created Spec's document view — not the Kanban board, not a closed
// dialogue — with the agent panel (ChatPanel) open. Post-t-12 there is NO persistent
// handoff card (dec-7 revised — it duplicated the agent's own recap and was ditched);
// the agent instead delivers the MCP handoff conversationally, emitting any copyable
// text through a `render_handoff` Copy-button block (std-34/std-38).
//
// This journey asserts the DETERMINISTIC user-facing outcome: the land-on-the-Spec
// hop with the agent panel present (ac-3). ac-5 (the handoff is delivered via a
// render_handoff Copy button, never inline) is covered by unit tests: the connect-tier
// opening posture (the agent is instructed to use render_handoff) and the
// render_handoff page tool itself.
//
// spec-585: both agents are Mindset agents (the e2e server mounts the fake element).
// The legacy note about a shared FIFO Anthropic queue no longer applies — each scripted
// turn is consumed by the element it is sent to. REPLACED/ADDED CLAIM: the landing recap
// is no longer a server-side `creationLanding: true` chat flag; on Mindset the landed
// Spec agent receives `entry: landing` as situational awareness and the landing seed as
// its opening turn, which this journey now asserts too.
//
// The seam under test:
//   • The ONBOARDING entry — a `/specs?new=1` deep-link (spec-482 dec-4, ac-24) —
//     auto-opens the NewSpecModal with `openOnCreate` set (SpecList strips the param).
//     The board's own "+ New Spec" button deliberately does NOT auto-land: it keeps
//     spec-230's manual "Open Spec" footer (journey-26). So this journey enters via
//     `?new=1`, never the button.
//   • With openOnCreate set, a confirmed create navigates to `/specs/<handle>` with
//     React-Router `state:{creationLanding:true}` (NewSpecModal.openSpec) — no
//     "Open Spec" click, no dead-end dialogue.
//
// The agent is the ONLY faked seam: the create_doc page tool runs for real against a
// freshly seeded, isolated memex, so the first Spec is deterministically `spec-1`
// (nextSpecHandle is per-memex).
//
// Emits spec-482 ac-3 (land directly on the created Spec's doc view with the agent
// panel present).

const SPEC482 = "mindset-prod/memex-building-itself/specs/spec-482";
const AC_LAND = `${SPEC482}/acs/ac-3`; // land on the Spec doc view, agent panel open
const AC_MINDSET = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18";

const FILE = "packages/ui/e2e/journey-61-spec-482-post-creation-landing.spec.ts";

const TITLE =
  "creating a Spec via the onboarding entry lands the user directly on its doc view with the agent panel open (ac-3)";

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [AC_LAND, AC_MINDSET],
    testInfo.status === "passed" ? "pass" : "fail",
    `${FILE}::${testInfo.title}`,
    testInfo.duration,
  );
});

test(TITLE, async ({ page, resources }) => {
  // A fresh org memex — its first created Spec is deterministically spec-1.
  const tenant = await seedOrgTenant({ slug: resources.slug("j61") });

  // Enter creation the ONBOARDING way: the `?new=1` deep-link (spec-482 dec-4,
  // ac-24). SpecList reads it, auto-opens the NewSpecModal with openOnCreate set,
  // and strips the param. This is the ONLY entry that auto-lands on the Spec — the
  // board's "+ New Spec" button keeps spec-230's manual footer, so we do NOT click it.
  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs?new=1"),
    { waitUntil: "commit" },
  );

  // The ?new=1 deep-link already auto-opened the modal (on Mindset, the creation agent).
  const modal = page.getByTestId("new-spec-modal-mindset");
  await expect(modal).toBeVisible({ timeout: 15_000 });

  // spec-482 follow-up: the ?new=1 onboarding entry must NOT flash the specs board
  // behind the create modal — SpecList renders the modal over a plain page (no
  // spinner + Kanban) so the create→land hop goes straight to the Spec, matching the
  // hero path. Assert the Kanban board is not rendered while the auto-opened modal is up.
  await expect(page.getByTestId("kanban-board")).toHaveCount(0);

  // The creation agent's run: create_doc mints spec-1, then it closes in prose.
  await queueAgentTurn(page, [
    {
      tool: "create_doc",
      args: {
        title: "Realtime Presence",
        purpose: "Show who is viewing a document, in real time, over the existing SSE bus.",
        docType: "spec",
      },
    },
    { say: "Your Spec is ready." },
  ]);
  await modal.getByTestId("mindset-fake-input").fill("A live presence indicator showing who is viewing a doc.");
  await modal.getByTestId("mindset-fake-send").click();

  // ── ac-3: the user lands DIRECTLY on the created Spec's doc view ──────────────
  // openOnCreate auto-navigates to `/specs/spec-1` once the run that created it has
  // finished — no "Open Spec" click, and the creation modal is gone.
  await expect(page).toHaveURL(/\/specs\/spec-1$/, { timeout: 20_000 });
  await expect(page.getByTestId("new-spec-modal-mindset")).toHaveCount(0);

  // …with the agent panel (ChatPanel) present and open — its "Spec assistant"
  // heading is the reliable panel-mounted anchor (journey-31 pattern).
  await expect(page.getByText("Spec assistant")).toBeVisible({ timeout: 15_000 });

  // The landed Spec agent knows it is a landing, and receives the landing seed as its
  // opening turn (the recap request) — no user typing.
  // (Poll: the creation agent configured first, so wait for the Spec agent's own
  // configure to replace its situational awareness.)
  await waitForAgent(page);
  await expect.poll(async () => (await agentContext(page)).entry, { timeout: 15_000 }).toBe("landing");
  await expect(page.getByTestId("mindset-fake-user").first()).toContainText(/just created this Spec/, { timeout: 15_000 });
});
