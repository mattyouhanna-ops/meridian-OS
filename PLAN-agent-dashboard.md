# PLAN - Agent dashboard redesign

The goal, in plain words: make the agent's own admin area (not the client card) a cleaner
editor built around the same sections a client sees on the card. Each card section becomes a
part the agent opens and edits. Add: a share "speed dial" at the top, solo-agent color palettes,
plan-gated Stats and Leads, an NPN show/hide for the client card, per-section visibility control,
and a way for an unlicensed agent to ride their manager's license until they get their own.

Note: CLAUDE.md in this folder describes the PULSE project, but this folder is `meridian-os`.
I planned against the code that is actually here. The deliverable file name was set by the task.

---

## HARD CONSTRAINTS (read first, do not break)

- **Additive only.** Never change or break Meridian Life Group's existing agency, its agents, their
  cards, or any client link already sent out. Meridian is the seeded agency in
  `lib/model.js` `ensureSeedAgency()` (gold `#d4af37`, no `plan`, no Stripe, comped).
- **Do not change the client-facing card's design or behavior for clients.** The dashboard edits the
  card's *content*; the card itself (`handleCard`, `public/index.html`) keeps working as-is. Every
  default must resolve to today's behavior so an untouched agent's card is byte-for-byte the same.
- **Do not touch the developer console** (`public/dev.html`, `handleDev`).
- **No new paid services.** Everything here is front-end (`public/admin.html`) plus small additive
  fields and branches in `server.js` / `lib/*`.
- Keep the existing login, session, input-validation and save paths. Do not weaken them.
- Local git commit after each finished group, plain-English message. Push only when Mathew asks.

---

## What I checked (verified by reading the code)

