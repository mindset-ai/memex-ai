<!--
  Cross-phase agent-facing prompts for the doc-27 code-grounding self-classification.
  Loaded once at module init by `services/phase-assessment.ts` via the shared
  `parsePhaseDescriptions` helper. Section keys are `## <key>` where key is one of:
    - prompt
    - nudge:not_applicable
    - nudge:verified
    - nudge:not_verified
  Bodies are trimmed by the parser, so leading/trailing blank lines inside a
  section are fine.
-->

## prompt

Is this Spec's scope code-touching (does any resolved decision name code shape — files, symbols, schema, routes)? If yes and the resolved decisions have been checked against current source, call ground_spec, which records who grounded the Spec and when, then move it with spec update: ground_spec, one assess_spec, spec update is the whole move, with no second assess_spec call. Pass `codeGrounding` to assess_spec only for a Spec that is not grounded: `not_applicable` when no resolved decision names code, or `not_verified` to move on without checking the source.

## nudge:not_applicable

Spec classified as not code-touching; no grounding check applied.

## nudge:verified

Code-grounding affirmed by agent.

## nudge:not_verified

⚠ No code-grounding on this Spec. If you're driving from a coding agent, walk the resolved decisions against current source before transitioning. The transition remains available, but grounding first is recommended: an ungrounded decision becomes the foundation once tasks form.

<!--
  spec-409: the human→agent grounding HANDOFF ("ground this Spec in the code,
  then call ground_spec") + the late-specify timing guidance live in the
  Specify Prompt Button (`plan-handoff` in packages/shared/src/scaffold-data.ts,
  STEP 2), NOT here — that is the surface a user copies into their coding agent.
  Keeping a second copy here would be the spec-33/dec-4 duplication. This file
  stays scoped to the assess_spec self-classification nudges above.
-->

