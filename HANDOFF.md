# HANDOFF

Short running notes so any session can pick up. Read this first.

## Done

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

## Next

- CUSTOMER CANCEL / MANAGE BILLING: add a "Manage billing" button on the owner dashboard that opens the Stripe customer billing portal (so a subscriber can cancel/update card themselves). Needs a /api/billing/portal route (createBillingPortalSession for the agency's stripe customer) + the Customer Portal turned on in Stripe test settings. Pairs with the webhook (cancel -> subscription.deleted -> dashboard locks).
- BANK PAYMENTS: Matt asked for "Plaid / all banks in one". Plan = Stripe's built-in ACH (us_bank_account / Financial Connections) on checkout, not a separate Plaid integration. Touches the checkout line-items/payment method config.
- CLEAN UP test data: delete the test agencies created during testing (owner emails stripetest@/stripetest2..8@ingeniumone.app, names "ZZ Test ...") via the dev dashboard. Stripe test customers/subscriptions can be left or cleared in the sandbox.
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
