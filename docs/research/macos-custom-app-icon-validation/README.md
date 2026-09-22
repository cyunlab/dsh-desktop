# macOS 自定义应用图标验证证据

本目录由 2026-09-20 的本机验证生成，仅包含研究记录、测试源代码和图标读回结果，不包含产品功能实现、发行包二进制或签名私钥。结论及限制见 [验证报告与方案](../macos-custom-app-icon-validation.md)。

- `manifest.json`：测试平台、发行包身份、图像摘要、排除项及覆盖范围。
- `checks.jsonl`：签名、公证、系统策略和启动观察记录。`original` 阶段是工具沙箱导致的无效基线，不用于结论；使用 `original-unsandboxed` 对照后续结果。
- `native-app-events.jsonl`：独立签名 Cocoa 测试应用实际从自身进程执行设置、恢复时写出的结果。
- `update-simulation.jsonl`：同版本正式包的整目录替换模拟及图标重放。
- `icon-probe.m`：生成测试图片、对指定的临时副本设置/读取/恢复图标、读取运行进程图标的命令行探针。
- `self-icon-validation.m`：只对自身 bundle 设置和恢复图标的最小 AppKit 应用。
- `check-stage.py`：本次临时目录使用的检查脚本，保留当时的目录布局，不是可直接针对正式安装运行的产品工具。

`icon-original.png` 是正式副本原始图标，`icon-customized.png` 是自定义后的图标。`icon-running.png`、`icon-after-quit.png`、`icon-reopened.png` 分别是对应阶段的 API 读回。`icon-reset.png` 刻意保留外部工具恢复失败后出现的通用文件夹图标，不能当作恢复成功。

`self-*` 对应原生测试应用启动、设置、恢复的文件与运行时图标。`update-before.png`、`update-replaced.png`、`update-reapplied.png` 分别对应整包替换前、替换后、重新应用保存图片后。这些都是系统图标 API 渲染结果，不是 Finder/Dock 窗口截图。

## 复现实例

在新的临时目录建立 `.app/Contents/MacOS` 与 `.app/Contents/Resources`，将 `self-icon-validation.m` 编译为 `SelfIconValidation`，把本仓库 `src-tauri/icons/icon.icns` 和本目录 `custom-icon.png` 放入 Resources。Info.plist 至少包含 `CFBundleExecutable=SelfIconValidation`、唯一 `CFBundleIdentifier`、`CFBundlePackageType=APPL`、`CFBundleIconFile=icon.icns` 和版本信息。

编译命令为 `xcrun clang -fobjc-arc -framework AppKit self-icon-validation.m -o <临时应用>/Contents/MacOS/SelfIconValidation`。使用测试者自己的 Developer ID 签名该临时应用，然后正常打开，依次点击“设置自身图标”和“恢复自身默认图标”。程序会将 JSONL 和 PNG 写到应用包的父目录。对各阶段分别运行普通 `codesign --verify --deep`、全量 `--strict` 及分项检查。

复现正式发行包测试时，只操作从官方来源取得的临时副本，保持发行签名。公证/策略命令的结果应结合真实启动观察；独立测试应用未公证，自身设置/恢复的成功不能替代完整集成版本验收。

本次大型临时发行副本、压缩包和测试可执行文件在留存证据后清理；原始日志中的临时绝对路径仅用于说明当时的测试对象。
