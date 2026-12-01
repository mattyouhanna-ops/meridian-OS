# PLAN — Stripe billing for Meridian OS

## The goal

Put real billing behind self-serve signups: every new agency enters a card up front,
gets 7 free days, and is charged automatically on day 7. If they stop paying, their
access turns off on its own. Your own Meridian Life Group agency stays free and
untouched forever.

## What I found (I read the real code)

- **No payment code exists yet.** `package.json` lists only `sharp`, `nodemailer`,
  `web-push`. There is no Stripe library and nothing reads a Stripe key. So this is
  genuinely new, not a rebuild.
- **Signup already does most of the plumbing.** `/api/signup` (server.js:1302) creates a
  brand-new agency with `createAgency(...)`, then sets a 7-day license with
  `setAgencyLicense(agency.id, { until: now + 7 days })`, logs them in, and returns a
  JSON `url` the signup page redirects to. `TRIAL_DAYS` is already 7 (lib/plans.js:7).
  The front end (`public/signup.html`) already follows `d.url`, so we can point it at
  Stripe Checkout with no page rewrite.
- **Plans and prices are already named** in `lib/plans.js`: Starter $29, Pro $59,
  Agency $25/agent + $149 platform fee, max 100 agents. These match what you asked for.
- **The license switch is the right lever.** `agencyLicensed(ag)` (model.js:132) returns
  true only if the agency is active and its `licenseUntil` is in the future. The owner
  dashboard already blocks adding/editing agents when a license lapses
  (server.js:885). So billing just needs to move `licenseUntil` via the existing
  `setAgencyLicense`.
- **TWO TRAPS I will design around (important):**
  1. `setAgencyLicense(..., { clear: true })` sets `licenseUntil = null`, and
     `agencyLicensed` treats **null as unlimited access** (model.js:136). So to turn an
     agency OFF after a cancel or failed payment, the webhook must set `until` to a time
     in the **past**, never "clear". Clearing would do the opposite of what we want.
  2. `readBody` (server.js:374) throws away the raw request text and returns parsed JSON.
     Stripe verifies webhooks against the **exact raw bytes**. The webhook route must read
     the raw body itself and must be matched **before** any JSON parsing runs.
- **Your Meridian agency is safe by construction.** The seed agency (model.js:157) has
  `ownerEmail: null`, no `licenseUntil` (so it reads as unlimited), and
  `signupSource: "dev"`. Nothing in this plan ever gives it a Stripe customer, a
  subscription, or an expiry. Every new rule below only fires for agencies that have a
  Stripe customer id, which only self-serve signups will get. Not verified by running
  anything yet; verified by reading the code paths.

## Decision: which Stripe integration to use

- **Option A — Stripe Checkout (hosted page) + official `stripe` npm package.** Stripe
  hosts the card form and trial setup; we send the customer there and listen for
  webhooks. Least code, card data never touches our server, built-in trial support.
- **Option B — build our own card form with Stripe Elements.** More control over looks,
  but much more code, and we take on more of the payment-handling burden.
- **Choice: Option A.** You are not a developer and nothing here needs a custom card
  screen. Checkout gives the 7-day trial, card-up-front, and automatic day-7 charge with
  the least that can break.
- **Cost:** Stripe has no monthly fee; it takes about 2.9% + 30 cents per successful
  charge (confirm current US rate in your Stripe dashboard before launch — not verified
  here). The `stripe` npm package is free.

## Checklist (in order)

### 1. OWNER TASK — create the Stripe account (test mode)
- [ ] Mathew creates/opens a Stripe account and stays in **Test mode**.
  Done when: the Stripe dashboard shows a "Test mode" toggle that is ON and a test
  secret key starting with `sk_test_` is visible.

### 2. OWNER TASK — create the products and prices in Stripe (test mode)
- [ ] In Stripe, create recurring monthly prices: Starter $29/agent, Pro $59/agent,
  Agency $25/agent, plus a separate Agency platform fee $149/month flat.
  Done when: four test price IDs (starting `price_...`) exist and Mathew pastes them
  back, each labeled which plan it is.

