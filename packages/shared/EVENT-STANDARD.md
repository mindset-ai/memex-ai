# Usage-event Standard (spec-244)

The human contract for Memex's product-engagement events. The machine contract is
the in-code registry (`src/usage-events-registry.ts`); this document is its
plain-English mirror. A CI parity check (`src/usage-events-standard.test.ts`) fails
the build if the two drift — every event below must exist in the registry and vice
versa.

> **Status.** This in-repo doc is the working source of truth while the capability
> ships. Per spec-244 dec-5, the public Memex Standard (docType=standard) is authored
> once the capability is in production; it will cite the registry file path and this
> document. Until then, this file is the contract a colleague's Claude Code reads to
> add an event compliantly.

## Rules (every event obeys these)

- **No content, no keystrokes, no PII.** Props carry only IDs, enums, and counts —
  never message text, document content, free text, or email-shaped values. The
  client and server both sanitise props to enforce this.
- **Names are dot-namespaced.** Front-end events read like `area.thing_happened`.
  Back-end outcome names are EXACTLY `${entity}.${action}` so the dec-8 whitelist
  maps one-to-one.
- **Adding an event is one line here + one line in the registry**, plus either a
  `track()` call (front-end) or nothing else (back-end — the mutate() site already
  exists; only the whitelist entry is needed).

## Front-end events (`track()`)

