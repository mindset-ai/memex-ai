// spec-618 t-1 — the MCP SDK / zod upgrade, proven at the seams an attacker reaches.
//
// GHSA-46jr-4wx8-v453 (SDK) says "upgrading alone changes nothing": 1.32 adds
// `maxToolInputElements`, off by default. GHSA-mrhx-c7xc-m3w5 (zod) is fixed by
// early termination on a constrained collection (`.max()`); an UNconstrained
// array still yields one issue per failing element, so the element cap is what
// bounds that case. These tests pin both.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { tagAc } from "@memex-ai-ac/vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createMcpServer } from "./tools.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-618";
const MAX_TOOL_INPUT_ELEMENTS = 10_000; // spec-618 dec-1
// The version the server actually resolves: its own node_modules entry.
function installedVersion(pkg: string): string {
  const path = fileURLToPath(new URL(`../../node_modules/${pkg}/package.json`, import.meta.url));
  return (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;
}

async function connectedClient(): Promise<Client> {
  const server = createMcpServer("00000000-0000-0000-0000-000000000618");
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "spec-618-test", version: "0" });
  await client.connect(clientSide);
  return client;
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.map((c) => c.text ?? "").join("\n");
}

const CAP_MESSAGE = /more than the maximum of \d+ elements/;

describe("spec-618 — tool-argument element cap (SDK GHSA-46jr)", () => {
  it("refuses a tools/call whose arguments exceed the cap, before the handler", async () => {
    tagAc(`${SPEC}/acs/ac-13`);
    const client = await connectedClient();
    const result = await client.callTool({
      name: "list_memexes",
      arguments: { pad: Array.from({ length: MAX_TOOL_INPUT_ELEMENTS + 1 }, () => 0) },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(CAP_MESSAGE);
    await client.close();
  });

  it("lets a call under the cap past the element check", async () => {
    tagAc(`${SPEC}/acs/ac-13`);
    const client = await connectedClient();
    const result = await client.callTool({
      name: "list_memexes",
      arguments: { pad: Array.from({ length: MAX_TOOL_INPUT_ELEMENTS - 10 }, () => 0) },
    });
    // Whatever list_memexes answers for an unknown user / an unknown key, it is
    // not the element cap.
    expect(textOf(result)).not.toMatch(CAP_MESSAGE);
    await client.close();
  });
});

describe("spec-618 — zod constrained-collection validation is bounded (GHSA-mrhx)", () => {
  it("stops at the first violation of a .max() array instead of one issue per element", () => {
    tagAc(`${SPEC}/acs/ac-9`);
    const schema = z.object({ items: z.array(z.string().min(1)).max(100) });
    const input = { items: Array.from({ length: 200_000 }, () => 0) };
    const before = process.memoryUsage().heapUsed;
    const parsed = schema.safeParse(input);
    const grewBy = process.memoryUsage().heapUsed - before;
    expect(parsed.success).toBe(false);
    // zod 4.4.3 produced 200,001 issues and ~210 MB for this input (measured
    // 2026-11-02); 4.6.7 produces one issue and ~0.1 MB.
    expect(parsed.success ? 0 : parsed.error.issues.length).toBeLessThanOrEqual(1);
    expect(grewBy).toBeLessThan(50 * 1024 * 1024);
  });
});

describe("spec-618 — upgraded versions, tool surface unchanged", () => {
  it("runs an MCP SDK >= 1.32 and zod >= 4.6.6", () => {
    tagAc(`${SPEC}/acs/ac-3`);
    const atLeast = (v: string, min: [number, number, number]) => {
      const [a, b, c] = v.split(".").map(Number);
      return a !== min[0] ? a > min[0] : b !== min[1] ? b > min[1] : c >= min[2];
    };
    // spec-663 dec-1: the server moved from the v1 `@modelcontextprotocol/sdk`
    // line to its v2 successor `@modelcontextprotocol/server`, which implements
    // MCP 2026-07-28. The memory-exhaustion fix this AC pins is the
    // `maxToolInputElements` bound, which v2 carries as the same McpServer
    // option; the element-cap tests in this file exercise it directly. v1 is
    // no longer a dependency of @memex/server at all.
    const sdk = installedVersion("@modelcontextprotocol/server");
    const zod = installedVersion("zod");
    expect(atLeast(sdk, [2, 4, 0]), `sdk ${sdk}`).toBe(true);
    expect(atLeast(zod, [4, 6, 6]), `zod ${zod}`).toBe(true);
  });

  it("serves every tool with an input schema that compiles as JSON Schema", async () => {
    tagAc(`${SPEC}/acs/ac-11`);
    const client = await connectedClient();
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    // The validator an SDK client uses on these schemas.
    const validator = new AjvJsonSchemaValidator();
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
      expect(() => validator.getValidator(tool.inputSchema as Parameters<typeof validator.getValidator>[0]), tool.name).not.toThrow();
    }
    await client.close();
  });
});
