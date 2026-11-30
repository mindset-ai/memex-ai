// spec-499 t-1 (dec-1) — undeclared tool arguments SURVIVE MCP argument validation.
//
// Zod objects strip unknown keys by default, and the SDK hands the handler the parsed
// (stripped) result. That strip is what made the forced-facet-ballot failure
// undiagnosable: a ballot sent as `facet_ballot` and a ballot never sent at all reached
// the handler as the identical state, so the server could only ever say "none was
// supplied". Registering the shape as a LOOSE object preserves the key so the error can
// name what actually arrived (services/facet-ballot.ts).
//
// These assertions go through the REAL registration path — createMcpServer's
// `_registeredTools`, the same introspection the std-16 parity gate uses — and through
// the SDK's own validate/publish helpers, so they'd catch the seam regressing back to a
// bare shape. No DB.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, type StandardSchemaV1 } from "@modelcontextprotocol/server";
import { createMcpServer } from "./tools.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-499/acs/ac-${n}`;

const TEST_USER_ID = "00000000-0000-0000-0000-00000000beef";

/** The schema the SDK actually stored for a tool. SDK v2 (spec-663) validates tool
 *  arguments through the Standard Schema interface the stored schema exposes. */
function registeredTool(name: string): StandardSchemaV1 {
  const server = createMcpServer(TEST_USER_ID);
  const tools = (
    server as unknown as { _registeredTools: Record<string, { inputSchema?: StandardSchemaV1 }> }
  )._registeredTools;
  const tool = tools[name];
  if (!tool?.inputSchema) throw new Error(`no registered tool '${name}' with an inputSchema`);
  return tool.inputSchema;
}

/** Parse args exactly as the SDK does before dispatching to a handler. */
async function parseAsSdk(toolName: string, args: Record<string, unknown>) {
  const result = await registeredTool(toolName)["~standard"].validate(args);
  return (
    result.issues
      ? { success: false, error: result.issues }
      : { success: true, data: result.value as Record<string, unknown> }
  ) as { success: true; data: Record<string, unknown> } | { success: false; error: unknown };
}

/** The JSON Schema the SDK publishes for a tool in its tools/list response —
 *  read off the wire, through a real client. */
async function publishedSchema(toolName: string): Promise<{
  properties?: Record<string, unknown>;
  required?: string[];
}> {
  const server = createMcpServer(TEST_USER_ID);
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "spec-499-test", version: "0" });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  await client.close();
  const tool = tools.find((t) => t.name === toolName);
  if (!tool) throw new Error(`tool '${toolName}' not published`);
  return tool.inputSchema as never;
}

const COMPLETE_BALLOT = { none: false, verdict: { "xc-security": true, "xc-perf": false } };

describe("spec-499 dec-1 — undeclared arguments survive MCP validation", () => {
  it("keeps an argument the schema doesn't declare instead of stripping it (ac-5)", async () => {
    tagAc(AC(5));
    const result = await parseAsSdk("decision", {
      verb: "create",
      ref: "ns/main/specs/spec-1",
      title: "T",
      // The exact shape that used to vanish: a complete ballot under a near-miss name.
      facet_ballot: COMPLETE_BALLOT,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    // Visible to the handler — this is what requireLead() reads to name the near miss.
    expect(Object.keys(result.data)).toContain("facet_ballot");
    expect(result.data.facet_ballot).toEqual(COMPLETE_BALLOT);
    // ...and the declared arguments still arrive normally.
    expect(result.data.ref).toBe("ns/main/specs/spec-1");
    expect(result.data.title).toBe("T");
  });

  it("preserves undeclared arguments on task too, not just decision (ac-5)", async () => {
    tagAc(AC(5));
    const result = await parseAsSdk("task", {
      verb: "create",
      ref: "ns/main/specs/spec-1",
      title: "T",
      description: "d",
      facet_ballot: COMPLETE_BALLOT,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(Object.keys(result.data)).toContain("facet_ballot");
  });

  it("still accepts a correctly-named ballot unchanged (ac-4)", async () => {
    tagAc(AC(4));
    const result = await parseAsSdk("decision", {
      verb: "create",
      ref: "ns/main/specs/spec-1",
      title: "T",
      facetBallot: COMPLETE_BALLOT,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.facetBallot).toEqual(COMPLETE_BALLOT);
  });

  it("still REJECTS a malformed ballot — loose applies to unknown keys, not to declared types (ac-4)", async () => {
    tagAc(AC(4));
    // Guards the boundary of the change: a stringified ballot must keep failing loudly
    // at the SDK, which is why it never reaches the "none was supplied" branch at all.
    const stringified = await parseAsSdk("decision", {
      verb: "create",
      ref: "ns/main/specs/spec-1",
      title: "T",
      facetBallot: JSON.stringify(COMPLETE_BALLOT),
    });
    expect(stringified.success).toBe(false);

    const badVerdictType = await parseAsSdk("decision", {
      verb: "create",
      ref: "ns/main/specs/spec-1",
      title: "T",
      facetBallot: { none: false, verdict: { "xc-security": "true" } },
    });
    expect(badVerdictType.success).toBe(false);
  });

  it("still REJECTS a call missing a genuinely required argument (ac-4)", async () => {
    tagAc(AC(4));
    const result = await parseAsSdk("decision", { verb: "create", title: "no ref" });
    expect(result.success).toBe(false);
  });
});

describe("spec-499 dec-1 — the published tool contract is unchanged", () => {
  // spec-511 t-13: create_decision folded into decision(verb: "create"). One schema serves
  // all six verbs, so title is no longer schema-required: the handler refuses a create
  // without it, before any lookup (decision-tool.spec-511 integration test).
  it("decision still declares facetBallot and requires its verb and ref (ac-6)", async () => {
    tagAc(AC(6));
    const schema = await publishedSchema("decision");
    expect(schema.properties).toHaveProperty("facetBallot");
    // Requiredness is what models actually condition on — the loose change must not
    // touch it in either direction.
    expect(schema.required).toEqual(["verb", "ref"]);
  });

  // spec-511 t-13: create_task folded into task(verb: "create"). One schema serves create
  // and update, so title/description are no longer schema-required: the handler refuses a
  // create without them, before any lookup (task-tool.spec-511 integration test).
  it("task still declares facetBallot and requires its verb and ref (ac-6)", async () => {
    tagAc(AC(6));
    const schema = await publishedSchema("task");
    expect(schema.properties).toHaveProperty("facetBallot");
    expect(schema.required).toEqual(["verb", "ref"]);
  });
});

describe("spec-499 dec-4 — licence boundary", () => {
  it("changes stay in the fair-code core: no .ee marker on any touched file (ac-11)", () => {
    tagAc(AC(11));
    const touched = [
      "src/mcp/tools.ts",
      "src/services/facet-ballot.ts",
      "src/agent/handlers/decisions.ts",
      "src/agent/handlers/tasks.ts",
      "src/mcp/loose-tool-args.spec-499.test.ts",
      "src/agent/facet-ballot-diagnosis.spec-499.integration.test.ts",
    ];
    for (const path of touched) {
      // Each file exists where the Spec says it does...
      expect(() => readFileSync(new URL(`../../${path}`, import.meta.url))).not.toThrow();
      // ...and carries neither licence marker (`.ee.` filename or `.ee/` dirname).
      expect(path).not.toMatch(/\.ee\./);
      expect(path).not.toMatch(/(^|\/)\.ee\//);
    }
  });
});
