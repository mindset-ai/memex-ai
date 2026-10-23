// spec-591 t-11 — one sign-off act in flight: a second click while it is sending sends
// nothing (the REST client never retries a write either, c-27), and a refusal is kept as
// the server said it (messageOf) for the dialog to announce. `refused` lets a dialog take
// a refusal over itself (Convert to task turning into the Done dialog); it returns true
// when it did, and the generic message is then not shown.

import { useState } from 'react';
import { messageOf } from '../messageOf';

export interface Sending {
  saving: boolean;
  serverError: string | null;
  clearError: () => void;
  /** The reply, or null when it was refused (or another send is in flight). */
  send: <T>(act: () => Promise<T>, failed: string, refused?: (err: unknown) => boolean) => Promise<T | null>;
}

export function useSending(): Sending {
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const send = async <T>(act: () => Promise<T>, failed: string, refused?: (err: unknown) => boolean) => {
    if (saving) return null;
    setSaving(true);
    setServerError(null);
    try {
      return await act();
    } catch (err) {
      if (!refused?.(err)) setServerError(messageOf(err, failed));
      return null;
    } finally {
      setSaving(false);
    }
  };

  return { saving, serverError, clearError: () => setServerError(null), send };
}
