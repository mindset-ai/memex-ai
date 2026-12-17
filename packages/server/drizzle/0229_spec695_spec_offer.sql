-- spec-695 t-2 (dec-4; ac-13): a person's choice for "Offer to plan features as Specs".
--
-- WHAT THIS ADDS
--   users.spec_offer  boolean, nullable, no default. NULL = the person has not chosen, so the
--                     default applies: on for people on the new experience, off for accounts
--                     that predate it (services/new-experience.ts specOfferOn). Keeping "not
--                     chosen" apart from "off" is what lets the default for existing accounts
--                     change later without overriding anyone. Nothing is backfilled.
--
-- ── LOCKS AND COST [per std-39] ─────────────────────────────────────────────────────────
-- ADD COLUMN of a nullable column with no default is catalogue-only on pg11+: no rewrite,
-- no scan. ACCESS EXCLUSIVE on `users` for the catalogue write only (milliseconds), under
-- lock_timeout so a busy table fails the deploy fast instead of queueing sign-ins behind it.
-- No index: it is only ever read off a user row fetched by primary key.
--
-- RLS [per std-36]: unchanged. users is not a tenant table.
--
-- Revert: drizzle/reverts/0229_spec695_spec_offer.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS spec_offer boolean;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
