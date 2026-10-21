// spec-590 dec-3 — the need's suggested sections. The list is ONE constant in
// @memex/shared (MILESTONE_SUGGESTED_SECTIONS), in its decided order: the chips read it
// here, and the server's section route accepts exactly these type keys plus
// MILESTONE_OWN_SECTION_TYPE. Suggested, never required: nothing warns about a missing
// one, and none is created up front.
//
// A suggestion counts as used when a live section carries its key, or the numbered form
// the server gives a key a deleted section still holds (`problem-2`).

import {
  MILESTONE_OWN_SECTION_TYPE,
  MILESTONE_SUGGESTED_SECTIONS,
  type MilestoneSection,
} from '../../../../../api/milestones';

export interface SuggestedSection {
  /** The doc section's type key. */
  readonly sectionType: string;
  /** The chip's text, and the new section's title. */
  readonly title: string;
}

export const SUGGESTED_SECTIONS: readonly SuggestedSection[] = MILESTONE_SUGGESTED_SECTIONS;

/** The type key "+ Your own section" writes; its title is the person's own. */
export const OWN_SECTION_TYPE = MILESTONE_OWN_SECTION_TYPE;

function uses(sectionType: string, key: string): boolean {
  return sectionType === key || new RegExp(`^${key}-[0-9]+$`).test(sectionType);
}

/** The suggestions the need does not use yet, in the constant's order. */
export function unusedSuggestions(sections: readonly Pick<MilestoneSection, 'sectionType'>[]): SuggestedSection[] {
  return SUGGESTED_SECTIONS.filter((s) => !sections.some((x) => uses(x.sectionType, s.sectionType)));
}