### 3. OWNER TASK — add the secret key to Railway (never in code)
- [ ] Mathew adds `STRIPE_SECRET_KEY` (the `sk_test_...` value) as a Railway variable.
  Done when: Railway's Variables list shows `STRIPE_SECRET_KEY` present (value hidden).
  I will read it only via `process.env`, never print or commit it.

### 4. Add the Stripe library and a thin billing module
- [x] Add `stripe` to `package.json` and create `lib/billing.js` that reads
  `process.env.STRIPE_SECRET_KEY` and holds the price IDs (read from env vars too, e.g.
  `STRIPE_PRICE_STARTER`), with a safe "billing off" mode when no key is set so the app
  still boots.
  Done when: `node -e "import('./lib/billing.js')"` loads with no key set and does not
  crash, and with a fake key set it reports "billing on".
  Checked: ran `import('./lib/billing.js')` with no env -> "billing module ok, status= off";
  with fake key + 4 price envs -> "status= on"; with key + only one price -> "status= off".
  Confirmed `node_modules/stripe` is NOT installed, so the module loads without the package
  (lazy import works). Added `"stripe": "^17.0.0"` to package.json dependencies.

### 5. Create a Checkout session on signup (additive, trial + card up front)
- [/] In `/api/signup`, after `createAgency(...)` succeeds, if billing is on, create a
  Stripe Checkout session in `subscription` mode with `trial_period_days: 7`, the chosen
  plan's price (plus the $149 platform fee line for Agency), store the agency id in the
  session metadata, and return that Checkout URL as `d.url`. Keep the existing 7-day
  `setAgencyLicense` call so the trial works even before the first webhook arrives. If
  billing is off, behave exactly as today.
  Done when: submitting the signup form in test mode lands on a Stripe-hosted Checkout
  page showing "7 days free" and asking for a card, and a test agency row exists; with no
  key set, signup still logs in and reaches `/owner` as before.
  Checked: wired into `/api/signup` after the existing `createAgency` + 7-day
  `setAgencyLicense`. Traced the no-key path: `billingOn()` is false (verified it returns
  false with no env), so the new block is skipped, `dest` stays `"/owner"`, and the reply is
  `{ ok:true, url:"/owner", plan, mustChange:true }` with the same owner cookie as before.
  Byte-for-byte equivalent to the prior behavior. The Stripe-ON path (real Checkout redirect)
  cannot be exercised here with no keys and no stripe package, so not claimed working.

### 6. Add the webhook route (raw body, matched before JSON parsing)
- [x] Add `POST /api/stripe/webhook` high in the request handler, reading the raw body and
  verifying the signature with `STRIPE_WEBHOOK_SECRET`. It must NOT use `readBody` and
  must sit before the JSON routes.
  Done when: a signed test event from the Stripe CLI/dashboard returns 200, and an
  unsigned or tampered payload returns 400.
  Checked: route added at server.js:1383 (`if (p === "/api/stripe/webhook" && method ===
  "POST")`), inside `http.createServer` (line 1360) and BEFORE the first `readBody` call
  (line 1402) and before the `/api/signup` route (line 1399). It uses a dedicated
  `readRawBody` (Buffer, size-capped), never `readBody`. `verifyWebhook` throws on an absent
  secret ("Webhook secret not configured.") and on a bad signature, and the handler's catch
  returns 400 in both cases (verified both throws by calling `verifyWebhook` directly). A
  genuinely signed 200 path needs the installed stripe package + real secret, so the 200
  case is not claimed working here.

### 7. Map Stripe events to the license (the trap-aware part)
- [x] In the webhook, look up the agency by the id in metadata (or by stored Stripe
  customer id) and call `setAgencyLicense`:
  - trial started / `checkout.session.completed` → `until = now + 7 days`
  - `invoice.payment_succeeded` → `until = now + ~33 days` (period end plus a small grace)
  - `invoice.payment_failed` or `customer.subscription.deleted` → `until = now` (past, so
    `agencyLicensed` becomes false) — **never `clear`**
  It must ignore any event that does not map to a real self-serve agency, and must never
  touch the seed Meridian agency.
  Done when: in test mode, canceling the test subscription flips that agency's owner
  dashboard to the "license needs renewal" lock (server.js:883), a successful test payment
  restores access, and Meridian's dashboard is unaffected throughout.
  Checked: `applyStripeEvent` in server.js maps checkout.session.completed /
  customer.subscription.created -> `setAgencyLicense({ until: now+7d })`;
  invoice.payment_succeeded -> `until: now+33d`; invoice.payment_failed and
  customer.subscription.deleted -> `until: now` (never `{clear:true}`), with payment_failed
  also emailing owner + developer. It ignores any event that does not resolve to an agency
  with `signupSource === "signup"` AND a stored `stripeCustomerId`. Unit-tested the model
  layer it uses: `until: now` -> `agencyLicensed()` false; `until: now+33d` -> true; seed
  agency has `signupSource` undefined and no stripeCustomerId so it is excluded two ways and
  stayed unlimited throughout. The live Stripe round-trip is not claimed working.

