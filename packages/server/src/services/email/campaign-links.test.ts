// spec-635 dec-6 (ac-19): every link in a lifecycle email carries utm_source=email,
// utm_medium=lifecycle and utm_campaign=<that email's comms key>. Auth and other
// transactional emails are untouched.
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import type { EmailMessage } from "./sender.js";
import {
  buildConnectPeopleEmail,
  buildConnectedInactiveEmail,
  buildCopiedNotConnectedEmail,
  buildMagicLinkEmail,
  buildSignedInDormantEmail,
  buildVerifiedMilestoneEmail,
  buildWelcomeEmail,
  buildWinbackEmail,
} from "./templates.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const to = "someone@acme.com";
const app = "https://memex.ai";

const LIFECYCLE: Array<[string, EmailMessage]> = [
  ["welcome", buildWelcomeEmail({ to, appUrl: app })],
  ["activation.connected_inactive", buildConnectedInactiveEmail({ specOffer: true,  to, gettingStartedUrl: `${app}/home`, memexRef: "a/b" })],
  ["activation.copied_not_connected", buildCopiedNotConnectedEmail({ to, gettingStartedUrl: `${app}/home` })],
  ["activation.signed_in_dormant", buildSignedInDormantEmail({ to, appUrl: app })],
  ["reactivation.dormant", buildWinbackEmail({ to, connectUrl: "https://www.memex.ai/download?src=winback-email" })],
  ["activation.verified_milestone", buildVerifiedMilestoneEmail({ to, appUrl: app })],
  ["activation.connect_people", buildConnectPeopleEmail({ to })],
];

const hrefs = (html: string) => [...html.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
const textUrls = (text: string) =>
  [...text.matchAll(/https?:\/\/[^\s<>"']+/g)].map((m) => m[0].replace(/[.,;:!?)\]]+$/, ""));

function expectTagged(url: string, campaign: string) {
  const u = new URL(url);
  expect(u.searchParams.get("utm_source"), url).toBe("email");
  expect(u.searchParams.get("utm_medium"), url).toBe("lifecycle");
  expect(u.searchParams.get("utm_campaign"), url).toBe(campaign);
}

describe("spec-635: lifecycle links carry the campaign (ac-19)", () => {
  it.each(LIFECYCLE)("%s: every HTML link and every text URL is tagged with its own key", (key, message) => {
    tagAc(AC(19));
    tagAc(AC(6));
    expect(message.commsType).toBe(key);
    const links = [...hrefs(message.html!), ...textUrls(message.text)];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expectTagged(link, key);
  });

  it("keeps the rest of each URL intact (path, existing query, and & escaped in HTML)", () => {
    tagAc(AC(19));
    const m = buildWinbackEmail({ to, connectUrl: "https://www.memex.ai/download?src=winback-email" });
    const cta = hrefs(m.html!).find((h) => h.startsWith("https://www.memex.ai/download"))!;
    expect(new URL(cta).searchParams.get("src")).toBe("winback-email");
    expect(m.html).not.toMatch(/href="[^"]*&(?!amp;)[^"]*"/);
  });

  it("does not tag auth email links", () => {
    tagAc(AC(19));
    const m = buildMagicLinkEmail({ to, loginUrl: `${app}/magic-link?token=abc` });
    expect(m.text).not.toContain("utm_");
    expect(m.html ?? "").not.toContain("utm_");
  });
});
