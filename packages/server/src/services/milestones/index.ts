// spec-590 — the milestone module's public entry point (std-51: a small interface over
// the behaviour behind it). Everything milestone-shaped lives under this directory;
// other modules import from here.
//
//   Writes (t-6): createMilestone, updateMilestone, addMilestoneAc, editMilestoneAc,
//     startMilestone, rankMilestone, archiveMilestone; spec-599 t-2 adds restoreMilestone
//     (archive and restore each move the bound tag with the milestone, in one transaction,
//     and both need a reason). Every write on an archived milestone is refused with
//     MILESTONE_ARCHIVED_CODE ("ms-N is archived. Restore it to change it."). Each refuses with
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
//   Reads (t-7, reads.ts): listMilestones, getMilestone, listMilestoneHistory and their
//     shapes; spec-591 t-6 adds getMilestoneList (the stage-filtered list with the Done
//     count) and the Sign off / Done views on getMilestone; spec-599 t-2 adds
//     listArchivedMilestones (the Archived view) and getMilestone's `archived` block; and
//     the words surfaces render (text.ts): milestoneStartBlockers (the Start box's lines)
//     and DONE_BEFORE_START_TEXT. One entry point for t-12 and t-13.
//   Removing an AC (spec-608 t-3, remove-ac.ts): removeMilestoneAc keeps the row as
//     `removed` with who, when and why; any channel in Plan, a person on the page with a
//     reason after Start, refused once Done. Every read counts active ACs only; getMilestone
//     carries the removed ones apart (removedAcs) for the page's "Removed (n)" group.
//   Membership (t-13, membership.ts): findMilestone, addSpecToMilestone ("Move here" needs
//     a reason, dec-15), cleanMoveReason (t-25 reuses it) and searchSpecsForMilestone.
//     The generic archive / restore refusal (archive-guard.ts) is imported by
//     services/documents.ts directly, like tag-binding.ts, not through this barrel.
//   Reasons added later (t-25, scope-reason.ts): addScopeChangeReason gives a reason-less
//     spec_joined / spec_left / spec_archived event its reason, attributed with its own
//     channel (dec-16; spec-593 dec-5); for the leaving row of a move it writes the paired
//     spec_joined row too. No new history row. The page's Add reason calls it, and so will
//     the MCP `milestone` tool's `reason` verb (spec-593 t-4).
//   What still needs a reason (spec-593 t-1, pending-reasons.ts): derived on read, never
//     stored. readPendingReasons (a batch of milestones, one statement) and
//     readPendingForSpec (one Spec: the `spec update` hint), with their shapes; the list and
//     the milestone read carry the count, and every history event its `pending`.
//   Need sections (t-16, sections.ts): addMilestoneSection writes the page's chip / own
//     section through the ordinary section service, with the suggested type keys.
//   Sign-off's stage machine (spec-591 t-2, stage.ts): changeMilestoneStage (Sign off,
//     Back to In progress, Mark done with its frozen Done record, Reopen; people only, so
//     REST alone calls it) and getMarkDoneCheck, the confirm step's read (what holds Mark
//     done, and the dec-6 warnings: open issues, no ACs).
//   Acceptance and evidence (spec-591 t-3, acceptance.ts / evidence.ts):
//     setMilestoneAcAcceptance (accept, accept with an exception, withdraw; a person on
//     the page only) and editMilestoneAcEvidence (covering Specs, evidence notes; agents
//     may link and add, only a note's author removes it). Both refuse while Done.
//   Settling what is left at Sign off (spec-591 t-4, leftovers.ts / settle-issue.ts):
//     settleLeftoverSpec (won't do, which archives; or move to another milestone) and
//     settleIssue (won't fix with a reason, convert to a task, reopen-and-task on a Done
//     Spec, or convert to a new Spec), each recorded in the milestone's history.
//   Pausing a milestone (spec-592 t-3, pause.ts): pauseMilestone / unpauseMilestone, with a
//     reason and optionally the member Specs named in `specs`, paused or unpaused in the same
//     transaction through spec-589's in-transaction steps (dec-3, dec-5). Agents and people
//     alike; the refusal codes and the `specs` cap are exported for the surfaces.
//   The burn-up (spec-592 t-6, burnup.ts): readBurnup derives a started milestone's burn-up on
//     each read from its milestone_events rows (dec-4), for the page's REST route and the MCP
//     `view: 'burnup'` alike; the series rules are burnup-series.ts's, pure.
//   Constants for surfaces: MILESTONES_DISABLED_CODE (t-12 / t-13 map the refusal by
//     code), MILESTONE_REFERENCE_KINDS and REFERENCE_LIMITS (t-12's MCP schema). Their
//     source is @memex/shared, which the UI reads too (std-50).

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
export { addMilestoneAc, editMilestoneAc, type MilestoneAcEdited, type MilestoneAcWritten } from "./acs.js";
export { removeMilestoneAc, type MilestoneAcRemovalInput, type MilestoneAcRemoved } from "./remove-ac.js";
export {
  archiveMilestone,
  rankMilestone,
  restoreMilestone,
  startMilestone,
  type MilestoneArchived,
  type MilestoneRanked,
  type MilestoneRestored,
  type MilestoneStarted,
  type RankTarget,
} from "./lifecycle.js";
export { reorderMilestoneSpecs, type MilestoneOrdered } from "./order.js";
export { MILESTONE_REFERENCE_KINDS, REFERENCE_LIMITS, type MilestoneReferenceKind } from "./input.js";
export { memberIdsByEmail } from "./people.js";
export {
  MILESTONE_HISTORY_LATEST,
  MILESTONE_HISTORY_PAGE_SIZE_MAX,
  getMilestone,
  getMilestoneList,
  listArchivedMilestones,
  listMilestoneHistory,
  listMilestones,
  type ArchivedMilestoneItem,
  type CoveringVerification,
  type MilestoneArchive,
  type MilestoneAcCoveringSpec,
  type MilestoneAcEvidenceNote,
  type MilestoneDoneSummary,
  type MilestoneDoneView,
  type MilestoneLeftoverSpec,
  type MilestoneList,
  type MilestoneListOptions,
  type MilestoneOutOfScopeSpec,
  type MilestoneSignOffIssue,
  type MilestoneSignOffView,
  type MilestoneSinceDone,
  type MilestoneTimeView,
  type MilestoneAcView,
  type MilestoneRemovedAcView,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
  type MilestoneHistoryPage,
  type MilestoneHistoryQuery,
  type MilestoneListItem,
  type MilestoneOriginalPlanView,
  type MilestonePerson,
  type MilestonePhaseCounts,
  type MilestoneProgressFacts,
  type MilestoneReadOptions,
  type MilestoneSection,
  type MilestoneSpecView,
  type MilestoneSpecsDone,
  type MilestoneSpecsDoneFact,
  type MilestoneTagRef,
} from "./reads.js";
export { ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT, DONE_BEFORE_START_TEXT, milestoneStartBlockers } from "./text.js";
export {
  addSpecToMilestone,
  cleanMoveReason,
  findMilestone,
  searchSpecsForMilestone,
  type MilestoneHead,
  type MilestoneSpecSearchResult,
  type SpecJoinResult,
} from "./membership.js";
export { addScopeChangeReason, type ScopeChangeReasonAdded } from "./scope-reason.js";
export {
  readPendingForSpec,
  readPendingReasons,
  type PendingChange,
  type PendingChangeKind,
  type PendingForSpec,
} from "./pending-reasons.js";
export { addMilestoneSection, type MilestoneSectionInput } from "./sections.js";
export {
  changeMilestoneStage,
  getMarkDoneCheck,
  type MarkDoneCheck,
  type MilestoneStageChanged,
} from "./stage.js";
export {
  setMilestoneAcAcceptance,
  type AcceptanceChange,
  type MilestoneAcAcceptance,
  type MilestoneAcAcceptanceValue,
} from "./acceptance.js";
export {
  editMilestoneAcEvidence,
  type CoveringSpec,
  type CoversChange,
  type EvidenceNoteAdded,
  type MilestoneAcEvidenceEdit,
  type MilestoneAcEvidenceEdited,
} from "./evidence.js";
export { settleLeftoverSpec, type LeftoverSpecAct, type LeftoverSpecSettled } from "./leftovers.js";
export { settleIssue, type IssueAct, type IssueRef, type IssueSettled } from "./settle-issue.js";
export {
  MILESTONE_ARCHIVED_CODE,
  MILESTONE_PAUSE_REASON_CODE,
  MILESTONE_PAUSE_SPECS_CODE,
  MILESTONE_PAUSE_SPECS_MAX,
  pauseMilestone,
  unpauseMilestone,
  type MilestonePauseAct,
  type MilestonePauseEvent,
  type MilestonePauseInput,
} from "./pause.js";
export {
  readBurnup,
  type BurnupArchived,
  type BurnupChange,
  type BurnupChangeDay,
  type BurnupChangeKind,
  type BurnupCounts,
  type BurnupDrop,
  type BurnupDropSpec,
  type BurnupPause,
  type BurnupPoint,
  type BurnupSegment,
  type BurnupSpecRef,
  type BurnupSpecTimeline,
  type MilestoneBurnup,
} from "./burnup.js";
