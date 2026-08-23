---
"@iyulab/git-fresh": patch
---

Fix a crash during `git fetch` when a submodule's upstream branch was ever rebased. Every fetch now
passes `--recurse-submodules=no`: git-fresh already fetches and merges each submodule explicitly and
does not need git's own on-demand submodule recursion, which walks every newly-fetched commit's
submodule pointer (not just the tip) and can fail the whole fetch if an intermediate, no-longer-tip
commit still points at a commit the submodule's remote has since made unreachable.
