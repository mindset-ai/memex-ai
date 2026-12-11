// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (dec-2, dec-5; ac-8, ac-11, ac-20, ac-22) — one Outcome's measured numbers,
// read once and shown twice:
//   - readOutcomePage builds the OutcomePageRead the hidden page renders
//     (routes/.ee/outcomes/page-read.ts serves it);
//   - outcomeMeasuresView is get({ ref: '…/milestones/ms-N', view: 'measures' }), the same
//     read in words for an agent, so an agent and the page never disagree about a count
//     (ac-8). A view on the existing `get` tool, never a tool of its own [per std-54].
// It also words a measure's DEFINITION for the existing milestone reads (measureLine), so an
// agent reading a milestone AC sees that it is measured and how, read-only.
//
// MEMBERS ONLY (dec-2). Counts, event counts, the daily series, last event times, event keys
// and refusals go only to a caller who passes canWriteMemex, whatever the Memex's
// visibility. A reader of a public Memex who is not a member gets the behaviour's words and
// its target and window, never an event key or a number (ac-11). The MCP surface passes its
// own check (ToolCtx.isMemberOf, which carries the OAuth token's Org scope); elsewhere the
// plain membership predicate decides. Every failure to decide is "not a member".
//
// Every number here comes from t-2's stored counts (counts.ts), never from raw events.
// This module imports nothing from the milestone read handlers, which import it.

import { and, asc, eq, isNotNull } from "drizzle-orm";
import {
  OUTCOME_PAGE_RECENT_REFUSALS_MAX,
  type BehaviourMeasure,
  type OutcomePageBehaviour,
  type OutcomePageRead,
} from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { milestoneAcs } from "../../../db/schema.js";
import { canWriteMemex } from "../../../mcp/auth.js";
import { buildChildRef } from "../../../mcp/refs.js";
import { boundRenderedList } from "../../../mcp/response-budget.js";
import { readMeasuredBehaviours, readOutcomeHealth } from "./counts.js";
import { measureOf } from "./measure.js";
import { resolveRefArg, type ReadView, type ToolCtx } from "../../../agent/handlers/tool-contract.js";

// ── the read ─────────────────────────────────────────────────────────────────────────

/**
 * The hidden page's read for one Outcome: its measured behaviours in criterion order, each
 * with its count of people and of events in the window, target, daily series and last event
 * time, and the health line. The caller has already decided the reader may see it.
 */
export async function readOutcomePage(
  memexId: string,
  outcome: { id: string; handle: string; title: string },
  opts: { now?: Date } = {},
): Promise<OutcomePageRead> {
  const behaviours = await readMeasuredBehaviours(memexId, outcome.id, opts);
  const health = await readOutcomeHealth(memexId, behaviours, { now: opts.now, recentRefusals: OUTCOME_PAGE_RECENT_REFUSALS_MAX });
  return { outcome: { handle: outcome.handle, title: outcome.title }, behaviours, health };
}

/** Each measured criterion of one Outcome, by seq: the measure's definition only, no numbers. */
export async function readMeasureDefinitions(memexId: string, outcomeId: string): Promise<Map<number, BehaviourMeasure>> {
  const rows = await runWithMemexId(memexId, async () =>
    db
      .select({
        seq: milestoneAcs.seq,
        measureEventKey: milestoneAcs.measureEventKey,
        measureTarget: milestoneAcs.measureTarget,
        measureWindowDays: milestoneAcs.measureWindowDays,
        measureChangedByName: milestoneAcs.measureChangedByName,
        measureChangedAt: milestoneAcs.measureChangedAt,
        measureChangeReason: milestoneAcs.measureChangeReason,
      })
      .from(milestoneAcs)
      .where(
        and(
          eq(milestoneAcs.memexId, memexId),
          eq(milestoneAcs.milestoneId, outcomeId),
          eq(milestoneAcs.status, "active"),
          isNotNull(milestoneAcs.measureEventKey),
        ),
      )
      .orderBy(asc(milestoneAcs.seq)),
  );
  const out = new Map<number, BehaviourMeasure>();
  for (const r of rows) {
    const m = measureOf(r);
    if (m) out.set(r.seq, m);
  }
  return out;
}

/**
 * Whether the caller may see measured data in this Memex (dec-2): a member, by the
 * surface's own check where it gives one, else the membership predicate. Fails closed.
 */
export async function callerSeesMeasuredData(ctx: Pick<ToolCtx, "userId" | "isMemberOf">, memexId: string): Promise<boolean> {
  try {
    if (ctx.isMemberOf) return await ctx.isMemberOf(memexId);
    if (!ctx.userId) return false;
    return await canWriteMemex(ctx.userId, memexId);
  } catch {
    return false;
  }
}

// ── words ────────────────────────────────────────────────────────────────────────────

