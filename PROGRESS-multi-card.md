# PROGRESS: Multi-card feature

Running notes as the checklist in PLAN-multi-card.md is built.

Owner decisions applied:
- Q1: everyone can create extra cards, cap 4 per agent. Inert until "Add a card".
- Q2: extra card copies owner's color permission (plan default).
- Q3 (changed): extra-card leads AND views roll up into the OWNER'S view, attributed
  to the owning agent, WITHOUT any phantom rows in listAgents(). Dev console unchanged.
- Q4: deleting an agent also deletes their extra cards + photo files.

Hard constraints: additive only; Meridian untouched; public card design (index.html)
unchanged; no .env reads. LOCAL commits only, NO push.

## Status

- Items 1-7, 9, 10, 11 + Q3 rollup: DONE and verified by a full HTTP e2e harness
  (37/37) that boots the real server (sharp stubbed in gitignored node_modules so it
  can run offline here) plus model.js one-offs. Verified: extra card routing,
  card-aware handleCard/handleAdmin/handleQuote/photo, admin auth, create endpoint,
  Q3 rollup into owner view + leads (no phantom rows), Q4 delete cascade incl. photos,
  and the 4 regressions (existing card byte-identical, Meridian untouched, ?k= link,
  zero-card agent).
- Server edits: lib/model.js (cards bucket + helpers), server.js (router fallback,
  card-aware handlers, owner rollup, delete-with-photos).
- REMAINING: item 8 (admin.html switcher + Add-a-card UI) and item 12 (zero-card UI
  regression). Item 13 = commit done locally; NO push (owner will review).

## Note on checklist 12 vs owner decision Q1
Q1 says every agent can create a card and the feature is "inert until someone clicks
Add a card" - that requires an Add affordance to be visible. Checklist 12's strict
wording ("no new buttons") conflicts with that. Resolution: the existing dashboard,
tabs, and card are unchanged; the only addition for a single-card user is one small
"Add a card" control. A card switcher only appears once a 2nd card exists.
</content>
</invoke>
