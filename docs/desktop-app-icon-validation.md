# Desktop 图标能力实现验收

日期：2026-09-22，2026-09-23 复验两方法接口。环境：macOS 26.6.2（25G83）、Apple Silicon、Node 24.19.0；实现分支 `codex/desktop-app-icon`。本记录针对集成后的 Desktop，实现接口见 [能力包说明](../packages/desktop-capabilities/README.md)，早期系统 API 实验见 [原验证记录](./research/macos-custom-app-icon-validation.md)。

## 已完成检查

| 检查 | 结果 |
| --- | --- |
| `pnpm build`、macOS Tauri debug `.app` 构建 | 两方法版本通过；原生构建使用仓库 Cargo 锁，测试包使用独立 E2E identifier |
| `pnpm typecheck` | 两方法版本通过，包含公共声明、提供者、内置更新消费者和 E2E 类型 |
| `pnpm test --maxWorkers=2` | 两方法版本 244 项通过 |
| 两个 workspace 包的 `test` | 能力包 25 项通过；更新消费者 12 项通过 |
| `pnpm test:integration` | 两方法版本 3 项通过 |
| `scripts/cargo-agent.sh test --manifest-path src-tauri/Cargo.toml` | 两方法版本 106 项通过，1 项既有测试按原配置忽略 |
| `scripts/cargo-agent.sh fmt --all --manifest-path src-tauri/Cargo.toml -- --check` | 通过 |
| `scripts/cargo-agent.sh clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | 通过 |
| 真实 `.app` 的图标 E2E | 两方法版本通过：设置、提供者卸载/重载、恢复默认；公共对象仅含 `setImage`/`reset`，两个原生目标均返回 `applied` |
| 桌面生命周期 E2E | 2026-09-22 版本的延迟启动、Retry、Prolonged、就绪后崩溃、顽固子进程清理 5 个场景通过；两方法变更未涉及该流程 |
| 完整 real-harness 场景 | 2026-09-22 版本的图标及外链用例通过；单实例聚焦用例失败，详见下文；两方法版本仅复验聚焦图标用例 |

`tests/integration/desktop-provider.test.ts` 将消费者示例复制到仓库外，只安装公开开发依赖，生成独立 Client bundle，再用正式 DSH ClientModuleSystem 与 Cordis 检查服务共享和生命周期。消费者无需安装私有能力包，产物不导入其运行时。真实 CLI 集成还检查 Web boot manifest 确实包含提供者和更新消费者，避免只收到 HTML 却遗漏 Client 插件。

图标 E2E 使用实际发布 CLI、正式 Client loader、loopback WebView、Tauri IPC 和 AppKit，不模拟原生命令。`DSH_TEST_APPLICATION_PATH` 指向测试 `.app` 内的可执行文件，文件图标断言只在此类真实 bundle 路径下启用。两方法版本验证设置、提供者卸载/重载和恢复默认；持久化与启动恢复另由 Rust 文件系统测试覆盖。结果和原始日志位于 `test-results/app-icon/two-method-e2e/`。

WDIO 的 embedded driver 随最后一个原生窗口退出，随后删除 session 会出现连接拒绝。此结果只在测试完成标记为 passed、原生退出顺序正确、CLI/backend 全部退出且 loopback 端口关闭时，按仓库已有 `expectedNativeShutdownDisconnect` 规则接受。原始日志和完成证据保留在 worktree 的 `test-results/app-icon/`。

2026-09-22 的完整 real-harness 回归未整体通过：`focuses the existing Desktop without starting another Host on a second launch` 的断言期望 `focused=true`，实际记录为 `focused=false`；`showOk`、`focusOk`、`unminimizeOk`、`visible` 均为 true，`afterMinimized=false`，没有多启动 Host。此失败未被当作正常 backend 断连接受。本次仅运行新两方法图标用例，未改变该聚焦逻辑或降低原有断言。

## 持久化与故障覆盖

Rust 图标领域测试使用真实临时文件系统，覆盖保存后原生目标部分失败、新运行实例恢复、明确恢复默认、无配置不触发应用、提交失败保留旧图片、损坏配置和图片缺失。macOS 图片测试经过真实 Image I/O，检查 PNG/JPEG、EXIF 方向、透明补边、1024/96 尺寸及像素和输入大小限制。

图标能力测试覆盖恰好两个公共方法、Blob 读取前排序、初始化期间卸载、连接失败后重新探测但不重放，以及旧 Desktop、普通 Web 和非 macOS 的能力降级。更新能力的观察接口及其测试保持不变。

## 审核结果

规范审核发现的悬空符号链接覆盖问题已修复：缓存目录、文件和所有权标记均使用不跟随链接的检查。新增用例先复现失败，再验证拒绝并保留原链接。

需求审核发现的更新后恢复顺序问题已修复：平台替换成功后立即恢复图标，然后清理 staging；清理失败也会先执行恢复。回归测试通过真实文件系统故障覆盖正常退出、不重启的情况，并验证 Deferred 安装不会提前恢复。两个审核轴复核后均无剩余发现。

2026-09-23 两方法接口复核未发现需求遗漏。规范复核发现更新后的同一次恢复错误会打印两次，现改为工作线程记录原生恢复错误、更新调用处仅记录排队或回执失败；全量 Rust 测试已重新通过。

## 验收边界

本次真实桌面验收证明原生 API 完成设置；固定 Dock 在应用退出后的可见刷新、系统重启后的可见刷新、真实跨版本自动更新和手动重装仍需发布验收。保存/恢复和更新回调的故障语义已有自动测试，但不等同于上述完整用户流程的视觉验收。

本轮未在 Windows/Linux 主机执行构建；这些平台首版只提供稳定的图标不可用状态。测试包没有用于正式发布，未执行发布或 npm 上传。
