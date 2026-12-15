// spec-695 dec-4: "Offer to plan features as Specs", for this person in every Memex. Saved on
// the server, and read by their agent when it next connects.

import { useState } from 'react';
import { setSpecOfferApi } from '../api/auth';
import { useAuth } from './AuthContext';

const LABEL = 'Offer to plan features as Specs';

export function SpecOfferSwitch() {
  const { session, token, updateSession } = useAuth();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Absent on a session cached before this shipped: nothing true to show yet.
  if (session?.specOffer === undefined) return null;
  const on = session.specOffer;

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      updateSession(await setSpecOfferApi(token ?? null, !on));
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-6 flex items-center justify-between gap-6 rounded-lg border border-edge bg-card p-3" data-testid="spec-offer">
      <div className="min-w-0 text-sm">
        <span className="font-medium text-primary">{LABEL}</span>
        <span className="block text-secondary">
          When you ask your agent for a feature with no Spec, it offers to plan one first. This applies to you, in
          every Memex, from your agent's next session.
        </span>
        {failed && (
          <span role="alert" className="block text-status-danger-text">
            We couldn't save that. Try again.
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={LABEL}
        aria-busy={saving}
        aria-disabled={saving || undefined}
        onClick={() => void toggle()}
        data-testid="spec-offer-switch"
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent aria-disabled:cursor-wait aria-disabled:opacity-50 ${
          on ? 'bg-accent' : 'bg-muted'
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
            on ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}
