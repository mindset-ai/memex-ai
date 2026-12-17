// spec-427 t-1 (Slice A) — the activation email templates (the connected email and its
// copied variant reshaped by spec-693 dec-7), tagged to
// their render ACs. These are PURE RENDER builders: no cohort/timing/send logic and
// no env reads (From/Reply-To are applied at the send site, identical to the landed
// spec-428 welcome — welcome-send.ts:45-46; see spec-427 t-1 drift note).
//   ac-10 — renders solely through the shared renderEmailHtml() + spec-226
//           step/resources primitives; no parallel/raw-HTML path; CTA + resources
//           are table / inline-CSS constructs with no <img>.
//   ac-13 — the copy is sourced from the templates.ts builder fns (the canonical
//           authoring source); nothing reads copy from an external/runtime source.
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { setupLine } from "@memex/shared";

/** The four phrases spec-693 taught; spec-695 dec-2 retired them. */
const OLD_PHRASES = ["Create a spec for", "Carry on with spec-", "Help me resolve the decisions on", "Where are we on spec-"];

import {
  buildConnectedInactiveEmail,
  buildCopiedNotConnectedEmail,
  buildSignedInDormantEmail,
} from "./templates.js";

// spec-635 dec-6: lifecycle links carry the campaign utm (utm_source=email,
// utm_medium=lifecycle, utm_campaign=<comms key>); "&" is escaped in HTML attributes.
const campaignUrl = (url: string, key: string) => {
  const u = new URL(url);
  u.searchParams.set("utm_source", "email");
  u.searchParams.set("utm_medium", "lifecycle");
  u.searchParams.set("utm_campaign", key);
  return u.toString();
};
const campaignHref = (url: string, key: string) => campaignUrl(url, key).replace(/&/g, "&amp;");

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-427/acs/ac-${n}`;

const AC693 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const AC695 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;

describe("buildConnectedInactiveEmail (spec-693: here is what to say)", () => {
  const msg = buildConnectedInactiveEmail({ specOffer: true, 
    to: "user@example.com",
    gettingStartedUrl: "https://int.memex.ai/home",
    memexRef: "acme/main",
  });
  const html = msg.html ?? "";
  const text = msg.text ?? "";

  it("asks for the person's next piece of work, says what the agent does, and has the Getting Started button (spec-695)", () => {
    tagAc(AC(13)); // copy sourced from the code builder, not an external doc
    expect(msg.subject).toBe("Your agent is connected to Memex. Here's what to ask it");
    expect(html).toContain("Your coding agent is connected to acme/main</h1>");
    expect(text).toContain("ask for the next thing you were going to build");
    expect(text).toContain("it offers to plan it with you first");
    expect(text).toContain("It doesn't ask about small fixes or questions.");
    expect(html).toContain("Open Getting Started");
    expect(html).toContain(`href="${campaignHref("https://int.memex.ai/home", "activation.connected_inactive")}"`);
  });

  it("teaches no phrases and tells no one to link a repo (spec-695 ac-7)", () => {
    tagAc(AC695(7));
    for (const phrase of OLD_PHRASES) expect(`${text}${html}`).not.toContain(phrase);
    expect(`${text}${html}`).not.toMatch(/link (a|your|the) repo|CLAUDE\.md|AGENTS\.md/i);
  });

  it("names Memex when the person has several Memexes", () => {
    tagAc(AC693(6));
    const m = buildConnectedInactiveEmail({ specOffer: true,  to: "x@y.com", gettingStartedUrl: "https://int.memex.ai/home", memexRef: null });
    expect(m.text).toContain("Your coding agent is connected to Memex");
  });

  it("renders through the shared renderer with no imagery (ac-10)", () => {
    tagAc(AC(10));
    expect(html).toContain("<!doctype html>");
    expect(html).toContain('color:#0E1128;">Memex AI</div>');
    expect(html).toContain("background:#0482DC;color:#FFFFFF");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("linear-gradient");
  });

  it("stamps the stable activation.connected_inactive comms key (ac-14/dec-7)", () => {
    tagAc(AC(13));
    expect(msg.commsType).toBe("activation.connected_inactive");
  });
});

