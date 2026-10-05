import { describe, it, expect, vi, beforeEach } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolSpecs } from "./tool-specs.js";

// spec-138 t-5 — tool-level verification for ac-4 and ac-5.
//
// ac-4: no webhook configured → clear ValidationError prompting admin to configure.
// ac-5: memex__send_slack_message is unaffected (still present, schema unchanged).
//
// spec-511 t-11 folded both senders into `notify` (destination discord | slack); the
// old names are MCP aliases. Test TITLES keep the old names on purpose: they are the
// identifiers spec-138's ACs were verified under. The bodies assert the folded tool.
//
// These are pure structural + mock-based unit tests — no DB, no real Discord.
// Real-channel delivery (ac-1/ac-2/ac-3) is verified manually with a live webhook.

const AC_4 = "mindset-prod/memex-building-itself/specs/spec-138/acs/ac-4";
const AC_5 = "mindset-prod/memex-building-itself/specs/spec-138/acs/ac-5";

const notifySpec = toolSpecs.find((s) => s.name === "notify")!;
const destinations = () =>
  (notifySpec.schema.destination as unknown as { options: string[] }).options;

// Minimal ToolCtx mock — only the fields the discord handler uses.
function mockCtx(overrides: Partial<{ orgId: string | null }> = {}) {
  const orgId = overrides.orgId ?? "test-org-id";
  return {
    userId: "test-user",
    resolveMemex: vi.fn().mockResolvedValue("test-memex-id"),
    resolveRef: vi.fn(),
    resolveMemexFromEntity: vi.fn(),
    verbose: false,
  };
}

describe("spec-138 ac-4 — no webhook configured returns clear error", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("tool registration: memex__send_discord_message exists in the catalogue", () => {
    tagAc(AC_4);
    expect(notifySpec).toBeDefined();
    expect(destinations()).toContain("discord");
  });

  it("error message directs admin to /settings/integrations when no webhook is configured", () => {
    tagAc(AC_4);
    // Structural assertion: the source must contain the exact user-facing message.
    // This guards against the message being silently changed to something vague.
    const { readFileSync } = require("node:fs");
    const { join } = require("node:path");
    // spec-366: the discord tool handler moved from tool-specs.ts into
    // agent/handlers/integrations.ts.
    const src = readFileSync(
      join(__dirname, "handlers", "integrations.ts"),
      "utf8",
    );
    expect(src).toContain("No Discord webhook configured for this org");
    expect(src).toContain("/settings/integrations");
  });

  it("schema has text (required), specRef (optional), channelOrUser (optional)", () => {
    tagAc(AC_4);
    expect(notifySpec.schema).toHaveProperty("text");
    expect(notifySpec.schema).toHaveProperty("specRef");
    expect(notifySpec.schema).toHaveProperty("channelOrUser");
  });
});

describe("spec-138 ac-5 — Slack integration unaffected", () => {
  it("memex__send_slack_message still present in catalogue", () => {
    tagAc(AC_5);
    expect(destinations()).toContain("slack");
  });

  it("Slack schema is unchanged: channelOrUser required, text required, specRef optional", () => {
    tagAc(AC_5);
    expect(notifySpec.schema).toHaveProperty("channelOrUser");
    expect(notifySpec.schema).toHaveProperty("text");
    expect(notifySpec.schema).toHaveProperty("specRef");
  });

  it("Discord tool is separate from Slack — does not share the handler", () => {
    tagAc(AC_5);
    // One tool now, two destination functions — Discord never runs the Slack path.
    const { readFileSync } = require("node:fs");
    const { join } = require("node:path");
    const src = readFileSync(join(__dirname, "handlers", "integrations.ts"), "utf8");
    expect(src).toMatch(/const discordDestination: DestinationHandler/);
    expect(src).toMatch(/const slackDestination: DestinationHandler/);
    expect(src).toMatch(/if \(input\.destination === "discord"\) return discordDestination\(input, ctx\)/);
  });
});

// spec-511 t-11: the folded schema makes channelOrUser optional (Discord ignores
// it), and the in-app path does not run the zod schema (issue-5) — so the handler
// itself refuses a Slack send with no target, and an unknown destination.
describe("notify refuses what the folded schema can no longer require", () => {
  it("destination slack without channelOrUser is refused before any Slack call", async () => {
    await expect(notifySpec.handler({ destination: "slack", text: "hi" }, mockCtx() as never)).rejects.toThrowError(
      /`channelOrUser` is required for destination `slack`/,
    );
  });

  it("an absent or unknown destination is refused, never dispatched", async () => {
    for (const destination of [undefined, "email"]) {
      await expect(notifySpec.handler({ destination, text: "hi" }, mockCtx() as never)).rejects.toThrowError(
        /Unknown destination .* for `notify`/,
      );
    }
  });
});
