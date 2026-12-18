// spec-page redesign — which Scaffold prompt each part of the Spec page offers.
//
// Every prompt is a Prompt Button node in the Scaffold (std-23): its label and its one
// copy line live in `scaffold-data.ts`, never here (spec-697: the phase labels moved
// there too). This module only names the nodes the page uses and what an item prompt
// is about; CopyPrompt fills the line and copies it.
import { HANDOFF_BUTTON_BY_PHASE } from '@memex/shared';

export type PromptKey =
  | 'spec-find-decisions'
  | 'spec-settle-open'
  | 'spec-check-criteria'
  | 'spec-ready-for-build'
  | 'spec-fix-criterion'
  | 'spec-fix-issues'
  | 'spec-update-text'
  | 'spec-write-qa-report'
  | 'spec-mark-done'
  | 'spec-reopen';

/** What an item prompt names: the item's handle on this Spec, e.g. `ac-1`. */
export interface PromptVars {
  itemHandle?: string;
}

/** The phase's own prompt node (its Scaffold handoff), or null in Draft and Done. */
export function phaseButtonId(phase: string): string | null {
  if (phase !== 'specify' && phase !== 'build' && phase !== 'verify') return null;
  return HANDOFF_BUTTON_BY_PHASE[phase] ?? null;
}

/** A quote short enough to sit in one line. */
export function quote(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
