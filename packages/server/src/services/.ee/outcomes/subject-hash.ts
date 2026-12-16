// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-3 (dec-7) — the subject Memex sends for one of its own people: a keyed hash
// of the user id, never the id itself, an email address or a name.
//
// HMAC-SHA256 with a secret hash key (OUTCOME_EVENTS_SUBJECT_HASH_KEY, held in Secret
// Manager and distinct from the sending key). Keyed, so nobody holding the Outcomes store
// can recompute a subject from a user id they already know; deterministic, so the same
// person is one subject on every step and on every run of the replay, which is what makes
// a distinct count of subjects a count of people. Rotating the key starts every person
// again as a new subject, so it is not rotated casually.
//
// The 64 hex characters fit OUTCOME_EVENT_SUBJECT_MAX and OUTCOME_EVENT_TOKEN_PATTERN.

import { createHmac } from "node:crypto";

/** The subject for one user: lower-case hex HMAC-SHA256 of the user id under `hashKey`. */
export function outcomeSubjectHash(userId: string, hashKey: string): string {
  if (!hashKey) throw new Error("outcomeSubjectHash: an empty hash key would not hide the user id");
  return createHmac("sha256", hashKey).update(userId, "utf8").digest("hex");
}
