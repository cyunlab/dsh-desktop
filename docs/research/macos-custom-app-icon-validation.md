# macOS 安装后自定义应用图标：验证结果与实施方案

验证日期：2026-09-20。代码基线：`1cdb143a5e105b0b443439b3c60f38858b1e0856`。范围为用户安装默认发行包后，选用自己的图片，使 Finder 中的应用图标与运行时 Dock 图标改变，并在应用更新后恢复选择。本次只增加研究与验证材料，尚未实现产品功能。

后续功能设计以 [2026-09-22 图标方案](./macos-custom-app-icon-plan.md) 为准，采用先保存用户选择、每次启动重新应用的流程；本文保留当时实验及方案讨论。

## 结论

建议采用 **应用自身调用 `NSWorkspace.setIcon`，配合 `NSApplication.applicationIconImage`，并把用户偏好保存在 `.app` 外** 的方案。技术可行性已获得本机实证，适合进入实现阶段。

本机正式公证发行包更换图标后，普通验签、公证票据和系统执行策略检查均通过，实际打开了 Tauri 窗口。全量 `codesign --strict` 因新增的 Finder 图标元数据失败，不能把这个单项结果直接解释为应用无法运行。独立签名原生应用自行设置、恢复图标均成功，恢复后严格验签也恢复通过。

目前未完成集成进 Desktop 的正式版本验收、干净虚拟机中的隔离属性下载测试、完整 Host/Client Ready、系统重启和已固定 Dock 图标的视觉验收；不能据本次结果承诺所有 macOS 版本及全部 Dock 缓存场景都已验证。

## 测试对象与方法

