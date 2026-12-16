// spec-631: the things Getting Started asks of the server.

import { SETUP_COMMAND_PATH, type SetupCommandResponse } from '@memex/shared';
import { BASE_URL, fetchOnce, requireTenantBase } from './http';

export async function fetchAgentConnection(): Promise<boolean> {
  const res = await fetchOnce(`${BASE_URL}/me/agent-connection`);
  if (!res.ok) throw new Error(`agent connection read failed: ${res.status}`);
  const body = (await res.json()) as { connected?: boolean };
  return body.connected === true;
}

export type SetupEmailResult = 'sent' | 'limited' | 'failed';

/** spec-693 dec-6: the email carries the setup steps and the phrases; there is no goal to send. */
export async function emailSetupSteps(): Promise<SetupEmailResult> {
  try {
    const res = await fetchOnce(`${requireTenantBase()}/home/setup-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (res.ok) return 'sent';
    return res.status === 429 ? 'limited' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * spec-693 dec-1: mints a setup token and returns the Claude Code one-paste command that
 * carries it. Called only when the person clicks Copy, never on page load; each call replaces
 * the person's previous unused token on the server.
 */
export async function fetchSetupCommand(): Promise<SetupCommandResponse> {
  // SETUP_COMMAND_PATH is written from the origin (`/api/...`); BASE_URL already ends in /api.
  const res = await fetchOnce(`${BASE_URL}${SETUP_COMMAND_PATH.replace(/^\/api/, '')}`, { method: 'POST' });
  if (!res.ok) throw new Error(`setup command failed: ${res.status}`);
  const body = (await res.json()) as Partial<SetupCommandResponse>;
  if (typeof body.command !== 'string' || body.command.length === 0) {
    throw new Error('setup command failed: no command in the response');
  }
  return body as SetupCommandResponse;
}
