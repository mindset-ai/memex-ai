export {
  computeSpecReadiness,
  blockerLines,
  countStaleAcs,
  countStaleDecisions,
  countUnresolvedDecisions,
  isMeaningChangedAcStatus,
  isMeaningChangedSince,
  isSpecNarrativeStale,
  isForwardTransition,
  isBackwardTransition,
  shouldBlockForwardTransition,
  // spec-355 dry-1/dry-2: the canonical ordered phase array — single source of
  // `['specify','build','verify','done']` for server + UI (spec-664: draft is a flag).
  PHASE_ORDER,
} from './spec-readiness.js';
export type {
  SpecPhase,
  DecisionForReadiness,
  DecisionStatusForReadiness,
  AcForReadiness,
  AcStatusForReadiness,
  CommentTypeBreakdown,
  ReadinessInput,
  OutstandingItem,
  SpecReadiness,
  HomePhase,
} from './spec-readiness.js';
export { isAutoAssignExempt, operationsOf, resolveOperation, toolManifest, verbArgOf } from './tool-manifest.js';
export type {
  ToolManifestDeclaration,
  ToolManifestEntry,
  ResolvedOperation,
  ToolName,
  ToolOperation,
  VerbSpec,
} from './tool-manifest.js';
export { resolveRetiredCall, retiredToolNames } from './retired-tool-names.js';
export type {
  RetiredCall,
  RetiredToolAlias,
  RetiredToolDeclaration,
  RetiredToolName,
  RetiredToolRename,
  RetiredToolTombstone,
} from './retired-tool-names.js';

// spec-201 dec-3: the per-language AC-emitter adapter catalogue (single source
// for the Integrations install matrix).
export { acEmitterManifest, AC_EMITTER_STATUSES } from './ac-emitter-manifest.js';
export type { AcEmitterEntry, AcEmitterStatus } from './ac-emitter-manifest.js';

// b-68 t-1: the scaffold model. The base scaffold DATA (records) will be
// added in t-2 as `scaffold-data.ts`; this export surface is the shape +
// projection contract everything else builds against.
export {
  toPromptBlocks,
  toPhaseGuidance,
  toToolDefinition,
  toNudge,
  // spec-510 t-2: the addressable sibling the server seat claims against.
  toNudgeBlocks,
  // spec-510 t-13 (dec-12 A): the recovery projection the cadence pointer names.
  toGuidanceRecovery,
  type GuidanceChannel,
  toRubric,
  toInitPromptRef,
  toButtonPrompt,
  // spec-697 dec-3: what the agent reads for a button (text + Org appends); the
  // clipboard gets toButtonPrompt's one line.
  toButtonProcedure,
  toHandoffEssence,
  HANDOFF_BUTTON_BY_PHASE,
  // spec-511 t-13: how a stored target tool name reads after a fold, shared with
  // the Scaffold editor so it shows an addition where the runtime fires it.
  resolveTargetTool,
  toolTargetMatches,
} from './scaffold-model.js';
export type {
  Phase,
  Transition,
  ScaffoldNodeKind,
  ScaffoldNode,
  PhaseNode,
  PhaseAllowance,
  PromptBlockNode,
  PromptBlockSurface,
  PromptButtonNode,
  ToolNode,
  ToolAnnotations,
  TransitionRubric,
  GuidanceBlock,
  GuidanceSource,
  GuidanceEmphasis,
  GuidanceTarget,
  // spec-542: the server derives this from the doc and passes it to `toNudge`
  // at both call sites in `formatting/formatters.ts` (t-4), so it has to cross
  // the package boundary.
  GroundingState,
  ScaffoldDataset,
  SystemBlock,
  ToolDefinition,
  InitPromptRefEntry,
  ToNudgeInput,
  ToRubricInput,
  ToButtonPromptInput,
  ToButtonProcedureInput,
  ResolvedTargetTool,
} from './scaffold-model.js';
// spec-697 dec-1: how a one-line copy prompt names its object (handle, or handle + URL
// for a person in more than one Memex).
export { promptObject } from './prompt-object.js';
export type { PromptObjectInput } from './prompt-object.js';

