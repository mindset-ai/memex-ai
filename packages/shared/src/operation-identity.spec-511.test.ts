// spec-511 t-7 (dec-3, dec-4): every manifest entry declares its operation
// identity — a resource and the verbs it dispatches — and the per-tool MCP
// annotations are derived from those verbs, never declared beside them.
//
// The annotations are per TOOL, so a tool whose verbs disagree cannot annotate
// itself truthfully [per std-54]:
//   cl-2 — reads and writes never share a tool (`readOnlyHint`);
//   cl-3 — a hard delete never shares a tool with additive verbs
//          (`destructiveHint`): a wrong `false` lets an agent erase a user's
//          data without asking (dec-3's asymmetry).
// This file checks the manifest half offline. The server half — the handler's
// own annotation equals the one derived here, and every delete is audited
// hard-vs-soft — lives in server/src/__regression__/tool-annotations.regression.test.ts.
import { describe, expect, it } from 'vitest';
import { retiredToolNames } from './retired-tool-names.js';
import { type ToolManifestDeclaration, toolManifest } from './tool-manifest.js';

// Not tagged to ac-8 yet: that AC also claims every `destructiveHint: false` is
// truthful, and update_skill(edit) hard-deletes skill files until t-11 splits
// file removal into skill_file_delete. t-11 tags these tests (#777 review M2).

const KEBAB = /^[a-z][a-z-]*[a-z]$/;

/** Each tool whose verbs cannot share one honest per-tool annotation. */
function mixedAnnotationViolations(entries: readonly ToolManifestDeclaration[]): string[] {
  const violations: string[] = [];
  for (const entry of entries) {
    const verbs = Object.entries(entry.verbs);
    const reads = verbs.filter(([, v]) => v.readOnly).map(([name]) => name);
    if (reads.length > 0 && reads.length < verbs.length) {
      violations.push(
        `${entry.name}: read verbs [${reads.join(', ')}] share a tool with writes — std-54 cl-2`,
      );
    }
    const destructive = verbs.filter(([, v]) => v.destructive).map(([name]) => name);
    if (destructive.length > 0 && destructive.length < verbs.length) {
      violations.push(
        `${entry.name}: destructive verbs [${destructive.join(', ')}] share a tool with additive ones — std-54 cl-3; give them their own tool with destructiveHint: true`,
      );
    }
  }
  return violations;
}

describe('every manifest entry declares its operation identity (spec-511 t-7)', () => {
  it('each tool names a resource and at least one verb, in kebab-case', () => {
    for (const entry of toolManifest) {
      expect(entry.resource, `${entry.name}.resource`).toMatch(KEBAB);
      const verbs = Object.keys(entry.verbs);
      expect(verbs.length, `${entry.name} declares no verb`).toBeGreaterThan(0);
      for (const verb of verbs) expect(verb, `${entry.name} verb`).toMatch(KEBAB);
    }
  });

  it('the per-tool annotations are rolled up from the verbs, not declared beside them', () => {
    for (const entry of toolManifest) {
      const verbs = Object.values(entry.verbs);
      expect(entry.readOnlyHint, entry.name).toBe(verbs.every((v) => v.readOnly));
      expect(entry.destructiveHint, entry.name).toBe(verbs.some((v) => v.destructive));
      expect(entry.homePhase, entry.name).toBe(verbs[0].homePhase);
    }
  });

  it('a tool keeps one homePhase across its verbs, so the tool-level projection stays truthful', () => {
    // t-8 moved every gate to (tool, verb) grain; only the Init Prompt projection
    // and tests still read the tool-level homePhase. A fold that mixes phases
    // (t-13's `ac`) must drop that field rather than let it pick one verb's phase.
    for (const entry of toolManifest) {
      const phases = new Set(Object.values(entry.verbs).map((v) => v.homePhase));
      expect(phases.size, `${entry.name} mixes homePhases ${[...phases].join(', ')}`).toBe(1);
    }
  });
});

describe('no tool mixes verbs its annotation cannot describe (spec-511 t-7, std-54 cl-2/cl-3)', () => {
  it('the live manifest has none', () => {
    expect(mixedAnnotationViolations(toolManifest)).toEqual([]);
  });

  it('goes red on a hard delete folded into an additive tool', () => {
    const seeded: ToolManifestDeclaration = {
      name: 'task',
      summary: 'seeded fixture',
      args: 'task(verb, ref)',
      group: 'build',
      resource: 'task',
      verbs: {
        create: { homePhase: 'build', readOnly: false, destructive: false },
        delete: { homePhase: 'build', readOnly: false, destructive: true },
      },
    };
    expect(mixedAnnotationViolations([seeded])).toEqual([
      expect.stringContaining('task: destructive verbs [delete] share a tool with additive ones'),
    ]);
  });

  it('goes red on a read folded into a write tool', () => {
    const seeded: ToolManifestDeclaration = {
      name: 'ac',
      summary: 'seeded fixture',
      args: 'ac(verb, ref)',
      group: 'planning',
      resource: 'ac',
      verbs: {
        get: { homePhase: null, readOnly: true, destructive: false },
        update: { homePhase: 'specify', readOnly: false, destructive: false },
      },
    };
    expect(mixedAnnotationViolations([seeded])).toEqual([
      expect.stringContaining('ac: read verbs [get] share a tool with writes'),
    ]);
  });
});

describe('retired names are declared once, beside the manifest (spec-511 t-7, dec-4)', () => {
  const live = new Map(toolManifest.map((entry) => [entry.name, entry]));

  it('no retired name is also a live MCP tool', () => {
    const revived = Object.keys(retiredToolNames).filter((name) => live.has(name));
    expect(revived).toEqual([]);
  });

  it('a retired name that points at a live tool names one of its verbs', () => {
    for (const [oldName, { tool, verb }] of Object.entries(retiredToolNames)) {
      const target = live.get(tool);
      if (!target) continue;
      expect(verb, `${oldName} → ${tool}`).not.toBeNull();
      expect(Object.keys(target.verbs), `${oldName} → ${tool}(verb: ${verb})`).toContain(verb);
    }
  });

  it('the destinations that no longer exist are exactly the ones handed to t-9', () => {
    // doc-24 removed the codebase-intelligence tools; these retired names still
    // point at them. t-9 re-points or retires each with an honest message and
    // types `tool` as ToolName — this list must then be empty.
    const dead = Object.entries(retiredToolNames)
      .filter(([, { tool }]) => !live.has(tool))
      .map(([oldName, { tool, verb }]) => `${oldName} → ${tool} (verb: ${verb})`);
    expect(dead).toEqual([
      'get_repo_overview → get_repo (verb: null)',
      'set_repo_domain_aliases → update_repo (verb: null)',
      'find_symbol → list_symbols (verb: null)',
      'get_endpoints → list_symbols (verb: null)',
      'get_dependencies → get_symbol (verb: null)',
      'get_impact → get_symbol (verb: null)',
      'get_call_graph → get_symbol (verb: null)',
      'get_file_content → get_file (verb: null)',
    ]);
  });
});
