// spec-page redesign — what the page knows about work happening right now.
//
// Everything here is read from data Memex already records, never simulated: the Spec's
// activity log (whose `channel` says whether a change came through the coding agent's
// MCP connection, the in-app assistant, or a person in the web app), and the tasks'
// start and finish times. Nothing pulses unless the agent has really changed something
// recently.
import { useEffect, useState } from 'react';
import { fetchSpecActivity, type SpecActivityRow } from '../api/insights';
import type { SpecViewModel } from '../spec-map/specViewModel';

/** A change made by an agent: the coding agent over MCP, or the in-app assistant. */
export function isAgentChannel(channel: string | null): boolean {
  return channel === 'mcp' || channel === 'in_app_agent';
}

/** How recently the agent must have changed something for the Spec to read as being
 *  built right now. */
export const BUILDING_WINDOW_MS = 15 * 60_000;

/** The Spec's activity, newest first. Re-read a second after the Spec changes, however
 *  many changes land together (std-39: one bounded read, never a poll). */
export function useSpecActivity(model: SpecViewModel): SpecActivityRow[] | null {
  const [rows, setRows] = useState<SpecActivityRow[] | null>(null);
  const handle = model.doc.handle;
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      fetchSpecActivity(handle, { limit: 30 })
        .then((r) => live && setRows(r.rows))
        .catch((err) => {
          console.error('[spec-page] could not read the activity', err);
          if (live) setRows((prev) => prev ?? []);
        });
    }, 1000);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [handle, model]);
  return rows;
}

/** The current time, ticking every `everyMs`, so "3 min ago" stays true without any
 *  network traffic. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

export function timeAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return '';
  const ms = now - new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export type LiveStatus =
  | { kind: 'building'; task: string | null; lastAt: string }
  | { kind: 'quiet'; lastAt: string }
  | { kind: 'not-started' };

/** Whether the agent is building this Spec now, has gone quiet, or has not started.
 *  Only meaningful while the Spec is in Build or Verify. */
export function liveStatus(model: SpecViewModel, rows: SpecActivityRow[] | null, now: number): LiveStatus | null {
  const phase = model.doc.status;
  if (phase !== 'build' && phase !== 'verify') return null;
  if (rows === null) return null;
  const last = rows.find((r) => isAgentChannel(r.channel));
  if (!last) return { kind: 'not-started' };
  if (now - new Date(last.at).getTime() > BUILDING_WINDOW_MS) return { kind: 'quiet', lastAt: last.at };
  const doing = model.tasks.find((t) => t.status === 'in_progress');
  return { kind: 'building', task: doing ? `t-${doing.seq}` : null, lastAt: last.at };
}
