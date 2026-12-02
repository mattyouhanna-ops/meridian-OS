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

(updated as each item lands)
</content>
</invoke>
