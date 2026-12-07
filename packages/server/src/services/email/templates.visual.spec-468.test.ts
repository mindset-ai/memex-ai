// spec-468 — email accent recolour: coral #FC4F64 → brand blue #0482DC.
// Owns every accent-colour assertion: CTA button, "// Step N" labels, resource
// links, connected-inactive "your Memex", signed-in-dormant "#help" — plus a
// no-coral-anywhere guard. (Supersedes spec-465's coral colour ACs + spec-451's
// coral step-label.)
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  buildVerificationEmail,
  buildWelcomeEmail,
  buildConnectedInactiveEmail,
  buildSignedInDormantEmail,
  buildVerifiedMilestoneEmail,
  buildConnectPeopleEmail,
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

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-468/acs/ac-${n}`;
const ACCENT = "#0482DC";
const CORAL = "#FC4F64";
const COMMUNITY = "https://github.com/mindset-ai/memex-ai/discussions";

const verification = buildVerificationEmail({ to: "a@b.test", verifyUrl: "https://int.memex.ai/verify-email?token=T" });
const welcome = buildWelcomeEmail({ to: "a@b.test", appUrl: "https://int.memex.ai", firstName: "Ada" });
const connected = buildConnectedInactiveEmail({ to: "a@b.test", firstName: "Ada", createSpecUrl: "https://int.memex.ai/n/m/specs/new", memexUrl: "https://int.memex.ai/n/m" });
const signedIn = buildSignedInDormantEmail({ to: "a@b.test", firstName: "Ada", appUrl: "https://int.memex.ai" });
const verified = buildVerifiedMilestoneEmail({ to: "a@b.test", firstName: "Ada", appUrl: "https://int.memex.ai" });
const connect = buildConnectPeopleEmail({ to: "a@b.test", firstName: "Ada" });

const all: Array<[string, { html?: string }]> = [
  ["verification", verification],
  ["welcome", welcome],
  ["connected-inactive", connected],
  ["signed-in-dormant", signedIn],
  ["verified-milestone", verified],
  ["connect-people", connect],
];
// spec-488: the welcome v2 dropped the "Resources to get started" block, so it
// no longer carries resource-link accents — only the two activation emails do.
const withResources: Array<[string, { html?: string }]> = [
  ["connected-inactive", connected],
  ["signed-in-dormant", signedIn],
];

describe("spec-468 — CTA button is #0482DC with white text (ac-1, ac-3)", () => {
  for (const [name, msg] of all) {
    it(`${name}: button background #0482DC, white label, no gradient`, () => {
      tagAc(AC(1));
      tagAc(AC(3));
      const html = msg.html ?? "";
      expect(html).toContain(`background:${ACCENT};color:#FFFFFF`);
      expect(html).not.toContain(`background:${CORAL}`);
      expect(html).not.toContain("linear-gradient");
    });
  }
});

describe("spec-468 — step labels + resource links are #0482DC (ac-1)", () => {
  it("the \"// Step N\" labels render in #0482DC (signed-in-dormant)", () => {
    tagAc(AC(1));
    // spec-488: the welcome v2 dropped the "// Step N" blocks; only the
    // signed-in-dormant email still carries them.
    expect(signedIn.html ?? "").toContain(`color:${ACCENT};">// Step 1`);
  });
  for (const [name, msg] of withResources) {
    it(`${name}: resource-block links render in #0482DC`, () => {
      tagAc(AC(1));
      expect(msg.html ?? "").toContain(`color:${ACCENT};font-size:15px;font-weight:600;text-decoration:none;">Understanding Memex AI</a>`);
    });
  }
});

describe("spec-468 — per-template accent links are #0482DC (ac-1)", () => {
  it("connected-inactive \"GitHub Discussions\" is a #0482DC community link", () => {
    tagAc(AC(1));
    // spec-487: the v2 copy dropped the "your Memex" link; spec-674: the accent link is GitHub Discussions.
    expect(connected.html ?? "").toContain(`<a href="${campaignHref(COMMUNITY, "activation.connected_inactive")}" style="color:${ACCENT};text-decoration:none;">GitHub Discussions</a>`);
  });
  it("signed-in-dormant \"GitHub Discussions\" is a #0482DC community link", () => {
    tagAc(AC(1));
    expect(signedIn.html ?? "").toContain(`<a href="${campaignHref(COMMUNITY, "activation.signed_in_dormant")}" style="color:${ACCENT};text-decoration:none;">GitHub Discussions</a>`);
  });
});

describe("spec-468 — no coral remains anywhere (ac-2)", () => {
  for (const [name, msg] of all) {
    it(`${name}: rendered HTML contains no #FC4F64`, () => {
      tagAc(AC(2));
      expect((msg.html ?? "").toUpperCase()).not.toContain(CORAL);
    });
  }
});

describe("spec-468 — presentation-only, accent aside (ac-4)", () => {
  it("the verification email keeps its structure (doctype, solid button, no imagery) with the new accent", () => {
    tagAc(AC(4));
    const html = verification.html ?? "";
    expect(html).toContain("<!doctype html>");
    expect(html).toContain(`background:${ACCENT};color:#FFFFFF`);
    expect(html).not.toContain("linear-gradient");
    expect(html).not.toContain("<img");
  });
});
