// spec-631: the two things Home asks of the server.

import type { HomeGoalId } from '@memex/shared';
import { BASE_URL, fetchOnce, requireTenantBase } from './http';

export async function fetchAgentConnection(): Promise<boolean> {
  const res = await fetchOnce(`${BASE_URL}/me/agent-connection`);
  if (!res.ok) throw new Error(`agent connection read failed: ${res.status}`);
  const body = (await res.json()) as { connected?: boolean };
  return body.connected === true;
}

export type SetupEmailResult = 'sent' | 'limited' | 'failed';

/** Sends only the goal's id. Words typed under "Something else" stay in the browser. */
export async function emailSetupSteps(goal: HomeGoalId | null): Promise<SetupEmailResult> {
  try {
    const res = await fetchOnce(`${requireTenantBase()}/home/setup-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal }),
    });
    if (res.ok) return 'sent';
    return res.status === 429 ? 'limited' : 'failed';
  } catch {
    return 'failed';
  }
}
