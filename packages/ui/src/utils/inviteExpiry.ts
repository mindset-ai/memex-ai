// spec-664 (ac-14) — how long an invite link has left, as the invite dialog and the
// Invites tab both show it.
//
// Rounded UP, to the whole day while a day or more is left and to the whole hour below
// that. Rounding down made a freshly minted 7-day link read "expires in 6d": a few
// milliseconds had passed between minting and rendering. A link with any part of a day
// left still works on that day, so the larger figure is also the honest one.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function inviteExpiresIn(expiresAt: string | Date, now: number = Date.now()): string {
  const ms = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return 'expired';
  if (ms > DAY_MS) return `expires in ${Math.ceil(ms / DAY_MS)}d`;
  return `expires in ${Math.max(1, Math.ceil(ms / HOUR_MS))}h`;
}