- `spec.create_clicked` — The 'New spec' CTA was clicked. props.surface names the click site.
- `cta.clicked` — A tracked primary CTA was clicked. props.id names which CTA.
- `nav.route_changed` — The in-app route template changed. props.route is the route TEMPLATE only — never the query string or concrete ids.
- `speccy.opened` — The Speccy companion panel was opened.
- `speccy.message_sent` — A message was sent to the Speccy companion. props.wordCount only — never the message text.
- `home_canvas.step_shown` — A Home Canvas onboarding journey step became the active card (spec-303/305). props.step is the step id. Recorded via POST /api/me/journey-event.
- `home_canvas.cta_clicked` — A Home Canvas journey step's CTA was clicked. props.step is the step id; props.cta names the CTA target. The intent signal; the step's outcome stays its own event (std-35 cl-12).
- `home_canvas.persona_selected` — The user confirmed their persona on the Home onboarding identity step (spec-372 dec-6). props.persona is the RESOLVED persona label/enum — never the raw triangle coordinates; props.step is 'identity'. Recorded via POST /api/me/journey-event.
- `signup.form_viewed` — A visitor saw the signup form, pre-auth (the funnel head). Recorded IDENTIFIER-LESS via the anonymous ingress (POST /api/telemetry) under legitimate interest — no consent, no visitor_id; pure volume (spec-367). The identified seam is account.created.
- `signup.cta_clicked` — A visitor clicked the primary signup CTA (between form_viewed and account.created). Recorded IDENTIFIER-LESS via the anonymous ingress under legitimate interest — no consent, no visitor_id; pure volume (spec-367). props.method is the auth method enum.
- `wizard.explore_viewed` — The Explore companion was shown over the featured demo Memex (spec-502 wizard step 0). props.memexId is the featured Memex being explored (opaque UUID). The wizard funnel head.
- `wizard.create_cta_clicked` — The standing 'Create your own Memex' CTA in the Explore companion was clicked (spec-502) — the intent to leave the demo and start the wizard.
- `wizard.memex_named` — The user submitted the wizard's name-it step (the single memex-name field; no org step, spec-502 dec-3). No name text is sent — a completion signal only.
- `wizard.demo_viewed` — The wizard's console-demo step (typed 'create a spec for …') was shown (spec-502) — the value beat before the connect ask.
- `wizard.reached_connect` — The user reached the wizard's agent-connect step, the hard gate (spec-502). The denominator for the headline reached-connect → connected conversion (ac-5); pairs with the back-end mcp.connected / mcp.tool_called seam.
- `wizard.welcome_viewed` — The centered first-landing welcome card was shown over the featured demo Memex (spec-508). Fired once per mount, ahead of wizard.explore_viewed. No props.
- `wizard.welcome_ok` — The user dismissed the centered welcome card (OK / Esc / backdrop, spec-508), morphing it into the Explore companion. The welcome→companion conversion; a completion signal only, no props.
- `auth.login_started` — A sign-in attempt was initiated. props.method is the auth method enum (google | password | magic_link). Pre-auth → trackAnonymous().
- `spec.card_opened` — A spec card on the board was opened. props.specSeq (the spec's handle ordinal — the "spec#"), props.phase, props.assigned (bool), props.assignedUserId (opaque user UUID — never a name/email).
- `spec.tab_viewed` — A content sub-tab in the spec detail view was selected (which parts people read). props.tab (narrative | comments | decisions | work | qa-report), props.phase (the phase view it was selected under).
- `spec.landing_shown` — The post-creation Spec landing screen was shown — the user arrived on a newly-created Spec via the creation flow's land-on-your-Spec hop (spec-482). Fires at most once per Spec landing. props.phase (draft | specify | build | verify | done), props.mcpConnected (bool — whether the user reads as MCP-connected, milestones.mcpToolCalled, at landing). Counts / enums / bools only — never content.
- `agent.run_finished` — An in-app Mindset agent finished one run (spec-585). props.mode is the agent mode enum (spec | creation | drift | scaffold | standards | issues | skills); props.agent is its Mindset handle; props.toolCalls (int) the page-tool calls in the run; props.durationMs (int); props.outcome is ok | aborted | error. Inference cost is NOT here — it is metered by Mindset's OTEL export. Counts / enums only — never message text.
- `board.phase_drag` — A spec card was dragged to a different phase column (the interaction; the outcome stays document.status_changed). props.from / props.to are phase enums.
- `board.reorder_drag` — A spec card was placed in the one board order from the board (spec-455): dropped onto a slot between cards, or moved with its menu's Move to top / Move up / Move down. Records the intent: on a cross-column drop it fires before the phase move runs, so it fires even when the phase move is then refused and nothing is placed (the outcome is the off-timeline spec_placement bus event). props.phase (the column's phase enum), props.crossColumn (bool — the drop also changed phase; board.phase_drag fires alongside), props.anchor (after | before | top — top only from Move to top), props.via (drag | menu). Never a position, key or handle.
- `board.tag_filter_applied` — The board tag filter changed. props.filterCount is the number of active tag filters (count only).
- `search.opened` — The ⌘K command palette was opened. props.trigger (hotkey | button).
- `search.query_submitted` — A query produced results in the palette. props.queryLength (char count only — never the text), props.hasResults (bool).
- `search.result_selected` — A result was chosen in the palette. props.lane (jumpTo | assigned | content), props.resultKind, props.resultIndex.
- `comments.filter_changed` — A comments filter changed. props.authorFilter / props.statusFilter are the selected filter enums.
- `whatsnew.opened` — The What's New feed was opened. props.unreadCount (count only).
- `workspace.switched` — The active Memex was switched via the workspace switcher. props.memexId (target Memex UUID).
- `home.landing_routed` — The app router decided a user's first-load landing from a read-only onboarding-state check (spec-421 dec-5). props.destination (home | specs), props.graduated (bool). Measures whether routing graduated users straight to Specs lifts engagement. Advisory.
- `home.build_prompt_shown` — The new-home build-prompt hero was rendered for a spec-less user (spec-470). Fires at most once per mount (the activation-funnel denominator). No content props — counts only.
- `home.build_prompt_submitted` — The user submitted a sentence from the new-home build-prompt hero (spec-470), handing off to the create-spec dialog. Fires on submit. No content props — never the typed text; counts only.
- `home.import_shown` — The new-home import hero (spec-473) was rendered for a spec-less user. Fires at most once per mount (the activation-funnel denominator). No content props — counts only.
- `home.import_submitted` — The user handed a document to the new-home import hero (spec-473), handing off to the create-spec dialog. Fires on submit. props.method ('paste' | 'file') — how the document was provided; a low-cardinality enum, never the document text.
- `onboarding.video_started` — The intro video began playing (WelcomePage, opt-in from the account menu since spec-507). Fires at most once per view on the first play/playing event. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched (0–100, NaN-guarded) — counts only.
- `onboarding.video_completed` — The intro video reached its end (WelcomePage 'ended'). Fires at most once per view. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched — counts only. The success signal for a watch.
- `onboarding.video_skipped` — The viewer started the intro video and left the page before it ended (WelcomePage 'Back to Memex' or unmount). Since spec-507 there is no skip link or dismiss button, so this means abandonment mid-watch, not a declined interstitial. Fires at most once per view, only after playback started and only when the video has not completed. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched — counts only.
- `onboarding.video_call_cta_shown` — The 'book a call' line on the intro video revealed once the viewer crossed 75% of the video, or it ended (WelcomePage, spec-460 dec-7). Fires at most once per view. props.video_id, props.position_seconds, props.duration_seconds, props.percent_watched — counts only.
- `onboarding.video_call_cta_clicked` — The viewer clicked the revealed 'book a 30-minute call' link on the intro video (WelcomePage, spec-460), opening the /book-a-call alias in a new tab. props.video_id + playback counts only.

