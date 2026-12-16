// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — sending keys for Outcome events (dec-6, ac-4). A sending key is a row of
// memex_emission_keys with kind 'outcome_events': the same `mxk_` shape, the same SHA-256
// at rest, the same display prefix, the same soft revoke. Only the kind differs, and each
// route accepts its own kind only: /api/outcome-events refuses a test-result key here, and
// /api/test-events refuses an Outcome events key (routes/test-events.ts).
//
// A member creates one (shown once), lists the ones they made (an administrator lists
// all), and revokes their own (an administrator revokes any), exactly as for emission keys.

import {
  displayPrefix,
  listEmissionKeysForMemex,
  listEmissionKeysForOwner,
  mintEmissionKey,
  revokeEmissionKey,
  verifyEmissionKey,
  type MintedEmissionKey,
} from "../../emission-keys.js";
import type { Mutated } from "../../mutate.js";
import type { MemexEmissionKey } from "../../../db/schema.js";
import { OUTCOME_EVENTS_KEY_KIND } from "@memex/shared";

export type OutcomeSendingKey = MemexEmissionKey & { kind: typeof OUTCOME_EVENTS_KEY_KIND };

/** Create an Outcome events sending key. The raw key is in the result, and nowhere else, ever. */
export function mintOutcomeSendingKey(
  memexId: string,
  name: string,
  createdByUserId: string,
): Promise<Mutated<MintedEmissionKey>> {
  return mintEmissionKey(memexId, name, createdByUserId, OUTCOME_EVENTS_KEY_KIND);
}

/** The Memex's Outcome events keys: every one for an administrator, else the caller's own. */
export function listOutcomeSendingKeys(
  memexId: string,
  opts: { ownerUserId?: string } = {},
): Promise<MemexEmissionKey[]> {
  return opts.ownerUserId
    ? listEmissionKeysForOwner(memexId, opts.ownerUserId, OUTCOME_EVENTS_KEY_KIND)
    : listEmissionKeysForMemex(memexId, OUTCOME_EVENTS_KEY_KIND);
}

/**
 * Revoke one of the Memex's Outcome events keys (soft: the row stays). `ownerUserId`
 * limits it to a key that member made. null when no such key is in reach, which the route
 * answers as not-found whatever the reason [per std-7].
 */
export function revokeOutcomeSendingKey(
  keyId: string,
  memexId: string,
  opts: { ownerUserId?: string } = {},
): Promise<Mutated<MemexEmissionKey | null>> {
  return revokeEmissionKey(keyId, memexId, { ...opts, kind: OUTCOME_EVENTS_KEY_KIND });
}

export type SendingKeyCheck =
  | { ok: true; key: OutcomeSendingKey }
  | { ok: false; reason: "unknown_key" | "wrong_key_kind"; keyPrefix: string | null };

/**
 * Check a bearer key for the Outcome events route. A key that is missing, unknown, revoked
 * or expired is `unknown_key`; a live key of another kind is `wrong_key_kind` (its prefix
 * is returned for the log, never the key).
 */
export async function checkOutcomeSendingKey(raw: string): Promise<SendingKeyCheck> {
  if (!raw) return { ok: false, reason: "unknown_key", keyPrefix: null };
  const key = await verifyEmissionKey(raw);
  if (!key) return { ok: false, reason: "unknown_key", keyPrefix: null };
  if (key.kind !== OUTCOME_EVENTS_KEY_KIND) {
    return { ok: false, reason: "wrong_key_kind", keyPrefix: displayPrefix(raw) };
  }
  return { ok: true, key: key as OutcomeSendingKey };
}