### 8. Store the Stripe customer/subscription id on the agency
- [x] Persist `stripeCustomerId` / `stripeSubId` on the agency record when the Checkout
  session is created or completed, so webhooks can find the right agency and future
  per-seat charges can reference the subscription.
  Done when: after a test signup, the agency record shows a `stripeCustomerId`, and the
  webhook can resolve that agency from a Stripe event with no metadata.
  Checked: added `setAgencyStripe(id, {customerId, subId})` and
  `getAgencyByStripeCustomer(customerId)` to lib/model.js (additive, no existing field
  touched). Signup stores the customer id as soon as the Checkout session is created; the
  webhook stores the subscription id on checkout.session.completed /
  customer.subscription.created. Unit-tested: set `cus_123` on a self-serve agency, then
  `getAgencyByStripeCustomer('cus_123')` resolved it with no metadata; a random id and the
  seed agency resolved to null.

### 9. OWNER TASK — register the webhook URL in Stripe + add its secret
- [ ] Mathew adds the webhook endpoint URL (the Railway app URL +
  `/api/stripe/webhook`) in Stripe's test-mode webhooks, subscribes it to the four events
  above, and pastes the signing secret, which goes into Railway as
  `STRIPE_WEBHOOK_SECRET`.
  Done when: Stripe's webhook page shows recent deliveries with 200 responses.

### 10. End-to-end test in test mode
- [ ] Run one full signup with a Stripe test card, confirm no charge during the trial,
  fast-forward or cancel in test mode, and watch access turn off; confirm Meridian stays
  unlimited.
  Done when: all four behaviors (trial starts free, access on during trial, access off
  after cancel/failure, Meridian untouched) are observed in test mode in one sitting.

## Questions for the owner

1. **Q1 — Agency plan billing:** The $25/agent charge should grow as you add agents. Do
   you want seats added to the subscription automatically when you create an agent, or do
   you want to confirm seat counts yourself each month? It changes whether billing code
   touches the agent-creation flow.
2. **Q2 — What happens the moment a trial or payment lapses:** Today the owner dashboard
   locks edits but existing cards already in clients' hands keep working. Do you want
   lapsed agencies' public cards to keep showing, or go dark? It affects what the people
   they already texted will see.
3. **Q3 — Who to notify on a failed payment:** Should a failed charge email the agency
   owner, you, or both? Matters so a paying customer does not silently lose access.
4. **Q4 — Go-live timing:** This plan stops at test mode on purpose. Say the word before
   we switch to live keys, since live mode moves real money.

## What this removes

- Removes: almost nothing. It keeps the existing 7-day `setAgencyLicense` trial as the
  fallback and keeps the current signup behavior when no Stripe key is set. The one thing
  it could later retire is the manual "developer renews the license by hand" step for
  self-serve agencies, since webhooks would do that automatically. Worth retiring?
  That is your call (see Q1/Q2). I did not remove it in this plan.

## How to undo it

- **Before it touches money:** everything above is test mode, so nothing real is charged.
- **Fast off switch:** remove `STRIPE_SECRET_KEY` from Railway. Billing turns off, signup
  falls back to the current behavior (7-day license, straight to `/owner`), and no agency
  gets sent to Checkout.
- **Per-agency undo:** a wrongly-locked agency can be restored instantly from the existing
  developer license tool (server.js:1013) by extending its license.
- **Data:** the only new stored fields are `stripeCustomerId` / `stripeSubId` on agency
  records; clearing them returns an agency to the pre-Stripe state. No existing field is
  overwritten or deleted.
