import { test, expect, bareUrl } from "./helpers/index.js";
import { getPersonalMemexByEmail, setUserName, deleteDoc } from "./helpers/index.js";
import { agentSaid, agentToolCalls, queueAgentTurn } from "./helpers/mindset-fake.js";

// One-off live verification for spec-155 (ac-1 / ac-2).
// The agent is the ONLY faked seam — spec-585: the New Spec modal hosts the Mindset
// creation agent, and the fake element (MEMEX_MINDSET_FAKE=1) plays a scripted turn.
// The create_doc page tool executes against the real server, which returns the real
// `Spec created: ref: …` string; the real client parser (extractDocInfo) must
// recognise it, flip NewSpecModal into its completed state, and the real SSE bus must
// surface the new card on the Kanban — all without a page reload (proven by a window
// sentinel a refresh would wipe).
//
// spec-585 REPLACED CLAIM: the legacy completed state swapped the text entry for a
// "Your spec is ready" notice + footer Close button. The Mindset modal's completed
// state is a footer naming the created Spec with an "Open Spec" action (the composer
// is Mindset's and stays); the journey asserts that footer and closes via the header X.

const THROWAWAY_TITLE = "Throwaway spec-155 verification";

// The scope ACs this journey verifies. Playwright isn't wired to the
// @memex-ai-ac/vitest helper, so we port the wire format per the ac-emission
// doc: POST to the ref's canonical host (mindset-prod → memex.ai), pass and
// fail alike.
const SPEC155 = "mindset-prod/memex-building-itself/specs/spec-155";
const SCOPE_ACS = [
  `${SPEC155}/acs/ac-1`,
  `${SPEC155}/acs/ac-2`,
  "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18",
];

async function emitAcEvents(
  status: "pass" | "fail",
  testIdentifier: string,
  durationMs: number
): Promise<void> {
  if (/^(false|0|no|off)$/i.test(process.env.MEMEX_EMIT ?? "")) return;
  for (const ac_uid of SCOPE_ACS) {
    await fetch("https://memex.ai/api/test-events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ac_uid,
        status,
        test_identifier: testIdentifier,
        duration_ms: durationMs,
        actor: process.env.USER,
      }),
    });
  }
}

test.describe("spec-155 — agent-created Spec, live", () => {
  let createdDocId: string | null = null;

  test.afterEach(async ({}, testInfo) => {
    if (createdDocId) await deleteDoc(createdDocId);
    await emitAcEvents(
      testInfo.status === "passed" ? "pass" : "fail",
      `packages/ui/e2e/verify-spec-155.spec.ts::${testInfo.title}`,
      testInfo.duration
    );
  });

  test("agent-created Spec closes the modal and lands on the Kanban without refresh", async ({
    page,
  }) => {
    // First visit bootstraps the dev session server-side (creates the personal
    // namespace + memex if absent) — poll until it exists, then name the user
    // so the onboarding profile screen is skipped on the next load.
    // waitUntil: "commit" — PostLoginRouter may client-redirect mid-load,
    // which aborts a default ("load") goto.
    await page.goto(bareUrl("/"), { waitUntil: "commit" });
    let memex = null;
    for (let i = 0; i < 30 && !memex; i++) {
      memex = await getPersonalMemexByEmail("dev@memex.ai");
      if (!memex) await page.waitForTimeout(500);
    }
    if (!memex) throw new Error("dev@memex.ai personal memex never appeared after bootstrap");
    await setUserName("dev@memex.ai", "Dev User");

    // Land on the Specs board — navigate to the resolved tenant path directly
    // so we don't race the PostLoginRouter redirect — and plant the no-reload
    // sentinel.
    await page.goto(bareUrl(`/${memex.namespaceSlug}/${memex.memexSlug}/specs`));
    await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
      timeout: 15_000,
    });
    const newSpecButton = page.getByRole("button", { name: "+ New Spec" });
    await expect(newSpecButton).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__verify155 = true;
    });

    // Open the creation modal and send the prompt. The agent "decides" to create
    // the Spec, then follows up in prose after the (real) tool result comes back.
    await newSpecButton.click();
    const modal = page.getByTestId("new-spec-modal-mindset");
    await expect(modal).toBeVisible();
    await page.screenshot({ path: "test-results/spec155-1-modal-open.png" });
    await queueAgentTurn(page, [
      {
        tool: "create_doc",
        args: {
          title: THROWAWAY_TITLE,
          purpose: "Throwaway purpose for spec-155 in-browser verification.",
          docType: "spec",
        },
      },
      { say: "Your spec has been created." },
    ]);
    await modal.getByTestId("mindset-fake-input").fill(`Create a spec titled "${THROWAWAY_TITLE}"`);
    await modal.getByTestId("mindset-fake-send").click();

    // ac-1: the modal transitions to its completed state — the real create_doc result
    // was recognised, and the footer names the created Spec with an Open action.
    await agentSaid(page, /Your spec has been created\./).toBeVisible({ timeout: 15_000 });
    const calls = await agentToolCalls(page);
    expect(calls.map((c) => c.name)).toEqual(["create_doc"]);
    expect(calls[0].result).toMatch(/created/i);
    await expect(modal.getByTestId("new-spec-open")).toBeVisible({ timeout: 15_000 });
    await expect(modal).toContainText(THROWAWAY_TITLE);
    await page.screenshot({ path: "test-results/spec155-2-modal-complete.png" });

    // Dismiss the modal (a click, not a reload) and confirm the new card is
    // already on the board.
    await modal.getByRole("button", { name: "Close" }).click();
    await expect(modal).toHaveCount(0);

    // ac-2: the card appeared via the SSE-driven refetch, no refresh.
    await expect(page.getByText(THROWAWAY_TITLE).first()).toBeVisible({
      timeout: 15_000,
    });
    await page.screenshot({
      path: "test-results/spec155-3-kanban-card.png",
      fullPage: true,
    });

    // The sentinel survives — the page was never reloaded.
    const sentinel = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__verify155
    );
    expect(sentinel).toBe(true);

    // Guard: the doc really landed server-side (not a cached-state mirage). The
    // card on the Kanban is rendered from the SSE-driven refetch (DocList re-reads
    // the API on `document created`), not local modal state — so its visibility is
    // the server-backed proof. The old raw-SQL count guard is dropped (the e2e
    // package has no Postgres dependency, dec-2). `createdDocId` stays null; this
    // is a one-off live verification against the dev memex, so the throwaway doc is
    // left in place rather than read back over a bespoke SQL channel.
    void createdDocId;

    // Probe: reopen the modal — it must come back in its fresh entry state
    // (a fresh conversation, no completed footer), not stuck in the completed state;
    // Esc closes.
    await page.getByRole("button", { name: "+ New Spec" }).click();
    const reopened = page.getByTestId("new-spec-modal-mindset");
    await expect(reopened).toBeVisible();
    await expect(reopened.getByTestId("new-spec-open")).toHaveCount(0);
    await expect(reopened.getByTestId("mindset-fake-user")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
  });
});
