# Plan: gold redesign + first-time guided tour (Ingenium One)

Decided by Matt, 2026-12-06:
- Redesign goes in FIRST (gold-on-black "Tactile" look from the redesign preview artifact
  https://claude.ai/artifact/Hv5CxP1iKdtSTSdAe7M2tA), then the tour on top of it.
- Tour = guided tap-through on the real screens (not a video). Clickable preview:
  /home/claude/ads/redesign/tour/index.html (9 steps + welcome + replay).
- Who sees it: NEW signups only. Existing users can replay it from Settings.
- Who edits it: Matt only, from the /dev console. One tour for everyone.
- Nothing goes live until Matt says so. Work on a branch, test locally, show him, then push.

## Checklist
1. [ ] Redesign the agent dashboard (public/admin.html) to the gold Tactile look.
   Done when: screenshots at 390px match the preview for Home, CRM, Reviews, Chat, Calendar, Verify.
2. [ ] Redesign the public card (public/index.html) to the gold Tactile card.
   Done when: card at 390px matches the preview card (photo crest, Save my contact, Wallet, actions, QR).
   Keep Meridian Life Group's own look working (agency "meridian").
3. [ ] Tour data: store.tour = {on, steps[{id, target, title, text, on}]} with the 9 default steps.
   GET /api/tour (signed-in agent), POST /api/dev/tour (dev session only, input checked).
   Done when: curl shows defaults; dev save changes them; non-dev save is refused.
4. [ ] Tour player in admin.html: welcome screen, spotlight + tip, Next/Back/Skip, dots.
   Shows once for agents created after launch (agent.tourSeenAt empty + agent.createdAt >= tour launch date).
   Marks seen on finish or skip. "Replay tour" button in Settings.
   Done when: a new test agent sees it once; an old agent does not; replay works.
5. [ ] Tour editor in dev.html: list steps, edit title/text, reorder, turn on/off, add/remove, preview.
   Done when: an edit in /dev shows up in the tour for a new test agent.
6. [ ] Hold the Apple Wallet step OFF until Wallet is built (waiting on Matt's answer).
7. [ ] Checker pass, screenshots to Matt, then push only when he says go.

## Waiting on Matt
- Keep or drop the Apple Wallet step for now (recommended: drop until Wallet works).
- "Go" to start building.
