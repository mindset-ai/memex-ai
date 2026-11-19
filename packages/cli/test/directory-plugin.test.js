import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, relative } from "node:path";

// The `memex` plugin, the one plugin we publish and the one submitted to Anthropic's
// plugin directory (packages/cli/plugin/, published as plugins/memex by
// scripts/build-plugin-marketplace.sh). These tests pin what the directory's
// validation checks: an icon, a privacy policy URL, and no hooks or scripts
// (only Verified organizations may ship command hooks there).

const here = dirname(fileURLToPath(import.meta.url));
const dirRoot = resolve(here, "../plugin");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const manifest = () => readJson(resolve(dirRoot, ".claude-plugin/plugin.json"));

function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}

describe("memex directory plugin", () => {
  it("is named memex and states its privacy policy and homepage", () => {
    const m = manifest();
    expect(m.name).toBe("memex");
    expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(m.privacyPolicyUrl).toBe("https://www.memex.ai/legal/privacy/");
    expect(m.homepage).toBe("https://www.memex.ai/docs");
    expect(m.description).toMatch(/https:\/\/memex\.ai\/mcp/);
  });

  it("declares no hooks, MCP servers or commands in its own manifest", () => {
    const m = manifest();
    for (const key of ["hooks", "mcpServers", "commands", "agents", "monitors"]) {
      expect(key in m).toBe(false);
    }
  });

  it("holds only the manifest, icon, README, MCP config and skills: no hooks or scripts", () => {
    expect(listFiles(dirRoot)).toEqual([
      ".claude-plugin/icon.png",
      ".claude-plugin/plugin.json",
      ".mcp.json",
      "README.md",
      "skills/build-a-spec/SKILL.md",
      "skills/start-a-spec/SKILL.md",
    ]);
  });

  it("the icon is a square PNG, 512 to 2048 px, under 2 MB", () => {
    const png = readFileSync(resolve(dirRoot, ".claude-plugin/icon.png"));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(width).toBeLessThanOrEqual(2048);
    expect(png.length).toBeLessThan(2 * 1024 * 1024);
  });

  it("points its one MCP server at the connector's URL", () => {
    expect(readJson(resolve(dirRoot, ".mcp.json")).mcpServers.memex.url).toBe("https://memex.ai/mcp");
  });
});
