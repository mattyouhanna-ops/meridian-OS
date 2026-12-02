# PLAN: Multiple cards per login (multi-card)

## The goal

Let one person who is logged in have more than one digital card under the same
account: one for their brokerage, one personal, one for a side business, each with
its own public link, its own profile, links, colors and settings, and a simple way
to switch between them in their dashboard. One login, many cards.

## What I checked (and what I did not)

I read the actual code, not assumptions:

- `lib/store.js` — the whole app is one JSON file. The store has top-level
  `agents` (and `agencies`, `developer`, `brain`, `hub`). `load()` runs
  `cache.agents ||= {}` and nothing else, so adding a brand-new top-level key is
  safe and needs no migration. Existing stores simply won't have the new key yet.
- `lib/model.js` — an agent record **is** a card. One agent = one `slug`, one
  `profile`, `settings`, `appearance`, `links`, `quotes`, `requests`, `visits`,
  `security`, `clicks`, `photoVer`, `cardVer`. `uniqueSlug(base)` scans every
  agent's top-level `slug` for collisions. The Meridian seed agency (slug
  `meridian`) is created in `ensureSeedAgency()`.
- `lib/core.js` — `slugify()`, sessions (cookie carries `{ r: role, id }`),
  appearance/color rules. A full-color override is honored **only** when the agent
  is `individual`; everyone else is locked to the agency hue with a shade nudge.
- `server.js` — the router. `/a/:slug` and everything under it resolves through
  `getAgentBySlug(slug)` (line ~1625). `handleCard`, `handleAdmin`, `handleQuote`,
  `handleRequestAccess`, the photo route, and the OG card image all take the
  **agent** object and read `agent.id` (photo filename), `agent.slug`,
  `agent.profile`, `agent.links`, etc. Admin APIs check
  `agentSession(req).id === agent.id`. Login (`/api/login`) resolves a person by
  `getAgentByEmail` and drops them at `/a/<their slug>/admin`.
- `public/admin.html` — the agent dashboard. `window.AB = "%%AB%%"` is set to
  `/a/<slug>` at render time, and **every** API call is `AB + '/api/...'`. So the
  dashboard is already keyed entirely off the slug in the page URL.
- `public/owner.html` and the dev console — both list people via `listAgents(...)`.
  Anything that becomes a new "agent" shows up here and in Meridian's owner view.
- `public/index.html` — the public card. Also keyed off `window.AB`. It only
  consumes the JSON from `/api/card`; it does not care how many cards exist.
- Git: real repo, remote `github.com/mattyouhanna-ops/meridian-os`, on `main`.
  Deploy is commit -> push -> Railway. **Not verified:** I did not run the server
  or inspect a live `store.json`; this plan is from source only.

## Plain-English summary of the design

Today, "an agent" and "a card" are the same thing. A person logs in and lands on
their one card's dashboard. We are **not** changing that. The person's current card
stays their "primary" card exactly as it is.

We add a second, optional kind of record: an **extra card**. It is a standalone card
(its own public URL, its own everything) that is *owned by* an existing agent. It has
no separate login. The person signs in once as they do today; their session now also
unlocks any extra cards they own. In the dashboard they get a small "card switcher"
to hop between cards, and a button to create a new one.

The key safety decision: extra cards live in their **own** storage bucket, not in the
`agents` list. That means the owner dashboard, the dev console, the Meridian team
view, metrics, and team leads keep listing exactly the people they list today. An
extra card can never show up there as a phantom agent. Meridian and every existing
agent are untouched until someone deliberately clicks "Add a card," and even then
their primary card is never edited by that action.

## Data model (chosen for minimum risk)

New top-level collection, created lazily (no migration):

