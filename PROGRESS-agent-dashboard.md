# PROGRESS - Agent dashboard build (2026-12-01)

Built the remaining agent-dashboard items from PLAN-agent-dashboard.md. Additive only. Meridian
untouched. No push (main session deploys after an independent checker passes).

## What changed, per item

### A2 - state map picker (no work needed)
Already satisfied in committed HEAD. `stateGrid()` (public/admin.html) builds the clickable
`MeridianStateMap` into `#p_states`, seeded from `profile.states` and read back via
`gridValue()` -> `el.__stateMap.get()`. Same seed/writeback contract the save already uses. Ticked
after reading the code; nothing to change.

### B1 - NPN show/hide toggle
- public/admin.html: added `#npnTog` switch inside the "Licensed states" section, plus
  `fillNpnToggle()`. It shows ON when any audience currently has `fields.npn` true (client default),
  and only an explicit click writes `AUD[*].fields.npn=next` and dirties the save bar. The existing
  "Save changes" path already posts `audiences:AUD` to `/api/admin/settings`; `handleCard` already
  reads `fields.npn`. No new card logic. Untouched agents never write -> today's NPN behavior is
  preserved byte-for-byte.

### D1/D2 - plan-gated Stats + Leads
- lib/model.js: new `effectivePlan(agent)` (imports `normalizePlan` from lib/plans.js). A comped /
  seed / no-plan agency (Meridian) and any orphan resolve to "agency" (TOP TIER, Q2); otherwise
  `normalizePlan(agency.plan)`.
- server.js: `state` GET now returns `plan: effectivePlan(agent)` (plus `licensed`, `managerId`,
  `managers` for E3).
- public/admin.html: `gatePlan()` hides (not deletes) the Leads/Stats tab buttons when `S.plan` is
  "starter", shows `#planNote` ("Stats and Leads are available on Pro."), and moves off a hidden tab.
  Pro/Agency/Meridian keep both tabs and existing numbers.

### E1/E2/E3 - unlicensed agent borrows a manager's license (set once, Q1)
- lib/model.js:
  - `createAgent` defaults `managerId: null`.
  - `updateAgent` accepts `patch.managerId`: empty clears; a valid id (agent in the SAME agency, not
    self, `licensed !== false`) sets it; anything else throws. Absent key = no change.
- server.js:
  - `handleCard`: guarded borrowed-license branch. When `agent.licensed === false` AND a valid
    `managerId` resolves (same agency, licensed), `licensed` becomes true and the NPN + state lookups
    use the MANAGER's profile (`licP.npn`, `statesFor(licP.states, licP.npn, licP.name)`). The card's
    displayed `name` stays the agent's own. When there is no borrow, `licP === P` so the output is
    identical to the old code. Try/guarded so it never throws on the card path.
  - new `/api/admin/manager` POST route (handleAdmin): re-validates the manager server-side, then
    `updateAgent({ managerId })`; logs to the agent's security log.
- public/admin.html: `#mgrBorrow` block + `fillBorrow()`. The picker of licensed teammates shows
  ONLY when `S.licensed === false`, pre-selects the current manager, and POSTs to the new route. A
  licensed agent never sees it.

## Files touched
- lib/model.js  (effectivePlan, managerId in createAgent/updateAgent, normalizePlan import)
- server.js     (handleCard borrowed-license branch, state GET fields, /api/admin/manager route,
                 effectivePlan import)
- public/admin.html (NPN toggle, plan gate, manager picker + their JS; planNote in tab bar)
- PLAN-agent-dashboard.md (ticked boxes + Checked lines + Noticed section)

## Verification
- `node --check` passed on lib/model.js, lib/plans.js, server.js after each change.
- admin.html: both inline `<script>` blocks parsed clean via `vm.Script` (0 errors).
- Grep confirmed all relied-on element IDs still present (p_states, npnTog, mgrBorrow, mgrSel,
  mgrSave, planNote, p_npn, p_save, audiences, defAud, mainTog, tab-stats, tab-clients).
- Pure-logic `node -e` test (isolated DATA_DIR) output:
  - effectivePlan: Meridian(no plan)->agency, starter->starter, pro->pro, orphan->agency.
  - borrowed-license resolver (mirrors handleCard): licensed mgr -> own npn; unlic+no manager ->
    licensed:false, empty npn/states (today); unlic+valid manager -> licensed:true, borrowed:true,
    manager's npn/name/states; unlic+cross-agency manager -> borrowed:false (falls back to today).
  - resolveCardColors: Meridian (agency agent, no override) -> main #d4af37; solo override ->
    main #2563eb / light #60a5fa; agency agent with a color override -> override ignored, stays gold.

## Skipped / needs a decision
- Full HTTP end-to-end against a running server could NOT be run here: this checkout has no
  `node_modules` and `lib/og.js` imports `sharp`, so `node server.js` exits before listening. The
  branch logic was instead proven with the pure-logic test above (it replicates the exact handleCard
  resolution). Worth a quick live click-through after deploy.
- E3 "Owner may also set it": the manager picker is in the agent dashboard only. No owner-console
  control was added (see PLAN "Noticed, not done"). The model validation is ready for it.
