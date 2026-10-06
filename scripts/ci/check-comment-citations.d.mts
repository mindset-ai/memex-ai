// Types for check-comment-citations.mjs (spec-581). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** One reasoned exception: a citation that is known to dangle, and why. */
export interface AllowEntry {
  file: string;
  cited: string;
  reason?: string;
}

export interface CitationScan {
  /** Human-readable findings; empty means every citation resolved. */
  findings: string[];
  /** How many citations the scan checked. Zero is itself a finding. */
  checked: number;
}

export declare const ALLOW_LIST_FILE: string;
export declare const EXTERNAL_NAMES: ReadonlySet<string>;

/** Every unresolved citation under `root`. `files` defaults to `git ls-files`,
 *  `allowList` to the checked-in allow-list file. */
export declare function findDanglingCitations(
  root: string,
  options?: { files?: readonly string[]; allowList?: readonly unknown[] },
): CitationScan;

/** The report printed by the CLI for a scan result. */
export declare function summarize(result: CitationScan): string;
