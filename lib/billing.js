// lib/billing.js — thin Stripe billing wrapper for self-serve signups.
//
// DORMANT BY DEFAULT. With no STRIPE_SECRET_KEY (or any required price id
// missing) the whole feature is "billing off": billingOn() returns false and the
// rest of the app behaves exactly as it did before billing existed. The seed
// Meridian agency is never given a Stripe customer by anything here.
//
// The `stripe` npm package is imported LAZILY — only inside the code paths that
// run when a key IS set. So this module loads, and the app boots, even when the
// stripe package is not installed (e.g. local/offline). Railway installs it from
// package.json on deploy.

import { normalizePlan } from "./plans.js";

const KEY = () => process.env.STRIPE_SECRET_KEY || "";

// Env var names that hold the Stripe price ids. These are optional overrides: if
// set in Railway they win, otherwise we fall back to the baked-in ids below.
export const PRICE_ENV = {
  starter: "STRIPE_PRICE_STARTER",
  pro: "STRIPE_PRICE_PRO",
  agency: "STRIPE_PRICE_AGENCY",
  agencyPlatform: "STRIPE_PRICE_AGENCY_PLATFORM",
};

// Baked-in price ids. Price ids are NOT secrets, so they live in the repo.
// These are Stripe TEST-mode prices (Ingenium One sandbox). When going live,
// create live-mode prices and either set the STRIPE_PRICE_* env vars in Railway
// or swap these four values. $29 Starter, $59 Pro, $25 Agency per agent,
// $149 Agency platform fee — all recurring monthly.
const DEFAULT_PRICE = {
  starter: "price_1Uhy7WJUYatHA04j3LWys2yO",
  pro: "price_1Uhy8qJUYatHA04jSuH1fi8C",
  agency: "price_1Uhy9YJUYatHA04jJyDAoFCG",
  agencyPlatform: "price_1UhyANJUYatHA04j8HD769gK",
};
function priceId(k) { return process.env[PRICE_ENV[k]] || DEFAULT_PRICE[k] || ""; }

// Billing is ON only when a secret key AND all four price ids are configured.
// Any missing piece -> treat as OFF so the app falls back to today's trial-only
// behavior instead of crashing. This check never imports stripe.
export function billingOn() {
  if (!KEY()) return false;
  return !!(priceId("starter") && priceId("pro") && priceId("agency") && priceId("agencyPlatform"));
}
export function billingStatus() { return billingOn() ? "on" : "off"; }

// Lazy, cached Stripe client. Only ever constructed when a key is present, which
// is the only time the stripe package is required at all.
let _stripeP = null;
async function getStripe() {
  if (!KEY()) throw new Error("Stripe is not configured.");
  if (!_stripeP) {
    _stripeP = import("stripe").then((m) => {
      const Stripe = m.default || m;
      return new Stripe(KEY(), { apiVersion: "2025-06-30.basil" });
    });
  }
  return _stripeP;
}

// Subscription line items for a plan. Agency = $149 platform fee (qty 1) PLUS the
// per-agent seat price at an initial quantity of the current agent count (min 1).
function lineItems(plan, agentCount) {
  const pid = normalizePlan(plan);
  if (pid === "agency") {
    const seats = Math.max(1, Number(agentCount) || 1);
    return [
      { price: priceId("agencyPlatform"), quantity: 1 },
      { price: priceId("agency"), quantity: seats },
    ];
  }
  return [{ price: priceId(pid), quantity: 1 }];
}

// Create a Stripe customer + hosted Checkout session for a brand-new self-serve
// agency: subscription mode, 7-day free trial, card up front. Returns the hosted
// URL plus the customer id so the caller can store it on the agency immediately.
// Only call this when billingOn() is true.
export async function createCheckoutForSignup({ agency, plan, email, agentCount, origin }) {
  const stripe = await getStripe();
  const customer = await stripe.customers.create({
    email: email || undefined,
    name: agency.name,
    metadata: { agencyId: agency.id, source: "meridian-signup" },
  });
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    customer: customer.id,
    line_items: lineItems(plan, agentCount),
    subscription_data: {
      trial_period_days: 7,
      metadata: { agencyId: agency.id },
    },
    metadata: { agencyId: agency.id },
    success_url: `${origin}/owner`,
    cancel_url: `${origin}/owner`,
    allow_promotion_codes: true,
  });
  return { url: session.url, customerId: customer.id, subscriptionId: session.subscription || null };
}

// Open the Stripe customer billing portal for an existing customer, so the owner
// can update their card, see invoices, or cancel their subscription themselves.
// Returns a one-time URL to redirect to. Only call when the agency has a stored
// Stripe customer id. Requires the Customer Portal to be configured in Stripe.
export async function createBillingPortalSession({ customerId, returnUrl }) {
  const stripe = await getStripe();
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: returnUrl,
  });
  return { url: session.url };
}

// Verify a raw webhook payload against STRIPE_WEBHOOK_SECRET. Throws on a missing,
// bad, or tampered signature (caller returns 400). Returns the parsed event.
// rawBody must be the exact bytes Stripe sent (Buffer or string), never re-parsed.
export async function verifyWebhook(rawBody, signature) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET || "";
  if (!secret) throw new Error("Webhook secret not configured.");
  const stripe = await getStripe();
  return stripe.webhooks.constructEvent(rawBody, signature || "", secret);
}
