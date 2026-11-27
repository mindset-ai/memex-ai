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
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import { resolveRetiredCall, retiredToolNames } from './retired-tool-names.js';
import { resolveOperation, type ToolManifestDeclaration, toolManifest } from './tool-manifest.js';

// Tagged to ac-8 from t-11 on: skill(verb: "edit") no longer removes or overwrites
// a file — that moved to skill_file, annotated destructive (dec-3 c-15, option 2) —
// so every `destructiveHint: false` now describes what its verbs can do. Until then
// these stayed untagged (#777 review M2).
const AC_8 = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-8';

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
    }
  });

  it('the home phase lives on each verb, never rolled up to the tool', () => {
    // t-8 moved every gate to (tool, verb) grain, and t-12's `issue` mixes phases
    // (convert-to-task is build, its other verbs any phase). A tool-level rollup
    // would have to pick one verb's phase and lie about the rest, so there is none.
    for (const entry of toolManifest) {
      expect(Object.hasOwn(entry, 'homePhase'), `${entry.name} carries a tool-level homePhase`).toBe(false);
    }
    const issue = toolManifest.find((entry) => entry.name === 'issue')!;
    expect(issue.verbs['convert-to-task'].homePhase).toBe('build');
    expect(issue.verbs.register.homePhase).toBeNull();
  });
});

describe('no tool mixes verbs its annotation cannot describe (spec-511 t-7, std-54 cl-2/cl-3)', () => {
  it('the live manifest has none', () => {
    tagAc(AC_8);
    expect(mixedAnnotationViolations(toolManifest)).toEqual([]);
  });

  it('goes red on a hard delete folded into an additive tool', () => {
    tagAc(AC_8);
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
    tagAc(AC_8);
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

describe('a tool may name its verb argument (spec-511 t-11, verbArg)', () => {
  it('resolveOperation reads notify\'s verb from `destination`, not `verb`', () => {
    expect(resolveOperation('notify', { destination: 'slack' })?.key).toBe('notify:slack');
    expect(resolveOperation('notify', { verb: 'slack' })).toBeNull();
    expect(resolveOperation('tag', { verb: 'rename' })?.key).toBe('tag:rename');
  });
});

describe('retired names are declared once, beside the manifest (spec-511 t-7, dec-4)', () => {
  const live = new Map(toolManifest.map((entry) => [entry.name, entry]));

  it('no retired name is also a live MCP tool', () => {
    const revived = Object.keys(retiredToolNames).filter((name) => live.has(name));
    expect(revived).toEqual([]);
  });

  it('every alias resolves in one hop to a live tool and one of its verbs', () => {
    for (const [oldName, declared] of Object.entries(retiredToolNames)) {
      const { tool } = declared;
      if (tool === null) continue;
      expect(Object.hasOwn(retiredToolNames, tool), `${oldName} → ${tool} chains to an alias`).toBe(false);
      const target = live.get(tool);
      expect(target, `${oldName} → ${tool} is not a live tool`).toBeDefined();
      if ('carriesVerb' in declared) continue; // pinned verb by verb below
      expect(Object.keys(target!.verbs), `${oldName} → ${tool}(verb: ${declared.verb})`).toContain(declared.verb);
    }
  });

  it('a renamed verb tool keeps every verb its old name had, and the caller\'s verb carries over', () => {
    // update_skill dispatched create | edit | delete | restore before t-11 renamed it.
    expect(Object.keys(live.get('skill')!.verbs)).toEqual(['create', 'edit', 'delete', 'restore']);
    for (const verb of ['create', 'edit', 'delete', 'restore']) {
      const call = resolveRetiredCall('update_skill', { verb, ref: 'acme/main/skills/skill-1' });
      expect(call).toEqual({
        kind: 'dispatch',
        tool: 'skill',
        verb,
        arguments: { verb, ref: 'acme/main/skills/skill-1' },
        notice: 'update_skill is now skill, with the same verb — this name keeps working for now.',
      });
    }
    // No verb sent: nothing is invented — the replacement refuses it with its own message.
    const bare = resolveRetiredCall('update_skill', { ref: 'acme/main/skills/skill-1' });
    expect(bare?.kind === 'dispatch' && bare.verb).toBeNull();
  });

  it('the tombstones are exactly the codebase-intelligence names doc-24 left without a tool', () => {
    // t-9: these have no live replacement, so they answer honestly instead of
    // pointing at a tool that does not exist. A new tombstone is a capability
    // removed outright — it must be added here on purpose.
    const tombstones = Object.entries(retiredToolNames)
      .filter(([, { tool }]) => tool === null)
      .map(([oldName]) => oldName)
      .sort();
    expect(tombstones).toEqual([
      'get_repo_overview',
      'set_repo_domain_aliases',
      'find_symbol',
      'get_endpoints',
      'get_dependencies',
      'get_impact',
      'get_call_graph',
      'get_file_content',
      // spec-651: per-Spec roles were removed, so the role read and write have no tool.
      'set_spec_role',
      'get_spec_roles',
    ].sort());
  });
});