// b-68 t-2: the BASE scaffold dataset (typed records that replaced the former
// `_base/*.md` + `phases/<phase>/*.md` content and the `phaseIntentLine` /
// `phaseAllowanceLine` in mcp/formatters.ts). t-6 and t-7 swapped the server's
// prompt + nudge composition over to projections of this dataset.
export {
  BASE_SCAFFOLD,
  SPEC_SHAPE_MISSING_LENS_WARNING,
  BUILD_AC_NAG_PROSE,
  // spec-535 dec-3 — the sensitivity warning block's copy, consumed by the MCP
  // header formatter. Named here because this barrel re-exports explicitly:
  // adding the const to scaffold-data.ts alone leaves it `undefined` at the
  // import site, with no build error to say so.
  SENSITIVE_WARNING_PROSE,
  // spec-542 ac-1: the code-grounding header line, consumed by the same MCP
  // header formatter. Named here for the same reason stated just above — and
  // that reason was verified rather than trusted: CODE_GROUNDING_HEADER_PROSE
  // is present in the built dist/index.d.ts.
  CODE_GROUNDING_HEADER_PROSE,
  GET_PROMPT_PROSE,
  // spec-510 t-3: the one-line stand-in for guidance already shown this session.
  cadencePointer,
  // spec-538 dec-12 A: the stand-in for guidance the seat held back for size.
  cadenceDeferPointer,
  // spec-656 dec-3: the third-person phase line on a read of a Spec's item.
  specPhaseLine,
  guidanceRecoverySlug,
  GUIDANCE_RECOVERY_TOPIC_PROSE,
  // spec-464 dec-24: the phase-gating teaching catalog (prose home, std-15).
  PHASE_GATING_CATALOG,
  // spec-589 dec-1/dec-5: the pause as an agent reads it — the header line the
  // guidance seat leads with, the workable gate's stop text, and the status
  // line's Next step. Named here for the explicit-barrel reason stated above.
  renderPausedHeaderLine,
  // spec-589 t-5 review: the same line for a caller who proceeded past the pause.
  renderPausedProceedingHeaderLine,
  // spec-589 t-9: the same grapheme-safe cut, for the UI's pause summary.
  truncateGraphemes,
  PAUSED_NEXT_ACTION,
  WORKABLE_STOP_PROSE,
  // spec-589 t-3: what spec(verb: pause | unpause | proceed) answers with.
  PAUSE_CONFIRMATION_PROSE,
  DRAFT_CONFIRMATION_PROSE,
  // spec-666 t-4: the URL line + share instruction a create confirmation ends with.
  CREATED_PAGE_PROSE,
  // spec-592 t-5: what milestone(verb: pause | unpause) answers with, and a paused read's lines.
  MILESTONE_PAUSE_PROSE,
  // spec-589 ac-18: the pause as a fact (list_docs, assess_spec) and
  // assess_spec's nudge on a move the pause holds back (and its variant for a
  // caller who proceeded), plus the list_docs marker, count and omission note.
  renderPauseFact,
  renderPausedAssessNudge,
  renderPausedProceedingAssessNudge,
  PAUSED_LIST_PROSE,
  // spec-623 dec-2: the consent handoff every propose response ends with, and the
  // one-sentence rule every description of the propose verbs carries.
  renderProposalDecisionHandoff,
  PROPOSAL_CONSENT_RULE,
  CRITERION_PROPOSAL_CONSENT_RULE,
} from './scaffold-data.js';
export type { PhaseGatingCatalog, PhaseGateGroup, PausedFacts } from './scaffold-data.js';
// spec-111 t-9 — read-only agent block, injected by buildSystemBlocks when the
// per-request readOnly flag is set. Lives in the scaffold model (b-68 dec-6),
// not as a phases/*.md file.
export { BASE_READ_ONLY } from './scaffold-data.js';
// spec-578 t-10c — the Spec-map navigation block, injected by buildSystemBlocks when the
// request's surface can navigate to Spec items (the new Spec page).
export { BASE_SPEC_MAP_NAVIGATION } from './scaffold-data.js';
// spec-150 dec-6: the clause-translator system prompt (std-15 — one home; shared by
// the server migration and spec-142's admin standards agent).
export { CLAUSE_TRANSLATOR_PROMPT, STANDARD_PLAIN_TERMS_PROMPT } from './scaffold-data.js';
export { WHATS_NEW_SYSTEM_PROMPT } from './scaffold-data.js';
// spec-143 t-4 (dec-6) — drift-agent mode block, injected by buildSystemBlocks
// when the per-request driftMode flag is set (the React UI's Drift Inbox sets
// mode "drift"). Lives in the scaffold model (one home, std-15/std-16), not as a
// phases/*.md file. Portable per std-22.
export { DRIFT_AGENT_GUIDANCE } from './scaffold-data.js';
// spec-360 t-1 (dec-1/dec-6) — scaffold-agent mode block + opening-turn seed,
// injected by buildSystemBlocks when the per-request scaffoldMode flag is set
// (the React UI's Scaffold Inspect surface sets mode "scaffold"). Lives in the
// scaffold model (one home, std-15/std-16). Portable per std-22.
export { SCAFFOLD_AGENT_GUIDANCE, SCAFFOLD_OPENING_TURN_SEED, scaffoldReviewEditSeed } from './scaffold-data.js';
// spec-482 (t-4 / t-5 / t-8) — the in-Spec agent's opening-posture composer. The
// PROSE (entry framing + five experience tiers) lives in scaffold-data.ts (std-15);
// buildSystemBlocks appends the composed block for the primary Spec agent, driven by
// the per-request creationLanding flag + the per-user mcpConnected / phaseWatermark
// signals. The signal→tier mapping is logic in system-prompt.ts.
export { toOpeningPosture } from './scaffold-data.js';
export type { OpeningTier, OpeningEntry } from './scaffold-data.js';
// spec-389 t-4 (dec-3): the shared cross-agent handoff contract (canonical map),
// injected into every scoped in-app agent so it hands off rather than overreach.
export { SHARED_HANDOFF_GUIDANCE } from './scaffold-data.js';
// spec-300 t-7 (dec-7 / dec-20 / dec-2): the in-app agent skills-awareness block
// (injected by buildSystemBlocks) + the agent-assisted SKILL.md authoring system
// prompt (dec-9). Prose has one home here (std-15).
export { SKILLS_AGENT_GUIDANCE, SKILL_AUTHOR_INSTRUCTION } from './scaffold-data.js';
// spec-300 t-15 (dec-23, std-38): the dedicated skills-agent MODE block, injected
// by buildSystemBlocks when the per-request mode is 'skills' (the Skills surface
// sets it). Distinct from SKILLS_AGENT_GUIDANCE (the cross-agent awareness block).
export { SKILLS_AGENT_MODE_GUIDANCE } from './scaffold-data.js';
// spec-389 t-5 (dec-2): the standards + issues agent mode blocks, injected by
// buildSystemBlocks when the per-request mode is standards / issues. (Per dec-1
// the scoped agents open with a static intro, not an LLM turn — no opening seed.)
export {
  STANDARDS_AGENT_GUIDANCE,
  ISSUES_AGENT_GUIDANCE,
} from './scaffold-data.js';
// spec-598: milestone guidance for agents over MCP — the generated topic, the
// footer blocks, the Spec's milestone line and the prompt view's outside-Plan line.
// Named here for the explicit-barrel reason stated at the BASE_SCAFFOLD export.
export {
  MILESTONES_TOPIC_SLUG,
  MILESTONES_TOPIC_PROSE,
  toMilestonesTopic,
  ABOUT_MILESTONE_BLOCK,
  MILESTONE_NEXT_BLOCKS,
  MILESTONE_GUIDANCE_BLOCKS,
  MILESTONE_NEXT_STEP_PROSE,
  milestoneStatusLine,
  milestoneCadencePointer,
  SPEC_IN_MILESTONE_MAX,
  renderSpecInMilestoneLine,
  MILESTONE_PROMPT_PROSE,
} from './scaffold-data.js';
export type { MilestonesTopicInput } from './scaffold-data.js';
// spec-360 t-2/t-3 (dec-5/dec-9/dec-10) — the scaffold assistant's grounding
// composer and its propose-time change validator. Pure + shared so the server
// (authoritative) and the React UI (instant feedback) agree on what the
// scaffold means and what changes are coherent.
export {
  toScaffoldGrounding,
  validateScaffoldChange,
  describeScaffoldTarget,
  encodeScaffoldProposal,
  parseScaffoldProposal,
  SCAFFOLD_PROPOSAL_MARKER,
} from './scaffold-grounding.js';
export type {
  ProposalValidation,
  ScaffoldProposal,
  ScaffoldOperation,
} from './scaffold-grounding.js';

