// Types for check-test-event-latest-reads.mjs (spec-676 ac-5). See workspace-alloc.d.mts
// for why the implementation is an untyped `.mjs` and this declaration exists.

/** Every read of `test_event_latest` in non-test server source, as `file#function`. */
export declare const KNOWN_READERS: readonly string[];

/**
 * Every read of `test_event_latest` in non-test server source under `root`, with a finding
 * for each one that returns per-test rows scoped by `memex_id` only, each one missing from
 * `known`, and each entry of `known` that was not found.
 */
export declare function findTenantWideTestReads(
  root: string,
  known?: readonly string[],
): { scanned: number; readers: string[]; findings: string[] };