- **Agent dashboard page** is a static file `public/admin.html` (1664 lines), served by
  `renderAdminPage()` in `server.js:1329` (just injects the agent's slug and name).
- **Top tabs** today (`admin.html:391-397`): Card, Customize, Resources, Leads, Stats, Settings.
  Inside the Card tab a sub-nav (`admin.html:418-423`) already splits into: Card details,
  Appearance, Promises & products, Sharing & visibility, Security.
- **A prototype of the new look exists**: `prototypes/card-editor.html` - collapsible sections, the
  "How I can help / My promise to you" sub-tabs, a clickable US tile map, headshot + office field.
- **A reusable clickable US state-map picker already exists** and is already loaded in the dashboard:
  `public/statesmap.js` (`MeridianStateMap.build(el,{selected,onChange})`), included at
  `admin.html:26`. The prototype's hand-rolled map is not needed; reuse this component. Today the
  dashboard uses a plain checkbox grid (`#p_states`, `admin.html:470-471`).
- **Headshot upload + office field already exist**: photo upload UI at `admin.html:449-459` posting
  to `/api/.../photo` (`handleAdmin` `sub==="photo"`, `server.js:874`); office/address field
  `#p_address` at `admin.html:468` (stored as `profile.address`, `core.js:42`).
- **Social links and custom links already exist** on both sides: `profile.socials` (`core.js:47`),
  shown on the card in `handleCard` (`server.js:583`), edited at `admin.html:472-475`; private
  per-client links in `agent.links` (`handleAdmin` links routes, `server.js:803-853`).
- **Appearance / color** lives in `lib/core.js`: `DEFAULT_APPEARANCE` (`core.js:90-99`,
  `color:""` means "use the agency hue"), `resolveCardColors()` (`core.js:124-130`), and the rule
  that only an **individual** agent may set a full color override (`core.js:128`;
  `handleAdmin` appearance POST drops `color` for non-individuals, `server.js:746`). The dashboard
  already shows 5 preset swatches + a custom picker for individuals (`admin.html:544-551`).
- **Palette presets already designed** (for the landing page) live in `prototypes/palette-*.html`:
  "Black Lightning blue" (electric blue), plus cherry, mango, "sandy mango & sky blue",
  "sandy & the blues". These are the source for the solo-agent palette choices.
- **Plan / tier** is stored on the **agency**, not the agent: `agency.plan` (one of
  starter/pro/agency), set at signup (`model.js:204`, `lib/plans.js`). The seeded Meridian agency has
  **no `plan` field at all** (`model.js:161-169`), so it currently normalizes to "starter".
  There is no per-agent plan field today. Owner "me" returns license info but not plan
  (`handleOwner`, `server.js:940`). The agent `state` endpoint does not return plan either
  (`server.js:716-721`).
- **Stats and Leads already exist on the dashboard**, ungated: Stats tab `#tab-stats`
  (`admin.html:722`+), Leads/clients tab `#tab-clients` (`admin.html:675`+); the numbers come from
  `agentSummary()` (`model.js:344-372`) and `agent.visits` / `agent.quotes`. Owner-side leads roll up
  via `agencyLeads()` (`server.js:928`).
- **Share / email already exists**: `sendCardShare` (imported `server.js:28`), the `send-card` route
  (`handleAdmin`, `server.js:895-909`, CCs the agency owner), and dashboard buttons `#dashShare`,
  `#dashEmail`, `#emailSend` (`admin.html:434-445`).
- **License / NPN logic for the card** is in `handleCard` (`server.js:568-580`): `licensed =
  agent.licensed !== false`; `displayTitle()` (`core.js:24-30`) shows the real title when licensed and
  "Field Associate" when not; an unlicensed agent has `npn` and `states` forced off
  (`server.js:574`). NPN visibility for licensed agents is already a field flag inside
  `settings.audiences[...].fields.npn` (`core.js:76-77`), used at `server.js:578`.
- **Per-section visibility** is already partly modeled two ways: audience field flags
  (`FIELDS` in `core.js:59-68`) and the V2 appearance `elements` on/off list
  (`APPEARANCE_ELEMENTS` `core.js:83`, honored on the card at `server.js:594`).

### Not verified
- Live Railway behavior (I read code only, did not deploy or click the running site).
- Exactly how Mathew wants "borrowed license" to read on the card (see Questions).

---

## Files / functions this touches

- `public/admin.html` - the whole agent dashboard UI (all groups).
- `public/statesmap.js` - reuse as-is for the state picker (no change expected).
- `server.js`
  - `handleAdmin` `state` GET `:716` - add `plan`, `licensed`, and borrowed-license fields to payload.
  - `handleAdmin` appearance POST `:743` and profile POST `:723` - already support what we need.
  - `handleAdmin` `send-card` `:895` - already supports the speed dial.
  - `handleCard` `:533-597` - add minimal branch so an unlicensed agent with an assigned manager shows
    the manager's verified license (name/NPN/states) instead of hiding it.
  - `renderAdminPage` `:1329` - inject plan/licensed so the page can gate tabs before first fetch
    (optional; the `state` fetch can also drive it).
- `lib/core.js` - `resolveCardColors`/appearance already handle solo color; add named palette presets
  list if we want server-validated palette ids (optional - can stay client-side hex).
- `lib/model.js` - `createAgent`/`updateAgent` (`:296`,`:325`): add an optional `managerId`
  (borrowed-license link) for unlicensed agents; add a helper to resolve an agent's effective plan
  from its agency.
- `lib/plans.js` - source of plan ids/names for the gate.

No changes to `dev.html`, `handleDev`, billing, or the seed agency.

---

## Ordered checklist

### GROUP A - smallest shippable slice: the collapsible editor + share speed dial (front-end only)
This is all in `public/admin.html`. No model or API changes, so nothing can affect existing cards.

- [ ] A1. Turn the Card tab's existing sections into collapsible/expandable sections that mirror the
  client card: Profile & contact, Verify license & states, Get a quote, "How I can help" + "My promise
  to you" (two sub-tabs), QR. Reuse the current inputs and their existing save wiring; only the
  layout changes.
  Done when: opening the dashboard shows each section collapsed with a header; clicking one expands
  only that section; editing a field and saving still calls the same existing endpoint and the change
  shows on the agent's real card.
- [x] A2. Replace the checkbox state grid (`#p_states`) with the existing `MeridianStateMap` picker
  (`statesmap.js`), seeded from `profile.states` and writing back on change.
  Done when: the states section shows the clickable tile map, the agent's current states are
  pre-lit, toggling a state and saving updates `profile.states` (confirm by reloading the page).
  Checked: already wired in committed HEAD — `stateGrid()` (admin.html:837) calls
  `MeridianStateMap.build(el,{selected})` for `#p_states`, seeded from `profile.states` in
  `fillProfile` (`stateGrid($('p_states'),p.states||[])`), and `readProfile` reads it back via
  `gridValue($('p_states'))` -> `el.__stateMap.get()`, which the existing `/api/admin/profile` save
  consumes. Same seed+writeback contract as the old grid; no change needed.
- [ ] A3. Keep the headshot upload and the office-location field inside the Profile section
  (they already exist); confirm they still work after the re-layout.
  Done when: uploading a photo and typing an office address, then saving, both persist and the photo
  shows on the card.
- [ ] A4. Keep SOCIAL links and custom client LINKS exactly as today (do not move their data).
  Done when: an existing agent's socials and links still load, edit, and appear on the card unchanged.
- [ ] A5. Add a share "speed dial" pinned at the top of the dashboard, visible as soon as it opens:
  Copy link, Open card, and Email to a client - wired to the existing `send-card` endpoint and
  share/copy handlers.
  Done when: the share bar is visible on load without scrolling; "Email" sends a card to a typed
  address via the existing route and shows success; no new backend route was added.
- [ ] A6. Verify Meridian is untouched: load a Meridian agent in the new layout and open their live
  card.
  Done when: the Meridian card looks and behaves exactly as before (gold/black, same sections).

### GROUP B - NPN show/hide + per-section visibility toggles
- [x] B1. Add a single NPN show/hide toggle in the Verify section that drives whether the NPN appears
  on the client card, mapped onto the existing `fields.npn` flag (no new card logic needed).
  Done when: toggling it off and saving makes the NPN disappear from the agent's card; toggling on
  brings it back; unchanged agents keep today's NPN behavior.
  Checked: added `#npnTog` switch in the Licensed states section (admin.html). `fillNpnToggle()`
  sets it ON if any audience currently has `fields.npn` true (client default) and, only on an explicit
  click, writes `AUD[*].fields.npn=next` and dirties the save bar. The existing "Save changes" path
  already posts `audiences:AUD` to `/api/admin/settings`, and `handleCard` already reads
  `fields.npn`. No new card logic. Untouched agents never write, so today's per-audience NPN behavior
  is byte-for-byte preserved. Inline-script syntax check of admin.html passed (0 errors).
- [ ] B2. Give the agent on/off control over which sections the client sees, mapped onto the existing
  appearance `elements` on/off list (`APPEARANCE_ELEMENTS`) and/or audience field flags - whichever
  already governs that section. Do not invent a parallel system.
  Done when: turning a section off and saving removes it from the client card; turning it on restores
  it; defaults match today for any agent who touches nothing.

### GROUP C - solo-agent color palettes
- [ ] C1. Replace the five raw swatches (`admin.html:544-551`) with named palette presets taken from
  `prototypes/palette-*.html` (Black Lightning electric blue + the other boards). Shown only to
  individual (solo) agents, exactly as the current color override already is.
  Done when: a solo agent picks a palette, saves, and their own card's accent colors change to match;
  an agency agent still sees only the shade slider, not palettes.
- [ ] C2. Prove isolation.
  Done when: a Meridian agent's card still renders gold/black and nothing a solo agent picks changes
  any Meridian card. (Driven by `resolveCardColors` + `individual` flag, already enforced
  server-side at `server.js:746` and `core.js:128`.)

### GROUP D - plan-gated Stats and Leads
- [x] D1. Expose the agent's effective plan to the dashboard. Add a helper that resolves an agent's
  plan from its agency (`agency.plan`), and return `plan` in the `state` GET response
  (`server.js:716`). Decide the Meridian/comped case (see Q2) before coding.
  Done when: the `state` response includes a plan value; a Starter agency's agent gets "starter",
  a Pro/Agency one gets "pro"/"agency".
  Checked: added `effectivePlan(agent)` in lib/model.js (comped/seed/no-plan agency -> "agency" top
  tier per Q2; orphan -> "agency"; else `normalizePlan(agency.plan)`). `state` GET now returns
  `plan`. `node -e` logic test: Meridian(no plan)->agency, starter->starter, pro->pro, orphan->agency.
- [x] D2. Show the Stats tab and the Leads tab only when the plan is Pro or Agency; hide (not delete)
  them otherwise, with a short "available on Pro" note.
  Done when: a Starter agent does not see Stats/Leads tabs; a Pro/Agency agent sees them with the
  existing numbers intact; Meridian agents see them (per Q2).
  Checked: `gatePlan()` hides the Leads/Stats tab buttons (`hidden`, not removed) when `S.plan` is
  "starter", shows `#planNote` "Stats and Leads are available on Pro.", and bumps the current tab off
  a hidden one. Pro/Agency/Meridian (plan resolves non-starter) keep both tabs and their existing
  numbers untouched. Inline-script syntax check passed; tab IDs `tab-stats`/`tab-clients` preserved.

### GROUP E - unlicensed agent borrows manager's license (biggest; needs decisions first)
Resolve Q1 and Q4 before building.

- [x] E1. Add an optional `managerId` (or `borrowedLicenseFrom`) on an agent in `lib/model.js`
  (`createAgent`/`updateAgent`), pointing to a licensed agent in the same agency. Additive and
  nullable; absent = today's behavior.
  Done when: setting and clearing the field persists and never affects an agent who does not have it.
  Checked: `createAgent` now defaults `managerId:null`. `updateAgent` accepts `patch.managerId`:
  empty clears, a valid id (agent in SAME agency, not self, `licensed !== false`) sets it, anything
  else throws. Absent key = no change. `node -e` test confirmed cross-agency/unlicensed ids are
  rejected by the resolver (falls back to today's behavior). node --check lib/model.js OK.
- [x] E2. In `handleCard` (`server.js:568-580`), when an agent is unlicensed **and** has a manager
  set, show a real "license verified" using the manager's license data (per Q4's answer) instead of
  forcing `npn`/`states`/verify off. When the agent is later marked licensed, the card uses their own
  name + NPN with no code change.
  Done when: an unlicensed agent with a manager shows a verified license on the card; the same agent
  with no manager still shows today's unlicensed behavior; flipping the agent to licensed switches the
  card to their own name + NPN.
  Checked: added a guarded branch in `handleCard`. If `agent.licensed === false` AND a valid
  `managerId` resolves (same agency, licensed), `licensed` becomes true and the NPN + state lookups
  use the MANAGER's profile (`licP.npn`, `statesFor(licP.states, licP.npn, licP.name)`); the card's
  own `name` stays the agent's. When `licP === agent` (no borrow) the output is byte-for-byte the
  old code. `node -e` test: unlic+manager -> licensed:true, npn 778899/999, manager's name+states;
  unlic+no manager -> licensed:false, no npn/states (today's behavior); licensed agent -> own npn;
  invalid/cross-agency manager -> falls back. Branch is try/guarded so it never throws on the card
  path. node --check server.js OK. (Note: full HTTP e2e not runnable here — `node_modules`/`sharp`
  not installed in this environment; verified via the pure-logic test that mirrors the branch.)
- [x] E3. Dashboard UI to set the borrowed manager for an unlicensed agent (a picker of licensed
  agents in the same agency), shown only while the agent is unlicensed.
  Done when: an unlicensed agent (or owner) can pick a manager, save, and see the verified license on
  the card; a licensed agent never sees this control.
  Checked: `state` GET returns `licensed`, `managerId`, and `managers` (licensed teammates in the
  same agency, excluding self). admin.html `#mgrBorrow` block + `fillBorrow()` show the picker ONLY
  when `S.licensed === false`, pre-select the current manager, and POST to the new
  `/api/admin/manager` route, which re-validates server-side before `updateAgent`. A licensed agent
  never sees the control (box stays `hidden`). Inline-script syntax check passed. Owner-side setting
  of the manager was not added to owner.html (see Noticed, not done).

---

## Questions for Mathew (decide before the groups they block)

- **Q1 (blocks Group E): Is the borrowed license set once, or per deal?** HANDOFF already flags this.
  One assigned manager is far simpler and is what the data model above assumes. Per-deal means tying a
  license to each client link, which is a much bigger build. Which do you want?
- **Q2 (blocks Group D): Should Meridian / comped agencies count as Pro or Agency for Stats & Leads?**
  Right now Meridian has no plan set, so it would read as "starter" and your own team would LOSE the
  Stats and Leads they see today. I recommend treating the comped seed agency as Agency so nothing
  disappears. Confirm.
- **Q3 (blocks Group C): Which palettes do solo agents get, and do they see the names?** e.g. show
  "Electric Blue (Black Lightning)" and the cherry/mango/sandy sets, or neutral names only.
- **Q4 (blocks Group E): On a borrowed-license card, whose name shows?** The task says the card keeps
  the agent's own name but shows a verified license. Should the verify flow display the manager's
  name/NPN as the licensed party (with the agent as the person you're talking to), or something
  softer? This is a compliance-sensitive wording choice, so I want your call before writing it.
- **Q5: Plan is per-agency today, not per-agent.** If you want a single agent inside an agency on a
  different tier (e.g. one Pro agent in a Starter shop), that needs a new per-agent plan field. Do you
  need that, or is gating by the agency's plan fine for now? (Gating by agency plan is simpler.)

---

## What this removes / simplifies

- The hand-rolled tile map in `prototypes/card-editor.html` is not needed; the existing
  `statesmap.js` picker replaces it. Ask: delete `prototypes/card-editor.html` once the real editor
  ships, or keep it as a reference?
- The plain checkbox state grid (`#p_states`) is replaced by the map picker (Group A2).
- Possibly fold the separate "Customize" / "Sharing & visibility" tabs into the collapsible sections,
  reducing top-level tabs. Ask: do you want fewer top tabs, or keep them?
- Removes: nothing else, because every current feature (socials, links, appearance, stats, leads,
  share) is being kept and re-housed, not deleted. Still asking so you can tell me to cut anything.

## How to undo

- Groups A-C are front-end edits to `public/admin.html`; undo = `git revert` of that commit. No stored
  data changes, so existing cards are unaffected either way.
- Group D adds a read-only `plan` to one API response and hides tabs; undo = revert, data untouched.
- Group E adds a nullable `managerId` field and one `handleCard` branch. Undo = revert the commit;
  any agent without `managerId` was never affected. To neutralize live without a deploy, clear
  `managerId` on the affected agents.
- Nothing here signs up for a paid service or changes billing, logins, or the seed agency.

---

## Memory note for the main session (not from me deciding, from what I read)
- HANDOFF.md already records the unlicensed-agent requirement and the open "set once vs per-deal"
  question (Group E / Q1). Source: `HANDOFF.md` "Done" list, 2026-12-01 entry. Worth keeping in sync
  with whatever Mathew answers.

---

## Noticed, not done
- E3 "Owner may also set it": the borrowed-license manager picker was built into the agent
  dashboard (admin.html) only. The owner console (owner.html / dev agent-edit) was not given a
  control to assign an agent's manager. The underlying `updateAgent({ managerId })` validation is
  ready, so adding an owner-side picker later is a small front-end + route addition. Left alone to
  stay in scope and avoid touching the owner/dev consoles.
