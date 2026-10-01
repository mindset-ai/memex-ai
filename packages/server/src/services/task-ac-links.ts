// spec-579 — which acceptance criteria a task serves (task_satisfies_ac).
//
// Before this Spec the only writer was issue→task conversion (services/issues.ts);
// a task created through create_task or the web had no link, and agents wrote
// "Verifies: ac-N" into prose no machine read. This module is the explicit path:
//
//   resolveServedAcIds — validate canonical AC refs against the task's own Spec, in one
//                        query, BEFORE any write (std-53). Only active ACs of that Spec
//                        are linkable (dec-3); an unknown ref and another Spec's ref get
//                        the same wording, so a refusal reveals nothing about other Specs.
//   replaceServedAcs   — inside the caller's transaction, make the task's set exactly
//                        the given one (dec-2: the field replaces, [] clears).
//   servedAcHandles    — the resulting set as ac-N handles, for the response echo.
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { acs, taskSatisfiesAc, tasks } from "../db/schema.js";
import { ValidationError } from "../types/errors.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Resolve `refs` (canonical AC refs, `<specRef>/acs/ac-N`) to AC ids on the Spec at
 * `specRef` / `docId`. Throws one ValidationError naming every refused ref and why;
 * returns ids in the order given, without duplicates.
 */
export async function resolveServedAcIds(
  memexId: string,
  docId: string,
  specRef: string,
  refs: string[],
): Promise<string[]> {
  const prefix = `${specRef}/acs/ac-`;
  const seqByRef = new Map<string, number>();
  const problems: string[] = [];
  for (const ref of refs) {
    const seq = ref.startsWith(prefix) ? Number(ref.slice(prefix.length)) : NaN;
    if (Number.isInteger(seq) && seq > 0) seqByRef.set(ref, seq);
    else problems.push(`${ref}: not found on this spec`);
  }
  const seqs = [...new Set(seqByRef.values())];
  const rows =
    seqs.length === 0
      ? []
      : await db
          .select({ id: acs.id, seq: acs.seq, status: acs.status })
          .from(acs)
          .where(and(eq(acs.memexId, memexId), eq(acs.briefId, docId), inArray(acs.seq, seqs)));
  const bySeq = new Map(rows.map((r) => [r.seq, r]));
  const ids: string[] = [];
  for (const [ref, seq] of seqByRef) {
    const row = bySeq.get(seq);
    if (!row) problems.push(`${ref}: not found on this spec`);
    else if (row.status !== "active") problems.push(`${ref}: not active (${row.status})`);
    else if (!ids.includes(row.id)) ids.push(row.id);
  }
  if (problems.length > 0) {
    throw new ValidationError(
      `servesAcs refused — nothing was written. A task can only serve this spec's active acceptance criteria:\n` +
        problems.map((p) => `  - ${p}`).join("\n"),
    );
  }
  return ids;
}

/** Make `taskId`'s served set exactly `acIds`, inside the caller's transaction. */
export async function replaceServedAcs(tx: Tx, taskId: string, acIds: string[]): Promise<void> {
  await tx.delete(taskSatisfiesAc).where(eq(taskSatisfiesAc.taskId, taskId));
  if (acIds.length > 0) {
    await tx.insert(taskSatisfiesAc).values(acIds.map((acId) => ({ taskId, acId })));
  }
}

/** The task's served set as `ac-N` handles, ordered by seq. */
export async function servedAcHandles(taskId: string): Promise<string[]> {
  const rows = await db
    .select({ seq: acs.seq })
    .from(taskSatisfiesAc)
    .innerJoin(acs, eq(acs.id, taskSatisfiesAc.acId))
    .where(eq(taskSatisfiesAc.taskId, taskId))
    .orderBy(asc(acs.seq));
  return rows.map((r) => `ac-${r.seq}`);
}

/** One response line describing the task's served set. */
export function servesLine(handles: string[]): string {
  return handles.length > 0 ? `serves ${handles.join(", ")}` : "serves no acceptance criterion";
}

/**
 * Every task of the Spec at `docId` → the ACs it serves (ids + seqs, by seq), in ONE
 * query for the whole Spec (std-39). Tasks with no link are absent from the map.
 */
export async function servedAcsByTask(
  memexId: string,
  docId: string,
): Promise<Map<string, { ids: string[]; seqs: number[] }>> {
  const rows = await db
    .select({ taskId: taskSatisfiesAc.taskId, acId: acs.id, seq: acs.seq })
    .from(taskSatisfiesAc)
    .innerJoin(acs, eq(acs.id, taskSatisfiesAc.acId))
    .where(and(eq(acs.memexId, memexId), eq(acs.briefId, docId)))
    .orderBy(asc(acs.seq));
  const out = new Map<string, { ids: string[]; seqs: number[] }>();
  for (const r of rows) {
    const entry = out.get(r.taskId) ?? { ids: [], seqs: [] };
    entry.ids.push(r.acId);
    entry.seqs.push(r.seq);
    out.set(r.taskId, entry);
  }
  return out;
}

/** Each of `acIds` → the tasks serving it (ids + seqs, by seq), in ONE query. ACs no task serves are absent. */
export async function servingTasksByAc(
  acIds: string[],
): Promise<Map<string, { ids: string[]; seqs: number[] }>> {
  if (acIds.length === 0) return new Map();
  const rows = await db
    .select({ acId: taskSatisfiesAc.acId, taskId: tasks.id, seq: tasks.seq })
    .from(taskSatisfiesAc)
    .innerJoin(tasks, eq(tasks.id, taskSatisfiesAc.taskId))
    .where(inArray(taskSatisfiesAc.acId, acIds))
    .orderBy(asc(tasks.seq));
  const out = new Map<string, { ids: string[]; seqs: number[] }>();
  for (const r of rows) {
    const entry = out.get(r.acId) ?? { ids: [], seqs: [] };
    entry.ids.push(r.taskId);
    entry.seqs.push(r.seq);
    out.set(r.acId, entry);
  }
  return out;
}

/** Whether the Spec has any active AC a task could serve (one bounded query). */
export async function specHasActiveAcs(memexId: string, docId: string): Promise<boolean> {
  const rows = await db
    .select({ id: acs.id })
    .from(acs)
    .where(and(eq(acs.memexId, memexId), eq(acs.briefId, docId), eq(acs.status, "active")))
    .limit(1);
  return rows.length > 0;
}
