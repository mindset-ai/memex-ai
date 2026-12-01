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
