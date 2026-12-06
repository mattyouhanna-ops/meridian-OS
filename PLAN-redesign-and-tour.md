# Plan: gold redesign + first-time guided tour (Ingenium One)

Decided by Matt, 2026-12-06:
- Redesign goes in FIRST (gold-on-black "Tactile" look from the redesign preview artifact
  https://claude.ai/artifact/Hv5CxP1iKdtSTSdAe7M2tA), then the tour on top of it.
- Tour = guided tap-through on the real screens (not a video). Clickable preview:
  /home/claude/ads/redesign/tour/index.html (9 steps + welcome + replay).
- Who sees it: NEW signups only. Existing users can replay it from Settings.
- Who edits it: Matt only, from the /dev console. One tour for everyone.
- Nothing goes live until Matt says so. Work on a branch, test locally, show him, then push.

## Tour steps (default set, editable in /dev). Matt: "add all of the new features"
Welcome: "Welcome to Ingenium One" / "Your card is ready. Let's take a quick tour so you know where everything is."
1. Photo (card crest): "Add your photo" / "Tap your photo to add a headshot. People remember faces."
2. Name + title: "Your name and title" / "Tap any line to edit it. Changes show up for everyone right away. No reprints."
3. Save my contact: "Save my contact" / "The big one. One tap and you land right in their Contacts."
4. Apple Wallet: "Apple Wallet" / "Add your card to Wallet so it is always one swipe away." (OFF by default until Wallet is built; Matt flips it on in /dev)
5. Call / text / share: "Call, text, share" / "People can reach you in one tap. Share sends your card by text or link."
6. QR: "Your QR code" / "Anyone can scan it with their phone camera. No app needed."
7. Colors: "Make it your color" / "Pick your color in Settings. Your card, buttons, and QR all match."
8. Multiple cards: "Up to 5 cards" / "One login, up to 5 cards. Work, side hustle, personal. Switch in one tap."
9. Home stats: "Know who looked" / "Home shows your card views, new leads, and how you are doing this month."
10. Smart links: "Smart links" / "Make a link for each person or place. Pause it, or see when it gets opened."
11. Lead alerts: "Instant lead alerts" / "Turn on notifications and your phone buzzes the second someone reaches out."
12. CRM: "Your pipeline" / "Track every lead. Pick the pipeline that fits your trade."
13. Verify: "Get verified" / "We check your license against official state records and show a badge on your card."
14. Reviews: "Reviews" / "Collect reviews and show the best ones on your card."
15. Live chat: "Live chat" / "People can message you right from your card. Reply from here."
16. Calendar: "Google Calendar" / "Connect your calendar so bookings land right on it."
17. Team: "Bring your team" (owners only) / "Add your team on one monthly plan, billed per person."
18. Paper cards: "Paper cards, coming soon" / "Soon you can order paper cards with your QR printed on them, right in the app."
Done: "You're all set" / "Replay this tour anytime from Settings."
Steps whose feature is not in the app yet (or not on the user's plan) are skipped automatically, not shown pointing at nothing.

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