> **spec-507 note:** the `onboarding.video_*` series changed meaning on 2026-07-24 rather than ending. Before that date the video was a compulsory first-run interstitial shown to every new user (and re-shown each session until they created a spec); after it, the page is reachable only from the account menu. Expect a step change in volume at that boundary, and read pre/post cohorts separately.
- `getting_started.card_shown` — The Getting Started sidebar card became visible for the first time this session (AppShell, spec-460). Fires at most once per session. No content props — counts only.
- `getting_started.app_row_clicked` — The user clicked the 'Get the desktop app' row in the Getting Started card (spec-460), opening the /download page. Counts only.
- `getting_started.call_row_clicked` — The user clicked the 'Book a 30-min call' row in the Getting Started card (spec-460), opening the /book-a-call alias. Counts only.
- `getting_started.call_row_dismissed` — The user dismissed the 'Book a 30-min call' row (×) in the Getting Started card (spec-460). Counts only.
- `getting_started.card_dismissed` — The user dismissed the whole Getting Started card (card-level ×) (spec-460). Counts only.
- `getting_started.app_row_retired` — The desktop-app row retired itself because the user's MCP is connected (spec-434 milestone observed, spec-460). Fires at most once per session. Counts only.
- `new_design.toggled` — The user turned the new design on or off (spec-578 dec-11). props.state ('on' | 'off') is the NEW state; props.surface names where it was changed ('profile'). Nothing else — adoption and turn-back counts only.
- `settings.milestones_toggled` — An org admin flipped the Milestones switch in Memex settings (spec-590). props.on (bool) is the NEW state. Nothing else — adoption and turn-off counts only.
- `milestone.prompt_copied` — The milestone page's 'Copy prompt for a coding agent' Prompt Button (std-23) copied its prompt (spec-590). No props — never the prompt text, the milestone's ref or its tag.
- `milestone.spec_added` — A Spec was added to a milestone from the milestone page's Spec search (spec-590): Add for a Spec in no milestone, or Move here (with a reason) for a Spec in another milestone. props.via (search | move_here). Records the intent; the outcome is the tag write's milestone.spec_joined bus event. Never the Spec's handle, the search text or the reason.
- `milestone.order_drag` — A Spec was moved in the milestone page's Order of work (spec-590): dragged, or moved with its menu's Move to top / Move up / Move down, which make the same write. Records the intent; the outcome is the off-timeline spec_placement bus event. No props — never a position, key or handle.
- `milestones.rerank_drag` — A milestone was re-ranked on the Milestones page (spec-590): dragged, or moved with its row menu's Move to top / Move up / Move down, which make the same write. Records the intent; the outcome is milestone.ranked. No props — never a position, key or handle.
- `milestone.guide_opened` — The 'How milestones work' guide was opened from its button beside the milestone page's stage bar (spec-591 dec-3; it opens only from that button). props.stage (plan | in_progress | sign_off | done), the milestone's stage when it was opened. Nothing else.
- `milestone.ac_accepted` — A milestone AC was accepted on the milestone page at sign-off (spec-591 dec-7), people only. props.with_exception (bool — whether it was accepted with an exception). Records the intent; never the AC's statement, the exception or the note.
- `milestone.leftover_settled` — A leftover was settled from the milestone's Sign off view (spec-591 dec-12): a Spec marked won't do or moved to another milestone, or an issue closed won't fix or converted to a task or a new Spec. props.kind (wont_do | move | wont_fix | task | spec). Records the intent; never a handle, a title, the destination or the reason.

## Back-end outcomes (whitelisted `mutate()` events, dec-8)

