import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// spec-371 t-5 / t-6 — the plugin IS the installer: one Claude Code plugin that
// bundles the Memex MCP server + the checkout hooks, distributed from a committed
// marketplace (dec-9), NOT by hand-planting into ~/.claude/settings.json.
const AC_17 = "mindset-prod/memex-building-itself/specs/spec-371/acs/ac-17"; // marketplace install; settings-planting retired
const AC_8 = "mindset-prod/memex-building-itself/specs/spec-371/acs/ac-8"; // install transparency / no residue

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "../plugin");
const repoRoot = resolve(here, "../../..");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

describe("plugin bundle: the MCP ships in the plugin at the connector's exact endpoint (spec-626 dec-1)", () => {
  // spec-626 dec-1 reverses spec-430 dec-2 (hooks-only). The plugin now bundles the
  // remote MCP, at EXACTLY the Claude directory connector's URL with no headers, so
  // Claude Code treats the plugin server and the connector as one (it dedupes by
  // endpoint) and no committed config can ever carry a per-user token.
  const mcp = () => readJson(resolve(pluginRoot, ".mcp.json"));

  it("the manifest itself declares no inline mcpServers; the MCP lives in .mcp.json", () => {
    const manifest = readJson(resolve(pluginRoot, ".claude-plugin/plugin.json"));
    expect("mcpServers" in manifest).toBe(false);
    expect(existsSync(resolve(pluginRoot, ".mcp.json"))).toBe(true);
  });

  it("bundles exactly one server, `memex`, over http at https://memex.ai/mcp", () => {
    const servers = mcp().mcpServers;
    expect(Object.keys(servers)).toEqual(["memex"]);
    expect(servers.memex.type).toBe("http");
    // Byte-exact: no trailing slash, no query, prod host — the connector's URL.
    expect(servers.memex.url).toBe("https://memex.ai/mcp");
  });

  it("carries no headers, token or env — sign-in is OAuth only", () => {
    const { memex } = mcp().mcpServers;
    expect(Object.keys(memex).sort()).toEqual(["type", "url"]);
    expect(JSON.stringify(mcp())).not.toMatch(/mxt_|Bearer|Authorization/i);
  });

  it("ships the two skills, each with a name and description", () => {
    for (const name of ["start-a-spec", "build-a-spec"]) {
      const body = readFileSync(resolve(pluginRoot, "skills", name, "SKILL.md"), "utf8");
      expect(body).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: .+\\n---`, "m"));
    }
  });

  it("has no hooks or scripts: Anthropic's directory only accepts command hooks from Verified organizations", () => {
    expect(existsSync(resolve(pluginRoot, "hooks"))).toBe(false);
    expect(existsSync(resolve(pluginRoot, "lib"))).toBe(false);
    const manifest = readJson(resolve(pluginRoot, ".claude-plugin/plugin.json"));
    expect("hooks" in manifest).toBe(false);
  });
});

describe("marketplace distribution; settings.json planting retired (spec-371 ac-17)", () => {
  it("a committed marketplace.json lists the plugin with an in-repo source", () => {
    tagAc(AC_17);
    const mkt = readJson(resolve(repoRoot, ".claude-plugin/marketplace.json"));
    expect(typeof mkt.name).toBe("string");
    expect(mkt.owner?.name).toBeTruthy();
    const entry = (mkt.plugins ?? []).find((p) => p.name === "memex-checkout");
    expect(entry).toBeTruthy();
    expect(entry.source).toBe("./packages/cli/plugin"); // ./-relative from repo root
  });

  it("the marketplace source path resolves to the real plugin manifest", () => {
    tagAc(AC_17);
    const mkt = readJson(resolve(repoRoot, ".claude-plugin/marketplace.json"));
    const entry = mkt.plugins.find((p) => p.name === "memex-checkout");
    const manifestPath = resolve(repoRoot, entry.source, ".claude-plugin/plugin.json");
    expect(existsSync(manifestPath)).toBe(true);
    expect(readJson(manifestPath).name).toBe("memex-checkout");
  });

  it("the build-1 settings.json hook-planting installer is retired", () => {
    tagAc(AC_17);
    expect(existsSync(resolve(here, "../lib/checkout-install.js"))).toBe(false);
  });
});

describe("no settings.json residue (spec-371 ac-8)", () => {
  it("no settings.json residue path exists — the planting installer is gone", () => {
    tagAc(AC_8);
    // Claude Code enables/disables the plugin natively; we never hand-edit
    // ~/.claude/settings.json, so uninstall leaves nothing to clean.
    expect(existsSync(resolve(here, "../lib/checkout-install.js"))).toBe(false);
  });
});
