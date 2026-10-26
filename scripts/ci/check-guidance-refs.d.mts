// Types for check-guidance-refs.mjs (spec-598 dec-7). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** The manifest fields the check reads (a ToolManifestEntry satisfies it). */
export interface GuidanceManifestEntry {
  readonly name: string;
  readonly verbs: Readonly<Record<string, unknown>>;
  readonly verbArg?: string;
  readonly guidanceTopic?: string;
}

/** The @memex/shared exports the check reads (the module itself satisfies it). */
export interface GuidanceShared {
  readonly BASE_SCAFFOLD: { readonly phases: ReadonlyArray<{ readonly phase: string }> };
  readonly guidanceRecoverySlug: (phase: never) => string;
  readonly MILESTONES_TOPIC_SLUG: string;
  readonly MILESTONE_STAGES: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  readonly MILESTONE_GUIDANCE_BLOCKS: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  readonly MILESTONE_NEXT_STEP_PROSE: Readonly<Record<string, string>>;
  readonly MILESTONE_PROMPT_PROSE: { readonly notInPlan: (handle: string, stageLabel: string, nextStep: string) => string };
  readonly toMilestonesTopic: (input: { verbs: readonly string[]; views: readonly string[] }) => string;
  readonly milestoneCadencePointer: () => string;
  readonly renderSpecInMilestoneLine: (handle: string, stageLabel: string, msRef: string) => string;
}

export interface GuidanceScan {
  readonly problems: string[];
  readonly calls: number;
  readonly topics: number;
}

/** Every call and topic one text names, checked against the manifest and the topics. */
export declare function scanGuidanceText(
  where: string,
  text: string,
  input: { manifest: readonly GuidanceManifestEntry[]; topics: ReadonlySet<string> },
): GuidanceScan;

/** The topics get_information serves: the guidance JSON slugs plus the generated ones. */
export declare function knownTopics(input: { shared: GuidanceShared; topicFiles: readonly string[] }): Set<string>;

/** Every text the check reads, with where it comes from, and any opted-in topic that does not exist. */
export declare function guidanceSources(input: {
  shared: GuidanceShared;
  manifest: readonly GuidanceManifestEntry[];
  instructions: string;
  topics: ReadonlySet<string>;
  readTopicFile: (slug: string) => string;
}): { sources: Array<{ where: string; text: string }>; missing: string[] };

/** The whole check. */
export declare function findGuidanceRefProblems(input: {
  shared: GuidanceShared;
  manifest: readonly GuidanceManifestEntry[];
  instructions: string;
  topicFiles: readonly string[];
  readTopicFile: (slug: string) => string;
}): GuidanceScan & { readonly sources: number };

/** MEMEX_AGENT_INSTRUCTIONS's value, read from tools.ts's source. */
export declare function readInstructions(source: string): string;

/** The guidance JSON slugs in `guidanceDir`. */
export declare function guidanceTopicFiles(guidanceDir: string): string[];