// spec-244 (dec-5): the usage-event registry — the typed allowlist both the
// client (track()) and the server (POST /telemetry + the dec-8 back-end
// whitelist) import. The machine half of the event contract; the public event
// Standard is the human half, kept in sync by a CI parity check (t-7).
export {
  USAGE_EVENT_REGISTRY,
  isRegisteredEvent,
  getUsageEventDef,
  isFrontendEvent,
  BACKEND_EVENT_NAMES,
  sanitizeUsageProps,
} from './usage-events-registry.js';
export type {
  UsageEventDef,
  UsageEventSource,
  RegisteredEventName,
  UsagePropRule,
  UsageEventStatus,
  JourneyStage,
  JourneyStep,
  JourneyEventDef,
  ReconcileSource,
} from './usage-events-registry.js';
export {
  JOURNEY_STAGES,
  JOURNEY_EVENTS,
  REQUIRED_JOURNEY_EVENTS,
  RESERVED_ANALYTICS_PROPS,
  isReservedAnalyticsProp,
  applyEventPropRules,
  forwardableEventProps,
} from './usage-events-registry.js';
export { normalizeRouteTemplate } from './usage-route-template.js';
export { renderEventCatalogue } from './usage-events-catalogue.js';
export {
  SIGNUP_SOURCE_PARAMS,
  parseSignupSource,
  readSignupSourceFromSearch,
  isSignupSourceValue,
} from './signup-source.js';
export type { SignupSource } from './signup-source.js';
// spec-632 dec-6 / spec-635 dec-5: who an email address belongs to (internal / test /
// external). The server's SQL twin and helpers stay in services/external-users.ts.
export { classifyRecipient } from './recipient-class.js';
export type { RecipientClass } from './recipient-class.js';

