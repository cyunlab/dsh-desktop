---
status: accepted
---

# Use isolated incremental targets with sccache

Desktop keeps a separate Cargo `target` directory for every development worktree, leaves Cargo incremental compilation enabled for main and active worktrees, and uses one bounded local sccache service for reusable rustc results. Agent Cargo commands remain serialized through a lock in the Git common directory because cache misses, build scripts, and final linking still compete for the same machine resources.

Cargo Agent and Tauri dev/build entry points configure the same sccache directory, 2 GiB default capacity, rustc wrapper, and current-worktree `SCCACHE_BASEDIRS`. Missing sccache degrades to an explicitly warned ordinary compilation rather than blocking development. Cache status and cleanup are repository commands; cleanup validates the destination and removes only sccache data.

Divergent worktrees never share `CARGO_TARGET_DIR`. Their Cargo fingerprints, build-script state, final artifacts, and incremental data remain isolated. A worktree target is removed only after the associated work is merged and the worktree is retired. Local incremental is not disabled merely to improve sccache eligibility; the intended layering is fast edits from the active target and cross-worktree reuse where rustc invocations are cacheable.

GitHub Actions uses a commit-pinned Rust cache action instead of the developer-machine sccache directory. Cache keys remain isolated by runner platform, architecture, Rust environment, and dependency manifests. Release packages, updater signatures, Apple signing material, and final signed artifacts are never treated as shared Rust cache entries.
