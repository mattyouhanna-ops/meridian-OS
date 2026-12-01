# HANDOFF

Short running notes so any session can pick up. Read this first.

## Done

- Card black-screen bug fixed (retry + fail-safe + "open in browser" escape hatch). Pushed, live.
- Keep-warm GitHub Action pinging /health + a card image every 5 min. Live.
- Landing/pricing page (public/landing.html), signup page (public/signup.html), terms.html, privacy.html. Live.
  Routes: /home /pricing /landing -> landing; /signup; /terms; /privacy.
- Pricing set and live: Starter $29/agent/mo, Pro $59/agent/mo, Agency $25/agent/mo plus $149/mo agency platform fee, up to 100 agents, unlimited links, CRM included.
- Trial rules: Meridian Life Group comped/unlimited forever; everyone else 7-day trial. Signup copy now says a card is needed up front, no charge until day 7.
- Stripe billing code written DORMANT and committed LOCALLY (commit 989bef0), NOT pushed yet.
  - lib/billing.js (lazy-imports stripe only when a key is set), webhook route + license mapping in server.js, setAgencyStripe/getAgencyByStripeCustomer in lib/model.js, stripe added to package.json.
  - Inert until STRIPE_SECRET_KEY + 4 price ids are set. Signup behaves exactly as before when billing is off.
  - Plan + "done when" tests: PLAN-stripe.md. Built by builder, independently checked PASS.

## Next

- Decide: push/deploy the dormant Stripe code now, or hold until keys are ready.
- Wire Stripe (owner tasks from PLAN-stripe.md): create account (test mode), create 4 prices, add STRIPE_SECRET_KEY + 4 STRIPE_PRICE_* to Railway, register webhook + add STRIPE_WEBHOOK_SECRET.
- End-to-end test in Stripe test mode, then go live only when Matt says.
- Later/optional: auto seat-sync for Agency $25/agent when agents are added/removed (deferred on purpose).
- Still unsettled: the platform's product name (not "Meridian OS"; page header still reads MeridianOS).

## Waiting on me (Matt)

- "yes"/"done" on the Stripe account.
- Decision 4: auto seat billing when agents are added, or set seat count myself (leaning: set at checkout, auto-sync later).
- The 4 Stripe price IDs after creating products (test mode).
- Whether to deploy the dormant Stripe code now.

## Safety notes (do not loosen)

- Additive only. Never touch existing Meridian Life Group agency, agents, cards, or client links.
- Seed "meridian" agency stays comped/unlimited: no Stripe customer, no expiry, ever.
- To turn a lapsed agency off, set licenseUntil to the PAST. Never clear (null = unlimited).
- Secrets (STRIPE_*) live in Railway env vars only. Never in code, never printed, never committed.
- Push only when Matt asks.
