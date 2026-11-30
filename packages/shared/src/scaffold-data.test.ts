// b-68 t-2: tests for the BASE scaffold dataset.
//
// These tests assert the structural integrity of `BASE_SCAFFOLD` — that every
// PhaseNode references real PromptBlockNodes, every forward transition has
// exactly one rubric, every manifest tool has a ToolNode, every base
// GuidanceBlock is enabled + `source:'base'`, and no record mixes target
// dimensions in a way that would be a category error (gate vs nudge).

import { describe, it, expect } from 'vitest';
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { toolManifest } from './tool-manifest.js';

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-68/acs/ac-${n}`;

describe('BASE_SCAFFOLD — structural integrity', () => {
  it('contains exactly the four lifecycle phases (spec-664: draft is a flag, not a phase)', () => {
    tagAc(AC(15));

    const phaseNames = BASE_SCAFFOLD.phases.map((p) => p.phase).sort();
    expect(phaseNames).toEqual(['build', 'done', 'specify', 'verify']);
  });

  it('every base ScaffoldNode carries a non-empty rationale', () => {
    tagAc(AC(15));

    // ac-15 + ac-14 invariant: rationale is structural on every node kind.
    for (const phase of BASE_SCAFFOLD.phases) {
      expect(phase.rationale.trim().length).toBeGreaterThan(0);
    }
    for (const block of BASE_SCAFFOLD.promptBlocks) {
      expect(block.rationale.trim().length).toBeGreaterThan(0);
    }
    for (const tool of BASE_SCAFFOLD.tools) {
      expect(tool.rationale.trim().length).toBeGreaterThan(0);
    }
    for (const transition of BASE_SCAFFOLD.transitions) {
      expect(transition.rationale.trim().length).toBeGreaterThan(0);
    }
    for (const guidance of BASE_SCAFFOLD.baseGuidance) {
      expect(guidance.rationale.trim().length).toBeGreaterThan(0);
    }
  });

  it('every PhaseNode.promptBlockIds reference resolves to a real PromptBlockNode', () => {
    tagAc(AC(15));

    const blockIds = new Set(BASE_SCAFFOLD.promptBlocks.map((b) => b.id));
    for (const phase of BASE_SCAFFOLD.phases) {
      for (const id of phase.promptBlockIds) {
        expect(blockIds.has(id), `phase ${phase.phase} references missing prompt block "${id}"`).toBe(true);
      }
    }
  });

  it('every PhaseNode.promptBlockIds references only react_only PromptBlockNodes (per b-68 dec-9)', () => {
    // Per b-68 dec-9: about-spec, mutation-protocol, code-grounding,
    // standards-protocol are shared_nudge, NOT in promptBlockIds. Verify.
    const byId = new Map(BASE_SCAFFOLD.promptBlocks.map((b) => [b.id, b]));
    for (const phase of BASE_SCAFFOLD.phases) {
      for (const id of phase.promptBlockIds) {
        const block = byId.get(id);
        expect(block?.surface).toBe('react_only');
      }
    }
  });
});

describe('BASE_SCAFFOLD.transitions — one rubric per forward transition (ac-32)', () => {
  it('contains exactly the four forward transitions specify | build | verify | done', () => {
    tagAc(AC(32));

    const transitions = BASE_SCAFFOLD.transitions.map((t) => t.transition).sort();
    expect(transitions).toEqual(['build', 'done', 'specify', 'verify']);
    expect(BASE_SCAFFOLD.transitions).toHaveLength(4);
  });

  it('every TransitionRubric carries non-empty rubric prose', () => {
    tagAc(AC(32));

    for (const t of BASE_SCAFFOLD.transitions) {
      expect(t.text.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('BASE_SCAFFOLD.tools — parity with tool-manifest', () => {
  it('contains the same count as toolManifest', () => {
    expect(BASE_SCAFFOLD.tools).toHaveLength(toolManifest.length);
  });

  it('every tool name in the manifest appears in the ToolNode set', () => {
    const toolNames = new Set(BASE_SCAFFOLD.tools.map((t) => t.name));
    for (const entry of toolManifest) {
      expect(toolNames.has(entry.name), `manifest tool "${entry.name}" missing from BASE_SCAFFOLD.tools`).toBe(true);
    }
  });

  it('every ToolNode preserves the manifest shape (name, summary, args, group)', () => {
    const manifestByName = new Map(toolManifest.map((e) => [e.name, e]));
    for (const tool of BASE_SCAFFOLD.tools) {
      const entry = manifestByName.get(tool.name);
      expect(entry).toBeDefined();
      expect(tool.summary).toBe(entry!.summary);
      expect(tool.args).toBe(entry!.args);
      expect(tool.group).toBe(entry!.group);
    }
  });
});

describe('BASE_SCAFFOLD.baseGuidance — source + enabled invariants', () => {
  it('every base GuidanceBlock has source="base"', () => {
    for (const block of BASE_SCAFFOLD.baseGuidance) {
      expect(block.source).toBe('base');
    }
  });

  it('every base GuidanceBlock has enabled=true', () => {
    for (const block of BASE_SCAFFOLD.baseGuidance) {
      expect(block.enabled).toBe(true);
    }
  });

  it('no base GuidanceBlock carries Org-only metadata (orgId, authorId, createdAt, updatedAt)', () => {
    for (const block of BASE_SCAFFOLD.baseGuidance) {
      expect(block.orgId).toBeUndefined();
      expect(block.authorId).toBeUndefined();
      expect(block.createdAt).toBeUndefined();
      expect(block.updatedAt).toBeUndefined();
    }
  });
});

describe('BASE_SCAFFOLD.baseGuidance — target category integrity', () => {
  it('no base GuidanceBlock mixes target.transition with target.phase or target.tool', () => {
    // Transition blocks are pure gate content — they ride toRubric, not
    // toNudge. Mixing transition + phase/tool on a SINGLE record is a
    // category error: the projection contract treats them as separate
    // channels. Base records that target a phase or a tool live on the
    // nudge channel only; base records that target a transition live on
    // the rubric channel only.
    for (const block of BASE_SCAFFOLD.baseGuidance) {
      if (block.target.transition !== undefined) {
        expect(block.target.phase).toBeUndefined();
        expect(block.target.tool).toBeUndefined();
      }
    }
  });
});

// spec-176 ac-10 (dec-3): BASE_CREATE_FROM_DOC has surface 'react_only' —
// MCP agents never see this guidance.
describe('spec-176 ac-10: BASE_CREATE_FROM_DOC is react_only', () => {
  const AC176 = (n: number) =>
    `mindset-prod/memex-building-itself/specs/spec-176/acs/ac-${n}`;

  it('ac-10: the create-from-doc block has surface react_only', () => {
    tagAc(AC176(10));
    const block = BASE_SCAFFOLD.promptBlocks.find((b) => b.id === 'create-from-doc');
    expect(block, 'create-from-doc block not found in BASE_SCAFFOLD.promptBlocks').toBeDefined();
    expect(block?.surface).toBe('react_only');
  });
});

// spec-202: surface the `todo` Issue as the planning parking lot — route
// don't-forget actions in specify (PHASE_PLAN_DISCIPLINE), triage open todos
// at the specify→build gate (TRANSITION_BUILD). ACs are verified by asserting
// the BASE scaffold prose directly — the prose IS the deliverable.
describe('spec-202: planning parking lot — specify routing + specify→build triage', () => {
  const AC202 = (n: number) =>
    `mindset-prod/memex-building-itself/specs/spec-202/acs/ac-${n}`;

  const disciplineText = () =>
    BASE_SCAFFOLD.promptBlocks.find((b) => b.id === 'phase-specify-discipline')?.text ?? '';
  const intentText = () =>
    BASE_SCAFFOLD.promptBlocks.find((b) => b.id === 'phase-specify-intent')?.text ?? '';
  const buildRubricText = () =>
    BASE_SCAFFOLD.transitions.find((t) => t.transition === 'build')?.text ?? '';

  it('ac-5/ac-1: PHASE_PLAN_DISCIPLINE routes capture by kind and names register_issue({type:todo}) as the parking lot', () => {
    tagAc(AC202(5));
    tagAc(AC202(1)); // scope outcome ac-1 is verified by this same assertion
    const text = disciplineText();
    expect(text).toContain("issue({ verb: 'register', type: 'todo' })");
    expect(text).toContain('decision(verb: "create")');
    expect(text).toContain('section(verb: "update")');
    expect(text.toLowerCase()).toContain('parking lot');
  });

  it('ac-6/ac-2: PHASE_PLAN_DISCIPLINE states the decision-in-disguise anti-pattern', () => {
    tagAc(AC202(6));
    tagAc(AC202(2)); // scope outcome ac-2 is verified by this same assertion
    const text = disciplineText();
    expect(text).toContain('task in disguise');
    expect(text).toContain('pollutes the gate');
  });

  it('ac-7: routing is single-homed — PHASE_PLAN_INTENT carries no register_issue duplicate', () => {
    tagAc(AC202(7));
    const intent = intentText();
    expect(intent.length, 'phase-specify-intent block missing').toBeGreaterThan(0);
    // spec-511 t-12: register_issue is now issue(verb: "register"); the old name is matched too.
    expect(intent).not.toMatch(/register_issue|verb: ["']register/);
  });

  it('ac-8/ac-3: TRANSITION_BUILD enumerates open todo Issues for triage (convert/defer/close)', () => {
    tagAc(AC202(8));
    tagAc(AC202(3)); // scope outcome ac-3 is verified by this same assertion
    const text = buildRubricText();
    expect(text).toContain('todo');
    expect(text).toContain('issue(verb: "convert-to-task")');
    expect(text.toLowerCase()).toContain('defer');
    expect(text.toLowerCase()).toContain('close');
    expect(text.toLowerCase()).toContain('parking lot');
  });

  it('ac-9: TRANSITION_BUILD stays advisory — open todos never force a hold', () => {
    tagAc(AC202(9));
    const text = buildRubricText();
    expect(text).toContain('This rubric is advisory.');
    expect(text).toContain('never downgrades the verdict to `hold`');
    expect(text).toContain('Open `todo` Issues have each been converted, deferred, or closed');
  });

  it('ac-4: both edits live in scaffold-data BASE_SCAFFOLD — the single owner of scaffold prose', () => {
    tagAc(AC202(4));
    // Both changes are sourced from scaffold-data.ts (BASE_SCAFFOLD), not a new
    // phases/*.md or inline server prose — which is what keeps the drift guard green.
    expect(disciplineText()).toContain("issue({ verb: 'register', type: 'todo' })");
    expect(buildRubricText()).toContain('issue(verb: "convert-to-task")');
  });
});

// spec-295 dec-1: the specify-phase discipline must lead with the primary loop
// (substantive input → narrative + decisions) and stop the agent batch-filing
// the Spec's own substance into the Issues parking lot. The prose IS the fix.
describe('spec-295: specify discipline leads with narrative+decisions, not Issues', () => {
  const AC295 = (n: number) =>
    `mindset-prod/memex-building-itself/specs/spec-295/acs/ac-${n}`;
  const disciplineText = () =>
    BASE_SCAFFOLD.promptBlocks.find((b) => b.id === 'phase-specify-discipline')?.text ?? '';

  it('ac-7: leads with the primary loop + batch-input rule (substantive input is the Spec body)', () => {
    tagAc(AC295(7));
    const text = disciplineText();
    expect(text).toContain('Your primary loop in specify is narrative + decisions');
    // the batch/catalog/dump rule — a list of items is the Spec's substance.
    expect(text.toLowerCase()).toContain('catalog');
    expect(text).toContain('batch-file');
    expect(text).toContain('main payload');
    // primary-loop framing appears BEFORE the incidental "parking lot" routing.
    expect(text.indexOf('primary loop')).toBeLessThan(text.indexOf('parking lot'));
  });

  it('ac-8: the blanket "do not file an action as a Decision" is softened — a fork-carrying action IS a decision', () => {
    tagAc(AC295(8));
    const text = disciplineText();
    // the spec-295 nuance: an action carrying a real fork becomes a decision…
    expect(text).toContain('an action that DOES carry a real fork is a genuine decision');
    // …while the spec-202 anti-pattern (option-less todo ≠ decision) is retained.
    expect(text).toContain('task in disguise');
  });
});
