# HANDOFF

Short running notes so any session can pick up. Read this first.

## Done

- HOME PAGE HERO BACKGROUND (updated 2026-12-02, deployed commit 39a0ee9): PULSE-made chaotic FULL-COVERAGE blue lightning loop plays behind the hero on `/`. Matt sent a 4K 84 MB source (storm-4k.mp4); I transcoded to web 1080p h264 (crf30, 4.5M cap) = public/media/hero-bg.mp4 ~5 MB, 10 s, and regenerated hero-bg.jpg poster (~190 KB, frame @2s). server.js serveMedia() byte-range serving unchanged. landing.html .hero-bg layer unchanged (left-side dark fade still keeps headline readable over the fuller video). Undo: `git revert 39a0ee9` and push (restores the previous 4 MB sparse-lightning version from commit 01d1246). NOT visually verified from here (container can't curl Railway, Chrome not connected) - needs Matt's eyes: open getmeridianos/ingeniumone home page, confirm video plays full + headline readable.
- Card black-screen bug fixed; keep-warm GitHub Action live.
- Landing/pricing (public/landing.html), signup (public/signup.html), terms.html, privacy.html. Live.
  Routes: /home /pricing /landing -> landing; /signup; /terms; /privacy.
- Pricing live: Starter $29/agent/mo, Pro $59/agent/mo, Agency $25/agent/mo + $149/mo agency fee, up to 100 agents, unlimited links, CRM, full white-label. Agency bullet = "Everything in Starter, $4 off solo per agent" + full customization.
- Trial rules: Meridian Life Group comped/unlimited; everyone else 7-day trial, card up front, $0 until day 7.
- STRIPE BILLING WORKING END-TO-END IN TEST MODE. Verified: Agency signup -> Stripe Checkout showing 7 days free, card required, $0 today, then $149 + $25/agent.
  - lib/billing.js: lazy stripe import; baked-in TEST price ids (STRIPE_PRICE_* env overrides allowed); apiVersion 2025-06-30.basil (needed for Managed Payments). billingOn() = STRIPE_SECRET_KEY present (+ prices, which are baked in).
  - server.js: /api/stripe/webhook (raw body, before JSON parsing) + applyStripeEvent license mapping; billing block in /api/signup (try/catch, falls back to /owner + 7-day license on any error).
  - Stripe account: "Ingenium One" sandbox (acct_1UhxsjJUYatHA04j), TEST mode. Managed Payments ON ("Let us handle it", +3.5%). 4 products created, each with tax code "Software as a service (SaaS) - business use" (txcd_10103001) = eligible for Managed Payments.
  - Railway: STRIPE_SECRET_KEY set (the account's sk_test_...In67 key). PLATFORM_BRAND, DEV_EMAIL etc already there.
- Agency signup now has a "number of agents" field (1-100) with a live monthly estimate; checkout seats scale with it.
- WEBHOOK LIVE AND VERIFIED (2026-12-01). Stripe (test) destination "memorable-legacy" -> https://getmeridianos.up.railway.app/api/stripe/webhook, Snapshot, API 2026-11-18.endive, 5 events (checkout.session.completed, customer.subscription.created, invoice.payment_succeeded, invoice.payment_failed, customer.subscription.deleted). Railway STRIPE_WEBHOOK_SECRET set by Matt. Verified with `stripe trigger customer.subscription.deleted` -> delivery 200 OK / Delivered. Signature check passes end-to-end. (Note: `stripe trigger checkout.session.completed` fails at fixture stage on Managed Payments shipping param; harmless, not our endpoint.)

- MANAGE BILLING BUTTON LIVE (2026-12-01, deployed commit 13b29eb). Owner dashboard Settings tab has a "Manage billing" card (shown only when hasBilling = billingOn && agency.stripeCustomerId). Button -> POST /api/owner/billing-portal -> createBillingPortalSession -> redirect to Stripe portal. Stripe customer portal ACTIVATED in test (config "Default", portal id bpc_1Ui1rmJUYatHA04jscJFTFw8; cancel + card update + invoices on). Pairs with webhook (cancel there -> subscription.deleted -> dashboard locks).
- LANDING DARK BY DEFAULT (deployed). Removed auto-light-from-OS; dark is universal default, light only on explicit switch, choice remembered. Switch verified working both ways on live. Looks sharp for posting.
- MANAGE BILLING PROVEN (2026-12-01): made a real test Agency signup (ZZ Billing Test, zzbillingtest@ingeniumone.app, customer cus_VjV0hynHWvyqj0). Checkout showed $0 today / $274/mo / starts Dec 8, correct. Ran the EXACT call the server route makes: `stripe billing_portal sessions create --customer cus_VjV0hynHWvyqj0 --return-url .../owner` -> valid billing_portal.session, config bpc_1Ui1rmJUYatHA04jscJFTFw8, return_url /owner. Opened the portal URL: Ingenium One-branded page, correct customer, update payment method + invoice history + Return link. The in-app logged-in button click itself was NOT performed (owner/dev sessions expire fast; I won't enter Matt's password) - it's trivial glue (fetch -> location.href=url) on top of the proven route.
- TEST DATA CLEANED (2026-12-01): all ZZ test agencies deleted. Dev console shows only Meridian Life Group. Stripe test customers left in sandbox (harmless).
- BANK PAYMENTS DECISION (2026-12-01): Matt chose to KEEP Managed Payments and NOT add bank pay. Why: Managed Payments (Stripe = merchant of record, handles sales tax, +3.5%) controls the payment-method list and does not offer ACH/us_bank_account; there's no toggle to add it. The only way to get bank pay is to turn Managed Payments OFF for the signup checkout, which makes Matt the seller of record and responsible for sales tax. He picked "keep it simple, no bank pay." I enabled ACH to test, confirmed it doesn't show under Managed Payments, then DISABLED it again (account back to original: 18 methods enabled, card + wallets only). No code changes made for bank pay. If ever wanted later: disable Managed Payments per-session in createCheckoutForSignup AND enable Stripe Tax.
- NOTE: dev session (and likely owner session) expires within a few minutes; makeSessionCookie TTL worth checking if we want longer admin sessions.
- HOME PAGE IS NOW ROOT (deployed commit 4342511): `/` serves landing.html; login moved to /login and /go. Verified live.
- NEW DOMAIN ADDED (2026-12-01): Railway service meridian-OS now has TWO public domains -> getmeridianos.up.railway.app (UNCHANGED, keeps all existing Meridian client cards working) AND ingeniumone.up.railway.app (new, free railway subdomain, renamed from the auto service domain; verified live with valid HTTPS, loads home page). Did NOT touch getmeridianos. Keep-warm action (.github/workflows/keep-warm.yml) still pings getmeridianos - fine, that domain is still live; optional to add ingeniumone later.
- REQUIREMENT for agent dashboard (stated 2026-12-01): unlicensed agents share their manager's/supervisor's license on their card ("license verified" stays true) until they get their own, then card flips to their own name + NPN. Confirm: borrowed license set once (assigned manager) vs per-deal.
- AI ASSETS (Matt generating in Pulse): home-page background (electric-blue Black Lightning motion, 16:9, empty left third for text) + AI video of the digital business card (verified card on phone, blue accents, 16:9 for site + 9:16 for TikTok). Prompts given in chat. When he sends them, wire background into hero + place card video.

- REMEMBER ME + BILLING-ON-OPEN (2026-12-02, deployed d543364). "Remember me for 30 days" checkbox on all 3 login doors (main login.html -> /api/login; owner.html gate -> /api/owner/login; admin.html agent gate -> /api/auth/login). makeSessionCookie(role,id,remember): default stays 12h, remember=30 days; expiry baked in signed payload AND Max-Age (kept in sync). Unit-tested: 12h vs 30d, verifies, tamper rejected, old no-arg callers still 12h. Checkbox defaults UNCHECKED (opt-in). After the 7-day trial ends, owner dashboard opens on the Billing tab: /api/owner/me returns openBilling = (billingOn && stripeCustomerId && now > createdAt+7d); owner.html boot() clicks Settings tab + scrolls billingCard into view when set. Meridian/comped (no Stripe customer) NEVER forced to Billing. NOTE/trade-off to confirm with Matt: a long-term paying owner also lands on Billing first every open (literal reading of "after the 7 day trial"); easy to change to "only when payment needs attention" if he wants. NOT visually verified live from here.

- WAITLIST ON HOME PAGE (2026-12-02, deployed 4c4bceb). Hero primary button is now "Join the waitlist" (scrolls to #waitlist); "See pricing" kept. Bottom band -> name+email waitlist form (public/landing.html, #wlForm). Submits to existing /api/request-account with note "Waitlist signup (home page)" -> shows in dev console Onboarding + emails owner (confirmed: request-account route emails getDeveloper().email and stores via addAccountRequest; optional fields default to ""). Success msg "You're on the list." Start free still in nav + on all 3 pricing cards. Code verified (parses, pieces present, endpoint is the proven one) but NOT yet confirmed live (checked ~2 min after push, still old version = Railway mid-deploy; WebFetch cache-locked ~15 min after). Matt to hard-refresh and confirm "Join the waitlist" shows + a test join pings his email. Undo: revert 4c4bceb (restores the old "Start free" band + hero).

## Next
- GO LIVE (only when Matt says): flip Stripe out of test, create LIVE products + tax codes, swap price ids (or set STRIPE_PRICE_* live) and STRIPE_SECRET_KEY to live, re-register webhook in live. Confirm Managed Payments 3.5% + business verification.
- Dashboard redesign prototype published as artifact "Card editor (test)" (collapsible sections, sub-tabs for How I can help / My promise, clickable US tile map for states, headshot + office location). Awaiting Matt's feedback; not wired to backend yet.
- Still unsettled: platform product name (page header still "MeridianOS").
- Optional later: auto seat-sync when agents added/removed after signup (checkout seats are set at signup for now).

## Safety notes (do not loosen)

- Additive only. Never touch existing Meridian Life Group agency, agents, cards, or client links.
- Seed "meridian" agency stays comped/unlimited: no Stripe customer, no expiry, ever.
- To turn a lapsed agency off, set licenseUntil to the PAST. Never clear (null = unlimited).
- Secrets (STRIPE_*) live in Railway env vars only. Never in code, never printed, never committed.
- Push only when Matt asks (he has been saying deploy each time).

## Direction (2026-12-01, late)
- DOMAIN SETTLED: leave getmeridianos.up.railway.app as-is. Platform = Ingenium One; getmeridianos stays the host for Meridian's cards (/a/<slug>). Matt rejected (1) bare root = his own card and (2) building a separate Meridian landing. No change needed; bare root shows the Ingenium One home, which fits "whole thing is Ingenium One."
- VISION: full white-label. Every agency gets its own NAME + LOOK + customizations (Meridian branded as Meridian, next shop as theirs). Platform already stores agency.brand (name, accent, logo); the full version = per-agency palette/look/branded dashboard. This is the agent+agency customization project (see PLAN-agent-dashboard.md) to build in a focused session.
- SIGNUP ALERT: live (deployed b642ab9) - emails PLATFORM_ALERT_EMAIL||DEV_EMAIL on each new signup, fire-and-forget.
- IO FAVICON: deployed (050fac3). public/io-favicon.svg on landing/signup/login/terms/privacy. Meridian crest kept on index.html (client card) + dev.html. owner.html still Meridian crest (flip when theming agency dashboards).
- TESTIMONIALS: later - add a testimonials section to the home page for visitors (Matt's request, not urgent).
- PLAN-agent-dashboard.md written by planner: Groups A-E. Group A (collapsible editor + share speed dial) is front-end only and safe. Open decisions Q1-Q5 at bottom (borrowed-license set-once-vs-per-deal, treat comped Meridian as Agency for stats/leads, which palettes + names, borrowed-license card wording, per-agent vs per-agency plan). Get Matt's answers before Groups C/D/E.

## Dashboard build decisions (2026-12-01, from Matt)
- Q1 borrowed license: SET ONCE (each unlicensed agent tied to one manager whose license shows). Not per-deal.
- Q2 stats/leads: treat comped Meridian (and any comped/no-plan agency) as TOP TIER so they keep Stats + Leads.
- Q3 palettes: give a WIDE variety, NOT locked to Black Lightning. Published palette board artifact "Card palette board" (20 palettes on sample cards) for Matt to pick from. Wire chosen set into the solo-agent picker (Group C), replacing the 5 raw swatches at admin.html.
- Group A started + deployed (commit 0bb000c): Card tab profile panel is now collapsible (Profile & photo / Licensed states / Social & links) with share bar pinned on top. Layout only, all IDs + save wiring preserved. Still to do in A: states-map swap (A2), pull How-I-can-help/My-promise/quote/QR into the collapsible page.

## Agent dashboard — FINISHED + DEPLOYED + LIVE-VERIFIED (2026-12-01, commit f6899ab)
Built via builder agent, independently verified by checker agent (PASS), deployed, then live-checked on Matt's own Meridian card + dashboard.
- Collapsible Card editor (Profile & photo / Licensed states / Social & links) + pinned share bar. LIVE confirmed on mathew-youhanna dashboard.
- Clickable US states map in editor (stateGrid -> MeridianStateMap, seeded from profile.states, saved via same contract). Was already wired.
- 10-palette solo-agent picker + Custom; appearance.color2 (individuals only) for palette pop; agency agents (Meridian) unaffected.
- NPN show/hide toggle (#npnTog) mapped onto existing fields.npn. No parallel system.
- Plan-gated Stats + Leads: effectivePlan(agent) in model.js (no-plan/comped/orphan -> "agency" top tier). state GET returns plan. gatePlan() hides leads/stats tabs on starter only. Meridian keeps both (LIVE confirmed: both tabs show on Matt's dashboard).
- Borrowed license SET ONCE: agent.managerId (nullable, validated: licensed teammate, same agency, not self). handleCard shows manager's verified license for unlicensed agent w/ valid manager, keeps agent's own name; try/catch guarded, never throws; no-manager = byte-for-byte old behavior. /api/admin/manager route (session + sameOrigin). Dashboard picker (#mgrBorrow) shown only while unlicensed.
- LIVE VERIFIED: Matt's Meridian client card (/a/mathew-youhanna) still gold/black, licensed 11 states, renders clean after deploy = server booted + handleCard path safe + Meridian isolation holds.
- Fixed a pre-existing bug: signup-alert treated plan (a string) as an object -> would email "Plan: unknown" and skip seats. Now correct.
- NOT DONE (small, flagged): E3 "owner can also set the borrowed manager" was added to the AGENT dashboard only, not the owner console. Model validation is ready for an owner-side control. See PROGRESS-agent-dashboard.md.
- Could not run full HTTP e2e in the build container (no node_modules, lib/og.js needs sharp); verified via pure-logic tests + live browser checks instead.

- E3 OWNER-SIDE DONE (commit 157fd30, deployed): owner dashboard shows a "Borrowed license" dropdown on each UNLICENSED agent row (licensed teammates in same agency); PATCH /api/owner/agents/:id carries managerId via agentPatch (validated in updateAgent: same agency, licensed, not self). agentSummary returns managerId. Additive, defaults to None, only shows for unlicensed. Syntax-checked (server/model/owner.html script clean); live owner-render not clicked (needs agency-owner login; Meridian is dev-managed).
