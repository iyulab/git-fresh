---
"@iyulab/git-fresh": patch
---

Add a one-line "what to do next" hint to `dirty`, `unpushed`, `no-upstream`, and `unsafe-path` stop
output, matching the hint `no-upstream` already had. Previously only the raw evidence (a `git
status` excerpt, an unpushed commit list) was shown, with no indication of the next action.
