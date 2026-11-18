// spec-585 t-9 (ac-38, std-17): the in-app agents' live tier — HTTP part.
//
// Against the freshly deployed host, as the env's smoke user session, this proves
// the Mindset handshake works end to end in THIS environment: the server holds a
// working org key bound to the right Mindset Environment, and every one of the seven
// agents is live there. A Mindset 404 (wrong org / env / handle / key scope) or an
// agent that is not available surfaces here as a 502, before a user meets it.
//
// An environment deliberately running with agents off answers 503
// mindset_not_configured — the smoke asserts that honestly rather than skipping, so a
// deploy that LOST its Mindset config is visible (the config route says which).
//
// The browser part (one real read-only turn through the real element) lives in
// packages/ui/e2e-live — page tools run in the browser, so it needs one.
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { MINDSET_AGENTS } from "@memex/shared";
import { SMOKE_BASE_URL, SMOKE_NAMESPACE, SMOKE_SESSION_TOKEN } from "./smoke-env.js";

const AC_38 = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-38";
const auth = { Authorization: `Bearer ${SMOKE_SESSION_TOKEN}` };
const base = `${SMOKE_BASE_URL}/api/${SMOKE_NAMESPACE}/mindset`;

describe.skipIf(!SMOKE_SESSION_TOKEN)("spec-585 — Mindset agent sessions on the live host", () => {
  it("mints a session for each of the seven agents (or says agents are off)", async () => {
    tagAc(AC_38);
    const config = (await (await fetch(`${base}/config`, { headers: auth })).json()) as { status: string };
    for (const { handle } of MINDSET_AGENTS) {
      const res = await fetch(`${base}/session?agent=${handle}`, { headers: auth });
      if (config.status === "off") {
        expect(res.status, handle).toBe(503);
        expect(((await res.json()) as { code: string }).code).toBe("mindset_not_configured");
        continue;
      }
      expect(res.status, `${handle}: session mint`).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = (await res.json()) as Record<string, unknown>;
      // The body is Mindset's, forwarded whole: both keys, or flag-gated features vanish.
      expect(typeof body.session, handle).toBe("string");
      expect(Array.isArray(body.enabledFeatures), handle).toBe(true);
    }
  });

  it("refuses a handle that is not one of Memex's agents without asking Mindset", async () => {
    tagAc(AC_38);
    const res = await fetch(`${base}/session?agent=not-a-memex-agent`, { headers: auth });
    expect(res.status).toBe(404);
  });
});