// spec-260: the QA-report section-type vocabulary (qa_report / qa_report-N) —
// one grammar shared by the server write/read paths and the UI render seats.
export {
  QA_REPORT_SECTION_PREFIX,
  isQaReportSectionType,
  qaReportVersion,
} from './qa-report.js';

// spec-259 dec-5: the one canonical relative-age helper (server MCP/agent surfaces
// + UI), injectable `now` for deterministic output. Wire forms keep absolute ISO.
export { timeAgo } from './relative-time.js';
// spec-380 dec-1: the one canonical docType → ref-path-segment mapping (std-10 §2),
// imported by the UI init-prompt renderers; was byte-identical per call site.
export { docTypePath } from './doc-type-path.js';
// spec-259 dec-4: conservative display-name capitalization, render-layer only.
export { capitalizeDisplayName } from './display-name.js';
// spec-574: the one avatar rule: nominated letters (else derived initials) and an
// optional palette colour (else the neutral default).
export {
  AVATAR_COLORS,
  AVATAR_COLOR_RULE,
  AVATAR_LABEL_MAX_LENGTH,
  AVATAR_LABEL_RULE,
  AvatarColorError,
  AvatarLabelError,
  avatarColorStyle,
  avatarText,
  normalizeAvatarColor,
  normalizeAvatarLabel,
  type AvatarColor,
  type AvatarPerson,
} from './avatar.js';
// spec-566 dec-2: the superseded count's wording + the live-set rule, shared by
// the MCP coverage header and all eight React coverage surfaces so "one
// rendering decision" is one function rather than nine that agree today.
export {
  isLiveAcStatus,
  supersededCountLabel,
  supersededSuffix,
  overrideCountLabel,
  reopenCountLabel,
  coverageAnnotationLabels,
  coverageAnnotationSuffix,
  countRevisedUnproven,
  revisedCountLabel,
} from './ac-coverage.js';
export type { CoverageAnnotations } from './ac-coverage.js';
// spec-455 t-1: the board key — one manual order for every Spec on a board. The
// migration seed, the server placement write and the board UI all import it, so
// every key is computed one way.
export { boardSeedKey, compareBoardOrder, keyBelow, keyBetween, keysBetween } from './board-key.js';
// spec-455 t-4: the entities that ride the bus but never reach the activity
// timeline ("bus yes, feed no") — read by the server's activity sink and Pulse.
export { NON_TIMELINE_ENTITIES, isNonTimelineEntity } from './timeline-entities.js';
// spec-590: the milestone caps and refusal codes the server enforces and the UI maps.
export {
  MILESTONE_ARCHIVE_ROUTE_CODE,
  MILESTONE_NO_VERSIONS_CODE,
  MILESTONE_HISTORY_PAGE_SIZE_MAX,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_ORDER_MAX,
  MILESTONE_REFERENCE_KINDS,
  MILESTONE_REFERENCE_LIMITS,
  MILESTONE_SETTINGS_CLASH_CODE,
  MILESTONE_TARGET_YEAR_MAX,
  MILESTONE_TARGET_YEAR_MIN,
  MILESTONE_ASSIGNEES_MAX,
  MILESTONE_TITLE_MAX,
  MILESTONES_DISABLED_CODE,
  MILESTONES_DISABLED_MESSAGE,
  MOVE_NEEDS_REASON_CODE,
  SCOPE_REASON_EXISTS_CODE,
  TAG_MILESTONE_BOUND_CODE,
  // spec-599: the tag archive's refusal codes (spec-608 t-2 lands them for every later task).
  TAG_CARRIED_BY_SPECS_CODE,
  TAG_ARCHIVED_NAME_RESERVED_CODE,
  MILESTONE_AC_STATEMENT_MAX,
  MILESTONE_SUGGESTED_SECTIONS,
  MILESTONE_OWN_SECTION_TYPE,
  MILESTONE_SECTION_TITLE_MAX,
  // spec-591: the one stage list, the sign-off caps and refusal codes, and the archive
  // cap hoisted from its server and UI copies.
  MILESTONE_STAGES,
  milestoneStageLabel,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_EVIDENCE_SHOWN_MAX,
  MILESTONE_AC_COVERS_MAX,
  ISSUE_RESOLUTION_REASON_MAX,
  ARCHIVE_REASON_MAX_LENGTH,
  MILESTONE_DONE_CODE,
  MILESTONE_STALE_REVISION_CODE,
  MILESTONE_ARCHIVED_CODE,
  MILESTONE_PAUSE_REASON_CODE,
  MILESTONE_PAUSE_SPECS_CODE,
  MILESTONE_PAUSE_SPECS_MAX,
  MILESTONE_NOT_READY_CODE,
  REOPEN_NEEDS_REASON_CODE,
  SPEC_REOPEN_NEEDS_REASON_CODE,
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  AC_REMOVAL_NEEDS_REASON_CODE,
  AC_ALREADY_REMOVED_CODE,
  MILESTONE_NOT_STARTED_CODE,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_PEOPLE_ONLY_TEXT,
  DONE_RECORD_ROW_LABELS,
} from './milestones.js';
export type { DoneRecord, DoneRecordRowKey, DoneRecordSpec, MilestoneReferenceKind, MilestoneStage } from './milestones.js';
// spec-630: the per-Memex optional features and whether one is on.
export { MEMEX_FEATURE_DEFINITIONS, MEMEX_FEATURE_SLUGS, isFeatureOn } from './memex-features.js';
export type {
  FeatureVia,
  FirstAgentResult,
  MemexFeatureDefinition,
  MemexFeatureSlug,
  MemexFeatureState,
} from './memex-features.js';
// spec-418 / spec-590: the bound on a tag's scope and value, enforced by the server's tags service.
export { TAG_PART_MAX_LENGTH } from './tag-limits.js';
// spec-585 (dec-4): the one list of Memex's in-app Mindset agents.
export { MINDSET_AGENTS, mindsetHandleForMode, mindsetAgentByHandle } from './mindset-agents.js';
export type { MindsetAgentMode, MindsetAgentEntry } from './mindset-agents.js';

