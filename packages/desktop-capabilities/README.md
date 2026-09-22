# Desktop Client 能力 v1

此包是 Desktop 内置的私有 DSH Client 插件。它在 Client Context 上注册 `ctx.desktop`，由 Desktop 构建和加载；无需 npm 发布，也不提供类型压缩包。Host 插件不提供此服务。

启动时 Desktop 将两个内置 Client 包的必要运行文件同步到自己管理的 `Harness Home/node_modules/@cyunlab/`，composition 保留包名，让 DSH 的正式包解析和 Client 图发现它们。源文件来自安装包的 Runtime closure，不改用户 profile manifest；有未标记为 Desktop 管理的同名目录时停止覆盖。参见 [ADR-0024](../../docs/adr/0024-materialize-bundled-client-packages-for-profile-resolution.md)。

第三方开发从本仓库同一版本取用 [完整类型声明](./desktop-contract-v1.d.ts) 与 [独立示例](../../examples/desktop-app-icon/README.md)。声明由 `src/contract.ts` 生成，复制到自己的工程后使用相对路径的 type-only import；无需把私有提供者写入 `dependencies`。生产插件应固定采用某一已发布 tag 中的声明，不依赖主分支自动变化。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { DesktopCapabilities } from './desktop-contract-v1.js'

/** 为插件自己的界面接入可选 Desktop 能力。 */
export function apply(ctx: Context) {
  void ctx.inject(['desktop'], scope => {
    const desktop: Partial<DesktopCapabilities> | undefined = scope.desktop
    const appIcon = desktop?.appIcon
    if (desktop?.apiVersion !== 1 ||
        typeof appIcon?.observe !== 'function' || typeof appIcon?.setImage !== 'function' ||
        typeof appIcon?.reset !== 'function' || typeof appIcon?.retryApply !== 'function') return

    scope.effect(() => appIcon.observe(snapshot => {
      // 把状态传给插件界面；unavailable / busy / 两个目标的结果分别处理。
    }), 'my-plugin: icon state')
    // 将以下回调通过 props 接入本作用域内注册的 slots 组件：
    // file => appIcon.setImage(file)
    // () => appIcon.reset()
    // () => appIcon.retryApply()
  })
}
```

`dsh.client.inject` 元数据填写 `['@cyunlab/dsh-desktop-capabilities']`。它记录包关系，实际等待服务由上面的 Cordis 子作用域负责。不要在可移植插件的顶层 `inject` 中强制等待 `desktop`，否则没有提供者的普通 Web Client 会等待该插件。

| API | 语义 |
| --- | --- |
| `appIcon.observe(fn)` | 立即给出已知快照并持续观察；返回取消函数。连接阶段为 `unavailable/connecting`。每个观察者得到独立快照，异常不影响其他观察者。 |
| `appIcon.setImage(fileOrBlob)` | 导入 PNG/JPEG，原子保存后尝试更新运行态和当前 `.app` 文件图标。 |
| `appIcon.reset()` | 保存默认选择并尝试清除两个目标的覆盖；失败可以重试。 |
| `appIcon.retryApply()` | 从 Desktop 保存的数据重试，不再提供原图。 |
| `appUpdate.observe(fn)` / `open()` | 沿用现有更新状态与打开 Desktop 更新界面的语义。 |

图标首版仅支持 macOS，其他平台为 `unsupported_platform`。浏览器、旧 Desktop、版本不兼容或连接故障只影响相关能力，不阻止提供者注册。调用端仍需探测 v1 和所需方法。

图片限制为 20 MiB、4000 万像素，Desktop 处理方向、转换 sRGB 并以透明补边生成 1024×1024 PNG；小预览为 96×96 PNG。仅保存规范图片和选择，不保留原文件、不需要 `.icns`。保存目录为 `app_data_dir()/appearance/`，选择在同一系统用户、同一 bundle identifier 的安装副本间共享，每次只修改实际运行的 `.app`。

Promise 拒绝的稳定 `error.code` 有 `unavailable`、`invalid_image`、`image_too_large`、`storage_failed`、`configuration_unreadable`、`connection_lost`。图片/存储错误保留旧选择。保存后原生目标部分失败会正常返回：检查 `result.runtime` 和 `result.installed` 的 `kind`，不要仅以 Promise fulfilled 判断全部应用成功。`native_failure` 不能一律解释成无写权限。

通信中断时修改可能已经提交，提供者重新读取快照，不自动重放修改。同一 Context 在读取 Blob 前排序；Rust 队列统一排序所有修改与恢复。插件卸载不会撤销保存的选择。

Desktop 在每次启动恢复；没有配置时保持系统现有行为。自动更新替换应用后、退出前额外恢复一次。删除应用后重装的恢复发生在新安装首次运行时，要求用户数据保留且应用标识相同。`applied` 表示原生 API 操作完成；Finder 和固定 Dock 的可见刷新仍受 macOS 缓存影响。

开发检查：根目录 `pnpm build`、`pnpm typecheck`、`pnpm --filter @cyunlab/dsh-desktop-capabilities test`；独立消费者和正式 loader 验收为 `pnpm test:integration`。`examples/desktop-app-icon` 仅用于开发验收，不进入安装包。已有测试结果与发布验收边界见 [实现验收记录](../../docs/desktop-app-icon-validation.md)。
