# macOS 安装后自定义应用图标：一手资料核验

调研日期：2026-09-20。范围为用户安装默认图标的 Desktop 后，选择自己的图片，更换 Finder 中 `.app` 与 Dock 图标。本笔记仅记录 Apple 文档、Apple SDK/手册和 Apple 开源代码；不把文档推论写成实测结果，也不代表正式发行包的验证记录。

后续本机测试已完成，实测结果、边界及仓库实施方案见 [验证报告](./macos-custom-app-icon-validation.md)。

## 建议方案

采用 `NSWorkspace.setIcon(_:forFile:options:)` 设置当前 `.app` 的自定义文件图标，并以 `NSApplication.applicationIconImage` 同步运行中的 Dock。将用户选择的标准化图片与偏好保存在 Desktop 的应用数据目录；应用替换后恢复文件图标，每次启动恢复 Dock。系统 API 支持用户提供的图片，无需预先制作每一种图片的发行包。

这是可实施的候选方案。是否达到“固定 Dock 在退出后立即刷新”“正式公证包换图标后重开、升级正常”，必须以实际目标系统与发行包测试收尾。不能仅凭 `codesign --strict` 成败判断整项功能可用性。

## 已确认的 API 契约

| 事项 | Apple 资料确认的行为 | 依据 |
| --- | --- | --- |
| 自定义文件图标 | `setIcon` 接受任意 `NSImage`，允许透明度，自动生成所需图标表示；目标必须存在且用户可写；返回 `Bool` | [NSWorkspace.setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:)) |
| 生成选项 | `options: []` 生成全部可用表示。文档目前描述输出最大 512 × 512；不要据此承诺 Finder 能保存 1024 × 1024 自定义表示 | [NSWorkspace.setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:)) |
| 并发 | 可从任意线程调用 `setIcon`，但同时只能有一个线程调用 | [NSWorkspace.setIcon](https://developer.apple.com/documentation/appkit/nsworkspace/seticon(_:forfile:options:)) |
| 恢复文件图标 | `image == nil` 移除已有自定义图标；当前网页未展开此解释，但 Apple macOS 26.5 SDK 的头文件明确说明 | [本机 NSWorkspace.h，第 74 行](/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk/System/Library/Frameworks/AppKit.framework/Versions/C/Headers/NSWorkspace.h:74) |
| 运行时 Dock | `applicationIconImage` 是临时 Dock 覆盖，按 tile 大小缩放；设置 `nil` 恢复原图标 | [NSApplication.applicationIconImage](https://developer.apple.com/documentation/appkit/nsapplication/applicationiconimage) |
| Tahoe 用户功能 | macOS Tahoe 26 用户指南仍提供粘贴自选图片更换文件/文件夹图标，以及恢复原图标的操作 | [Apple Mac 用户指南](https://support.apple.com/guide/mac-help/mchlp2313/mac) |

具体存储为哪些扩展属性、资源叉或 `Icon\r` 文件，不是 `setIcon` 文档保证的接口。业务代码应调用该 API，不应依赖手工构造这些数据。文档也没有承诺已固定 Dock 的缓存立即失效。

## `strict` 报错应该怎样解释

Apple 自带 `codesign(1)` 手册说明，`--strict` 增加默认验签以外的限制；其中 `sideband` 检查拒绝资源叉、Finder 属性等数据，`--strict` 等价于启用全部严格项，未来还可能增加检查。因此应保存完整错误，区分“附加图标元数据”与“签名覆盖的文件被修改”。[本机 Apple codesign 手册](/usr/share/man/man1/codesign.1)

Apple 开源 Security 的 `BundleDiskRep::strictValidateStructure` 仅在传入 `kSecCSRestrictSidebandData` 时检查根目录的 `com.apple.ResourceFork` 和 `com.apple.FinderInfo`，发现它们会返回 `errSecCSInvalidAssociatedFileData`。[bundlediskrep.cpp，第 699–725 行](https://github.com/apple-oss-distributions/Security/blob/main/OSX/libsecurity_codesigning/lib/bundlediskrep.cpp#L699-L725)

同一份公开源码的 `PolicyEngine::evaluateCode` 组合了严格结构、嵌套代码、符号链接、应用形态等检查，但该路径没有加入 `kSecCSRestrictSidebandData`。这解释了为什么“全量 strict 的 sideband 失败”与“策略评估可能通过”可以同时发生。**这是基于公开源码的解释，不能当作当前所有 macOS 版本、所有 Gatekeeper 路径的保证。**[policyengine.cpp，第 381–438 行](https://github.com/apple-oss-distributions/Security/blob/main/OSX/libsecurity_codesigning/lib/policyengine.cpp#L381-L438)

Apple QA1940 讨论的是签名时禁止资源叉/Finder 数据；它不能单独证明安装后换图标会被系统拒绝启动。另一方面，TN2206 与 Apple DTS 又把 `codesign --deep --strict` 用作 Gatekeeper 问题的诊断步骤，所以也不能把严格验签描述成与系统安全机制完全无关。[QA1940](https://developer.apple.com/library/archive/qa/qa1940/_index.html)、[TN2206](https://developer.apple.com/library/archive/technotes/tn2206/)、[Apple DTS：Resolving Gatekeeper Problems](https://developer.apple.com/forums/thread/706379)

对产品的直接含义是：保持默认图标发行包的签名、公证及发布校验不变；用户自定义副本若只触发 sideband 项，需要继续验证真实启动，不应要求每个用户重签名。也不要通过删掉全部扩展属性来“修复”校验，那会同时删除自定义图标或其他系统状态。

## 权限与 App Management

Apple WWDC22 说明，具有同一开发团队有效签名的应用默认可以更新彼此；其他团队且未被 `NSUpdateSecurityPolicy` 允许的进程修改应用时，系统会阻止并提示用户授予 App Management。该策略控制谁可以写应用包，不能替代文件系统写权限。[WWDC22：What’s new in privacy](https://developer.apple.com/videos/play/wwdc2022/10096/)、[NSUpdateSecurityPolicy](https://developer.apple.com/documentation/bundleresources/information-property-list/nsupdatesecuritypolicy)

由此推断，正式签名 Desktop 内部调用 `setIcon` 修改自身，比外部临时工具修改另一份正式应用更接近真实产品权限路径。外部工具触发 App Management 提示，不能直接证明自定义图标功能也会触发。仍应覆盖用户拥有的安装、管理员安装后普通用户运行、只读 DMG 三种情况；`setIcon` 失败应告知用户安装位置不可写，并保留之前的选择。

## 图片处理与状态保存建议

`NSImage` 支持 PNG、JPEG、TIFF、GIF、PDF 等格式，完整支持列表依操作系统版本变化，读取失败可返回 `nil`。首版可明确支持 PNG/JPEG，其他格式按实际解码器能力扩展，不必要求用户制作 `.icns`。[NSImage](https://developer.apple.com/documentation/appkit/nsimage)、[init(contentsOf:)](https://developer.apple.com/documentation/appkit/nsimage/init(contentsof:))

建议在用户确认前提供方形裁剪预览，生成固定尺寸的 sRGB PNG，保留透明度；对文件体积、解码像素和损坏输入做边界检查。使用 Image I/O 的缩略图 API 可限制解码输出大小，并应用照片方向信息；1024 × 1024 标准化图片是本方案的工程选择，不是 Apple API 的强制要求。[CGImageSourceCreateThumbnailAtIndex](https://developer.apple.com/documentation/imageio/cgimagesourcecreatethumbnailatindex(_:_:_:))、[kCGImageSourceCreateThumbnailWithTransform](https://developer.apple.com/documentation/imageio/kcgimagesourcecreatethumbnailwithtransform)

保存规范化图片、内容摘要和选择状态，不依赖原图片仍留在下载目录。先暂存新图片，文件图标应用成功后提交偏好，再同步 Dock；失败时保留上一份状态。恢复默认时先调用 `setIcon(nil)`，成功后删除偏好并设置 `applicationIconImage = nil`。更新后识别 `.app` 已替换，重新应用偏好；不要每次轮询都重写文件属性。

此能力由 Desktop shell 持有，只暴露“选图、恢复默认、观察结果”的任务级接口，遵循 [ADR-0017](../adr/0017-expose-typed-domain-interfaces-for-desktop-capabilities.md)。图标失败不应阻断 Desktop lifecycle 或 Automatic update。该部分是实现建议，尚未修改业务代码。

## 验证要求与判定边界

Apple DTS 建议用从未见过应用的新机器或可还原 VM，通过会添加 quarantine 的真实下载方式安装，再按用户方式启动。Gatekeeper 会缓存判断，具体在其他哪些时机运行并非固定公开契约。仅在开发机器运行命令行或用 `curl` 下载后启动，不等价于该测试。[Testing a Notarised Product](https://developer.apple.com/forums/thread/130560)、[Resolving Trusted Execution Problems](https://developer.apple.com/forums/thread/706442)

对每个支持的 macOS 版本，记录正式签名、公证应用更换前后的以下结果：

1. `.app` 文件图标与正在运行的 Dock，透明 PNG、普通照片及恢复默认。
2. Dock 固定入口在退出、重新启动应用、注销或重启后的显示，不能只以 API 返回成功作为视觉验证。
3. 普通 `codesign --verify --deep`、`--strict=symlinks`、`--strict=sideband` 的分别结果及完整错误；这些用于定位差异。
4. macOS 14+ 的 `syspolicy_check distribution`、策略评估，以及真正的 Finder/Dock 启动。Apple 明确说命令行检查仍比真实安装使用流程不准确。[Apple 测试建议](https://developer.apple.com/forums/thread/130560)
5. 整包更新后，在新版本第一次正常启动时恢复图标；更新退出但暂未启动的固定 Dock 图标也需单独观察。如果产品要求这一阶段立刻保留，需要在更新替换完成后增加恢复步骤，并纳入相同权限与启动测试。

截至本笔记，只能确认公共 API、签名检查差异的解释、权限原则和测试方法。没有找到 Apple 对 macOS 26 的 Dock 缓存刷新时限、运行中/退出后全部展示位置一致性，以及自定义位图参与 Liquid Glass 各种外观的保证；这些应由实测限定支持范围。