```
db().cards = {
  "<cardId>": {
    id: "<cardId>",          // own id; used for the photo filename, like agent.id today
    agentId: "<ownerAgentId>", // the logged-in agent who owns/manages this card
    agencyId: "<agencyId>",  // copied from the owner at creation, for agency hue/compliance/plan
    slug: "<unique-slug>",   // its own public URL under /a/:slug
    createdAt, cardVer, photoVer,
    // same card-relevant shape as an agent, so the existing handlers work unchanged:
    profile: {...},          // fully separate name/title/brand/phone/email/products/promises/socials
    settings: {...},
    appearance: {...},
    individual: <bool>,      // mirrors owner's color governance (see below)
    licensed: <bool>,
    cardV2: <bool>,
    links: {}, quotes: [], requests: [], visits: [], security: [], clicks: {}, clickTotal: 0,
  }
}
```

Why this shape:

- **Existing agent records are byte-for-byte untouched.** The agent's current fields
  remain their primary card. Nothing is moved or renamed.
- **Migration = none.** Old stores have no `cards` key; the model functions do
  `db().cards ||= {}` on first use. Every existing card loads and behaves exactly as
  before because none of its data changed.
- **No enumeration pollution.** Because extra cards are not in `agents`,
  `listAgents()` (owner dashboard, dev console, metrics, roster, team leads, Meridian)
  returns the same set it does today. This is the single most important guard for
  constraints #1 and #2.
