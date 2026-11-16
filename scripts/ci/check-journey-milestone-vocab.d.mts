// Types for check-journey-milestone-vocab.mjs (spec-582). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** One file to scan: a repo-relative path (forward slashes) and its contents. */
export interface VocabFile {
  path: string;
  text: string;
}

/** One journey-sense bare milestone, with the spelling it should take. */
export interface VocabViolation {
  path: string;
  /** 1-based line of the match's first character. */
  line: number;
  /** The offending text, whitespace removed (a multi-line chain reads as one token). */
  found: string;
  /** The journeyMilestone spelling to use instead. */
  suggestion: string;
  /** Which rule fired: a journey-key access or banned identifier (repo-wide), or a bare word under a journey path. */
  rule: 'journey-key' | 'identifier' | 'journey-path';
}

/** One exempt span: blanked before the rules run, in `path` (or everywhere). */
export interface ExemptSpan {
  path?: RegExp;
  pattern: RegExp;
  why: string;
}

/** The eight onboarding-journey step-completion keys. */
export declare const JOURNEY_KEYS: readonly string[];
/** The paths where any bare `milestone` / `milestones` is the journey sense. */
export declare const JOURNEY_PATHS: readonly RegExp[];
/** Files never scanned (migrations, the email family, the event registry, the guard itself). */
export declare const EXCLUDED_PATHS: readonly RegExp[];
/** The named exceptions, by path + pattern. */
export declare const EXEMPT_SPANS: readonly ExemptSpan[];

/** Is `path` one the journey-path bare-word rule governs? */
export declare function isJourneyPath(path: string): boolean;

/** Every violation in `files`. Pure: reads only what it is given. */
export declare function scan(files: readonly VocabFile[]): VocabViolation[];

/** The tracked text files under `packages/` of the checkout at `root` (shells out to `git ls-files`). */
export declare function readRepoFiles(root: string): VocabFile[];

/** The report printed by the CLI for a scan result. */
export declare function summarize(violations: readonly VocabViolation[]): string;
