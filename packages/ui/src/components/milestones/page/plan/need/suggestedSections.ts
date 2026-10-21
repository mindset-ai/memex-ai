// spec-590 dec-3 — the need's suggested sections: ONE constant, in this order, so a
// later Spec can make the list configurable per Memex or Org without hunting for copies.
// Suggested, never required: nothing warns about a missing one, and none is created up
// front. Only the page offers them (the server and the MCP `section` verbs take any type
// key), so the constant lives in the page's one module rather than in @memex/shared.

import type { MilestoneSection } from '../../../../../api/milestones';

export interface SuggestedSection {
  /** The doc section's type key. */
  readonly sectionType: string;
  /** The chip's text, and the new section's title. */
  readonly title: string;
}

export const SUGGESTED_SECTIONS: readonly SuggestedSection[] = [
  { sectionType: 'problem', title: 'Problem space' },
  { sectionType: 'who', title: 'Who it’s for' },
  { sectionType: 'goals', title: 'Design goals' },
  { sectionType: 'use-cases', title: 'Use cases' },
  { sectionType: 'out-of-scope', title: 'Out of scope' },
  { sectionType: 'open-questions', title: 'Open questions' },
];

/** The type key "+ Your own section" writes; its title is the person's own. */
export const OWN_SECTION_TYPE = 'custom';

/** The suggestions the need does not use yet, in the constant's order. */
export function unusedSuggestions(sections: readonly Pick<MilestoneSection, 'sectionType'>[]): SuggestedSection[] {
  const used = new Set(sections.map((s) => s.sectionType));
  return SUGGESTED_SECTIONS.filter((s) => !used.has(s.sectionType));
}
