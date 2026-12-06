# Notes for Claude sessions in this repo

Read HANDOFF.md first.

## Nexus tasks close from commit messages
Matt tracks his work as tasks in Nexus (/nexus, Projects). Each task has a code like `T4F2A`.
When a commit finishes a task, put `Done T4F2A` on its own line in the commit message
(several codes are fine: `Done T4F2A, T1C93`). After Railway deploys, Nexus closes those
tasks on its own. If Matt gives you a task code, always use it in the final commit for that work.
Only name a task as done when the work is actually finished.
