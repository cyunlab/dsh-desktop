# Rust worktree 构建与缓存

Desktop 的本地 Rust 构建使用三层机制：每个 worktree 独立的 Cargo `target`、开发 profile 默认开启的 incremental，以及跨 worktree 共享的 sccache。所有 Agent Cargo 命令继续通过 Git common dir 中的仓库级锁串行执行，避免多个冷编译同时争抢 CPU、内存和磁盘。决策见 [ADR-0022](../adr/0022-use-isolated-incremental-targets-with-sccache.md)。

## 首次准备

macOS 安装：

```bash
brew install sccache
```

Windows 安装：

```powershell
winget install Mozilla.sccache
```

安装后检查：

```bash
pnpm rust:cache:status
```

如果没有安装 sccache，仓库脚本会明确警告并继续普通 Cargo/Tauri 编译，不会阻断开发。本地缓存上限默认是 2 GiB，可通过 `SCCACHE_CACHE_SIZE` 临时覆盖。每次构建默认把当前 worktree 根目录写入 `SCCACHE_BASEDIRS`，减少不同 checkout 绝对路径对 cache key 的影响。

## Agent 与 worktree 规则

1. Cargo 命令统一通过仓库脚本：

   ```bash
   scripts/cargo-agent.sh check --manifest-path src-tauri/Cargo.toml
   scripts/cargo-agent.sh test --manifest-path src-tauri/Cargo.toml module::tests
   ```

2. 首次 Rust 验证前运行 `pnpm build`，生成 Tauri 配置要求的 `dist/`。
3. Tauri dev/build 继续通过 `pnpm tauri:dev`、`pnpm tauri:build` 或公开的 `pnpm package` 命令；这些入口与 Cargo Agent 使用同一套 sccache 环境。
4. main 与仍在开发的 worktree 保留 Cargo incremental。不要为本地开发设置 `CARGO_INCREMENTAL=0`。
5. 每个 worktree 保持自己的 `src-tauri/target`。不要让不同源码分支共享 `CARGO_TARGET_DIR`。
6. Issue 合并且 worktree 不再使用后，移除该 worktree，同时清理其 target。不要把 `cargo clean` 当作普通故障恢复步骤。
7. 实现期间优先 `check` 和受影响模块的聚焦测试；Issue 交付前再运行一次 Rust 全量测试。

## 查看与清理 sccache

查看缓存路径、2 GiB 容量限制、路径归一化根和命中统计：

```bash
pnpm rust:cache:status
```

重点观察 `Cache hits`、`Cache misses`、`Non-cacheable compilations` 和命中率。缓存目录存在并不等于跨 worktree 已获得收益，应以真实构建后的统计为准。

只有在缓存疑似损坏、切换了不兼容工具链或需要回收空间时才清理：

```bash
pnpm rust:cache:clean
```

该命令先停止本地 sccache 服务，验证目标是具体的 sccache 目录，再删除缓存内容。它不会删除任何 worktree 的 target，因此不会丢失 Cargo incremental 数据。清理后下一次构建会重新填充共享缓存。

不要手工递归删除从环境变量拼出的路径。显式 `SCCACHE_DIR` 的路径名称必须包含 `sccache`，否则安全校验会拒绝清理。

## CI cache

GitHub Actions 的 Rust job 使用固定 commit SHA 的 `Swatinem/rust-cache`。它按 runner OS、架构、Rust 环境和 lockfile 隔离缓存，并通过稳定的 Desktop shared key 让同平台的 test、E2E 和 release job 复用依赖产物。CI cache 不等同于本地 sccache，也不允许不同平台共享最终 target 或签名产物。

CI cache 可以关闭 incremental 以减少一次性 runner 的缓存体积；本地开发仍保留 incremental。Updater 安装 smoke 不编译 Rust，因此不接入 Rust build cache。

## 磁盘回收顺序

磁盘不足时按以下顺序处理：

1. 移除已合并、不再使用的 linked worktree，让其独立 target 一并删除。
2. 用 `du -sh <worktree>/src-tauri/target` 确认活跃 target 的实际占用，不清理仍在开发的 worktree。
3. 需要继续回收时运行 `pnpm rust:cache:clean`，最多回收共享缓存上限范围内的空间。
4. 只有确认主工作区增量产物不再需要时，才对主工作区执行 `cargo clean`；下一次构建会重新冷编译。