- 主机：macOS 26.6.2（25G83），Apple Silicon arm64。
- 正式对象：[仓库 v2.1.12 发布包](https://github.com/cyunlab/dsh-desktop/releases/tag/v2.1.12)，资源为 `dsh-desktop-darwin-aarch64-updater.app.tar.gz`。
- 压缩包 SHA-256：`218e305674db53f1d4090990f9758778ba624b265bfae5404dedcd6507c6d9dd`。
- 签名：Developer ID Application，Team ID `22T75PGDYY`，Hardened Runtime，附有公证票据；发行包 CDHash 为 `5d63bbf78f507adbb8f854e7f6f22e0037b9423c`。
- 所有图标变更针对临时目录的副本或自建测试应用，没有修改 `/Applications` 中现有安装的应用，也没有重签正式发行副本。
- 测试图片是 AppKit 生成的橙色 `DI` 标记。系统读取的图片已保存为 PNG；这些是 API 图标读回结果，不是 Dock 截屏。

证据目录：[macos-custom-app-icon-validation](./macos-custom-app-icon-validation/README.md)。签名与策略原始输出见 [checks.jsonl](./macos-custom-app-icon-validation/checks.jsonl)，环境、图像摘要及覆盖范围见 [manifest.json](./macos-custom-app-icon-validation/manifest.json)。

## 实测结果

### 正式发行包

| 检查 | 默认图标 | 自定义图标后 |
| --- | --- | --- |
| `codesign --verify --deep` | 通过 | 通过 |
| `codesign --verify --deep --strict` | 通过 | 失败，明确指出 `com.apple.FinderInfo` |
| `xcrun stapler validate` | 通过 | 通过 |
| `spctl --assess --type execute` | `accepted / Notarized Developer ID` | 同样通过，定制后检查使用 `--ignore-cache --no-cache` |
| `syspolicy_check distribution --json` | 退出码 0，空问题列表 | 退出码 0，空问题列表 |

额外将严格项拆开检查：带自定义图标的正式副本通过 `--strict=symlinks`，失败于 `--strict=sideband`，与 Finder 元数据错误一致。该记录位于 `final-components` 阶段。

Finder 窗口实际显示了新的橙色图标。通过 LaunchServices 启动定制副本，实际观察到 Tauri 的 `tauri://localhost` 窗口；退出一次并重新启动后再次打开窗口，系统读取的应用图标仍与自定义图标一致。`NSRunningApplication.icon` 的运行中读回结果也一致。

为避免启动真实 Harness Host，本次显式将 `DSH_NODE_PATH` 指向不存在的临时可执行文件，因此窗口随后显示预期的 Startup failed。**这个结果证明修改图标后原生程序与 WebView 能启动，不代表完整客户端 Ready 测试。** 没有把命令退出码替代为完整启动证据，也没有把 `NSRunningApplication.icon` 等同于已固定 Dock 的逐像素观察。

### 应用自身设置与恢复

另外编译了一个最小 Cocoa 应用，以 Developer ID 签名并开启 Hardened Runtime，从正常应用进程内部修改自己的图标。它未做公证，只用于验证接口及自身写入路径；不替代上面的正式公证包测试。

| 操作 | API 返回值 | 文件图标读回 | 运行时图标读回 | 严格验签 |
| --- | --- | --- | --- | --- |
| 初始状态 | — | 默认 | 默认 | 通过 |
| 设置自身图标 | `true` | 自定义图片 | 自定义图片 | 因 FinderInfo 失败 |
| 恢复自身默认 | `true` | 与初始文件图标 SHA-256 一致 | 与初始运行时图标 SHA-256 一致 | 重新通过 |

交互记录见 [native-app-events.jsonl](./macos-custom-app-icon-validation/native-app-events.jsonl)，可复查源码见 [self-icon-validation.m](./macos-custom-app-icon-validation/self-icon-validation.m)。

出现过一个必须保留的失败案例：外部命令行工具对已经启动过的正式副本执行恢复时返回 `false`，部分图标数据已被删除，FinderInfo 仍残留，读回变成通用文件夹图标。给外部工具签上相同 Team ID 后仍失败；对从未启动的另一副本，设置与恢复均成功。**目前没有证据确定这是 App Management、进程责任归属、运行状态还是其他系统行为。** 不能据此断言仅同 Team 签名就能修复，也不能假设 API 返回失败时完全没有副作用。产品应在应用内部调用，并实现恢复失败的状态保留与重试。

### 整包更新模拟

现有 macOS 更新器使用目录替换安装新 `.app`。本次在临时目录以同版本正式包副本模拟这一过程，结果为：

1. 替换前，系统图标读回与自定义 PNG 一致。
2. 将整个目录替换为原始发行副本，并执行现有更新器的 `touch` 后，系统图标恢复默认，新目录严格验签通过。
3. 使用保存在 `.app` 外的 PNG 再次调用 `setIcon`，返回 `true`，系统图标重新与用户图片一致。

记录见 [update-simulation.jsonl](./macos-custom-app-icon-validation/update-simulation.jsonl)。这是对目录替换与图标恢复机制的验证，**没有执行真实跨版本自动更新流程**。

### 排除的环境干扰

初次在工具沙箱里运行签名检查时，系统信任服务访问受限，同一原始发行包被报为签名无效，证书 Authority 也不可用。经批准在沙箱外重新检查后，原始包全部通过。原始日志保留了 `original` 阶段，但结论使用 `original-unsandboxed` 及后续沙箱外结果。沙箱内生成的不正确深色图标也被排除，未作为证据图片保留。

## `strict` 对本项目意味着什么

当前仓库明确调用全量 strict 的位置包括默认发行包构建检查 [build.yml](../../.github/workflows/build.yml) 和原生更新发布验证 [native-update-platform-adapter.mjs](../../scripts/native-update-platform-adapter.mjs)。生产更新器的下载包验证使用独立的 minisign 签名；本次检查的启动、安装路径没有对用户现有安装主动执行这条 `codesign --strict` 命令。

因此默认发行包继续严格检查、签名和公证即可。用户安装后产生的 Finder 图标元数据，应与签名保护内容损坏区分。将来给发布验证增加自定义图标用例时，要先验证原始产物，再分别检查定制后的普通验签、具体 strict 项、系统策略和真实启动；不能对所有非零退出一律放行。

Apple 开源 Security 将 FinderInfo/ResourceFork 限制放在 `kSecCSRestrictSidebandData` 条件下；公开的策略评估路径没有加入该选项。这能解释本次观察的差异，但不是当前所有 Gatekeeper 路径的保证。[Apple bundlediskrep.cpp](https://github.com/apple-oss-distributions/Security/blob/main/OSX/libsecurity_codesigning/lib/bundlediskrep.cpp#L699-L725)、[Apple policyengine.cpp](https://github.com/apple-oss-distributions/Security/blob/main/OSX/libsecurity_codesigning/lib/policyengine.cpp#L381-L438)

## 实施方案

### 原生接口与保存位置

在 Desktop shell 内实现 macOS 图标能力，目标始终是当前安装的应用包：

```swift
// 为当前安装的应用设置 Finder 图标，并同步本次运行的 Dock 图标。
func applyIcon(_ image: NSImage) throws {
    guard NSWorkspace.shared.setIcon(
        image, forFile: Bundle.main.bundlePath, options: []
    ) else { throw IconError.applyFailed }
    NSApplication.shared.applicationIconImage = image
}

// 恢复应用默认图标；原生操作成功后再清除保存的用户偏好。
func resetIcon() throws {
    guard NSWorkspace.shared.setIcon(
        nil, forFile: Bundle.main.bundlePath, options: []
    ) else { throw IconError.resetFailed }
    NSApplication.shared.applicationIconImage = nil
}
```

这段是接口示意，正式实现放在 Tauri 的 Rust/macOS 原生适配层，包含错误类型、线程调度与状态保存。`setIcon` 应串行调用，`NSApplication` 操作放在主线程。Apple 文档确认前者设置文件图标，后者是运行中的 Dock 覆盖；仅使用后者无法完成 Finder 的持久图标需求。[NSWorkspace.setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:))、[NSApplication.applicationIconImage](https://developer.apple.com/documentation/appkit/nsapplication/applicationiconimage)

用户选择 PNG/JPEG 后提供方形裁剪预览，以 Image I/O 限制解码体积与像素、处理方向并规范化为 PNG。建议保存 1024 × 1024 的 sRGB 源图，保留透明度；这是工程选择，`setIcon` 文档描述的文件图标表示最大尺寸为 512 × 512，不能承诺它原样保存 1024 表示。

图片、图片摘要和偏好存入 Tauri `app_data_dir()/appearance/`。不要只保存原始图片路径，以免用户删除下载文件后丢失；不直接替换 `Contents/Resources/*.icns` 或修改 `Info.plist`。

### 操作与失败处理

- 选择图片后先验证并暂存，串行调用文件图标接口；成功后提交偏好并同步运行时 Dock。考虑偏好提交失败和进程中断，保留可恢复的旧状态或操作记录。
- 恢复默认时先调用 `setIcon(nil)`，成功后清除偏好并恢复 Dock；失败时保留原选择，报告未完成，不显示成功。
- API 失败可能有部分副作用，应尝试恢复上次已提交的选择；再次失败则记录待恢复状态，在下一次明确操作或启动时重试。不能无限循环写属性。
- 确认当前进程来自正常 `.app`，对开发运行、只读 DMG、不可写安装提供明确结果。`Bool == false` 本身不提供准确失败原因，只有证据充分时才能向用户断言“权限不足”。
- 本方案修改的是这份 `.app` 的文件图标。多人共用同一份安装时，文件图标也共用；它不天然是每个 macOS 账户独立的外观。首版优先支持用户可写的安装位置。

### 启动与更新恢复

- 每次启动读取已提交的偏好，恢复运行时 Dock。只有检测到应用包被替换、路径或选择变化、或此前应用失败时，才重新设置持久文件图标。
- 在现有 [install_macos_app](../../src-tauri/src/desktop_capabilities/app_update/tauri_adapter.rs) 成功替换 `.app` 后，尽力重新应用已保存的图片，使用户暂时不重开应用时也有机会保留文件图标。该恢复步骤必须纳入真实更新与权限测试，不能仅凭模拟宣称完成。
- 新版本启动时再次兜底恢复。图标恢复失败不撤销已成功的应用更新，也不阻断 Host 启动；由图标能力单独报告状态。
- 已固定 Dock 的缓存刷新时机没有本次验证可依赖的保证。实现中不通过强制结束 Dock 或修改系统数据库来获得即时刷新。

### 仓库落点与接口

建议新增 `src-tauri/src/desktop_capabilities/app_icon/`，封装偏好、应用/恢复操作与 macOS Adapter。在 `packages/desktop-capabilities` 暴露任务级的选择图片、恢复默认、观察状态接口，由 Desktop 自己打开选图/预览界面，不向前端暴露任意应用路径写入接口。按 [ADR-0017](../adr/0017-expose-typed-domain-interfaces-for-desktop-capabilities.md) 接入 Desktop-owned surface，保持上游 Harness 子模块只读。

建议分两步交付：先完成 macOS 原生能力、选择/恢复界面及启动恢复，再接入整包更新后的恢复并完成发行包验收。测试集中在偏好保存失败、原生失败及部分失败、更新替换、恢复默认和生命周期不受影响；不以 API mock 成功替代系统验收。

## 上线前尚需完成的验收

1. 将上述逻辑集成进正式签名、公证的 Desktop，让它在真实安装位置自行设置、恢复，完整启动到 Ready。
2. 按 Apple 建议，在干净机器或可还原 VM 中从带 quarantine 的正常下载流程安装、首启、定制、退出、再次打开，覆盖受支持的 macOS 与架构。现有开发机器的策略缓存不能替代这一步。[Apple：Testing a Notarised Product](https://developer.apple.com/forums/thread/130560)
3. 视觉确认 Finder、运行中 Dock、退出后的固定 Dock、注销/重启后的图标，以及恢复默认；区分立即刷新与需要重开/刷新才更新的情况。
4. 真实前一版本到下一版本更新，覆盖选择图标后退出安装、暂不重启、随后重启；不可写位置给出明确失败，图标失败不阻断更新。

完整一手资料与 API 契约另见 [macos-custom-app-icon-sources.md](./macos-custom-app-icon-sources.md)。
