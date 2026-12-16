// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 — Outcomes: the HTTP routes. Two routers belong here, each written by its own
// task (packages/server/src/__regression__/.ee/outcomes/OWNERSHIP.md):
//   the events router     POST /api/outcome-events and /batch, mounted flat (t-2)
//   the page-read router  the members-only read for the hidden Outcome page, mounted
//                         under the Memex's own path (t-4)
//
// This file is a placeholder and stays empty: app.ts imports each router by its own path.
export {};
