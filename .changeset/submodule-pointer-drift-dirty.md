---
"@iyulab/git-fresh": patch
---

Stop treating a clean submodule's pointer drift (its checked-out commit merely differing from
what the parent repo's index records) the same as an actual uncommitted change. `git status`
reports both as an identical `M path` line, but only the latter risks losing work. A `dirty` run
now proceeds instead of stopping when every drifted entry is provably resolved by the pending
fast-forward/merge — e.g. when a teammate already pushed the pointer bump upstream and this
workspace's submodule happened to reach that same commit independently. Real changes (an actual
file edit, or a submodule with its own uncommitted content) still stop the run exactly as before.
