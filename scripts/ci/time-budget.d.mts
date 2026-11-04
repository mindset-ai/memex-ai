// Types for time-budget.mjs (spec-616 t-11). See workspace-alloc.d.mts for why the
// implementation is an untyped `.mjs` and this declaration exists.

/** The annotation line for a job that took `elapsedS` against `budgetS`. */
export declare function budgetVerdict(input: { label: string; budgetS: number; elapsedS: number }): {
  over: boolean;
  line: string;
};
