// Regression guard (spec-674): Mindset runs no Discord community, so nothing we
// send or document points people at one. Community support is GitHub Discussions
// and Issues. The Discord *integration* (an Enterprise feature, spec-138/spec-672)
// is a product capability, not a community link, and must stay.
//
// Also pins the install docs to the repo they describe, so the quickstart cannot
// quietly drift from .nvmrc, the compose Postgres, the Makefile or the app's
// Connect screen again.

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeCodeAddCommand } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  COMMUNITY_URL,
  buildConnectedInactiveEmail,
  buildConnectPeopleEmail,
  buildSignedInDormantEmail,
  buildVerifiedMilestoneEmail,
  buildWelcomeEmail,
  buildWinbackEmail,
} from "../services/email/templates.js";
import { toolManifest } from "@memex/shared";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-674/acs/ac-${n}`;

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf-8");

const APP = "https://int.memex.ai";
const lifecycle = {
  welcome: buildWelcomeEmail({ to: "a@b.test", appUrl: APP, firstName: "Ada" }),
  connectedInactive: buildConnectedInactiveEmail({ specOffer: true,  to: "a@b.test", gettingStartedUrl: `${APP}/home`, memexRef: "n/m" }),
  signedInDormant: buildSignedInDormantEmail({ to: "a@b.test", firstName: "Ada", appUrl: APP }),
  winback: buildWinbackEmail({ to: "a@b.test", firstName: "Ada", connectUrl: APP }),
  verifiedMilestone: buildVerifiedMilestoneEmail({ to: "a@b.test", firstName: "Ada", appUrl: APP }),
  connectPeople: buildConnectPeopleEmail({ to: "a@b.test", firstName: "Ada" }),
};

describe("spec-674: lifecycle emails point to GitHub Discussions, never Discord", () => {
  it("no lifecycle email mentions Discord or #help, in text or HTML", () => {
    tagAc(AC(1));
    tagAc(AC(6));
    for (const [name, email] of Object.entries(lifecycle)) {
      for (const body of [email.text ?? "", email.html ?? ""]) {
        expect(body, name).not.toMatch(/discord/i);
        expect(body, name).not.toContain("#help");
      }
    }
  });

  it("the help sentences and the Community resource link GitHub Discussions", () => {
    tagAc(AC(1));
    tagAc(AC(6));
    expect(COMMUNITY_URL).toBe("https://github.com/mindset-ai/memex-ai/discussions");
    for (const name of ["connectedInactive", "signedInDormant", "winback", "verifiedMilestone"] as const) {
      const email = lifecycle[name];
      expect(email.text, name).toContain("GitHub Discussions");
      expect(email.html, name).toMatch(/<a href="https:\/\/github\.com\/mindset-ai\/memex-ai\/discussions[^"]*"[^>]*>GitHub Discussions<\/a>/);
    }
    expect(lifecycle.connectPeople.html).toMatch(/href="https:\/\/github\.com\/mindset-ai\/memex-ai\/discussions[^"]*"[^>]*>Join the discussion<\/a>/);
  });
});

describe("spec-674: the Discord integration (Enterprise) is kept", () => {
  it("the EE Discord route, service and settings UI exist, and notify still offers discord", () => {
    tagAc(AC(2));
    tagAc(AC(7));
    for (const f of [
      "packages/server/src/routes/.ee/discord-webhook.ts",
      "packages/server/src/services/.ee/discord/webhook.ts",
      "packages/ui/src/components/.ee/DiscordIntegrationSection.tsx",
    ]) {
      expect(existsSync(join(REPO_ROOT, f)), f).toBe(true);
    }
    const notify = toolManifest.find((t) => t.name === "notify");
    expect(Object.keys(notify?.verbs ?? {})).toContain("discord");
  });

  it("the files spec-674 changes are all core (no .ee path)", () => {
    tagAc(AC(8));
    const touched = [
      "README.md",
      "DEVELOPMENT.md",
      "CONTRIBUTING.md",
      "docs/local-mcp-client.md",
      "packages/server/.env.example",
      "packages/server/src/services/email/templates.ts",
    ];
    for (const p of touched) {
      expect(existsSync(join(REPO_ROOT, p)), p).toBe(true);
      expect(p, p).not.toMatch(/(^|\/)[^/]*\.ee(\.|\/|$)/);
    }
  });
});

describe("spec-674: install docs match the repo", () => {
  const readme = read("README.md");
  const dev = read("DEVELOPMENT.md");
  const contributing = read("CONTRIBUTING.md");

  it("README, DEVELOPMENT.md and CONTRIBUTING.md teach the same working setup", () => {
    tagAc(AC(3));
    tagAc(AC(10));
    const nodeMajor = read(".nvmrc").trim().split(".")[0];
    const pkg = JSON.parse(read("package.json")) as { packageManager: string; engines: { node: string } };
    expect(pkg.engines.node).toContain(`>=${nodeMajor}`);
    const pnpmVersion = pkg.packageManager.replace(/^pnpm@/, "");
    for (const [name, doc] of [["README.md", readme], ["DEVELOPMENT.md", dev], ["CONTRIBUTING.md", contributing]] as const) {
      for (const step of ["corepack enable", "pnpm install", "docker compose up -d", "make db-migrate", "make dev"]) {
        expect(doc, `${name}: ${step}`).toContain(step);
      }
      expect(doc, name).toContain(`Node.js ${nodeMajor}`);
      expect(doc, name).not.toContain("brew services start postgresql@16");
      expect(doc, name).not.toContain("pnpm dev:admin");
      expect(doc, name).not.toMatch(/Node\.js 22/);
    }
    expect(readme).toContain(`pnpm ${pnpmVersion}`);
    // the compose service the docs rely on is pgvector Postgres 16, and make db-migrate exists
    expect(read("docker-compose.yml")).toContain("pgvector/pgvector:pg16");
    expect(read("Makefile")).toMatch(/^db-migrate:\n\tpnpm --filter @memex\/server db:migrate$/m);
  });

  it("the server .env.example boots as is: plaintext Slack tokens for dev, no GOOGLE_CLIENT_ID", () => {
    tagAc(AC(4));
    tagAc(AC(10));
    const env = read("packages/server/.env.example");
    expect(env).toMatch(/^SLACK_TOKEN_ENCRYPTION=plaintext$/m);
    expect(env).not.toMatch(/^GOOGLE_CLIENT_ID=/m);
    expect(env).toMatch(/^DATABASE_URL=postgresql:\/\/postgres:postgres@localhost:5432\/memex$/m);
  });

  it("README's MCP section shows the same commands as the app's Connect screen", () => {
    tagAc(AC(5));
    tagAc(AC(9));
    // spec-642 / spec-695: the app builds every install line from @memex/shared, and Claude
    // Code's token-free form is the one the README can show. No plugin step any more.
    const setup = read("packages/ui/src/components/AgentSetupSection.tsx");
    expect(readme).toContain(claudeCodeAddCommand("https://memex.ai/mcp"));
    expect(readme).not.toMatch(/claude plugin (install|marketplace)/);
    expect(setup).toContain("npx -y memex-ai install");
    expect(readme).toContain("npx -y memex-ai install");
    expect(readme).toContain("--api-base");
    expect(readme).not.toContain("curl -fsSL https://memex.ai/install.sh");
  });
});