- `document.created` — A document (spec / standard / free-doc) was created. The confirmed outcome behind spec.create_clicked. For `spec` docs, props.spec_index carries the Nth-spec ordinal for the acting user (spec-297), so depth funnels (2nd, 3rd, Nth spec) come from one event via a property filter.
- `document.status_changed` — A document advanced to a new phase. props.from / props.to carry the phase handles (e.g. draft → specify).
- `conversation_message.created` — A message was added to an in-app agent conversation.
- `task.created` — A task was created on a Spec (funnel stage 7). Already on the bus; whitelisted into usage_events (spec-297).
- `decision.resolved` — A decision was resolved (funnel stage 6). A distinct bus action, separate from the shared `decision.updated`, so the funnel step is unambiguous (spec-297 dec-2).
- `ac.created` — An acceptance criterion was created on a Spec. Already on the bus from createAc; whitelisted into usage_events as the success signal for the Home onboarding 'add-ac' step (spec-372 dec-6 Layer B).
- `milestone.created` — A milestone was created (spec-590), binding a new or an existing tag in the milestone tag group. The confirmed outcome of the New milestone dialog / `milestone create`. props.handle (the milestone's ms-N), props.tagId (opaque tag UUID), props.joinedSpecCount (Specs already carrying the tag at creation — a count, never their handles).
- `milestone.started` — A milestone was started, Plan → In progress, recording its original plan (spec-590). People only — no MCP verb. props.handle (ms-N).
- `milestone.ranked` — A milestone moved in the Memex's milestone ranking (spec-590): to the top, or before / after another, from the Milestones page or `milestone rank`. A rank that changes nothing emits nothing. props.handle (ms-N); props.from / props.to are its 1-based positions among live milestones before and after (counts, never a key).
- `milestone.archived` — A milestone was archived (spec-590); milestones are archived, never hard-deleted. props.handle (ms-N).
- `milestone.signed_off` — A milestone moved from In progress to Sign off (spec-591 dec-9). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (in_progress → sign_off).
- `milestone.done` — A milestone was marked done, Sign off → Done, freezing its Done record (spec-591 dec-6, dec-10). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (sign_off → done).
- `milestone.reopened` — A Done milestone was reopened, with a reason, back to Sign off (spec-591 dec-9). People only — no MCP verb. props.handle (ms-N); props.from / props.to are the stage keys (done → sign_off). Never the reason.
- `milestone.paused` — A milestone was paused, with a reason (spec-592 dec-3, dec-5), from the milestone page or the `milestone` tool's pause verb, by a person or an agent. A pause of a paused milestone (a re-pause, or pausing more of its Specs) emits it again. props.specCount is how many member Specs were paused with it (a count, never their handles). Never the milestone's handle or the reason.
- `milestone.unpaused` — A milestone's pause was ended, with a reason (spec-592 dec-3, dec-5), from the milestone page or the `milestone` tool's unpause verb, by a person or an agent. An unpause of a milestone that was not paused emits nothing. props.specCount is how many member Specs were unpaused with it (a count, never their handles). Never the milestone's handle or the reason.

## Direct-path user-scoped funnel events (spec-297 dec-1)

These are emitted by a DIRECT `recordUsageEvent()` call rather than the bus, because
they are not mutations and have no Memex by nature — so they never write an
`activity_log` row, and they carry a NULL `memex_id` (or, for tool calls, the
resolved one). They key on the acting user's UUID (`distinct_id`); `memex_id` is
never forwarded to Mixpanel.

- `account.created` — A new user account was created (funnel stage 1, signup). memex_id NULL (pre-Memex).
- `mcp.connected` — An MCP client completed the `initialize` handshake (funnel stage 3, agent connected). memex_id NULL.
- `mcp.tool_called` — An MCP tool was invoked (funnel stage 4). One event per call. props.tool_name names the tool; memex_id is the resolved Memex, NULL only for the Memex-agnostic tools (list_memexes / get_information).
- `identity.merged` — The anonymous→identified stitch (spec-324, the spec-244 retrofit). Emitted when a consented visitor_id first binds to a user (applyVisitorMerge), carrying both the visitor_id and the user id so Mixpanel merges the visitor's pre-identity events into the user (Simplified ID Merge: $device_id + $user_id). memex_id NULL.
- `skill.used` — A Skill's SKILL.md body was fetched via getSkill (spec-300 dec-21) — the intent-to-use signal (a `list_skills` appearance is NOT a use). Direct emission from the Skills service (a read is not a mutate() outcome); memex_id is the resolved Memex. props.skill_id / props.skill_handle / props.skill_ref identify the skill, props.working_spec_ref is the Spec pulled against (the inverse-view key, when supplied), props.channel is the surface (mcp | rest_ui | in_app_agent). Powers the hot/cold-skill report and the per-Spec inverse view.
