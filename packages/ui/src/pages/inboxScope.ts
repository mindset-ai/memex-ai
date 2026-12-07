// spec-648 (ac-3, ac-6): whose items the Inbox shows, read from the URL so a view is
// shareable and survives a reload. The Inbox's header toggle writes `?scope=`, and the
// Drift and Issues tabs read it here, so the toggle and the list can never disagree.

export type InboxScope = 'me' | 'everyone';

/**
 * `?scope=me|everyone` when present. Absent, the Inbox defaults to the viewer's own
 * items — EXCEPT a link to one drift item (`?drift=`) or one document's drift
 * (`?doc=`, the per-Standard badge and the Trails links), which opens on Everyone:
 * the item it points at may be someone else's, and a link must never land on a list
 * that hides its target.
 */
export function inboxScopeOf(params: URLSearchParams): InboxScope {
  const raw = params.get('scope');
  if (raw === 'everyone') return 'everyone';
  if (raw === 'me') return 'me';
  return params.has('doc') || params.has('drift') ? 'everyone' : 'me';
}

/**
 * spec-669 dec-8 (ac-20): the Drift tab opens on what is there. With no `?scope=`, it
 * opens on Assigned to me only when the viewer has at least one drift item of their own,
 * and otherwise on Everyone. A link to one item or one document opens on Everyone, as
 * `inboxScopeOf` does. `null` while the viewer's count is not known yet, so the tab
 * waits rather than opening on a view it would then leave.
 */
export function driftScopeOf(params: URLSearchParams, ownDrift: number | null): InboxScope | null {
  const raw = params.get('scope');
  if (raw === 'everyone' || raw === 'me') return raw;
  if (params.has('doc') || params.has('drift')) return 'everyone';
  if (ownDrift === null) return null;
  return ownDrift > 0 ? 'me' : 'everyone';
}
