// spec-672: the Enterprise Edition boundary is consistent.
//
// In this repo the file path is the licence marker (`isEeMarked`): a `.ee.` filename or
// a `.ee` directory segment puts a file under LICENSE_EE.md. Enforcement is licence
// text only (spec-672 dec-2), so the path marker and the ENTERPRISE EDITION header ARE
// the boundary. This static scan pins:
//   - every EE file opens with the ENTERPRISE EDITION header (ac-2, ac-8);
//   - the EE set includes the Slack and Discord integrations, server and UI (ac-1, ac-7);
//   - the Discord router and service are wired from their `.ee/` homes (ac-10);
//   - DEVELOPMENT.md's EE examples name real files (ac-3);
//   - the dead self-hosted env vars are gone from the env example (ac-4);
//   - the audit's conclusion that no Enterprise SSO module exists outside `.ee` (ac-6).
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { isEeMarked } from "./licence-marker.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-672/acs";
const AC = (n: number) => `${SPEC}/ac-${n}`;

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const ROOTS = ["packages", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", "test-results", "playwright-report"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

const EE_HEADER = "// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).";

function walk(rel: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(REPO_ROOT, rel), { withFileTypes: true })) {
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(child, out);
    } else {
      out.push(child);
    }
  }
  return out;
}

const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");
const ALL_FILES = ROOTS.flatMap((r) => walk(r));
const EE_FILES = ALL_FILES.filter(isEeMarked).filter((p) => SOURCE.test(p));

/** The EE files whose first line is not the ENTERPRISE EDITION header. */
const missingHeader = (paths: readonly string[], firstLine: (p: string) => string) =>
  paths.filter((p) => firstLine(p) !== EE_HEADER);

const REQUIRED_EE = [
  // Slack, server
  "packages/server/src/routes/auth/.ee/slack.ts",
  "packages/server/src/services/.ee/slack/client.ts",
  "packages/server/src/services/.ee/slack/crypto.ts",
  "packages/server/src/services/.ee/slack/oauth.ts",
  "packages/server/src/services/.ee/slack/users.ts",
  // Discord, server
  "packages/server/src/routes/.ee/discord-webhook.ts",
  "packages/server/src/services/.ee/discord/webhook.ts",
  // UI
  "packages/ui/src/components/.ee/SlackIntegrationSection.tsx",
  "packages/ui/src/components/.ee/DiscordIntegrationSection.tsx",
];

describe("spec-672: every EE file carries the ENTERPRISE EDITION header", () => {
  it("the walk finds the EE set (so the header check is not vacuous)", () => {
    tagAc(AC(2));
    expect(EE_FILES.length).toBeGreaterThanOrEqual(REQUIRED_EE.length);
  });

  it("every EE source file's first line is the header", () => {
    tagAc(AC(2));
    tagAc(AC(8));
    const firstLine = (p: string) => read(p).split("\n", 1)[0];
    expect(missingHeader(EE_FILES, firstLine)).toEqual([]);
  });

  it("the header check catches a file without the header", () => {
    tagAc(AC(8));
    const planted: Record<string, string> = {
      "packages/server/src/services/.ee/x.ts": EE_HEADER,
      "packages/server/src/services/.ee/y.ts": "// some other comment",
    };
    expect(missingHeader(Object.keys(planted), (p) => planted[p])).toEqual([
      "packages/server/src/services/.ee/y.ts",
    ]);
  });
});

describe("spec-672: Slack and Discord are Enterprise, server and UI", () => {
  it("the Slack and Discord integration files exist and are EE-marked", () => {
    tagAc(AC(1));
    tagAc(AC(7));
    expect(REQUIRED_EE.filter((p) => !existsSync(join(REPO_ROOT, p)))).toEqual([]);
    expect(REQUIRED_EE.filter((p) => !isEeMarked(p))).toEqual([]);
  });

  it("no core-path Discord webhook route or service remains", () => {
    tagAc(AC(1));
    tagAc(AC(7));
    // The org_discord_webhooks schema (and its schema test) is shared plumbing, like
    // user_slack_tokens, so only route and service code is held to the EE set.
    const stray = ALL_FILES.filter((p) => /\/src\/(routes|services)\/.*discord/i.test(p)).filter((p) => !isEeMarked(p));
    expect(stray).toEqual([]);
  });

  it("the Discord router is mounted from routes/.ee at the unchanged URL, and notify imports the EE service", () => {
    tagAc(AC(10));
    const app = read("packages/server/src/app.ts");
    expect(app).toContain('from "./routes/.ee/discord-webhook.js"');
    expect(app).toContain('app.route("/api/:namespace/:memex/discord-webhook", discordWebhookRouter)');
    const handler = read("packages/server/src/agent/handlers/integrations.ts");
    expect(handler).toContain('from "../../services/.ee/discord/webhook.js"');
  });
});

describe("spec-672: no runtime licence check, and no dead self-hosted secrets", () => {
  it("the env example no longer lists HUBSPOT_API_KEY or LICENSE_SIGNING_SECRET", () => {
    tagAc(AC(4));
    const env = read("packages/server/.env.example");
    expect(env).not.toMatch(/HUBSPOT_API_KEY|LICENSE_SIGNING_SECRET/);
  });

  it("no server source reads those variables either", () => {
    tagAc(AC(4));
    tagAc(AC(8));
    const readers = ALL_FILES.filter((p) => p.startsWith("packages/server/src/") && SOURCE.test(p))
      .filter((p) => !p.includes("__regression__"))
      .filter((p) => /process\.env\.(HUBSPOT_API_KEY|LICENSE_SIGNING_SECRET)/.test(read(p)));
    expect(readers).toEqual([]);
  });
});

describe("spec-672: the EE audit", () => {
  it("no Enterprise SSO (SAML / per-org OIDC / SCIM) module exists outside .ee paths", () => {
    tagAc(AC(6));
    const sso = ALL_FILES.filter((p) => SOURCE.test(p) && /saml|scim|oidc/i.test(p)).filter((p) => !isEeMarked(p));
    expect(sso).toEqual([]);
  });

  it("the one `sso` route is core Google sign-in, not Enterprise SSO", () => {
    tagAc(AC(6));
    const src = read("packages/server/src/routes/auth/sso.ts");
    expect(src).toContain('sso.post("/google"');
    expect(src).not.toMatch(/saml|scim/i);
  });
});

describe("spec-672: DEVELOPMENT.md names real EE files", () => {
  it("every path in the 'Where enterprise code lives' examples exists and is EE-marked", () => {
    tagAc(AC(3));
    const dev = read("DEVELOPMENT.md");
    const start = dev.indexOf("### Where enterprise code lives");
    expect(start).toBeGreaterThan(-1);
    const end = dev.indexOf("\n### ", start + 5);
    const tableRows = dev
      .slice(start, end === -1 ? undefined : end)
      .split("\n")
      .filter((line) => line.startsWith("| **"));
    const paths = tableRows.flatMap((row) => [...row.matchAll(/`(packages\/[^`]+)`/g)].map((m) => m[1]));
    expect(paths.length).toBeGreaterThanOrEqual(3);
    expect(paths.filter((p) => !existsSync(join(REPO_ROOT, p)))).toEqual([]);
    expect(paths.filter((p) => !isEeMarked(p))).toEqual([]);
  });
});
