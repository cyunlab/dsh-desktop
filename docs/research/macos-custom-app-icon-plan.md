# macOS 用户自定义应用图标方案

日期：2026-09-22。本文为已确认的实现依据：用户提供图片后立即应用，保存选择，在应用重装后的首次启动恢复。对应实现已加入 `codex/desktop-app-icon`，尚未发布；当前调用方式见 [能力包说明](../../packages/desktop-capabilities/README.md)，之前的验证报告保留实验记录。

第三方 DSH 插件接入方式见 [Desktop 能力插件方案](../desktop-capabilities-plugin-plan.md)：能力提供者插件注册 `ctx.desktop`，消费者通过自己的界面取得 File/Blob 并调用 `ctx.desktop.appIcon.setImage()`；本方案负责 Desktop 内部的图片处理、持久化和恢复。

## 功能约定

用户选择图片后，Desktop 保存处理后的图片和配置，更新运行中的 Dock 图标，并设置当前 `.app` 在 Finder／应用程序目录中显示的持久图标。

每次应用启动都从用户数据目录读取配置，重新应用这两个图标。重装恢复发生在新安装第一次启动时；仅把 `.app` 复制到磁盘、尚未运行时，应用还没有机会执行恢复。

覆盖安装、只删除 `.app` 后重装、同版本重装和更换安装路径均使用相同恢复流程。前提是同一 macOS 用户的应用数据仍在，且应用继续使用相同的 bundle identifier。如果卸载工具同时删除用户数据，单纯本地保存的配置无法恢复。

## 图片格式

首版输入支持 PNG 和 JPEG。读取时校验真实格式、文件大小和尺寸，处理照片方向，然后规范化为 1024 × 1024、sRGB、带透明通道的 PNG。非正方形图片默认等比缩放、透明补边，保留完整内容；裁剪编辑可以后续增加。

建议输入限制为 20 MiB、4000 万像素，并使用 Image I/O 缩略图解码限制工作尺寸。这是工程默认值，失败时给出明确提示。

持久化时只保存规范化 PNG；首版无需保留原图。不论用户之后移动还是删除原文件，已经导入的图标都可以继续使用。

无需手动生成 `.icns`。macOS 文件图标接口接收 `NSImage`，由系统创建所需图标表示；同一份 PNG 可以用于 Dock、文件图标及设置预览。1024 × 1024 是源图保存规格，不代表系统文件图标表示一定使用该分辨率。[NSWorkspace.setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:))

## 保存位置和配置

使用 Tauri `app.path().app_data_dir()`，在当前项目对应：

```text
~/Library/Application Support/io.github.xlcyun.dsh-desktop/
└── appearance/
    ├── app-icon.json
    └── icons/
        └── <sha256>.png
```

配置示例：

```json
{
  "schemaVersion": 1,
  "mode": "custom",
  "image": "icons/<sha256>.png"
}
```

`image` 是相对于 `appearance/` 的路径，由原生服务生成。保存配置时不记录用户原始文件的绝对路径，也不记录安装目录作为下一次恢复目标。每次应用图标时重新获取当前进程所在的 `.app` 路径。

同一 macOS 账号下相同应用标识的安装副本共享这份选择，设置时只操作实际运行的 `.app`，不扫描其他副本。不同账号共用同一 `.app` 时，其文件图标也共用；这与按账号保存偏好是两个不同的范围。

将图标与配置放在应用数据目录，避免应用目录替换或缓存清理使配置丢失。内容摘要用于生成不可变图片文件名：先将新 PNG 写入临时文件并原子重命名，再原子替换 JSON 配置，最后清理未引用的旧 PNG。写入任一步失败时保留旧配置及其图片；进程中断最多留下未引用的图片，不让旧配置引用被覆盖或删除的内容。

## 应用流程

### 用户选择图片

1. Desktop 自有界面或第三方插件取得用户选择的文件；用户确认后交给图标 Module 解码并生成 PNG。
2. 原子保存 PNG 和配置，记录用户希望使用的图标。
3. 在主线程设置 `NSApplication.shared.applicationIconImage`，更新运行中的 Dock。
4. 对当前 `.app` 调用 `NSWorkspace.shared.setIcon(image, forFile: bundlePath, options: [])`，更新持久文件图标。
5. 返回保存结果、运行态应用结果、文件图标应用结果，让界面准确显示是否全部完成。

