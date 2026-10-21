// spec-590 — the milestone module's public entry point (std-51: a small interface over
// the behaviour behind it). Everything milestone-shaped lives under this directory;
// other modules import from here.
//
//   Writes (t-6): createMilestone, updateMilestone, addMilestoneAc, editMilestoneAc,
//     startMilestone, rankMilestone, archiveMilestone. Each refuses with
//     MILESTONES_DISABLED_MESSAGE while the switch is off, runs under the named
//     Memex's tenant context itself (std-36), and records its history in the same
//     transaction (dec-9). `milestone order` is t-9's, in its own file.
//   The switch (t-12, t-13): milestonesEnabled, assertMilestonesEnabled and the fixed
//     refusal text.
//   The tag service's three calls (t-8): boundMilestoneFor, recordScopeChange,
//     assertTagChangeAllowed — see tag-binding.ts for the contract. services/tags.ts
//     should import them from "./milestones/tag-binding.js" directly, not from here:
//     this barrel pulls in the write modules, and create.ts reaches services that a
//     tags.ts → index.ts import would turn into a cycle.
//   Reads (t-7) are in reads.ts and are wired in when t-7 merges.

export {
  MILESTONES_DISABLED_CODE,
  MILESTONES_DISABLED_MESSAGE,
  assertMilestonesEnabled,
  milestonesEnabled,
} from "./switch.js";
export {
  assertTagChangeAllowed,
  boundMilestoneFor,
  recordScopeChange,
  type BoundMilestone,
  type ScopeChange,
  type ScopeChangeRecorded,
  type TagChange,
} from "./tag-binding.js";
export {
  createMilestone,
  type CreateMilestoneInput,
  type CreatedMilestone,
  type MilestoneTagChoice,
} from "./create.js";
export { updateMilestone, type MilestoneField, type MilestoneUpdate, type MilestoneUpdated } from "./update.js";
export { addMilestoneAc, editMilestoneAc, type MilestoneAcWritten } from "./acs.js";
export {
  archiveMilestone,
  rankMilestone,
  startMilestone,
  type MilestoneArchived,
  type MilestoneRanked,
  type MilestoneStarted,
  type RankTarget,
} from "./lifecycle.js";
export { MILESTONE_REFERENCE_KINDS, REFERENCE_LIMITS, type MilestoneReferenceKind } from "./input.js";
