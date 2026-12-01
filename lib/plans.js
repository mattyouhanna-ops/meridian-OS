// The sellable plans. Single source of truth for plan ids, names, pricing and
// seat minimums. Signup records which plan an agency picked; billing (next
// section) charges against these. The 30-day trial is handled by the agency
// license (DEFAULT_LICENSE_DAYS in model.js), so a new signup is already on a
// free trial without any payment.

export const TRIAL_DAYS = 7; // public self-serve trial; Meridian (agency #1) is comped separately

export const PLANS = {
  starter: { id: "starter", name: "Starter", price: 29, seatMin: 1, blurb: "For a solo agent" },
  pro:     { id: "pro",     name: "Pro",     price: 59, seatMin: 1, blurb: "For follow ups and referrals" },
  agency:  { id: "agency",  name: "Agency",  price: 25, platformFee: 149, seatMax: 100, blurb: "Per agent, billed to the owner, plus the agency platform fee" },
};

export const PLAN_IDS = Object.keys(PLANS);

// Normalise any incoming plan value to a real plan id; default to starter.
export function normalizePlan(p) {
  const id = String(p || "").toLowerCase().trim();
  return PLAN_IDS.includes(id) ? id : "starter";
}

export function planName(p) {
  const pl = PLANS[normalizePlan(p)];
  return pl ? pl.name : "Starter";
}
