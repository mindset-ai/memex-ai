# Usage-event Standard

<!-- GENERATED from src/usage-events-registry.ts. Do not edit by hand.
     Regenerate: pnpm --filter @memex/shared events:generate -->

The readable catalogue of Memex product-engagement events and the new-user journey
map. The registry (`src/usage-events-registry.ts`) is the source; CI fails when this
file is stale (`src/usage-events-standard.test.ts`). How to add an event: std-35.

## Rules (every event obeys these)

- **No content, no keystrokes, no PII.** Props carry only IDs, enums and counts.
- **Only declared props survive.** Every writer applies the registry's rules, and
  internal props stay in `usage_events` and are never forwarded.
- **Routes are tenant-free templates.** Reserved analytics fields cannot be set by a client.
- **Names are dot-namespaced.** Bus events are exactly `${entity}.${action}`.
- **Official numbers come from our database.** Mixpanel is for exploration.

## New-user journey map

A change to a first-run step updates this map through the registry, extends the
cold-signup journey, and is verified in production before it counts as complete.

| Stage | Step | Event | From | Required | Check against | Applies to | Delivered by |
|---|---|---|---|---|---|---|---|
| arrive | Signup page viewed | `signup.form_viewed` | Browser | Yes | — | everyone | built |
| arrive | Source captured | `signup.source_captured` | Server | Yes | user_attributions | tracked_link | built |
| signup | Signup started | `signup.cta_clicked` | Browser | Yes | — | everyone | built |
| signup | Sign-in method started | `auth.login_started` | Browser | Yes | — | everyone | built |
| signup | Account created, with method | `account.created` | Server | Yes | users | everyone | built |
| verify | Verification sent | `auth.verification_sent` | Server | Yes | verification_tokens | password_signup | built |
| verify | Email verified | `auth.email_verified` | Server | Yes | users_verified | everyone | built |
| verify | Verification link failed | `auth.verification_failed` | Server | No | — | everyone | built |
| verify | Verification resent | `auth.verification_resent` | Server | No | — | everyone | built |
| setup | Workspace setup started | `setup.viewed` | Browser | Yes | — | everyone | spec-629 |
| setup | Workspace created | `setup.completed` | Server | Yes | setup_records | everyone | spec-629 |
| land | First landing | `home.landing_routed` | Browser | Yes | — | everyone | built |
| session | Session or return | `app.session_started` | Browser | Yes | — | everyone | built |
| explore | Page viewed | `nav.route_changed` | Browser | Yes | — | everyone | built |
| explore | Empty state action | `empty_state.cta_clicked` | Browser | No | — | everyone | built |
| home | Home viewed | `home.viewed` | Browser | Yes | — | everyone | spec-631 |
| home | Goal chosen, category only | `home.goal_selected` | Browser | No | — | everyone | spec-631 |
| home | Getting Started hidden | `home.hidden` | Server | No | — | everyone | spec-634 |
| return | Classified as returning | `experience.returning_started` | Server | Yes | returning_users | everyone | spec-633 |
| connect | Agent connected | `mcp.connected` | Server | Yes | mcp_sessions | everyone | built |
| connect | Client chosen | `connect.client_selected` | Browser | Yes | — | everyone | built |
| connect | Install action | `connect.install_action` | Browser | Yes | — | everyone | built |
| connect | Prompt copied | `connect.prompt_copied` | Browser | Yes | — | everyone | built |
| connect | Setup emailed | `connect.setup_emailed` | Server | No | — | everyone | spec-631 |
| connect | Authorization started | `mcp.auth_started` | Server | Yes | — | oauth_client | built |
| connect | Authorization completed | `mcp.auth_completed` | Server | Yes | oauth_codes | oauth_client | built |
| value | First Spec | `document.created` | Server | Yes | documents | everyone | built |
| value | First tool call | `mcp.tool_called` | Server | Yes | mcp_tool_calls | everyone | built |
| value | First agent result | `activation.first_agent_result` | Server | Yes | documents_mcp | everyone | built |
| value | First Spec without an agent | `activation.first_spec_without_agent` | Server | No | documents_manual | everyone | built |
| value | First verified criterion | `activation.first_ac_verified` | Server | Yes | ac_verified | everyone | built |
| product | Feature turned on | `feature.enabled` | Server | Yes | memex_features | everyone | spec-630 |
| team | Invite sent | `invite.sent` | Server | Yes | invite_tokens | team_use | built |
| team | Invite accepted | `invite.accepted` | Server | Yes | — | team_use | built |

