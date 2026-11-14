// Types for test-events-integrity.mjs (spec-622 review round 2, R1/R3). The implementation is
// plain, dependency-free ESM so the maintenance script can run it under bare node; this
// declaration lets the server (src/services/test-events-partition-state.ts) import it typed.

export function normalizeExpr(text: string | null | undefined): string;

export const EXPECTED: Readonly<{
  defaults: Readonly<Record<string, string>>;
  parentConstraints: readonly string[];
  expressionIndexes: Readonly<Record<string, string>>;
  partitionSchema: string;
}>;

/** One catalogue query; $1 = maintenance role name, $2 = parent regclass. Returns column `facts` (JSON text). */
export const INTEGRITY_SQL: string;

export interface IntegrityVerdict {
  clean: boolean;
  /** Sorted `kind:name` strings, identifiers only. */
  findings: string[];
}

export function evaluateIntegrity(facts: unknown): IntegrityVerdict;

/** $1 = maintenance role name, $2 = parent regclass. Rows: { schema, name, bytes }. */
export const ORPHANS_SQL: string;

export interface OrphanRow {
  schema: string;
  name: string;
  bytes: number;
}

export function dayStartFromName(name: string): number | null;

export function classifyOrphans<T extends { name: string }>(
  rows: readonly T[] | null | undefined,
  cutoffMs: number,
): { droppable: T[]; insideWindow: T[]; undatable: T[] };
