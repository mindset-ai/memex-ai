// The usage-event registry (spec-244 dec-5) — the single source of truth for
// every product-engagement event the platform may emit.
//
// This is the MACHINE contract: the typed allowlist that BOTH the client (track())
// and the server (the POST /telemetry allowlist + the dec-8 back-end whitelist)
// import. A typo is a compile error against `RegisteredEventName`; an unregistered
// name is rejected server-side. The public event STANDARD (authored once the
// capability is in production, dec-5) is the human contract that mirrors this list;
// a CI parity check (t-7) keeps the two from drifting.
//
// Adding an event is a one-line change here plus either a track() call (front-end)
// or a whitelist tuple (back-end) — the symmetry that lets a future session fill
// funnel gaps without re-plumbing (spec-244 §Design).
//
// RULES for every entry (enforced by description + review, see the Standard):
//   - No PII, no content, no keystrokes. Props carry IDs / enums / counts only.
//   - `source: 'frontend'`  → fired by a client track() call; reaches the server
//                             via POST /telemetry.
//   - `source: 'backend'`   → a whitelisted mutate() outcome ({entity, action});
//                             mirrored into usage_events by the bus subscriber.
//     Back-end names are EXACTLY `${entity}.${action}` so the whitelist mapping
//     is unambiguous (t-3).

import { isSignupSourceValue } from "./signup-source.js";
import { normalizeRouteTemplate } from "./usage-route-template.js";

export type UsageEventSource = "frontend" | "backend";

export interface UsageEventDef {
  /** Canonical event name, dot-namespaced (e.g. 'spec.create_clicked'). */
  readonly name: string;
  /** Plain-English description of what the event means and when it fires. */
  readonly description: string;
  /** Where the event is born. */
  readonly source: UsageEventSource;
  /**
   * How a back-end event reaches usage_events (ignored for front-end events):
   *  - 'bus' (default) — a whitelisted mutate() ChangeEvent the back-end sink
   *    mirrors. Its name is EXACTLY `${entity}.${action}` so the dec-8 whitelist
   *    maps 1:1, and it carries a real memex_id.
   *  - 'direct' (spec-297 dec-1) — a DIRECT recordUsageEvent() call, NOT on the
   *    bus, for user-scoped funnel events that are not mutations and have no Memex
   *    by nature (account.created, mcp.connected, mcp.tool_called for the
   *    Memex-agnostic tools). These are registered here for the source-of-truth +
   *    Standard parity, but deliberately EXCLUDED from BACKEND_EVENT_NAMES so the
   *    bus whitelist stays precise (a name no mutate() emits would be a dead entry).
   */
  readonly delivery?: "bus" | "direct";
  /**
   * The only properties this event may carry, with the rule each value must meet
   * (spec-632). Anything else is dropped at the writer. Declare `{}` for none.
   */
  readonly props: Readonly<Record<string, UsagePropRule>>;
  /** Properties kept in usage_events for our own reports but never forwarded. */
  readonly internalProps?: readonly string[];
  /** Lifecycle. Parked and retired events stay readable; defaults to active. */
  readonly status?: UsageEventStatus;
  /** Where this event sits in the new-user journey, when it does. */
  readonly journey?: JourneyStep;
}

/**
 * How one property value is checked: a kind, or the exact values allowed.
 * `campaign_label` is a signup-link campaign value, checked by the same rule that
 * admitted it at signup (isSignupSourceValue, spec-632 dec-3), so it is never cut
 * down further on its way to analytics (spec-38).
 */
export type UsagePropRule =
  | "text"
  | "token"
  | "campaign_label"
  | "uuid"
  | "number"
  | "boolean"
  | "route"
  | "ref"
  | readonly string[];

export type UsageEventStatus = "active" | "parked" | "retired";

export const JOURNEY_STAGES = [
  "arrive",
  "signup",
  "verify",
  "setup",
  "land",
  "session",
  "explore",
  "home",
  "return",
  "connect",
  "value",
  "product",
  "team",
] as const;
export type JourneyStage = (typeof JOURNEY_STAGES)[number];

/** The product record a required event is checked against. */
export type ReconcileSource =
  | "users"
  | "users_verified"
  | "verification_tokens"
  | "user_attributions"
  | "setup_records"
  | "returning_users"
  | "oauth_codes"
  | "mcp_sessions"
  | "mcp_tool_calls"
  | "documents"
  | "documents_mcp"
  | "documents_manual"
  | "ac_verified"
  | "memex_features"
  | "invite_tokens";

export interface JourneyStep {
  readonly stage: JourneyStage;
  /** The step in plain words, as the journey map shows it. */
  readonly step: string;
  /** Required events count towards coverage and baseline checks. */
  readonly required: boolean;
  /** The product record to compare with, or null when none exists. */
  readonly reconcile: ReconcileSource | null;
  /** Set when only some users can reach the step, e.g. a tracked link. */
  readonly condition?: string;
  /** The Spec that delivers the call site, when not yet built here. */
  readonly deliveredBy?: string;
}