## Front-end events (`track()`)

- `spec.create_clicked` — The 'New spec' CTA was clicked. props.surface names the click site. Props: `surface` (token).
- `cta.clicked` **[retired]** — A tracked primary CTA was clicked. props.id names which CTA. Props: `id` (token), `count` (number).
- `nav.route_changed` — The in-app route template changed. props.route is the route TEMPLATE only — never the query string or concrete ids. Props: `route` (route).
- `speccy.opened` **[retired]** — The Speccy companion panel was opened. Props: none.
- `speccy.message_sent` **[retired]** — A message was sent to the Speccy companion. props.wordCount only — never the message text. Props: `wordCount` (number).
- `home_canvas.step_shown` **[parked]** — A Home Canvas onboarding journey step became the active card (spec-303/305). props.step is the step id (low-cardinality enum). Recorded via POST /api/me/journey-event, not /telemetry. Props: `step` (token).
- `home_canvas.cta_clicked` **[parked]** — A Home Canvas journey step's CTA was clicked. props.step is the step id; props.cta is the CTA discriminator from the v3 onboarding enum (spec-372 dec-6 Layer C): copy_install | copy_create_prompt | copy_explore_prompt | docs_link | connect_target | create_method | starting_point | copy_prompt (plus the pre-existing submit_identity | create_spec | open_specs). Recorded via POST /api/me/journey-event. The click is the INTENT signal; the step's OUTCOME stays its own server-side event (std-35 cl-12). Props: `step` (token), `cta` (token).
- `home_canvas.persona_selected` **[parked]** — The user confirmed their persona on the Home onboarding identity step (spec-372 dec-6 Layer C). props.persona is the RESOLVED persona label/enum (e.g. Builder | Designer | Product lead | Full stack generalist | a combo) — never the raw triangle coordinates. props.step is 'identity'. Recorded via POST /api/me/journey-event. Drives the builder/non-builder branch and the identity-step success signal. Props: `step` (token), `persona` (text).
- `signup.form_viewed` — A visitor saw the signup form, pre-authentication (the funnel head). Recorded IDENTIFIER-LESS via the anonymous telemetry ingress (POST /api/telemetry) under legitimate interest — no consent, no visitor_id, no session; pure volume (spec-367, reversing spec-254 dec-4). DNT is not honoured; the settings opt-out still applies. The identified seam is account.created. Props: `method` (token).
- `signup.cta_clicked` — A visitor clicked the primary signup CTA on the signup view (funnel step between form_viewed and account.created). Recorded IDENTIFIER-LESS via the anonymous telemetry ingress (POST /api/telemetry) under legitimate interest — no consent, no visitor_id, no session; pure volume (spec-367). DNT not honoured; settings opt-out applies. props.method is the auth method enum. Props: `method` (token).
- `wizard.explore_viewed` — The Explore companion was shown over the featured demo Memex (wizard step 0). props.memexId is the featured Memex being explored (opaque UUID). The funnel head for the wizard. Props: `memexId` (uuid, internal).
- `wizard.create_cta_clicked` — The standing 'Create your own Memex' CTA in the Explore companion was clicked — the intent to leave the demo and start the wizard. Props: none.
- `wizard.memex_named` — The user submitted the wizard's name-it step (the single memex-name field; no org step, dec-3). No name text is sent — a bool/enum only signal that the step completed. Props: none.
- `wizard.demo_viewed` — The wizard's console-demo step (typed 'create a spec for …') was shown — the value beat before the connect ask. Props: none.
- `wizard.reached_connect` — The user reached the wizard's agent-connect step (the hard gate). The denominator for the headline reached-connect → connected conversion (ac-5); pairs with the back-end mcp.connected / mcp.tool_called seam. Props: `deferred` (boolean).
- `wizard.welcome_viewed` — The centered first-landing welcome card was shown over the featured demo Memex (spec-508 Part 3). Fired once per mount, ahead of wizard.explore_viewed — it sits before the companion in the funnel. No props. Props: none.
- `wizard.welcome_ok` — The user dismissed the centered welcome card (OK / Esc / backdrop, spec-508 Part 3), morphing it into the Explore companion. The welcome→companion conversion; a completion signal only, no props. Props: none.
- `auth.login_started` — A sign-in attempt was initiated from the login screen. props.method is the auth method enum (google | password | magic_link). Pre-auth, so fired via trackAnonymous() on the visitor_id; completion stays the server-side account/session outcome. Props: `method` (token).
- `spec.card_opened` — A spec card on the board was opened. props.specSeq (the spec's handle ordinal — the 'spec#'), props.phase (phase enum), props.assigned (bool), props.assignedUserId (opaque user UUID — never a name/email). Props: `specSeq` (number), `phase` (token), `assigned` (boolean), `assignedUserId` (uuid, internal).
- `spec.tab_viewed` — A content sub-tab in the spec detail view was selected (which parts of a spec people read). props.tab is the sub-tab enum (narrative | comments | decisions | work | qa-report); props.phase is the phase view it was selected under (specify | build | verify | done). Props: `tab` (token), `phase` (token).
- `spec.landing_shown` — The post-creation Spec landing screen was shown — the user arrived on a newly-created Spec via the creation flow's land-on-your-Spec hop (spec-482). Fires at most once per Spec landing. props.phase is the Spec phase enum (specify | build | verify | done); props.mcpConnected (bool) is whether the user reads as MCP-connected (the dec-5 observed-traffic milestone, milestones.mcpToolCalled) at landing. Counts / enums / bools only — never content. Props: `phase` (token), `mcpConnected` (boolean).
- `agent.run_finished` — An in-app Mindset agent finished one run (spec-585). props.mode is the agent mode enum (spec | creation | drift | scaffold | standards | issues | skills); props.agent is its Mindset handle; props.toolCalls (int) the page-tool calls in the run; props.durationMs (int); props.outcome is ok | aborted | error. Inference cost is NOT here — it is metered by Mindset's OTEL export. Counts / enums only — never message text. Props: `mode` (token), `agent` (token), `toolCalls` (number), `durationMs` (number), `outcome` (ok / aborted / error).
- `board.phase_drag` — A spec card was dragged to a different phase column on the board (the interaction). props.from / props.to are phase enums. The OUTCOME stays document.status_changed (back-end); this captures the drag intent (std-35 cl-1). Props: `from` (token), `to` (token).
- `board.reorder_drag` — A spec card was placed in the Memex's one board order from the board (spec-455): dropped onto a slot between cards, or moved with its menu's Move to top / Move up / Move down. Records the INTENT: on a cross-column drop it fires before the phase move runs, so it fires even when the phase move is then refused (the done-gate) and nothing is placed. props.phase is the phase enum of the column; props.crossColumn (bool) is true when the same drop also changed phase (board.phase_drag fires alongside); props.anchor is how it was placed (after | before | top — top only from Move to top); props.via is drag | menu. Never a position, key or handle. The OUTCOME is the spec_placement bus event, which stays off the timeline. Props: `phase` (token), `crossColumn` (boolean), `anchor` (token), `via` (token).
- `board.tag_filter_applied` — The board tag filter selection changed. props.filterCount is the number of active tag filters (count only — never the tag values). Props: `filterCount` (number).
- `search.opened` — The ⌘K command palette was opened. props.trigger is how it was opened (hotkey | button). Props: `trigger` (token).
- `search.query_submitted` — A query produced results in the command palette. props.queryLength (character count only — never the query text), props.hasResults (bool). Props: `queryLength` (number), `hasResults` (boolean).
- `search.result_selected` — A result was chosen in the command palette. props.lane (jumpTo | assigned | content), props.resultKind (entity kind enum), props.resultIndex (position). Props: `lane` (token), `resultKind` (token), `resultIndex` (number).
- `comments.filter_changed` — A comments filter was changed. props.authorFilter / props.statusFilter are the selected filter enums. Props: `authorFilter` (token), `statusFilter` (token).
- `whatsnew.opened` — The What's New feed was opened. props.unreadCount is the number of unread items at open (count only). Props: `unreadCount` (number).
- `workspace.switched` — The user switched the active Memex via the workspace switcher. props.memexId is the target Memex UUID (id only). Props: `memexId` (uuid, internal).
- `home.landing_routed` — The app router (RootRedirect) decided a user's first-load landing from a read-only onboarding-state check (spec-421 dec-5). props.destination is where they were sent (home | specs); props.graduated (bool) is whether the onboarding journey was graduated. Lets us measure whether routing graduated users straight to their Specs board lifts engagement. Advisory (never throws into routing). Props: `destination` (token), `graduated` (boolean).
- `home.build_prompt_shown` **[retired]** — The new-home build-prompt hero was rendered for a spec-less user (spec-470). Fires at most once per mount (the activation-funnel denominator). No content props — counts only. Props: none.
- `home.build_prompt_submitted` **[retired]** — The user submitted a sentence from the new-home build-prompt hero (spec-470), handing off to the create-spec dialog. Fires on submit. No content props — never the typed text; counts only. Props: none.
- `home.import_shown` **[parked]** — The new-home import hero (spec-473) was rendered for a spec-less user. Fires at most once per mount (the activation-funnel denominator). No content props — counts only. Props: none.
- `home.import_submitted` **[parked]** — The user handed a document to the new-home import hero (spec-473), handing off to the create-spec dialog. Fires on submit. props.method ('paste' | 'file') — how the document was provided; a low-cardinality enum, never the document text. Props: `method` (token).
- `onboarding.video_started` — The intro video began playing (WelcomePage, opt-in from the account menu since spec-507). Fires at most once per view on the first play/playing event. props.video_id (stable video slug), props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only. Props: `position_seconds` (number), `duration_seconds` (number), `percent_watched` (number), `video_id` (token).
- `onboarding.video_completed` — The intro video reached its end (WelcomePage 'ended'). Fires at most once per view. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only. The success signal for a watch. Props: `position_seconds` (number), `duration_seconds` (number), `percent_watched` (number), `video_id` (token).
- `onboarding.video_skipped` — The viewer started the intro video and left the page before it ended (WelcomePage 'Back to Memex' or unmount). Since spec-507 there is no skip link or dismiss button, so this means abandonment mid-watch, not a declined interstitial. Fires at most once per view, only after playback started and only when the video has not completed. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only. Props: `position_seconds` (number), `duration_seconds` (number), `percent_watched` (number), `video_id` (token).
- `onboarding.video_call_cta_shown` — The 'book a call' line on the intro video revealed once the viewer crossed 75% of the video, or it ended (WelcomePage, spec-460 dec-7). Fires at most once per view. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched — counts only. Props: `position_seconds` (number), `duration_seconds` (number), `percent_watched` (number), `video_id` (token).
- `onboarding.video_call_cta_clicked` — The viewer clicked the revealed 'book a 30-minute call' link on the intro video (WelcomePage, spec-460), opening the /book-a-call alias in a new tab. props.video_id + playback counts only. Props: `position_seconds` (number), `duration_seconds` (number), `percent_watched` (number), `video_id` (token).
- `getting_started.card_shown` **[retired]** — The Getting Started sidebar card became visible for the first time this session (AppShell, spec-460). Fires at most once per session. No content props — counts only. Retired by spec-634 issue-9: the card was removed for everyone. Props: none.
- `getting_started.app_row_clicked` **[retired]** — The user clicked the 'Get the desktop app' row in the Getting Started card (spec-460), opening the /download page. Counts only. Retired by spec-634 issue-6: the app no longer offers the desktop download. Props: none.
- `getting_started.call_row_clicked` **[retired]** — The user clicked the 'Book a 30-min call' row in the Getting Started card (spec-460), opening the /book-a-call alias. Counts only. Retired by spec-634 issue-9: the card was removed for everyone. Props: none.
- `getting_started.call_row_dismissed` **[retired]** — The user dismissed the 'Book a 30-min call' row (× ) in the Getting Started card (spec-460). Counts only. Retired by spec-634 issue-9: the card was removed for everyone. Props: none.
- `getting_started.card_dismissed` **[retired]** — The user dismissed the whole Getting Started card (card-level ×) (spec-460). Counts only. Retired by spec-634 issue-9: the card was removed for everyone. Props: none.
- `getting_started.app_row_retired` **[retired]** — The desktop-app row retired itself because the user's MCP is connected (spec-434 milestone observed, spec-460). Fires at most once per session. Counts only. Retired by spec-634 issue-6 with the row it described. Props: none.
- `new_design.toggled` — The user turned the new design on or off (spec-578 dec-11). props.state ('on' | 'off') is the NEW state; props.surface names where it was changed ('profile'). Nothing else — adoption and turn-back counts only. Props: `state` (token), `surface` (token).
- `settings.milestones_toggled` — An org admin flipped the Milestones switch in Memex settings (spec-590). props.on (bool) is the NEW state. Nothing else — adoption and turn-off counts only. Props: `on` (boolean).
- `milestone.prompt_copied` — The milestone page's 'Find and draft the Specs' Prompt Button (std-23) copied its line (spec-590, spec-697). No props — never the prompt text, the milestone's ref or its tag. Props: none.
- `milestone.spec_added` — A Spec was added to a milestone from the milestone page's Spec search (spec-590): Add for a Spec in no milestone, or Move here (with a reason) for a Spec in another milestone. props.via is search | move_here. Records the intent; the outcome is the tag write's milestone.spec_joined bus event. Never the Spec's handle, the search text or the reason. Props: `via` (token).
- `milestone.order_drag` — A Spec was moved in the milestone page's Order of work (spec-590): dragged, or moved with its menu's Move to top / Move up / Move down, which make the same write. Records the intent; the outcome is the spec_placement bus event, which stays off the timeline. No props — never a position, key or handle. Props: none.
- `milestones.rerank_drag` — A milestone was re-ranked on the Milestones page (spec-590): dragged, or moved with its row menu's Move to top / Move up / Move down, which make the same write. Records the intent; the outcome is milestone.ranked. No props — never a position, key or handle. Props: none.
- `milestone.guide_opened` — The 'How milestones work' guide was opened from its button beside the milestone page's stage bar (spec-591 dec-3; it opens only from that button). props.stage is plan | in_progress | sign_off | done, the milestone's stage when it was opened. Nothing else. Props: `stage` (token).
- `milestone.ac_accepted` — A milestone AC was accepted on the milestone page at sign-off (spec-591 dec-7), people only. props.with_exception (bool) is whether it was accepted with an exception. Records the intent; never the AC's statement, the exception or the note. Props: `with_exception` (boolean).
- `milestone.leftover_settled` — A leftover was settled from the milestone's Sign off view (spec-591 dec-12): a Spec marked won't do or moved to another milestone, or an issue closed won't fix or converted to a task or a new Spec. props.kind is wont_do | move | wont_fix | task | spec. Records the intent; never a handle, a title, the destination or the reason. Props: `kind` (token).
- `setup.viewed` — The workspace setup screen was shown. Props: none.
- `app.session_started` — A signed-in browser session began, or resumed after 30 minutes away. The return signal. props.surface is tenant | flat. Props: `surface` (tenant / flat).
- `empty_state.cta_clicked` — An empty-state action was used. props.surface names the empty state; props.action names the action. Props: `surface` (token), `action` (token).
- `home.viewed` — Home in the new experience was shown. Props: none.
- `home.goal_selected` **[retired]** — A goal was chosen on Home. props.goal_category is the listed goal's id or 'custom'. Typed goal text is never sent. Retired by spec-693 dec-6 with the goal cards it described. Props: `goal_category` (token).
- `getting_started.phrase_copied` **[retired]** — One of the phrases on Getting Started was copied (spec-693 dec-5). props.index is its position in the shared phrase list, from 0. The phrase text is never sent. Retired by spec-695 with the phrases. Props: `index` (number).
- `connect.client_selected` — A coding agent was chosen on the connect step. props.client is the client id; props.surface names the screen. Props: `client` (token), `surface` (token).
- `connect.install_action` — An install command was copied or a one-click install was used. props.action is copy_command | one_click. Props: `client` (token), `action` (copy_command / one_click), `surface` (token).
- `connect.prompt_copied` — A prompt for the coding agent was copied on the connect step. Never the prompt text. Props: `client` (token), `surface` (token).

## Back-end outcomes (whitelisted `mutate()` events, dec-8)

- `document.created` — A document (spec / standard / free-doc) was created. The confirmed outcome behind spec.create_clicked. Props: `doc_id` (uuid, internal), `doc_type` (token), `spec_index` (number), `source` (token).
- `document.status_changed` — A document advanced to a new phase. props.from / props.to carry the phase handles (e.g. specify → build). Props: `doc_id` (uuid, internal), `doc_type` (token), `from` (token), `to` (token).
- `conversation_message.created` — A message was added to an in-app agent conversation. Props: `doc_id` (uuid, internal), `doc_type` (token), `role` (token).
- `task.created` — A task was created on a Spec (funnel stage 7). Already on the bus from the task service ({entity:'task',action:'created'}); whitelisted here so it mirrors into usage_events (spec-297). Props: `doc_id` (uuid, internal), `doc_type` (token).
- `decision.resolved` — A decision was resolved (funnel stage 6). A DISTINCT bus action emitted by resolveDecision alongside the generic 'updated', so the funnel step is unambiguous (spec-297 dec-2). Props: `doc_id` (uuid, internal), `doc_type` (token).
- `ac.created` — An acceptance criterion was created on a Spec. Already on the bus from createAc ({entity:'ac',action:'created'}); whitelisted here so it mirrors into usage_events as the SUCCESS signal for the Home onboarding 'add-ac' step (spec-372 dec-6 Layer B — success rate = ac.created ÷ home_canvas.step_shown{step:add-ac}). Props: `doc_id` (uuid, internal), `doc_type` (token), `kind` (token).
- `milestone.created` — A milestone was created (spec-590), binding a new or an existing tag in the milestone tag group. The confirmed outcome of the New milestone dialog / `milestone create`. props.handle (the milestone's ms-N), props.tagId (opaque tag UUID), props.joinedSpecCount (Specs already carrying the tag at creation — a count, never their handles). Props: `handle` (token), `tagId` (uuid, internal), `joinedSpecCount` (number).
- `milestone.started` — A milestone was started, Plan → In progress, recording its original plan (spec-590). People only — no MCP verb. props.handle (ms-N). Props: `handle` (token).
- `milestone.ranked` — A milestone moved in the Memex's milestone ranking (spec-590): to the top, or before / after another, from the Milestones page or `milestone rank`. A rank that changes nothing emits nothing. props.handle (ms-N); props.from / props.to are its 1-based positions among live milestones before and after (counts, never a key). Props: `handle` (token), `from` (number), `to` (number).
- `milestone.archived` — A milestone was archived (spec-590); milestones are archived, never hard-deleted. props.handle (ms-N). Props: `handle` (token).
- `milestone.signed_off` — A milestone moved from In progress to Sign off (spec-591 dec-9). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (in_progress → sign_off). Props: `handle` (token), `from` (token), `to` (token).
- `milestone.done` — A milestone was marked done, Sign off → Done, freezing its Done record (spec-591 dec-6, dec-10). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (sign_off → done). Props: `handle` (token), `from` (token), `to` (token).
- `milestone.reopened` — A Done milestone was reopened, with a reason, back to Sign off (spec-591 dec-9). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (done → sign_off). Never the reason. Props: `handle` (token), `from` (token), `to` (token).
- `milestone.paused` — A milestone was paused, with a reason (spec-592 dec-3, dec-5), from the milestone page or the `milestone` tool's pause verb, by a person or an agent. A pause of a paused milestone (a re-pause, or pausing more of its Specs) emits it again. props.specCount is how many member Specs were paused with it (a count, never their handles). Never the milestone's handle or the reason. Props: `specCount` (number).
- `milestone.unpaused` — A milestone's pause was ended, with a reason (spec-592 dec-3, dec-5), from the milestone page or the `milestone` tool's unpause verb, by a person or an agent. An unpause of a milestone that was not paused emits nothing. props.specCount is how many member Specs were unpaused with it (a count, never their handles). Never the milestone's handle or the reason. Props: `specCount` (number).

## Direct-path user-scoped funnel events (spec-297 dec-1)

- `account.created` — A new user account row was actually inserted (funnel stage 1, signup), exactly once whichever path created it. props.method is password | magic_link | google | system. Direct emission; memex_id is NULL (pre-Memex). Keyed on the new user's UUID. Props: `method` (password / magic_link / google / system).
- `mcp.connected` — The server answered an MCP `initialize` handshake successfully (funnel stage 3, agent connected). One event per handshake, so repeat connections stay visible; props.first_connection marks a tracked user's first. props.client is a coarse client family. Direct emission; memex_id is NULL. Props: `first_connection` (boolean), `client` (token).
- `mcp.tool_called` — An MCP tool was invoked (funnel stage 4). One event per call (not deduped). props.tool_name is the tool name (low-cardinality, non-PII); props.first_tool_call marks a tracked user's first. memex_id is the resolved Memex, NULL only for the Memex-agnostic tools (list_memexes / get_information). Props: `tool_name` (token), `first_tool_call` (boolean).
- `identity.merged` — The anonymous→identified stitch (spec-324 — the spec-244 retrofit). Emitted at the identify moment (applyVisitorMerge) when a consented visitor_id first BINDS to a user, carrying BOTH the visitor_id and the user id so Mixpanel merges the visitor's pre-identity events into the user (Simplified ID Merge: $device_id + $user_id). memex_id NULL; keyed on the user UUID. Props: none.
- `skill.used` — A Skill's SKILL.md BODY was fetched via getSkill (spec-300 dec-21) — the intent-to-use signal (a list_skills appearance is NOT a use). Direct emission from the Skills service, not the bus (a read is not a mutate() outcome). memex_id is the resolved Memex. props.skill_id (doc UUID), props.skill_handle (skill-N), props.skill_ref (canonical ref), props.working_spec_ref (the Spec pulled against, when supplied — the inverse-view key), props.channel (mcp | rest_ui | in_app_agent). Powers the hot/cold-skill report and the per-Spec inverse view. Props: `skill_id` (uuid, internal), `skill_handle` (token), `skill_ref` (ref, internal), `working_spec_ref` (ref, internal), `channel` (token).
- `signup.source_captured` — Approved source parameters from a tracked link were stored for a new account (spec-632 dec-3). props.has_campaign says whether a campaign was present. Since spec-38 the campaign labels themselves ride along too (utm_source, utm_medium, utm_campaign, utm_content, utm_term), so a sign-up can be broken down by the campaign that brought it in. Each is a campaign_label: the same check that admitted it at signup, so a stored label (spaces, + and ~ included, up to 100 characters) arrives unchanged. Click identifiers (gclid, li_fat_id) never reach the app (spec-632 dec-3) and are not carried. Props: `has_campaign` (boolean), `utm_source` (campaign_label), `utm_medium` (campaign_label), `utm_campaign` (campaign_label), `utm_content` (campaign_label), `utm_term` (campaign_label).
- `auth.verification_sent` — The first verification email for a new password account was handed to the mail sender. Props: none.
- `auth.email_verified` — A user's email address became verified for the first time. Fires once per user, from the guarded update in markEmailVerified. props.method is how it was proven. Props: `method` (email_link / magic_link / google / password_reset / system).
- `auth.verification_failed` — A verification link could not be used. props.reason is unknown | expired | consumed | wrong_purpose. No user is attached. Props: `reason` (unknown / expired / consumed / wrong_purpose).
- `auth.verification_resent` — A user asked for another verification email and it was handed to the mail sender. Props: none.
- `setup.completed` — Workspace setup finished and the org and Memex exist. Fires once per user. Props: none.
- `home.hidden` — The person chose Hide Getting Started (spec-634 issue-12). Fires once per person, from the write that hid it. props.experience is new | returning | invited. Props: `experience` (new / returning / invited).
- `spec_offer.switched` — The person changed "Offer to plan features as Specs" in Settings (spec-695 dec-4). props.on is the new setting. Props: `on` (boolean).
- `getting_started.setup_token_minted` — A setup token for the Claude Code one-paste command was minted, when the person clicked Copy on Getting Started (spec-693 dec-1) or in Settings (spec-695 dec-3). Never the token. Props: none.
- `onboarding.guidance_served` — The MCP server first gave this person's agent the onboarding guidance (spec-693 dec-3). Fires once per person. props.experience is new | returning | invited; props.variant is full | invited. Never the guidance text. Props: `experience` (new / returning / invited), `variant` (full / invited).
- `lifecycle.link_followed` — An existing user signed in from a link carrying utm_campaign, usually a lifecycle email (spec-635 dec-6). Credits the return to that campaign. Props are the three utm values only; no attribution row is written. Props: `utm_source` (token), `utm_medium` (token), `utm_campaign` (token).
- `experience.returning_started` — A dormant user was classified as returning. props.trigger is what brought them back, as an enum. Props: `trigger` (token).
- `connect.setup_emailed` — The setup steps were emailed to the signed-in user. Props: none.
- `mcp.auth_started` — A signed-in user reached the MCP authorization consent step. Props: none.
- `mcp.auth_completed` — An MCP client exchanged its authorization code for tokens. Props: none.
- `activation.first_agent_result` — A coding agent created this user's first document over MCP. Fires once per tracked user. props.doc_type is the document type. Props: `doc_type` (token).
- `activation.first_spec_without_agent` — This user's first Spec created without a coding agent. Fires once per tracked user. props.source is the channel. Props: `source` (token).
- `activation.first_ac_verified` — The first passing, non-hidden acceptance-criterion event under an emission key this user owns. Fires once per tracked user. Props: none.
- `feature.enabled` — An optional feature came on for a Memex. props.feature is the feature key; props.how is used | unlocked | manual. Props: `feature` (token), `how` (used / unlocked / manual).
- `invite.sent` — An org invite link was created. Props: none.
- `invite.accepted` — A user joined an org through an invite link. A repeat use by an active member records nothing. Props: none.
