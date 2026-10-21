// spec-582 dec-1 (C) — the journey-state client renames at the boundary. The server
// keeps the wire field `milestones` (so an open tab on the previous bundle keeps
// working); fetchJourneyStateApi hands the UI the internal shape, where the same
// values live under `journeyMilestones` and no `milestones` key survives.
//
//   ac-6 — wire `milestones` → internal `journeyMilestones`, preview and non-preview.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { fetchJourneyStateApi } from './journey';

const AC6 = 'mindset-prod/memex-building-itself/specs/spec-582/acs/ac-6';

const WIRE_MILESTONES = {
  identityConfirmed: true,
  mcpConnected: true,
  mcpToolCalled: false,
  hasSpec: true,
  hasResolvedDecision: false,
  hasAc: true,
  acVerified: false,
  planGrounded: true,
};

function wireBody(preview: boolean) {
  return {
    milestones: { ...WIRE_MILESTONES },
    roleCoords: { dev: 0.6, design: 0.2, pm: 0.2 },
    currentStepId: preview ? 'first-spec' : 'connect-agent',
    steps: [
      { id: 'identity', attained: true },
      { id: 'connect-agent', attained: true },
    ],
    preview,
    canPreview: preview,
  };
}

function stubFetchJson(body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => body,
  } as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('spec-582 — fetchJourneyStateApi maps wire milestones → journeyMilestones', () => {
  it.each([
    { label: 'non-preview', previewStep: undefined, preview: false },
    { label: 'preview', previewStep: 'first-spec', preview: true },
  ])('$label: journeyMilestones carries the wire values and no milestones key (ac-6)', async ({ previewStep, preview }) => {
    tagAc(AC6);
    const body = wireBody(preview);
    const fetchMock = stubFetchJson(body);

    const state = await fetchJourneyStateApi(previewStep);

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('/me/journey-state');
    if (previewStep) expect(url).toContain(`?preview=${previewStep}`);
    else expect(url).not.toContain('?preview=');

    expect(state.journeyMilestones).toEqual(WIRE_MILESTONES);
    expect('milestones' in state).toBe(false);
    // Every other wire field passes through unchanged.
    expect(state.roleCoords).toEqual(body.roleCoords);
    expect(state.currentStepId).toBe(body.currentStepId);
    expect(state.steps).toEqual(body.steps);
    expect(state.preview).toBe(preview);
    expect(state.canPreview).toBe(preview);
    // The mapping builds a new object; the parsed wire body is left untouched.
    expect(state).not.toBe(body);
    expect(body.milestones).toEqual(WIRE_MILESTONES);
    expect('journeyMilestones' in body).toBe(false);
  });
});