// The v1 floor (spec-244 §Design — a floor, not a ceiling). Sharpened during build
// and grown by future sessions against the real value paths.
export const USAGE_EVENT_REGISTRY = [
  // ── Front-end interactions (track()) ────────────────────────────────────────
  {
    name: "spec.create_clicked",
    description: "The 'New spec' CTA was clicked. props.surface names the click site.",
    source: "frontend",
    props: { surface: "token" },
  },
  {
    name: "cta.clicked",
    description: "A tracked primary CTA was clicked. props.id names which CTA.",
    source: "frontend",
    props: { id: "token", count: "number" },
    status: "retired",
  },
  {
    name: "nav.route_changed",
    description:
      "The in-app route template changed. props.route is the route TEMPLATE only — never the query string or concrete ids.",
    source: "frontend",
    props: { route: "route" },
    journey: { stage: "explore", step: "Page viewed", required: true, reconcile: null },
  },
  {
    name: "speccy.opened",
    description: "The Speccy companion panel was opened.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "speccy.message_sent",
    description:
      "A message was sent to the Speccy companion. props.wordCount only — never the message text.",
    source: "frontend",
    props: { wordCount: "number" },
    status: "retired",
  },
  {
    name: "home_canvas.step_shown",
    description:
      "A Home Canvas onboarding journey step became the active card (spec-303/305). props.step is the step id (low-cardinality enum). Recorded via POST /api/me/journey-event, not /telemetry.",
    source: "frontend",
    props: { step: "token" },
    status: "parked",
  },
  {
    name: "home_canvas.cta_clicked",
    description:
      "A Home Canvas journey step's CTA was clicked. props.step is the step id; props.cta is the CTA discriminator from the v3 onboarding enum (spec-372 dec-6 Layer C): copy_install | copy_create_prompt | copy_explore_prompt | docs_link | connect_target | create_method | starting_point | copy_prompt (plus the pre-existing submit_identity | create_spec | open_specs). Recorded via POST /api/me/journey-event. The click is the INTENT signal; the step's OUTCOME stays its own server-side event (std-35 cl-12).",
    source: "frontend",
    props: { step: "token", cta: "token" },
    status: "parked",
  },
  {
    name: "home_canvas.persona_selected",
    description:
      "The user confirmed their persona on the Home onboarding identity step (spec-372 dec-6 Layer C). props.persona is the RESOLVED persona label/enum (e.g. Builder | Designer | Product lead | Full stack generalist | a combo) — never the raw triangle coordinates. props.step is 'identity'. Recorded via POST /api/me/journey-event. Drives the builder/non-builder branch and the identity-step success signal.",
    source: "frontend",
    props: { step: "token", persona: "text" },
    status: "parked",
  },
  {
    name: "signup.form_viewed",
    description:
      "A visitor saw the signup form, pre-authentication (the funnel head). Recorded IDENTIFIER-LESS via the anonymous telemetry ingress (POST /api/telemetry) under legitimate interest — no consent, no visitor_id, no session; pure volume (spec-367, reversing spec-254 dec-4). DNT is not honoured; the settings opt-out still applies. The identified seam is account.created.",
    source: "frontend",
    props: { method: "token" },
    journey: { stage: "arrive", step: "Signup page viewed", required: true, reconcile: null },
  },
  {
    name: "signup.cta_clicked",
    description:
      "A visitor clicked the primary signup CTA on the signup view (funnel step between form_viewed and account.created). Recorded IDENTIFIER-LESS via the anonymous telemetry ingress (POST /api/telemetry) under legitimate interest — no consent, no visitor_id, no session; pure volume (spec-367). DNT not honoured; settings opt-out applies. props.method is the auth method enum.",
    source: "frontend",
    props: { method: "token" },
    journey: { stage: "signup", step: "Signup started", required: true, reconcile: null },
  },
  // ── Onboarding-wizard funnel (spec-502 t-6, std-35) ─────────────────────────
  // The value-first Explore → agent-connect wizard, one event per step, so the
  // whole path reads as a funnel per cohort (spec-205). Its OWN `wizard.*`
  // namespace, distinct from the parked Home-journey `home_canvas.*`/`onboarding.*`
  // surfaces (spec-324's guard reserves `onboarding.*` for the Home journey). The
  // HEADLINE metric is reached-connect → connected (ac-5/ac-10): wizard.reached_connect
  // here, then the back-end mcp.connected / mcp.tool_called seam. Ids/enums only.
  {
    name: "wizard.explore_viewed",
    description:
      "The Explore companion was shown over the featured demo Memex (wizard step 0). props.memexId is the featured Memex being explored (opaque UUID). The funnel head for the wizard.",
    source: "frontend",
    props: { memexId: "uuid" },
    internalProps: ["memexId"],
  },
  {
    name: "wizard.create_cta_clicked",
    description:
      "The standing 'Create your own Memex' CTA in the Explore companion was clicked — the intent to leave the demo and start the wizard.",
    source: "frontend",
    props: {},
  },
  {
    name: "wizard.memex_named",
    description:
      "The user submitted the wizard's name-it step (the single memex-name field; no org step, dec-3). No name text is sent — a bool/enum only signal that the step completed.",
    source: "frontend",
    props: {},
  },
  {
    name: "wizard.demo_viewed",
    description:
      "The wizard's console-demo step (typed 'create a spec for …') was shown — the value beat before the connect ask.",
    source: "frontend",
    props: {},
  },
  {
    name: "wizard.reached_connect",
    description:
      "The user reached the wizard's agent-connect step (the hard gate). The denominator for the headline reached-connect → connected conversion (ac-5); pairs with the back-end mcp.connected / mcp.tool_called seam.",
    source: "frontend",
    props: { deferred: "boolean" },
  },
  {
    name: "wizard.welcome_viewed",
    description:
      "The centered first-landing welcome card was shown over the featured demo Memex (spec-508 Part 3). Fired once per mount, ahead of wizard.explore_viewed — it sits before the companion in the funnel. No props.",
    source: "frontend",
    props: {},
  },
  {
    name: "wizard.welcome_ok",
    description:
      "The user dismissed the centered welcome card (OK / Esc / backdrop, spec-508 Part 3), morphing it into the Explore companion. The welcome→companion conversion; a completion signal only, no props.",
    source: "frontend",
    props: {},
  },
  // ── Front-end engagement interactions (track(), spec-336 follow-on) ──────────
  // Pure UI taps the server never sees — board navigation, search, voice, filters.
  // Server OUTCOMES (spec/decision/task created, phase advanced) stay back-end
  // (Recipe B above); these capture only the interaction/intent (std-35 cl-1).
  {
    name: "auth.login_started",
    description:
      "A sign-in attempt was initiated from the login screen. props.method is the auth method enum (google | password | magic_link). Pre-auth, so fired via trackAnonymous() on the visitor_id; completion stays the server-side account/session outcome.",
    source: "frontend",
    props: { method: "token" },
    journey: { stage: "signup", step: "Sign-in method started", required: true, reconcile: null },
  },
  {
    name: "spec.card_opened",
    description:
      "A spec card on the board was opened. props.specSeq (the spec's handle ordinal — the 'spec#'), props.phase (phase enum), props.assigned (bool), props.assignedUserId (opaque user UUID — never a name/email).",
    source: "frontend",
    props: { specSeq: "number", phase: "token", assigned: "boolean", assignedUserId: "uuid" },
    internalProps: ["assignedUserId"],
  },
  {
    name: "spec.tab_viewed",
    description:
      "A content sub-tab in the spec detail view was selected (which parts of a spec people read). props.tab is the sub-tab enum (narrative | comments | decisions | work | qa-report); props.phase is the phase view it was selected under (specify | build | verify | done).",
    source: "frontend",
    props: { tab: "token", phase: "token" },
  },
  {
    name: "spec.landing_shown",
    description:
      "The post-creation Spec landing screen was shown — the user arrived on a newly-created Spec via the creation flow's land-on-your-Spec hop (spec-482). Fires at most once per Spec landing. props.phase is the Spec phase enum (specify | build | verify | done); props.mcpConnected (bool) is whether the user reads as MCP-connected (the dec-5 observed-traffic milestone, milestones.mcpToolCalled) at landing. Counts / enums / bools only — never content.",
    source: "frontend",
    props: { phase: "token", mcpConnected: "boolean" },
  },
  {
    name: "agent.run_finished",
    description:
      "An in-app Mindset agent finished one run (spec-585). props.mode is the agent mode enum (spec | creation | drift | scaffold | standards | issues | skills); props.agent is its Mindset handle; props.toolCalls (int) the page-tool calls in the run; props.durationMs (int); props.outcome is ok | aborted | error. Inference cost is NOT here — it is metered by Mindset's OTEL export. Counts / enums only — never message text.",
    source: "frontend",
    props: {
      mode: "token",
      agent: "token",
      toolCalls: "number",
      durationMs: "number",
      outcome: ["ok", "aborted", "error"],
    },
  },
  {
    name: "board.phase_drag",
    description:
      "A spec card was dragged to a different phase column on the board (the interaction). props.from / props.to are phase enums. The OUTCOME stays document.status_changed (back-end); this captures the drag intent (std-35 cl-1).",
    source: "frontend",
    props: { from: "token", to: "token" },
  },
  {
    name: "board.reorder_drag",
    description:
      "A spec card was placed in the Memex's one board order from the board (spec-455): dropped onto a slot between cards, or moved with its menu's Move to top / Move up / Move down. Records the INTENT: on a cross-column drop it fires before the phase move runs, so it fires even when the phase move is then refused (the done-gate) and nothing is placed. props.phase is the phase enum of the column; props.crossColumn (bool) is true when the same drop also changed phase (board.phase_drag fires alongside); props.anchor is how it was placed (after | before | top — top only from Move to top); props.via is drag | menu. Never a position, key or handle. The OUTCOME is the spec_placement bus event, which stays off the timeline.",
    source: "frontend",
    props: { phase: "token", crossColumn: "boolean", anchor: "token", via: "token" },
  },
  {
    name: "board.tag_filter_applied",
    description:
      "The board tag filter selection changed. props.filterCount is the number of active tag filters (count only — never the tag values).",
    source: "frontend",
    props: { filterCount: "number" },
  },
  {
    name: "search.opened",
    description:
      "The ⌘K command palette was opened. props.trigger is how it was opened (hotkey | button).",
    source: "frontend",
    props: { trigger: "token" },
  },
  {
    name: "search.query_submitted",
    description:
      "A query produced results in the command palette. props.queryLength (character count only — never the query text), props.hasResults (bool).",
    source: "frontend",
    props: { queryLength: "number", hasResults: "boolean" },
  },
  {
    name: "search.result_selected",
    description:
      "A result was chosen in the command palette. props.lane (jumpTo | assigned | content), props.resultKind (entity kind enum), props.resultIndex (position).",
    source: "frontend",
    props: { lane: "token", resultKind: "token", resultIndex: "number" },
  },
  {
    name: "comments.filter_changed",
    description:
      "A comments filter was changed. props.authorFilter / props.statusFilter are the selected filter enums.",
    source: "frontend",
    props: { authorFilter: "token", statusFilter: "token" },
  },
  {
    name: "whatsnew.opened",
    description:
      "The What's New feed was opened. props.unreadCount is the number of unread items at open (count only).",
    source: "frontend",
    props: { unreadCount: "number" },
  },
  {
    name: "workspace.switched",
    description:
      "The user switched the active Memex via the workspace switcher. props.memexId is the target Memex UUID (id only).",
    source: "frontend",
    props: { memexId: "uuid" },
    internalProps: ["memexId"],
  },
  {
    name: "home.landing_routed",
    description:
      "The app router (RootRedirect) decided a user's first-load landing from a read-only onboarding-state check (spec-421 dec-5). props.destination is where they were sent (home | specs); props.graduated (bool) is whether the onboarding journey was graduated. Lets us measure whether routing graduated users straight to their Specs board lifts engagement. Advisory (never throws into routing).",
    source: "frontend",
    props: { destination: "token", graduated: "boolean" },
    journey: { stage: "land", step: "First landing", required: true, reconcile: null },
  },
  // ── New-home build-prompt hero funnel (spec-470 dec-8) ──────────────────────
  // The Lovable-style "What do you want to build?" hero shown at /home to
  // spec-less users. Two intent events bracket the hero→dialog handoff; the
  // confirmed OUTCOME stays the existing back-end document.created (spec_index),
  // and spec.create_clicked{surface:'home_hero'} fires at the handoff itself.
  {
    name: "home.build_prompt_shown",
    description:
      "The new-home build-prompt hero was rendered for a spec-less user (spec-470). Fires at most once per mount (the activation-funnel denominator). No content props — counts only.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "home.build_prompt_submitted",
    description:
      "The user submitted a sentence from the new-home build-prompt hero (spec-470), handing off to the create-spec dialog. Fires on submit. No content props — never the typed text; counts only.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  // ── New-home import hero funnel (spec-473 dec-2) ────────────────────────────
  // spec-473 pivots the /home hero from the free-text idea prompt to an IMPORT
  // challenge ("give us your markdown, we'll make it a real Spec"): the user
  // pastes or uploads an existing document, and the agent restructures it into a
  // structured Spec. These two intent events replace build_prompt_* for this
  // surface; the confirmed OUTCOME stays document.created, and
  // spec.create_clicked{surface:'home_hero'} still fires at the handoff.
  {
    name: "home.import_shown",
    description:
      "The new-home import hero (spec-473) was rendered for a spec-less user. Fires at most once per mount (the activation-funnel denominator). No content props — counts only.",
    source: "frontend",
    props: {},
    status: "parked",
  },
  {
    name: "home.import_submitted",
    description:
      "The user handed a document to the new-home import hero (spec-473), handing off to the create-spec dialog. Fires on submit. props.method ('paste' | 'file') — how the document was provided; a low-cardinality enum, never the document text.",
    source: "frontend",
    props: { method: "token" },
    status: "parked",
  },
  // ── Intro video (spec-444, retired as a gate by spec-507) ───────────────────
  // The intro video (WelcomePage). spec-507 removed the first-run gate, so these
  // now measure DELIBERATE watches: the only way onto the page is the "Watch intro
  // video" entry in the account menu. Volume dropped sharply at that deploy — that
  // is the gate going away, not a broken pipe (std-35 cl-21). Front-end lifecycle
  // signals fired via useTelemetry().track() from the tenant-scoped /telemetry
  // ingress, so they carry the real actor_user_id. Each fires AT MOST ONCE per view
  // (ref-guarded — replay/seek/pause never re-fire). Props are IDs + counts only
  // (std-35 cl-5): a stable video_id plus playback position / duration / percent
  // (all NaN-guarded numbers, never content).
  {
    name: "onboarding.video_started",
    description:
      "The intro video began playing (WelcomePage, opt-in from the account menu since spec-507). Fires at most once per view on the first play/playing event. props.video_id (stable video slug), props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only.",
    source: "frontend",
    props: { position_seconds: "number", duration_seconds: "number", percent_watched: "number", video_id: "token" },
  },
  {
    name: "onboarding.video_completed",
    description:
      "The intro video reached its end (WelcomePage 'ended'). Fires at most once per view. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only. The success signal for a watch.",
    source: "frontend",
    props: { position_seconds: "number", duration_seconds: "number", percent_watched: "number", video_id: "token" },
  },
  {
    name: "onboarding.video_skipped",
    description:
      "The viewer started the intro video and left the page before it ended (WelcomePage 'Back to Memex' or unmount). Since spec-507 there is no skip link or dismiss button, so this means abandonment mid-watch, not a declined interstitial. Fires at most once per view, only after playback started and only when the video has not completed. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only.",
    source: "frontend",
    props: { position_seconds: "number", duration_seconds: "number", percent_watched: "number", video_id: "token" },
  },
  {
    name: "onboarding.video_call_cta_shown",
    description:
      "The 'book a call' line on the intro video revealed once the viewer crossed 75% of the video, or it ended (WelcomePage, spec-460 dec-7). Fires at most once per view. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched — counts only.",
    source: "frontend",
    props: { position_seconds: "number", duration_seconds: "number", percent_watched: "number", video_id: "token" },
  },
  {
    name: "onboarding.video_call_cta_clicked",
    description:
      "The viewer clicked the revealed 'book a 30-minute call' link on the intro video (WelcomePage, spec-460), opening the /book-a-call alias in a new tab. props.video_id + playback counts only.",
    source: "frontend",
    props: { position_seconds: "number", duration_seconds: "number", percent_watched: "number", video_id: "token" },
  },
  {
    name: "getting_started.card_shown",
    description:
      "The Getting Started sidebar card became visible for the first time this session (AppShell, spec-460). Fires at most once per session. No content props — counts only. Retired by spec-634 issue-9: the card was removed for everyone.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "getting_started.app_row_clicked",
    description:
      "The user clicked the 'Get the desktop app' row in the Getting Started card (spec-460), opening the /download page. Counts only. Retired by spec-634 issue-6: the app no longer offers the desktop download.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "getting_started.call_row_clicked",
    description:
      "The user clicked the 'Book a 30-min call' row in the Getting Started card (spec-460), opening the /book-a-call alias. Counts only. Retired by spec-634 issue-9: the card was removed for everyone.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "getting_started.call_row_dismissed",
    description:
      "The user dismissed the 'Book a 30-min call' row (× ) in the Getting Started card (spec-460). Counts only. Retired by spec-634 issue-9: the card was removed for everyone.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "getting_started.card_dismissed",
    description:
      "The user dismissed the whole Getting Started card (card-level ×) (spec-460). Counts only. Retired by spec-634 issue-9: the card was removed for everyone.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "getting_started.app_row_retired",
    description:
      "The desktop-app row retired itself because the user's MCP is connected (spec-434 milestone observed, spec-460). Fires at most once per session. Counts only. Retired by spec-634 issue-6 with the row it described.",
    source: "frontend",
    props: {},
    status: "retired",
  },
  {
    name: "new_design.toggled",
    description:
      "The user turned the new design on or off (spec-578 dec-11). props.state ('on' | 'off') is the NEW state; props.surface names where it was changed ('profile'). Nothing else — adoption and turn-back counts only.",
    source: "frontend",
    props: { state: "token", surface: "token" },
  },
  // ── Milestones (spec-590, std-35 Recipe A) ──────────────────────────────────
  // The UI interactions around a milestone. Each records the INTENT only; the
  // confirmed outcomes are the back-end milestone.* events below (or, for order
  // and membership, the spec_placement / milestone.spec_joined bus events, which
  // are deliberately not whitelisted). Never a title, handle, tag value, key,
  // position or free text.
  {
    name: "settings.milestones_toggled",
    description:
      "An org admin flipped the Milestones switch in Memex settings (spec-590). props.on (bool) is the NEW state. Nothing else — adoption and turn-off counts only.",
    source: "frontend",
    props: { on: "boolean" },
  },
  {
    name: "milestone.prompt_copied",
    description:
      "The milestone page's 'Find and draft the Specs' Prompt Button (std-23) copied its line (spec-590, spec-697). No props — never the prompt text, the milestone's ref or its tag.",
    source: "frontend",
    props: {},
  },
  {
    name: "milestone.spec_added",
    description:
      "A Spec was added to a milestone from the milestone page's Spec search (spec-590): Add for a Spec in no milestone, or Move here (with a reason) for a Spec in another milestone. props.via is search | move_here. Records the intent; the outcome is the tag write's milestone.spec_joined bus event. Never the Spec's handle, the search text or the reason.",
    source: "frontend",
    props: { via: "token" },
  },
  {
    name: "milestone.order_drag",
    description:
      "A Spec was moved in the milestone page's Order of work (spec-590): dragged, or moved with its menu's Move to top / Move up / Move down, which make the same write. Records the intent; the outcome is the spec_placement bus event, which stays off the timeline. No props — never a position, key or handle.",
    source: "frontend",
    props: {},
  },
  {
    name: "milestones.rerank_drag",
    description:
      "A milestone was re-ranked on the Milestones page (spec-590): dragged, or moved with its row menu's Move to top / Move up / Move down, which make the same write. Records the intent; the outcome is milestone.ranked. No props — never a position, key or handle.",
    source: "frontend",
    props: {},
  },
  // spec-591: the sign-off intents. As above, each records the INTENT only; the stage
  // moves' outcomes are the back-end milestone.signed_off / done / reopened events.
  // Props are enums and bools: never a handle, a statement, a reason or an exception.
  {
    name: "milestone.guide_opened",
    description:
      "The 'How milestones work' guide was opened from its button beside the milestone page's stage bar (spec-591 dec-3; it opens only from that button). props.stage is plan | in_progress | sign_off | done, the milestone's stage when it was opened. Nothing else.",
    source: "frontend",
    props: { stage: "token" },
  },
  {
    name: "milestone.ac_accepted",
    description:
      "A milestone AC was accepted on the milestone page at sign-off (spec-591 dec-7), people only. props.with_exception (bool) is whether it was accepted with an exception. Records the intent; never the AC's statement, the exception or the note.",
    source: "frontend",
    props: { with_exception: "boolean" },
  },
  {
    name: "milestone.leftover_settled",
    description:
      "A leftover was settled from the milestone's Sign off view (spec-591 dec-12): a Spec marked won't do or moved to another milestone, or an issue closed won't fix or converted to a task or a new Spec. props.kind is wont_do | move | wont_fix | task | spec. Records the intent; never a handle, a title, the destination or the reason.",
    source: "frontend",
    props: { kind: "token" },
  },
  // ── Back-end outcomes (whitelisted mutate() events, dec-8) ───────────────────
  // Name is EXACTLY `${entity}.${action}` so the t-3 whitelist maps 1:1.
  {
    name: "document.created",
    description:
      "A document (spec / standard / free-doc) was created. The confirmed outcome behind spec.create_clicked.",
    source: "backend",
    props: { doc_id: "uuid", doc_type: "token", spec_index: "number", source: "token" },
    internalProps: ["doc_id"],
    journey: { stage: "value", step: "First Spec", required: true, reconcile: "documents" },
  },
  {
    name: "document.status_changed",
    description:
      "A document advanced to a new phase. props.from / props.to carry the phase handles (e.g. specify → build).",
    source: "backend",
    props: { doc_id: "uuid", doc_type: "token", from: "token", to: "token" },
    internalProps: ["doc_id"],
  },
  {
    name: "conversation_message.created",
    description: "A message was added to an in-app agent conversation.",
    source: "backend",
    props: { doc_id: "uuid", doc_type: "token", role: "token" },
    internalProps: ["doc_id"],
  },
  {
    name: "task.created",
    description:
      "A task was created on a Spec (funnel stage 7). Already on the bus from the task service ({entity:'task',action:'created'}); whitelisted here so it mirrors into usage_events (spec-297).",
    source: "backend",
    props: { doc_id: "uuid", doc_type: "token" },
    internalProps: ["doc_id"],
  },
  {
    name: "decision.resolved",
    description:
      "A decision was resolved (funnel stage 6). A DISTINCT bus action emitted by resolveDecision alongside the generic 'updated', so the funnel step is unambiguous (spec-297 dec-2).",
    source: "backend",
    props: { doc_id: "uuid", doc_type: "token" },
    internalProps: ["doc_id"],
  },
  {
    name: "ac.created",
    description:
      "An acceptance criterion was created on a Spec. Already on the bus from createAc ({entity:'ac',action:'created'}); whitelisted here so it mirrors into usage_events as the SUCCESS signal for the Home onboarding 'add-ac' step (spec-372 dec-6 Layer B — success rate = ac.created ÷ home_canvas.step_shown{step:add-ac}).",
    source: "backend",
    props: { doc_id: "uuid", doc_type: "token", kind: "token" },
    internalProps: ["doc_id"],
  },
  // spec-590: the milestone adoption outcomes. Each name is EXACTLY the milestone
  // service's bus `${entity}.${action}` (std-35 cl-9); a server test drives the real
  // emits through the sink to prove it. The sink forwards the bus payload through
  // sanitizeUsageProps, so the payloads stay ids and counts (milestone/created
  // carries joinedSpecCount, never the joined Specs' handles).
  {
    name: "milestone.created",
    description:
      "A milestone was created (spec-590), binding a new or an existing tag in the milestone tag group. The confirmed outcome of the New milestone dialog / `milestone create`. props.handle (the milestone's ms-N), props.tagId (opaque tag UUID), props.joinedSpecCount (Specs already carrying the tag at creation — a count, never their handles).",
    source: "backend",
    props: { handle: "token", tagId: "uuid", joinedSpecCount: "number" },
    internalProps: ["tagId"],
  },
  {
    name: "milestone.started",
    description:
      "A milestone was started, Plan → In progress, recording its original plan (spec-590). People only — no MCP verb. props.handle (ms-N).",
    source: "backend",
    props: { handle: "token" },
  },
  {
    name: "milestone.ranked",
    description:
      "A milestone moved in the Memex's milestone ranking (spec-590): to the top, or before / after another, from the Milestones page or `milestone rank`. A rank that changes nothing emits nothing. props.handle (ms-N); props.from / props.to are its 1-based positions among live milestones before and after (counts, never a key).",
    source: "backend",
    props: { handle: "token", from: "number", to: "number" },
  },
  {
    name: "milestone.archived",
    description:
      "A milestone was archived (spec-590); milestones are archived, never hard-deleted. props.handle (ms-N).",
    source: "backend",
    props: { handle: "token" },
  },
  // spec-591: the sign-off outcomes, emitted by the stage machine's mutate()
  // (services/milestones/stage.ts, `changeMilestoneStage`) after its transaction commits.
  // Back to In progress emits milestone.updated and is deliberately not whitelisted.
  {
    name: "milestone.signed_off",
    description:
      "A milestone moved from In progress to Sign off (spec-591 dec-9). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (in_progress → sign_off).",
    source: "backend",
    props: { handle: "token", from: "token", to: "token" },
  },
  {
    name: "milestone.done",
    description:
      "A milestone was marked done, Sign off → Done, freezing its Done record (spec-591 dec-6, dec-10). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (sign_off → done).",
    source: "backend",
    props: { handle: "token", from: "token", to: "token" },
  },
  {
    name: "milestone.reopened",
    description:
      "A Done milestone was reopened, with a reason, back to Sign off (spec-591 dec-9). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (done → sign_off). Never the reason.",
    source: "backend",
    props: { handle: "token", from: "token", to: "token" },
  },
  // spec-592: pausing a milestone, emitted by the pause service's mutate()
  // (services/milestones/pause.ts) after its transaction commits. Unlike the stage moves,
  // these carry no handle: props.specCount only (s-3 § Pausing a milestone).
  {
    name: "milestone.paused",
    description:
      "A milestone was paused, with a reason (spec-592 dec-3, dec-5), from the milestone page or the `milestone` tool's pause verb, by a person or an agent. A pause of a paused milestone (a re-pause, or pausing more of its Specs) emits it again. props.specCount is how many member Specs were paused with it (a count, never their handles). Never the milestone's handle or the reason.",
    source: "backend",
    props: { specCount: "number" },
  },
  {
    name: "milestone.unpaused",
    description:
      "A milestone's pause was ended, with a reason (spec-592 dec-3, dec-5), from the milestone page or the `milestone` tool's unpause verb, by a person or an agent. An unpause of a milestone that was not paused emits nothing. props.specCount is how many member Specs were unpaused with it (a count, never their handles). Never the milestone's handle or the reason.",
    source: "backend",
    props: { specCount: "number" },
  },
  // ── Direct-path user-scoped funnel events (spec-297 dec-1) ───────────────────
  // Emitted by a DIRECT recordUsageEvent() call, NOT the bus — they are not
  // mutations and have no Memex by nature, so they carry a NULL memex_id (account
  // / handshake) or the resolved one (tool calls). delivery:'direct' keeps them
  // out of the bus whitelist (BACKEND_EVENT_NAMES) while still source-of-truth.
  {
    name: "account.created",
    description:
      "A new user account row was actually inserted (funnel stage 1, signup), exactly once whichever path created it. props.method is password | magic_link | google | system. Direct emission; memex_id is NULL (pre-Memex). Keyed on the new user's UUID.",
    source: "backend",
    delivery: "direct",
    props: { method: ["password", "magic_link", "google", "system"] },
    journey: { stage: "signup", step: "Account created, with method", required: true, reconcile: "users" },
  },
  {
    name: "mcp.connected",
    description:
      "The server answered an MCP `initialize` handshake successfully (funnel stage 3, agent connected). One event per handshake, so repeat connections stay visible; props.first_connection marks a tracked user's first. props.client is a coarse client family. Direct emission; memex_id is NULL.",
    source: "backend",
    delivery: "direct",
    props: { first_connection: "boolean", client: "token" },
    journey: { stage: "connect", step: "Agent connected", required: true, reconcile: "mcp_sessions" },
  },
  {
    name: "mcp.tool_called",
    description:
      "An MCP tool was invoked (funnel stage 4). One event per call (not deduped). props.tool_name is the tool name (low-cardinality, non-PII); props.first_tool_call marks a tracked user's first. memex_id is the resolved Memex, NULL only for the Memex-agnostic tools (list_memexes / get_information).",
    source: "backend",
    delivery: "direct",
    props: { tool_name: "token", first_tool_call: "boolean" },
    journey: { stage: "value", step: "First tool call", required: true, reconcile: "mcp_tool_calls" },
  },
  {
    name: "identity.merged",
    description:
      "The anonymous→identified stitch (spec-324 — the spec-244 retrofit). Emitted at the identify moment (applyVisitorMerge) when a consented visitor_id first BINDS to a user, carrying BOTH the visitor_id and the user id so Mixpanel merges the visitor's pre-identity events into the user (Simplified ID Merge: $device_id + $user_id). memex_id NULL; keyed on the user UUID.",
    source: "backend",
    delivery: "direct",
    props: {},
  },
  {
    name: "skill.used",
    description:
      "A Skill's SKILL.md BODY was fetched via getSkill (spec-300 dec-21) — the intent-to-use signal (a list_skills appearance is NOT a use). Direct emission from the Skills service, not the bus (a read is not a mutate() outcome). memex_id is the resolved Memex. props.skill_id (doc UUID), props.skill_handle (skill-N), props.skill_ref (canonical ref), props.working_spec_ref (the Spec pulled against, when supplied — the inverse-view key), props.channel (mcp | rest_ui | in_app_agent). Powers the hot/cold-skill report and the per-Spec inverse view.",
    source: "backend",
    delivery: "direct",
    props: { skill_id: "uuid", skill_handle: "token", skill_ref: "ref", working_spec_ref: "ref", channel: "token" },
    internalProps: ["skill_ref", "working_spec_ref", "skill_id"],
  },
  // ── New-user journey (spec-632) ──────────────────────────────────────────────
  // Every step from arrival to return. `journey.deliveredBy` names the Spec that owns
  // the call site where this Spec only defines the event.
  {
    name: "signup.source_captured",
    description:
      "Approved source parameters from a tracked link were stored for a new account (spec-632 dec-3). props.has_campaign says whether a campaign was present. Since spec-38 the campaign labels themselves ride along too (utm_source, utm_medium, utm_campaign, utm_content, utm_term), so a sign-up can be broken down by the campaign that brought it in. Each is a campaign_label: the same check that admitted it at signup, so a stored label (spaces, + and ~ included, up to 100 characters) arrives unchanged. Click identifiers (gclid, li_fat_id) never reach the app (spec-632 dec-3) and are not carried.",
    source: "backend",
    delivery: "direct",
    props: {
      has_campaign: "boolean",
      utm_source: "campaign_label",
      utm_medium: "campaign_label",
      utm_campaign: "campaign_label",
      utm_content: "campaign_label",
      utm_term: "campaign_label",
    },
    journey: { stage: "arrive", step: "Source captured", required: true, reconcile: "user_attributions", condition: "tracked_link" },
  },
  {
    name: "auth.verification_sent",
    description: "The first verification email for a new password account was handed to the mail sender.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "verify", step: "Verification sent", required: true, reconcile: "verification_tokens", condition: "password_signup" },
  },
  {
    name: "auth.email_verified",
    description:
      "A user's email address became verified for the first time. Fires once per user, from the guarded update in markEmailVerified. props.method is how it was proven.",
    source: "backend",
    delivery: "direct",
    props: { method: ["email_link", "magic_link", "google", "password_reset", "system"] },
    journey: { stage: "verify", step: "Email verified", required: true, reconcile: "users_verified" },
  },
  {
    name: "auth.verification_failed",
    description: "A verification link could not be used. props.reason is unknown | expired | consumed | wrong_purpose. No user is attached.",
    source: "backend",
    delivery: "direct",
    props: { reason: ["unknown", "expired", "consumed", "wrong_purpose"] },
    journey: { stage: "verify", step: "Verification link failed", required: false, reconcile: null },
  },
  {
    name: "auth.verification_resent",
    description: "A user asked for another verification email and it was handed to the mail sender.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "verify", step: "Verification resent", required: false, reconcile: null },
  },
  {
    name: "setup.viewed",
    description: "The workspace setup screen was shown.",
    source: "frontend",
    props: {},
    journey: { stage: "setup", step: "Workspace setup started", required: true, reconcile: null, deliveredBy: "spec-629" },
  },
  {
    name: "setup.completed",
    description: "Workspace setup finished and the org and Memex exist. Fires once per user.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "setup", step: "Workspace created", required: true, reconcile: "setup_records", deliveredBy: "spec-629" },
  },
  {
    name: "app.session_started",
    description:
      "A signed-in browser session began, or resumed after 30 minutes away. The return signal. props.surface is tenant | flat.",
    source: "frontend",
    props: { surface: ["tenant", "flat"] },
    journey: { stage: "session", step: "Session or return", required: true, reconcile: null },
  },
  {
    name: "empty_state.cta_clicked",
    description: "An empty-state action was used. props.surface names the empty state; props.action names the action.",
    source: "frontend",
    props: { surface: "token", action: "token" },
    journey: { stage: "explore", step: "Empty state action", required: false, reconcile: null },
  },
  {
    name: "home.viewed",
    description: "Home in the new experience was shown.",
    source: "frontend",
    props: {},
    journey: { stage: "home", step: "Home viewed", required: true, reconcile: null, deliveredBy: "spec-631" },
  },
  {
    name: "home.goal_selected",
    description:
      "A goal was chosen on Home. props.goal_category is the listed goal's id or 'custom'. Typed goal text is never sent. Retired by spec-693 dec-6 with the goal cards it described.",
    source: "frontend",
    props: { goal_category: "token" },
    status: "retired",
    // spec-693 dec-6: the page no longer emits it, so it no longer counts as a journey step
    // (the baseline and reconciliation would otherwise report it missing for every new person).
    journey: { stage: "home", step: "Goal chosen, category only", required: false, reconcile: null, deliveredBy: "spec-631" },
  },
  {
    // Named home.* with the page's other events. The six getting_started.* card names belong
    // to the retired sidebar card (spec-634 issue-9) and stay retired; spec-693 adds new,
    // distinct getting_started.* names for the rewritten page below.
    name: "home.hidden",
    description:
      "The person chose Hide Getting Started (spec-634 issue-12). Fires once per person, from the write that hid it. props.experience is new | returning | invited.",
    source: "backend",
    delivery: "direct",
    props: { experience: ["new", "returning", "invited"] },
    journey: { stage: "home", step: "Getting Started hidden", required: false, reconcile: null, deliveredBy: "spec-634" },
  },
  // ── MCP-led onboarding (spec-693) ───────────────────────────────────────────
  {
    name: "getting_started.phrase_copied",
    description:
      "One of the phrases on Getting Started was copied (spec-693 dec-5). props.index is its position in the shared phrase list, from 0. The phrase text is never sent. Retired by spec-695 with the phrases.",
    source: "frontend",
    props: { index: "number" },
    status: "retired",
  },
  {
    name: "spec_offer.switched",
    description:
      "The person changed \"Offer to plan features as Specs\" in Settings (spec-695 dec-4). props.on is the new setting.",
    source: "backend",
    delivery: "direct",
    props: { on: "boolean" },
  },
  {
    name: "getting_started.setup_token_minted",
    description:
      "A setup token for the Claude Code one-paste command was minted, when the person clicked Copy on Getting Started (spec-693 dec-1) or in Settings (spec-695 dec-3). Never the token.",
    source: "backend",
    delivery: "direct",
    props: {},
  },
  {
    name: "onboarding.guidance_served",
    description:
      "The MCP server first gave this person's agent the onboarding guidance (spec-693 dec-3). Fires once per person. props.experience is new | returning | invited; props.variant is full | invited. Never the guidance text.",
    source: "backend",
    delivery: "direct",
    props: { experience: ["new", "returning", "invited"], variant: ["full", "invited"] },
  },
  {
    name: "lifecycle.link_followed",
    description:
      "An existing user signed in from a link carrying utm_campaign, usually a lifecycle email (spec-635 dec-6). Credits the return to that campaign. Props are the three utm values only; no attribution row is written.",
    source: "backend",
    delivery: "direct",
    props: { utm_source: "token", utm_medium: "token", utm_campaign: "token" },
  },
  {
    name: "experience.returning_started",
    description: "A dormant user was classified as returning. props.trigger is what brought them back, as an enum.",
    source: "backend",
    delivery: "direct",
    props: { trigger: "token" },
    journey: { stage: "return", step: "Classified as returning", required: true, reconcile: "returning_users", deliveredBy: "spec-633" },
  },
  {
    name: "connect.client_selected",
    description: "A coding agent was chosen on the connect step. props.client is the client id; props.surface names the screen.",
    source: "frontend",
    props: { client: "token", surface: "token" },
    journey: { stage: "connect", step: "Client chosen", required: true, reconcile: null },
  },
  {
    name: "connect.install_action",
    description: "An install command was copied or a one-click install was used. props.action is copy_command | one_click.",
    source: "frontend",
    props: { client: "token", action: ["copy_command", "one_click"], surface: "token" },
    journey: { stage: "connect", step: "Install action", required: true, reconcile: null },
  },
  {
    name: "connect.prompt_copied",
    description: "A prompt for the coding agent was copied on the connect step. Never the prompt text.",
    source: "frontend",
    props: { client: "token", surface: "token" },
    journey: { stage: "connect", step: "Prompt copied", required: true, reconcile: null },
  },
  {
    name: "connect.setup_emailed",
    description: "The setup steps were emailed to the signed-in user.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "connect", step: "Setup emailed", required: false, reconcile: null, deliveredBy: "spec-631" },
  },
  {
    name: "mcp.auth_started",
    description: "A signed-in user reached the MCP authorization consent step.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "connect", step: "Authorization started", required: true, reconcile: null, condition: "oauth_client" },
  },
  {
    name: "mcp.auth_completed",
    description: "An MCP client exchanged its authorization code for tokens.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "connect", step: "Authorization completed", required: true, reconcile: "oauth_codes", condition: "oauth_client" },
  },
  {
    name: "activation.first_agent_result",
    description: "A coding agent created this user's first document over MCP. Fires once per tracked user. props.doc_type is the document type.",
    source: "backend",
    delivery: "direct",
    props: { doc_type: "token" },
    journey: { stage: "value", step: "First agent result", required: true, reconcile: "documents_mcp" },
  },
  {
    name: "activation.first_spec_without_agent",
    description: "This user's first Spec created without a coding agent. Fires once per tracked user. props.source is the channel.",
    source: "backend",
    delivery: "direct",
    props: { source: "token" },
    journey: { stage: "value", step: "First Spec without an agent", required: false, reconcile: "documents_manual" },
  },
  {
    name: "activation.first_ac_verified",
    description: "The first passing, non-hidden acceptance-criterion event under an emission key this user owns. Fires once per tracked user.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "value", step: "First verified criterion", required: true, reconcile: "ac_verified" },
  },
  {
    name: "feature.enabled",
    description: "An optional feature came on for a Memex. props.feature is the feature key; props.how is used | unlocked | manual.",
    source: "backend",
    delivery: "direct",
    props: { feature: "token", how: ["used", "unlocked", "manual"] },
    journey: { stage: "product", step: "Feature turned on", required: true, reconcile: "memex_features", deliveredBy: "spec-630" },
  },
  {
    name: "invite.sent",
    description: "An org invite link was created.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "team", step: "Invite sent", required: true, reconcile: "invite_tokens", condition: "team_use" },
  },
  {
    name: "invite.accepted",
    description: "A user joined an org through an invite link. A repeat use by an active member records nothing.",
    source: "backend",
    delivery: "direct",
    props: {},
    journey: { stage: "team", step: "Invite accepted", required: true, reconcile: null, condition: "team_use" },
  },
] as const satisfies readonly UsageEventDef[];

export type RegisteredEventName = (typeof USAGE_EVENT_REGISTRY)[number]["name"];

const BY_NAME: ReadonlyMap<string, UsageEventDef> = new Map(
  USAGE_EVENT_REGISTRY.map((e) => [e.name, e]),
);

/** True iff `name` is a registered event (the server allowlist gate). */
export function isRegisteredEvent(name: string): name is RegisteredEventName {
  return BY_NAME.has(name);
}

/** The definition for a registered event, or undefined. */
export function getUsageEventDef(name: string): UsageEventDef | undefined {
  return BY_NAME.get(name);
}

/** True iff `name` is a registered FRONT-END event (the POST /telemetry gate). */
export function isFrontendEvent(name: string): boolean {
  return BY_NAME.get(name)?.source === "frontend";
}

/**
 * Every registered back-end BUS outcome name (consumed by the t-3 whitelist).
 * Direct-delivery events (spec-297 dec-1) are excluded — they never ride the bus,
 * so whitelisting them would be a dead entry that could only mis-fire.
 */
export const BACKEND_EVENT_NAMES: readonly string[] = USAGE_EVENT_REGISTRY.filter(
  // `as const satisfies` narrows each entry to a literal type that omits the
  // optional `delivery` field, so read it through the interface to access it.
  (e: UsageEventDef) => e.source === "backend" && e.delivery !== "direct",
).map((e) => e.name);

// ── Prop sanitisation (spec-244 §open-source-safe) ──────────────────────────
// Defence-in-depth, shared by client and server so the rule has ONE home: props
// may carry only IDs / enums / counts — never content, keystrokes, or PII. Any
// string longer than an id/enum, or email-shaped, is dropped; nested structures
// are dropped (payloads stay flat). The server re-runs this so a forked client
// that skips the client copy still cannot land content.
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const MAX_PROP_STRING_LEN = 64;

export function sanitizeUsageProps(
  props?: Record<string, unknown> | null,
): Record<string, unknown> | undefined {
  if (!props || typeof props !== "object") return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === "string") {
      if (v.length > MAX_PROP_STRING_LEN) continue; // free-text / content — drop
      if (EMAIL_RE.test(v)) continue; // email-shaped — drop
      out[k] = v;
    } else if (typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    }
    // Everything else (objects, arrays, null) is dropped — keep props flat.
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// ── The journey map (spec-632 dec-1) ────────────────────────────────────────
// The registry IS the map: these read it, so nothing can drift from what ships.

export type JourneyEventDef = UsageEventDef & { readonly journey: JourneyStep };

/** Every journey event, in journey order. */
export const JOURNEY_EVENTS: readonly JourneyEventDef[] = (
  USAGE_EVENT_REGISTRY as readonly UsageEventDef[]
)
  .filter((e): e is JourneyEventDef => e.journey !== undefined)
  .map((e, index) => ({ e, index }))
  .sort(
    (a, b) =>
      JOURNEY_STAGES.indexOf(a.e.journey.stage) - JOURNEY_STAGES.indexOf(b.e.journey.stage) ||
      a.index - b.index,
  )
  .map(({ e }) => e);

/** Journey events that count towards coverage and the baseline. */
export const REQUIRED_JOURNEY_EVENTS: readonly JourneyEventDef[] = JOURNEY_EVENTS.filter(
  (e) => e.journey.required,
);

// ── The one property rule set (spec-632) ────────────────────────────────────
// Every writer and the forwarder apply these, so a value that one path rejects
// cannot arrive through another.

/** Fields the analytics sink owns. A client can never supply them. */
export const RESERVED_ANALYTICS_PROPS: ReadonlySet<string> = new Set([
  "token",
  "time",
  "env",
  "ip",
  "distinct_id",
  "experience_group",
]);

export function isReservedAnalyticsProp(key: string): boolean {
  return RESERVED_ANALYTICS_PROPS.has(key) || key.startsWith("$") || key.startsWith("mp_");
}

const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
// A canonical Memex ref. Longer than a token, and only ever an internal property.
const REF_RE = /^[^\s@]{1,256}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function applyPropRule(rule: UsagePropRule, value: unknown): unknown {
  if (Array.isArray(rule)) return rule.includes(value) ? value : undefined;
  switch (rule) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "token":
      return typeof value === "string" && TOKEN_RE.test(value) && !EMAIL_RE.test(value)
        ? value
        : undefined;
    case "campaign_label":
      return isSignupSourceValue(value) ? value : undefined;
    case "uuid":
      return typeof value === "string" && UUID_RE.test(value) ? value : undefined;
    case "route":
      return typeof value === "string" ? normalizeRouteTemplate(value) : undefined;
    case "ref":
      return typeof value === "string" && REF_RE.test(value) ? value : undefined;
    default:
      return typeof value === "string" && value.length <= MAX_PROP_STRING_LEN && !EMAIL_RE.test(value)
        ? value
        : undefined;
  }
}

/**
 * The properties an event may keep: declared by the registry, valid for their rule,
 * and never a reserved analytics field. Undefined when nothing survives or the event
 * is not registered.
 */
export function applyEventPropRules(
  name: string,
  props?: Record<string, unknown> | null,
): Record<string, unknown> | undefined {
  const def = BY_NAME.get(name);
  if (!def || !props || typeof props !== "object") return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(def.props)) {
    if (isReservedAnalyticsProp(key) || !Object.prototype.hasOwnProperty.call(props, key)) continue;
    const value = applyPropRule(rule, props[key]);
    if (value !== undefined) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What may leave for the analytics sink: the rules again, minus internal fields. */
export function forwardableEventProps(
  name: string,
  props?: Record<string, unknown> | null,
): Record<string, unknown> {
  const kept = applyEventPropRules(name, props) ?? {};
  for (const key of BY_NAME.get(name)?.internalProps ?? []) delete kept[key];
  return kept;
}