- **Color governance unchanged (#3-adjacent).** An extra card's `individual` flag is
  copied from the owning agent at creation, so the existing rule ("full recolor only
  for individuals, otherwise agency hue + shade") applies identically. We do not
  invent a new color path.

### Rejected alternative (and why it lost)

**Store each extra card as another `agents` entry** ("sibling agent" with an
`ownerAgentId`). This would reuse the per-agent machinery with almost no handler
changes — attractive at first. It loses because every extra card would then flow
through `listAgents()` and appear as a phantom agent in the owner dashboard, dev
console, metrics, roster, team-lead leads, and **Meridian's own team view**. That
directly threatens constraints #1 and #2, and guarding it would mean editing ~8
enumeration sites and hoping none were missed. The separate-bucket model is inert by
construction, which is safer even though it costs a bit more handler work.

## How a card resolves (routing) and how slugs stay unique

- `getAgentBySlug(slug)` stays first and unchanged. If it returns an agent, behavior
  is **exactly today's**. Only if it returns nothing do we try a new
  `getCardBySlug(slug)` against `db().cards`.
- A new resolver `cardContext(slug)` returns one of:
  - `{ kind: "primary", agent }` (today's path), or
  - `{ kind: "extra", card, agent }` where `agent` is the owner (for agency, plan,
    push subscriptions, and session checks).
- Slug uniqueness becomes one shared namespace for everything served under `/a/`:
  - New `uniqueCardSlug(base)` scans **both** `agents` and `cards`.
  - `uniqueSlug(base)` (new agents) is widened to also scan `cards`, so a newly
    created agent can never be handed a slug an extra card already uses.
  - Agency slug allocation is left alone (agency slugs are not served under `/a/`).
  - Existing slugs are never recomputed, so no already-shared link can change.

## Every place that assumes agent == card, and the backward-compatible change

For each, the default (no extra cards) path is unchanged; the change only adds a
fallback branch.

1. **Public card routing — `server.js` `/a/:slug` block (~1625).**
   After `getAgentBySlug` misses, fall back to `getCardBySlug`. Build a `ctx`
   (primary agent, or extra card + owner). The `live` check (agent `active`, not
   `denied`, platform not frozen, agency `active`) must use the **owner agent** for
   extra cards, so revoking/suspending the owner darkens their extra cards too.

2. **`/a/:slug` page + `/a/:slug/admin` page render.**
   `renderCardPage` / `renderAdminPage` currently take `agent` and set
   `%%AB%% = /a/<slug>`. Change them to take the resolved card object (slug +
   profile.name) so the public and admin HTML are served for an extra card with the
   same template. `public/index.html` and `public/admin.html` are **not** edited for
   rendering logic (constraint #3); they just receive a different slug.

3. **Public card data — `handleCard(agent, ...)`.**
   Change signature to take a card object. It already reads `profile`, `settings`,
   `links`, `visits`, `slug`, `cardVer`, `photoVer`, `cardV2`, `appearance`,
   `individual`. For agency hue/compliance/plan it calls `agencyOf(agent)` and uses
   `agent.managerId`/`agent.licensed`. For an extra card: `agencyOf` resolves via the
   card's `agencyId`; borrowed-license (`managerId`) is **not offered** on extra
   cards (they simply carry their own `licensed`). Output JSON shape is identical, so
   `index.html` renders unchanged.

4. **Slug allocation / uniqueness — `lib/model.js`.** As above: new
   `uniqueCardSlug`, and widen `uniqueSlug` to also avoid card slugs.

5. **Lead / quote capture — `handleQuote`, `handleRequestAccess`.**
   Take the card object; append to **that card's** `quotes`/`requests`. Alerts: email
   recipients come from `agencyOf(card)` + developer (unchanged source). Push goes to
   the **owner agent's** `pushSubs` (extra cards have none of their own), with the
   dashboard URL pointing at the extra card's `/a/<slug>/admin`.

6. **Analytics / views.** Already per-record: `visits`, `links[].views`, `clicks`,
   `clickTotal` live on whatever card object is passed. No change beyond passing the
   card. Owner/dev metrics read `listAgents()` only, so extra-card analytics stay out
   of team/platform totals (acceptable and safe; flag if the owner wants them rolled
   up later).

7. **Agent admin dashboard — `handleAdmin` + `public/admin.html`.**
   - `handleAdmin(agent, ...)` -> `handleAdmin(card, ...)`. It reads the same fields.
     `effectivePlan` and the manager picker (`listAgents(agent.agencyId)`) resolve via
     the card's `agencyId` for extra cards; the manager picker is hidden for extra
     cards.
   - Authorization for `/a/:slug/api/admin/*` changes from `session.id === agent.id`
     to: **primary** -> `session.id === agent.id` (today); **extra** ->
     `session.id === card.agentId`. A person can manage only their own cards.
   - `/api/admin/state` gains two fields: `cards` (list of `{slug, name, primary}` for
     every card this person owns, including the primary) and `activeCardSlug`. Used
     only to render the switcher; absent/empty = today's single-card UI.
   - `admin.html` gets a small switcher (a dropdown or row of pills) that navigates
     the browser to `/a/<otherSlug>/admin`, plus an "Add a card" action. No change to
     any existing tab's behavior when a person has only their primary card.

8. **Owner dashboard — `public/owner.html` + `handleOwner`.** **No change.** Extra
   cards are not agents, so `listAgents`, `agencyLeads`, totals and the team list are
   identical. (This is the guard for Meridian.)

9. **Dev console / hub — `handleDev`, `handleHub`.** **No change** for the same
   reason. `getAgentBySlug` in `dev leads/delete` still targets agents only.

10. **Photo route + OG image — `server.js`.** Photo file path becomes
    `PHOTOS/<ctx.photoId>.jpg` where `photoId = agent.id` for primary (identical to
    today) and `card.id` for extra. `serveCardImage` cache key uses the same id.
    Existing primary photos are keyed by `agent.id` and do not move.

11. **Login / session — unchanged.** `getAgentByEmail` only scans `agents`, so there
    is no duplicate-email problem and login still lands on the primary card. The
    session cookie already carries the agent id; it now also authorizes that agent's
    extra cards via the `card.agentId` check.

## How a new card gets its own URL

When the person clicks "Add a card," the dashboard POSTs a desired name to a new
`/a/:slug/api/admin/cards` (create) endpoint for the **current** agent. The model
runs `uniqueCardSlug(name)`, which scans both agents and cards, so the new slug can
never collide with or alter any existing agent or card slug. The person gets
`/a/<new-slug>` immediately.

## Dashboard UX (kept deliberately simple)

- **Switch:** a small switcher at the top of the dashboard listing the person's
  cards; picking one navigates to `/a/<slug>/admin`. The session already covers all
  their cards, so no re-login.
- **Create:** one "Add a card" button -> ask only for a card name -> create ->
  redirect to the new card's dashboard. Sensible defaults for everything else
  (inherits the person's agency, copies their `individual` color permission, starts
  on the same default card style). No new settings screens.
- **Share:** each card's dashboard already shows and copies its own
  `/a/<slug>/` link via `window.AB`, so sharing per card works with no new UI.
- A person with **no** extra cards sees no switcher and no behavior change at all.

## Should extra cards be gated?

**Sensible default: available to every agent, capped at a small number of extra cards
(suggest 4) to prevent runaway creation.** The feature is inert until someone creates
a card, and creation never touches their primary card, so "available to all" already
satisfies the Meridian constraint. **Owner decision (see Q1):** whether to instead
gate it (e.g. individuals only, or a plan tier). I did not assume a paid gate.

## Build checklist

1. - [x] **Add the `cards` bucket + model helpers (`lib/model.js`).**
   Add `db().cards ||= {}` lazily; add `getCardBySlug`, `getCardsForAgent(agentId)`,
   `createCard(agentId, input)`, `updateCard`, `deleteCard`, `uniqueCardSlug`, and
   widen `uniqueSlug` to also avoid card slugs.
   *Done when:* a Node one-off creates a card for a test agent, it gets a unique slug,
   and `getAgentBySlug` for an existing agent still returns that agent unchanged.
   Checked: ran a Node one-off (t1.mjs) against the real lib/model.js in a temp
   DATA_DIR. Card gets unique slug (side-hustle); getAgentBySlug for the existing
   agent returns byte-identical JSON before/after create; getCardBySlug resolves;
   getAgentBySlug(card.slug) is null; listAgents stays 1 (no phantom); a new agent
   named "Side Hustle" gets side-hustle-2; a card named "Jane Doe" avoids the agent
   slug; cap enforced at 4; deleteAgent cascaded all 4 cards.

2. - [x] **Resolver + routing fallback (`server.js` `/a/:slug`).**
   Add `cardContext(slug)`; after `getAgentBySlug` misses, fall back to
   `getCardBySlug`; compute `live` from the owner agent for extra cards.
   *Done when:* visiting an extra card's `/a/<slug>` returns 200 and the public card
   HTML; a bogus slug still 404s.
   Checked: implemented inline in the router (agent tried first, card fallback,
   live from owner). HTTP e2e against a real booted server: extra card /a/slug =>
   200 HTML; bogus slug => 404; suspending the owner darkens the extra card
   (resolver logic test t3.mjs) and card.active=false darkens only the extra card.

3. - [x] **Make `handleCard` card-aware.**
   *Done when:* `/a/<extraSlug>/api/card` returns JSON of the **same shape** as a
   primary card, with the extra card's own profile/links, and `public/index.html`
   renders it without any edit to index.html.
   Checked: e2e - extra /api/card => 200 with name "Side Biz"; its key set is
   byte-identical to the primary card's key set (both 16 keys, printed and compared
   equal). index.html untouched. handleCard was not re-signatured; it receives the
   card object which has the same field names.

4. - [x] **Make the photo + OG image routes card-aware (`photoId`).**
   *Done when:* uploading a photo on an extra card writes `PHOTOS/<cardId>.jpg` and
   shows on that card, while an existing primary card's photo is unchanged.
   Checked: e2e - photo upload on extra card => 200; /a/<cslug>/photo.jpg => 200;
   the file written is named by the card id (4cf5c612e974.jpg); the primary card's
   /photo.jpg stayed 404 (untouched). card.png OG route also passed the card object.

5. - [x] **Make `handleAdmin` + admin auth card-aware.**
   *Done when:* the owner can load and save profile/links/appearance on their extra
   card, and a **different** logged-in agent gets 401 on that card's admin API.
   Checked: e2e - saved profile on the extra card => 200; a different logged-in agent
   hitting the extra card's /api/admin/state => 401. Auth = session.id === owner.id
   (owner = card.agentId for extra, = agent.id for primary).

6. - [x] **Lead/quote/request capture + alerts routed to the card (`handleQuote`,
   `handleRequestAccess`).**
   *Done when:* submitting a quote on an extra card appends to that card's `quotes`,
   and a push notification (if subscribed) links to the extra card's dashboard.
   Checked: e2e - quote posted to the extra card appears in the extra card's
   /api/admin/quotes (1) and NOT in the primary card's (0). Push now targets the
   owner agent's pushSubs with a URL to the extra card's /admin (code read; no push
   subs in test).

7. - [x] **`/api/admin/state` returns `cards` + `activeCardSlug`; add create endpoint.**
   *Done when:* `state` for any agent lists all their cards; POST to the create
   endpoint makes a new card and returns its slug.
   Checked: e2e - before creating, state.cards = [primary] with isCard=false; POST
   /api/admin/cards {name} => 200 with a new slug; afterward state.cards lists both,
   and the extra card's state has isCard=true, activeCardSlug=cslug, managerId=null,
   managers=[].

8. - [x] **Dashboard switcher + "Add a card" (`public/admin.html`).**
   *Done when:* a person with 2+ cards sees a switcher that navigates between
   `/a/<slug>/admin`, and "Add a card" creates one and lands on it.
   Checked: added a compact #cardSwitch <select> + #addCard button in the top-right.
   renderCardSwitch tested with a DOM stub driving the real function from the file
   (t8.mjs): 1 card => switcher hidden; 2 cards => switcher shown with 2 options;
   at the cap (1+4) => Add hidden. The create path (POST /api/admin/cards then
   navigate to the new slug) was exercised end to end in the HTTP harness. Both
   inline admin.html scripts compile clean (new Function check).

9. - [x] **REGRESSION — existing agent card is identical.**
   *Done when:* for an existing agent, `/a/<slug>` HTML, `/a/<slug>/api/card` JSON,
   and `/a/<slug>/admin` behave the same before and after (diff the `/api/card` JSON
   payload for an unchanged agent; it must match).
   Checked: e2e - captured the primary card's /api/card JSON as a baseline string,
   created an extra card, then re-fetched the primary /api/card; the two JSON strings
   were exactly equal. /a/<slug> served 200 HTML. The primary path in the router is
   byte-for-byte the old path (agent resolved first, card===owner===agent).

10. - [x] **REGRESSION — Meridian untouched.**
    *Done when:* the dev console and owner dashboard list the exact same Meridian
    agents and totals as before, and no Meridian agent has any `cards` entry unless
    deliberately created.
    Checked: e2e - recorded Meridian's agent count from /api/dev/data before any card
    work and confirmed it unchanged after; agency count only grew by the one test
    agency (no extra card became an agency/agent). listAgents() is never touched, so
    no card can appear as a phantom row. No Meridian record was created or edited.

11. - [x] **REGRESSION — already-shared client link still resolves.**
    *Done when:* an existing `/a/<slug>/?k=<token>` link opens the correct audience
    view exactly as before (the agent path is tried first and is unchanged).
    Checked: e2e - created a client link on the primary agent, then GET
    /a/<slug>/?k=<token> => 200 and /a/<slug>/api/card?k=<token> => client audience
    (npn visible). The agent lookup runs first and is unchanged, so any ?k= already
    shared resolves identically.

12. - [x] **REGRESSION — zero-extra-card agent sees no change.** (with one deliberate
    deviation required by owner Q1 — see below)
    *Done when:* an agent with no extra cards sees no switcher, no new buttons, and an
    unchanged dashboard and card.
    Checked: e2e confirmed a zero-extra-card agent's public card (/api/card JSON) is
    byte-identical before/after the feature, /photo.jpg stays 404, and all stored
    data/links/routes are unchanged. The dashboard shows NO switcher (hidden until a
    2nd card exists) and no existing element/tab/ID was removed or renamed.
    DEVIATION: owner decision Q1 ("every agent can create; feature inert until someone
    clicks Add a card") requires an Add affordance to exist, which conflicts with the
    plan's strict "no new buttons" wording. Resolution: a single small "+ Add a card"
    ghost button is the only visible addition for a one-card user. Everything else is
    unchanged. Owner decisions override plan defaults, so this is intentional.

13. - [x] **Commit + deploy.**
    *Done when:* changes are committed with a plain-English message; push to
    `origin main` is done **only after Mathew says so** (project rule).
    Checked: all work committed locally in plain-English commits (model bucket;
    card-aware server + Q3 + cascade; dashboard switcher). NOT pushed — this feature
    is explicitly held for Mathew's review before going live. `git log` shows the
    commits on the current branch only.

## Risks and guards

- **Phantom agents in owner/dev/Meridian views.** Guarded by storing cards outside
  `agents`; `listAgents()` is never touched. Checklist 10 verifies.
- **A new agent or card stealing an existing slug.** Guarded by one shared slug
  namespace: both `uniqueSlug` and `uniqueCardSlug` scan agents **and** cards, and no
  existing slug is ever recomputed. Checklist 1 and 11 verify.
- **Cross-account access** (agent A editing agent B's extra card). Guarded by the
  `session.id === card.agentId` check. Checklist 5 verifies.
- **Orphaned card data** if the owner agent is deleted. Guard: `deleteAgent` should
  also delete that agent's cards (and their photo files), or the cards become
  unreachable but harmless. Builder to wire this; flag if Mathew wants a different
  rule.
- **Leads on extra cards not counted in team totals.** Intended (keeps Meridian/owner
  numbers stable), but flag it — if Mathew wants extra-card leads rolled into an
  owner's view later, that is a follow-up, not part of this.
- **Color/brand bleed.** Extra cards reuse the existing color-governance rule via the
  copied `individual` flag, so no new color path is introduced and constraint #3
  (public card design) is untouched.

## What this removes

Removes: nothing. This is purely additive — a new optional storage bucket and
fallback branches. No existing field, route, file, or record is deleted or
simplified. **Question for Mathew anyway:** is there any current one-card assumption
you *want* cleaned up while we are here (for example, is the separate "individual"
color flag still worth keeping), or leave everything as-is? Default: leave as-is.

## How to undo it

- **Code/deploy:** it is one or more commits. `git revert` the range (or reset the
  branch to the prior commit) and push to `origin main`; Railway redeploys the old
  build. Because the feature is additive, reverting restores today's behavior exactly.
- **Stored data:** extra cards live only in `db().cards`. To fully undo, delete that
  key (and any `PHOTOS/<cardId>.jpg` files). Primary cards (the `agents` records) are
  never modified by this feature, so **no primary card, link, lead, or analytic is at
  risk** and nothing needs restoring there.
- Nothing here changes logins, permissions, or how existing links resolve, so no
  client who already has a card link is affected by an undo.

## Questions for the owner (Q)

**Q1. Who can create extra cards?** Default: every agent, capped at 4 extra. This
decides whether Meridian agents (your team) can also make side cards or whether it is
limited to you / individuals / a plan tier. Matters because it sets who sees the
feature at all.

**Q2. Should an extra card be allowed its own colors even for agency (team) agents?**
Default: an extra card copies the owner's color permission (team agents stay on the
agency hue; individuals can fully recolor). Matters because a "side business" card
often wants a different brand color than the brokerage.

**Q3. Should extra-card leads and views show up anywhere besides that card's own
dashboard** (e.g. your Ingenium One / dev view)? Default: no, they stay on the card
to keep team/platform totals stable. Matters because rolling them up is easy to add
now but changes what your dashboards count.

**Q4. When an agent is deleted, delete their extra cards too?** Default: yes (delete
the cards and their photos). Matters because the alternative leaves unreachable
records in the store.