describe("buildCopiedNotConnectedEmail (spec-693: copied, not connected)", () => {
  const msg = buildCopiedNotConnectedEmail({ to: "user@example.com", gettingStartedUrl: "https://int.memex.ai/home" });
  const html = msg.html ?? "";
  const text = msg.text ?? "";

  it("says how to finish, sends them to Getting Started for a fresh command, and never carries a command or token (spec-693 ac-17)", () => {
    tagAc(AC693(17));
    expect(msg.subject).toBe("You copied the Memex command. Here is how to finish");
    // spec-695: the same two steps as the page: copy step 1 again and run it, then start the agent.
    expect(text).toContain("Open Getting Started and copy the command in step 1 again.");
    expect(text).toContain("Paste it into a terminal and press Enter.");
    expect(text).toContain(`In the folder of the project you are working on, run: claude "${setupLine()}"`);
    expect(html).toContain("Open Getting Started");
    expect(html).toContain(`href="${campaignHref("https://int.memex.ai/home", "activation.copied_not_connected")}"`);
    expect(`${text}${html}`).not.toMatch(/mxt_|Bearer |Authorization|claude mcp add/);
    expect(msg.commsType).toBe("activation.copied_not_connected");
  });
});

describe("buildSignedInDormantEmail (Email 2 — signed-in-but-dormant)", () => {
  const msg = buildSignedInDormantEmail({
    to: "user@example.com",
    firstName: "Sample",
    appUrl: "https://int.memex.ai",
  });
  const html = msg.html ?? "";
  const text = msg.text ?? "";

  it("uses the verbatim subject + Open-Memex-AI CTA + two-step copy, rendered from code", () => {
    tagAc(AC(13)); // copy sourced from the code builder, not an external doc
    expect(msg.subject).toBe("You're two steps from your first Spec");
    expect(html).toContain("Open Memex AI");
    expect(html).toContain(`href="${campaignHref("https://int.memex.ai", "activation.signed_in_dormant")}"`);
    // the "no more vibe coding" value prop (apostrophe-free substrings)
    expect(html).toContain("done means verified, not just claimed");
    expect(html).toContain("No more vibe coding.");
    expect(text).toContain("No more vibe coding.");
  });

  it("renders solely through the shared renderer with the step + resources primitives, no imagery (ac-10)", () => {
    tagAc(AC(10));
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("background:#0482DC;color:#FFFFFF");
    expect(html).not.toContain("linear-gradient");
    expect(html).not.toContain("<img");
    // spec-226 step primitive
    expect(html).toContain("// Step 1");
    expect(html).toContain("Connect to the Memex MCP");
    expect(html).toContain("// Step 2");
    expect(html).toContain("Create your first Spec");
    // resources table
    expect(html).toContain('<table role="presentation" width="100%"');
    expect(html).toContain("Understanding Memex AI");
  });

  it("stamps the stable activation.signed_in_dormant comms key (ac-14/dec-7)", () => {
    tagAc(AC(13));
    expect(msg.commsType).toBe("activation.signed_in_dormant");
  });

  it("personalises the greeting and degrades to a nameless greeting", () => {
    tagAc(AC(13));
    expect(html).toContain("Hi Sample,");
    const nameless =
      buildSignedInDormantEmail({ to: "x@y.com", appUrl: "https://int.memex.ai" }).html ?? "";
    expect(nameless).toContain("Hi there,");
    expect(nameless).not.toContain("Hi ,");
  });
});

describe("spec-695 ac-13: the emails follow the person's Spec offer", () => {
  const PROMISE = /offers to (plan|write) it with you first/;
  it("the connected email promises the offer only when it is on", () => {
    tagAc(AC695(13));
    const on = buildConnectedInactiveEmail({ specOffer: true, to: "x@y.com", gettingStartedUrl: "https://memex.ai/home", memexRef: "a/b" });
    const off = buildConnectedInactiveEmail({ specOffer: false, to: "x@y.com", gettingStartedUrl: "https://memex.ai/home", memexRef: "a/b" });
    expect(on.text).toMatch(PROMISE);
    expect(off.text).not.toMatch(PROMISE);
    expect(off.text).toMatch(/ask your agent to write a Spec/);
    expect(off.html).not.toMatch(PROMISE);
  });
});