两项原生操作分别尝试，单项失败不跳过另一项。保存成功后，原生应用失败也保留新配置，在下次启动或用户点击重试时再次应用。需要区分“配置已保存”与“两个图标都已更新”；例如只成功更新 Dock，就显示应用目录图标尚未更新。

这一保存与部分成功语义已确认，见 [ADR-0023](../adr/0023-persist-icon-choice-before-applying-native-targets.md)。

图片解码和文件处理在后台执行，图标操作串行；`NSApplication` 的操作安排在主线程。目标 `.app` 不可写等错误应正常返回，不阻塞整个应用的启动和使用。`setIcon` 返回失败时可能已有部分变更，不将失败当作原状态一定未改变。

### 每次启动及重装后恢复

在 Tauri `setup` 阶段初始化图标服务，在 AppKit 可用后尽早执行：

1. 没有配置时，保留当前系统默认行为。
2. 配置为 `custom` 时，从应用数据目录加载 PNG，分别设置运行态图标和当前 `.app` 的文件图标。
3. 配置为 `default` 时，执行移除自定义文件图标和清除运行态覆盖。
4. 配置损坏或图片缺失时，正常启动并报告图标配置问题；保留记录，允许用户重新选图或恢复默认。

首版在每次冷启动执行一次上述恢复，不依赖版本号、安装路径或“是否重装”的判断。这样同版本重装也被覆盖，不会因判断漏掉而保留默认图标。运行期间不轮询。

自动更新器替换 `.app` 后，额外调用同一个服务，对实际的新安装路径应用文件图标；新版本启动仍按上述流程恢复。图标失败单独报告，不使已完成的应用更新失败。

### 恢复默认

将配置原子切换为 `{"schemaVersion":1,"mode":"default"}`，再分别执行 `NSWorkspace.setIcon(nil, ...)` 和 `NSApplication.applicationIconImage = nil`。保留 `default` 配置可让失败的清理在下次启动重试；界面按实际结果报告完成或待重试。

## 项目落点

建议新增 `src-tauri/src/desktop_capabilities/app_icon/`，包含图标服务、文件存储、图片规范化和 macOS 适配层。在现有 `src-tauri/src/main.rs` 的 `setup` 中恢复配置，在 macOS 更新目录替换完成后复用文件图标应用操作。图标配置由 Desktop 自己持有，与 Harness 的配置和生命周期分开。

在 `packages/desktop-capabilities` 增加任务级的 `setImage(Blob)`、恢复默认、重试应用和观察状态 Interface，具体契约见第三方插件方案。插件可以提供自己的选图界面；当前 `.app` 目标及图片保存位置仍由 Desktop 决定。

首版只交付原生能力和供第三方 Client 插件调用的 Interface，不新增 Desktop 图标设置界面。当前图片预览、选择图片、恢复默认和失败重试由消费者插件按需呈现；API 仍提供对应状态与操作。开发验收可以使用 fixture 插件，但不将其作为 Desktop 产品界面交付。整个操作需要定义并验证提交顺序，避免快速选择多张图片时较早调用因异步读图较慢而最后覆盖。

## 验收场景

- PNG、JPEG、透明图片、非正方形图片能正确规范化，错误格式和超限图片保留之前配置。
- 选图后两个展示位置更新；删除原始输入文件后仍可恢复。
- 退出再开、同版本覆盖重装、只删 `.app` 后重装、换安装位置后首次启动能从同一数据目录恢复。
- 更新替换 `.app` 后能应用已保存图片；恢复默认后重装也保持默认选择。
- 数据写入失败不丢失旧选择；图标应用部分失败能保存偏好、准确显示状态并重试；错误不阻止正常启动。
- 在目标 macOS 上观察 Finder、运行中 Dock、退出后的固定 Dock 与系统重启后的展示，记录系统缓存刷新表现。

接口依据：[NSWorkspace.setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:))、[NSApplication.applicationIconImage](https://developer.apple.com/documentation/appkit/nsapplication/applicationiconimage)。现有实测见 [验证报告](./macos-custom-app-icon-validation.md)。