// spec-631: the facts Getting Started's install step shows.
export {
  CLAUDE_CUSTOM_CONNECTOR_URL,
  CLAUDE_DIRECTORY_URL,
  MEMEX_PROD_BASE_URL,
  claudeCodeAddCommand,
  // spec-693 dec-1: the one install command that carries a (setup) token.
  claudeCodeSetupCommand,
  claudeCodeStartCommand,
  codexStartCommand,
  codexAddCommand,
  codexConfigToml,
  cursorInstallLink,
  cursorMcpJson,
  vscodeInstallLink,
  vscodeMcpJson,
} from './mcp-install.js';
// spec-693 / spec-695: what the MCP server tells a connected agent: the Spec offer, the setup
// line, the Scaffold guidance renders, and the setup-token mint contract.
export {
  ONBOARDING_SCAFFOLD_IDS,
  SETUP_COMMAND_PATH,
  renderOnboardingFooter,
  renderOnboardingGuidance,
  setupLine,
  specOfferLine,
} from './onboarding.js';
export type { OnboardingGuidanceInput, OnboardingStage, OnboardingVariant, SetupCommandResponse } from './onboarding.js';

// spec-660: assets on a document — the vocabulary the server, MCP and the Spec page share.
export {
  ASSET_KINDS,
  ASSET_STATUSES,
  ASSET_DIAGRAM_TYPES,
  ASSET_IMAGE_TYPES,
  ASSET_DIAGRAM_MAX_BYTES,
  ASSET_IMAGE_MAX_BYTES,
  ASSET_TITLE_MAX,
  ASSET_PURPOSE_MAX,
  ASSET_URL_MAX,
  ASSET_PENDING_TTL_MS,
  ASSET_INLINE_IMAGE_BUDGET_BYTES,
  ASSET_INLINE_IMAGE_MAX_COUNT,
  ASSET_INLINE_IMAGE_MAX_BYTES,
  assetHostLabel,
  assetLinkMayNeedSignIn,
  assetHandle,
} from './assets.js';
export type { AssetKind, AssetStatus } from './assets.js';

// spec-692: the Outcome events contract (Enterprise Edition): the request and response
// shapes of /api/outcome-events, its limits and refusal reasons, a behaviour's measure,
// the hidden Outcome page's read shape and the usage events Memex forwards.
export * from './.ee/outcomes/index.js';