/** Free text on one line, so a statement or a reason can never fake a line of the reply. */
const oneLine = (text: string) => text.replace(/[\r\n]+/g, " ").replace(/"/g, "'");
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const minute = (iso: string) => `${iso.slice(0, 16)}Z`;
const daysText = (n: number) => plural(n, "day", "days");

/**
 * A measure's definition on one line, for the milestone reads. A member reads the event
 * key; anyone else reads only the target and window (dec-2: event names are members-only).
 */
export function measureLine(measure: BehaviourMeasure, member: boolean): string {
  const what = `target ${plural(measure.target, "person", "people")} in ${daysText(measure.windowDays)}`;
  const changed =
    member && measure.changedAt
      ? ` · last set ${minute(measure.changedAt)} by ${measure.changedByName ?? "someone"}${measure.changeReason ? `: "${oneLine(measure.changeReason)}"` : ""}`
      : "";
  return member ? `Measure: event ${measure.eventKey} · ${what}${changed}` : `Measure: ${what} (its event and counts are shown to members only)`;
}

/** The same definition in short, for one line of a milestone's AC list. */
export function measureBrief(measure: BehaviourMeasure, member: boolean): string {
  const what = `target ${plural(measure.target, "person", "people")} in ${daysText(measure.windowDays)}`;
  return member ? `measured: ${measure.eventKey}, ${what}` : `measured: ${what}`;
}

/** "12 people · 15 events": the count beside the events behind it (ac-22). */
export function peopleAndEvents(count: number, eventCount: number): string {
  return `${plural(count, "person", "people")} · ${plural(eventCount, "event", "events")}`;
}

function behaviourLines(acRef: string, b: OutcomePageBehaviour): string[] {
  const head = `- ref: ${acRef} "${oneLine(b.statement)}" · event ${b.eventKey}`;
  if (b.count === null) {
    return [`${head} · No events yet · target ${plural(b.target, "person", "people")} in ${daysText(b.windowDays)}`];
  }
  const pct = Math.round((b.count / b.target) * 100);
  const last = b.lastEventAt ? ` · last event ${minute(b.lastEventAt)}` : "";
  const days = b.dailySeries.filter((p) => p.count > 0 || p.eventCount > 0);
  const series =
    days.length === 0
      ? `  by day: no events in the last ${daysText(b.dailySeries.length)}`
      : `  by day (people/events; the other days of the last ${daysText(b.dailySeries.length)} had none): ${days.map((p) => `${p.day} ${p.count}/${p.eventCount}`).join(", ")}`;
  return [
    `${head} · ${peopleAndEvents(b.count, b.eventCount ?? 0)} in the last ${daysText(b.windowDays)} · target ${plural(b.target, "person", "people")} (${pct}%)${last}`,
    series,
  ];
}

function healthLines(health: OutcomePageRead["health"]): string[] {
  return [
    `Health: ${health.lastEventAt ? `last event received ${minute(health.lastEventAt)}` : "no event received yet"} · ${plural(health.refusalsLast24h, "event", "events")} refused in the last 24 hours (this Memex).`,
    ...(health.recentRefusals.length > 0 ? [`Recent refusals (newest first, one line per hour, key, reason and event):`] : []),
    ...health.recentRefusals.map(
      (r) =>
        `- ${r.hour.slice(0, 13)}:00Z · ${r.reason}${r.eventKey ? ` · event ${r.eventKey}` : ""} · key ${r.keyPrefix} · ${plural(r.count, "event", "events")}, last ${minute(r.lastSeenAt)}${r.sampleDetail ? ` · e.g. ${oneLine(r.sampleDetail)}` : ""}`,
    ),
  ];
}

/** get on a milestone ref, view "measures": the Outcome's measured numbers, members only. */
export const outcomeMeasuresView: ReadView = {
  async handler(input, ctx) {
    const ref = input.ref as string;
    // The ref resolver applies the read gate and the Milestones switch, and answers an
    // archived Outcome with its archive stub; this view reads live Outcomes only.
    const resolved = await resolveRefArg(ctx, ref);
    const head = [`ref: ${ref}`];
    if (!(await callerSeesMeasuredData(ctx, resolved.memexId))) {
      return [...head, "Measured numbers, event keys and refusals are shown to members of this Memex only."].join("\n");
    }
    const read = await readOutcomePage(resolved.memexId, { id: resolved.doc.id, handle: resolved.doc.handle, title: "" });
    const outcomeDoc = { docType: "milestone" as const, handle: resolved.doc.handle };
    if (read.behaviours.length === 0) {
      return [
        ...head,
        `No behaviour on ${resolved.doc.handle} has a measure yet. Set one with milestone({ verb: 'measure', ref: '<its AC ref>', eventKey, target, windowDays }).`,
        ...healthLines(read.health),
      ].join("\n");
    }
    const lead = [
      ...head,
      `Measured behaviours of ${resolved.doc.handle} (${read.behaviours.length}, in criterion order). Each count is the distinct people who sent the event in the window ending today (UTC), beside the events they sent; the target is on people. It is not one group followed from step to step.`,
    ];
    const body = read.behaviours.flatMap((b) => behaviourLines(buildChildRef(resolved.slugs, outcomeDoc, { type: "acs", seq: b.seq }), b));
    const tail = healthLines(read.health);
    const reserved = [...lead, ...tail].join("\n").length + 120;
    const { kept, omitted } = boundRenderedList(body, { reservedChars: reserved });
    const more = omitted > 0 ? [`… ${omitted} more lines not shown; read one behaviour with get({ ref: '<its AC ref>' }).`] : [];
    return [...lead, ...kept, ...more, ...tail].join("\n");
  },
};
