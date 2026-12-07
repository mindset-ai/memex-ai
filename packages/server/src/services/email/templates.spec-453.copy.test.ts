// spec-453 — copy/render guards for the two new activation emails (Slice A).
// PURE-RENDER assertions on both the plain-text and HTML bodies (both are sent).
// The behavioural claims (dedup, suppression, Day-12 gating, emission-key
// attribution) are exercised at the send/trigger sites in t-2 / t-5, not here.
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { buildVerifiedMilestoneEmail, buildConnectPeopleEmail, COMMUNITY_URL } from "./templates.js";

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

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-453/acs/ac-${n}`;
// spec-487 t-4 rewrote the "See it verified" copy (s-4, copy-only — no video).
const AC487 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-487/acs/ac-${n}`;
// spec-674: community links moved from Discord to GitHub Discussions.
const AC674 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-674/acs/ac-${n}`;

describe('spec-453 "See it verified" copy', () => {
  const appUrl = "https://int.memex.ai/acme/personal/specs";
  const email = buildVerifiedMilestoneEmail({ to: "x@y.com", firstName: "Ada", appUrl });

  it("renders the v2 (s-4) subject, preheader and core copy (text + html) [ac-5][ac-13][spec-487 ac-10]", () => {
    tagAc(AC(5));
    tagAc(AC(13));
    tagAc(AC487(10));
    expect(email.subject).toBe("Nice. A markdown spec could never give you that green check");
    // preheader lives in the HTML only (apostrophe-free substring — it's escaped)
    expect(email.html).toContain("A green check a markdown spec could never give you");
    for (const body of [email.text ?? "", email.html ?? ""]) {
      expect(body).toContain("a markdown spec can never do");
      expect(body).toContain("Run another Spec");
      expect(body).toContain("Set up your standards");
      expect(body).toContain("check the relevant standard on every task");
    }
    // no video (copy-only) and no repeated headline (leads with the greeting)
    expect(email.html).not.toContain("<img");
    expect(email.html).not.toContain("<h1");
    // old copy gone
    expect(email.html).not.toContain("Now you can prove it");
  });

  it("CTA is the generic Specs board (no deep-link), rendered with no imagery [ac-13][ac-5]", () => {
    tagAc(AC(13));
    tagAc(AC(5));
    // "Go to Memex AI" → exactly the appUrl passed in; no per-send deep-link to a spec/AC.
    expect(email.html).toContain(">Go to Memex AI</a>");
    expect(email.html).toContain(`href="${campaignHref(appUrl, "activation.verified_milestone")}"`);
    expect(email.html).not.toContain("?new=");
    // Postmark constraints: table-based, inline styles, NO imagery.
    expect(email.html).not.toContain("<img");
    expect(email.html).toContain('role="presentation"');
    // Generic/evergreen: only the greeting is personalised; no spec-name / AC-count injection.
    const other = buildVerifiedMilestoneEmail({ to: "x@y.com", firstName: "Grace", appUrl });
    expect((email.html ?? "").replace("Ada", "Grace")).toBe(other.html);
    // stable dedup key stamped (behavioural dedup is verified in t-2).
    expect(email.commsType).toBe("activation.verified_milestone");
  });
});

describe('spec-453 "Connect with people" copy', () => {
  const email = buildConnectPeopleEmail({ to: "x@y.com", firstName: "Ada" });

  it("renders the signed-off subject, preheader and core copy (text + html) [ac-15]", () => {
    tagAc(AC(15));
    expect(email.subject).toBe("You've run the loop. Don't run it alone.");
    // preheader is escapeHtml'd in the HTML — the apostrophe becomes &#39;.
    expect(email.html).toContain("Real people, whenever you&#39;re stuck.");
    for (const body of [email.text ?? "", email.html ?? ""]) {
      expect(body).toContain("last of your onboarding emails");
      expect(body).toContain("GitHub Discussions is the easiest way in");
    }
  });

  it("CTA links to GitHub Discussions, and nothing mentions Discord [ac-8][ac-15][spec-674 ac-1/ac-6]", () => {
    tagAc(AC(8));
    tagAc(AC(15));
    tagAc(AC674(1));
    tagAc(AC674(6));
    expect(email.html).toContain(">Join the discussion</a>");
    for (const body of [email.text ?? "", email.html ?? ""]) {
      expect(body).toContain(COMMUNITY_URL.replace(/\/$/, ""));
      expect(body).not.toMatch(/discord/i);
    }
    expect(email.commsType).toBe("activation.connect_people");
  });

  it("inserts the how-to video (poster + fallback) before the community CTA, copy unchanged [spec-487 ac-6/ac-8/ac-7]", () => {
    tagAc(AC487(6));
    tagAc(AC487(8));
    tagAc(AC487(7));
    const html = email.html ?? "";
    // exactly one image — the video poster — and no separate "Watch the 3-min guide" button
    expect((html.match(/<img/g) ?? []).length).toBe(1);
    expect(html).toContain("email-howto-connect-people-thumb-480.png");
    expect(html).not.toContain("Watch the 3-min guide");
    // the poster sits BEFORE the "Join the discussion" button
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf(">Join the discussion</a>"));
    // image-blocked fallback + hosted mp4, never a Drive link (ac-7)
    expect(html).toContain("Can't see the video above?");
    expect(html).toContain("storage.googleapis.com/memex-ai-prod-app-static/media/email-howto-connect-people.mp4");
    expect(html).not.toContain("drive.google.com");
    // subject + existing copy unchanged (ac-6)
    expect(email.subject).toBe("You've run the loop. Don't run it alone.");
    expect(html).toContain("last of your onboarding emails");
  });
});
