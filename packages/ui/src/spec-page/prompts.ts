// spec-page redesign — the prompts the Spec page hands to a coding agent.
//
// Every prompt is a Prompt Button node in the Scaffold (std-23): its label and text live
// in `scaffold-data.ts`, never here. This module only fills a node's tokens with the
// Spec and the item it is about, and composes it with the Org's appends, exactly as
// PromptButton does. The item prompts are copied in full, because `get(view: 'prompt')`
// serves only a Spec's phase handoff; the phase prompts keep their short form, which
// the agent completes through that view (spec-282 dec-5).
import { BASE_SCAFFOLD, HANDOFF_BUTTON_BY_PHASE, toButtonPrompt, type GuidanceBlock } from '@memex/shared';
import { buildHandoffStub } from '../components/PromptButton';
import { specHandoffContext } from '../components/PhaseHandoffLines';

export type PromptKey =
  | 'spec-find-decisions'
  | 'spec-settle-open'
  | 'spec-check-criteria'
  | 'spec-ready-for-build'
  | 'spec-fix-criterion'
  | 'spec-fix-issues'
  | 'spec-attach-asset'
  | 'spec-update-text'
  | 'spec-write-qa-report'
  | 'spec-mark-done'
  | 'spec-reopen';

/** What an item prompt names. The path is relative to the Spec's ref (std-10), e.g.
 *  `acs/ac-1`. */
export interface PromptVars {
  itemHandle?: string;
  itemText?: string;
  itemPath?: string;
}

type SpecDoc = { handle: string; title: string };

function specRefOf(doc: SpecDoc): string {
  const c = specHandoffContext(doc);
  return `${c.namespace}/${c.memex}/specs/${doc.handle}`;
}

function context(doc: SpecDoc, vars: PromptVars): Record<string, string> {
  const specRef = specRefOf(doc);
  return {
    specRef,
    specHandle: doc.handle,
    specTitle: doc.title,
    specUrl: specHandoffContext(doc).url,
    itemHandle: vars.itemHandle ?? '',
    itemText: vars.itemText ?? '',
    itemRef: vars.itemPath ? `${specRef}/${vars.itemPath}` : '',
  };
}

export function promptLabel(key: PromptKey, vars: PromptVars = {}): string {
  const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === key);
  if (!node) {
    // std-50: a missing node is a stale @memex/shared build or a renamed node, never a
    // label to guess. Say so; the button then reads as broken rather than plausible.
    console.error(`[spec-page] no Prompt Button node "${key}" in the Scaffold — rebuild @memex/shared`);
    return 'Prompt missing';
  }
  return node.label.replace(/\{(\w+)\}/g, (m, k: keyof PromptVars) => (vars[k] as string | undefined) ?? m);
}

export function promptText(doc: SpecDoc, key: PromptKey, vars: PromptVars = {}, orgBlocks?: readonly GuidanceBlock[]): string {
  return toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: key, context: context(doc, vars), orgBlocks }) ?? '';
}

const PHASE_LABEL: Record<'specify' | 'build' | 'verify', string> = {
  specify: 'Work through this Spec',
  build: 'Build this Spec',
  verify: 'Verify this Spec',
};

/** The phase's own prompt (the Scaffold handoff, in its short form), or null in Done. */
export function phasePrompt(doc: SpecDoc, phase: string): { label: string; text: string } | null {
  if (phase !== 'specify' && phase !== 'build' && phase !== 'verify') return null;
  const buttonId = HANDOFF_BUTTON_BY_PHASE[phase];
  if (!buttonId) return null;
  return { label: PHASE_LABEL[phase], text: buildHandoffStub(specHandoffContext(doc), buttonId) };
}

/** A quote short enough to sit in one prompt line. */
export function quote(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
