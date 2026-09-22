# 第三方 DSH 插件接入 Desktop 图标能力

日期：2026-09-22。状态：已在 `codex/desktop-app-icon` 实现，尚未发布。本文保留确认过的设计与验收依据；当前接口、声明和示例见 [使用说明](../packages/desktop-capabilities/README.md)，测试与剩余发布验收见 [实现验收记录](./desktop-app-icon-validation.md)。接入方式为 **Desktop 能力提供者插件，通过 Cordis 注入 `ctx.desktop`**。图片处理、保存目录与重装恢复继续采用 [macOS 图标方案](./research/macos-custom-app-icon-plan.md)。

分发方式已确认：包继续位于当前仓库，保持 `private: true`，随 Desktop 构建、打包和加载，不发布到 npm，也不提供独立类型压缩包。第三方接入说明、类型声明和示例作为仓库文件维护。已确认范围与仍需完成的实现验证见文末决策树。

## 已有实现与可复用部分

仓库已经有自动更新的 Desktop capability bridge：

- `packages/desktop-capabilities` 中的 `AppUpdateCapability` 暴露 `observe()` 与 `open()`。Interface 不包含下载、安装或重启原语。
- Tauri Adapter 使用固定的 `app_update_snapshot`、`app_update_open_surface` 命令和 `app-update:snapshot` 事件，将内部传输和原生字段隐藏在包内。
- Adapter 先监听、再读取快照，以内部递增序号排除过期状态；观察者退出时释放监听。
- `packages/desktop-update-client` 的 Client 入口创建能力、订阅状态和注册界面；Host 入口是空的 `apply()`。
- Rust 持有更新状态、配置与实际执行。插件退出不等于 Desktop 能力停止运行。
- 当前能力包为 `@cyunlab/dsh-desktop-capabilities`，版本 `0.0.0` 且 `private: true`。现有环境选择逻辑仍在内置更新插件里，没有统一的公共 SDK 工厂或能力版本协商。

因此可以复用现有架构、状态观察协议与 Adapter 测试方式；第三方接入仍需补齐插件服务注册、版本兼容、类型分发与接入文档。[ADR-0017](./adr/0017-expose-typed-domain-interfaces-for-desktop-capabilities.md) 要求先稳定第三方语义，并不要求使用 npm 发布作为接入前提；本文不改变更新能力的权限范围。

DSH 已有相同协作范式：Locale 插件通过 `ctx.provide('locale', locale)` 提供服务，消费者通过源码的 `inject` 声明等待服务；跨插件只导入类型，运行时通过 ctx 服务或 slots 协作。参见 [Locale 提供者](../deepseek-harness/packages/client/locale/src/client/index.ts)、[Cordis 协作说明](../deepseek-harness/docs/cordis-primer.md)、[Client 加载模型](../deepseek-harness/.agents/notes/implemented/architecture/2026-07-23-client-plugin-loading-model.md)。以上上游文件均只读。

**与 ADR-0013 的关系：** 继续采用 [ADR-0013](./adr/0013-package-desktop-client-plugins-as-private-workspace-packages.md) 的 private workspace package 和 Runtime closure，无需为 npm 公开发布增加例外。现有根目录构建已经构建该包，Runtime closure 也已经收录它；新增 Client 入口仍需补齐产物校验与 composition 加载配置，已有普通库随包分发不代表服务已注册。

## 插件接入位置

首版面向运行在 Desktop WebView 内的 DSH Client 插件。这与自动更新已有调用位置一致。纯 Host 插件不具备该 Tauri 调用通道；同时带 Host 和 Client 的插件，由 Client 部分调用这些 Interface。

```mermaid
flowchart LR
    P[第三方 DSH Client 插件] -->|ctx.desktop| S[Desktop 能力提供者插件]
    U[内置自动更新插件] -->|ctx.desktop| S
    S --> T[包内 Tauri Adapter]
    T --> R[Rust 图标 Module]
    R --> M[macOS 运行态与文件图标]
    R --> D[Desktop 用户数据目录]
    L[Desktop 启动与更新流程] --> R
```

插件可以提供自己的图片选择、主题图库和预览界面。通过 `ctx.desktop` 把图片交给能力提供者的 Tauri Adapter，转换、落盘、原生应用、启动恢复都集中在 Rust 图标 Module。恢复图标无需等待提供者或消费者插件加载，也不要求插件在每次启动时再次调用设置。

## 建议的公共 Interface

继续使用现有包名，将 `@cyunlab/dsh-desktop-capabilities` 转为提供 `desktop` 服务的 DSH Client 插件。现有 Adapter 与创建逻辑收为提供者内部 Implementation；消费者通过 `ctx.desktop` 获取相同的领域 Interface，不创建实例、不导入工厂、不直接检测 Tauri。

```ts
/** 当前页面可使用的 Desktop 领域能力；单项不可用不影响另一项。 */
export interface DesktopCapabilities {
  readonly apiVersion: 1
  readonly appUpdate: AppUpdateCapability
  readonly appIcon: AppIconCapability
}

/** 当前用户和应用标识共享的图标选择；图片标识不代表磁盘路径。 */
export type AppIconSelection =
  | { readonly kind: 'default' }
  | { readonly kind: 'custom'; readonly imageId: string; readonly previewDataUrl?: string }

/** 对单个展示位置执行一次图标操作的结果。 */
export type AppIconTargetResult =
  | { readonly kind: 'applied' }
  | {
      readonly kind: 'failed'
      readonly code: 'not_writable' | 'native_failure'
      readonly message: string
    }

/** 已保存选择的本次应用结果；两个展示位置可能得到不同结果。 */
export interface AppIconApplyResult {
  readonly selection: AppIconSelection
  readonly runtime: AppIconTargetResult
  readonly installed: AppIconTargetResult
}

/** 向插件提供的完整图标状态。 */
export type AppIconSnapshot =
  | {
      readonly kind: 'unavailable'
      readonly reason:
        | 'connecting'
        | 'not_desktop'
        | 'unsupported_platform'
        | 'desktop_upgrade_required'
        | 'incompatible_sdk'
        | 'connection_failed'
    }
  | {
      readonly kind: 'available'
      readonly busy: boolean
      readonly selection: AppIconSelection | null
      readonly problem?: {
        readonly code: 'configuration_unreadable' | 'image_missing'
        readonly message: string
      }
      readonly runtime: AppIconTargetResult | { readonly kind: 'pending' }
      readonly installed: AppIconTargetResult | { readonly kind: 'pending' }
    }

/** 第三方插件设置与观察当前 Desktop 应用图标的任务级 Interface。 */
export interface AppIconCapability {
  /** 立即交付已获取的最新状态，持续观察后续状态；返回取消订阅函数。 */
  observe(observer: (snapshot: AppIconSnapshot) => void): () => void

  /** 导入 File 或 Blob，保存用户选择，并尝试应用运行态与应用文件图标。 */
  setImage(image: Blob): Promise<AppIconApplyResult>

  /** 保存默认选择，并尝试恢复两个展示位置。 */
  reset(): Promise<AppIconApplyResult>

  /** 重试 Desktop 当前已保存的选择，无需插件再次提供图片。 */
  retryApply(): Promise<AppIconApplyResult>
}
```

这里的 `AppUpdateCapability` 沿用现有定义。`File` 是 `Blob` 的子类型，用户选图与插件已有图片可以共用一个入口。插件无需准备 PNG 或 `.icns`，首版仍由 Desktop 校验 PNG/JPEG 输入并统一转换。

`previewDataUrl` 仅包含 Desktop 生成的小尺寸 PNG 缩略图，例如 96 × 96，不传播原图或文件路径；避免插件重载后无法展示当前选择，又不必增加独立的文件读取 Interface。

`selection == null` 仅表示保存配置无法读取，须同时提供 `configuration_unreadable` 问题；正常首次使用没有配置时是 `default`。图片缺失时仍可呈现保存的图片标识，省略预览并提供 `image_missing` 问题，允许用户重新选图或恢复默认。

## 调用语义

### 保存与结果

`setImage()` 按已有图标方案执行：验证与规范化图片，原子保存图片和配置，然后分别应用运行态与文件图标。Promise 在本次操作结束后返回该次操作的结果，不代表后续其他插件没有再次修改选择。

- 格式、尺寸、存储等提交前错误：拒绝 Promise，保留之前的选择。
- 配置已经保存，某个原生应用操作失败：正常返回 `AppIconApplyResult`，明确指出失败的位置；新选择继续保留。
- `reset()` 与 `retryApply()` 使用同样的结果规则。
- 通信中断不能自动解释为“未保存”；SDK 返回稳定的通信错误，重新连接后以 Rust 快照为准。

建议稳定的错误码为 `unavailable`、`invalid_image`、`image_too_large`、`storage_failed`、`configuration_unreadable`、`connection_lost`。不得用未经判断的 `setIcon == false` 推断一定是权限不足；无法确定原因时使用 `native_failure` 目标结果。

### 共享状态与并发

同一 macOS 用户对同一应用标识保存一份图标选择，各插件和同标识的不同安装副本共享该选择，不按插件或安装目录隔离。每次只应用到实际运行的具体 `.app`，不扫描或修改其他安装副本；多个 macOS 账号共用一份 `.app` 时，其文件图标也共用，不能承诺按账号隔离。所有设置、恢复默认、启动恢复和更新恢复在 Rust 内串行执行，以 Rust 接收顺序处理，最后成功提交的选择生效。

队列必须在 Rust。同一 Client Context 只提供一个 `ctx.desktop`，多个消费者共享它；不同 WebView 的提供者仍须观察同一 Rust 状态。插件停用时释放观察者，不自动撤销用户已经保存的图标。

首版范围按用户回答限定为能力及第三方调用接口，不提供 Desktop 内置选图、预览或恢复默认界面。`reset()` 仍是公共能力，入口由消费者插件提供；调用插件停用后，Desktop 继续保存与恢复已经提交的选择。首版沿用 [ADR-0016](./adr/0016-treat-installed-third-party-plugins-as-trusted-application-code.md) 的 Trusted plugin 模型，不把 SDK 的类型约束描述成插件之间的隔离措施。第三方调用 `setImage` 时，Desktop 应用并保存；调用触发条件属于插件业务，Desktop 本次不实现定时或主题切换策略，自动行为仅为启动和更新后的已保存选择恢复。

### 观察协议

沿用自动更新的完整状态快照模式。Adapter 内部先监听后读初始快照，并按 Rust 序号处理事件及命令响应，旧响应不能覆盖新事件。公共 Interface 隐藏内部序号与 command 名。

`observe()` 返回的函数需要接入消费者的 `ctx.effect()` 生命周期。提供者卸载先撤销服务，Cordis 清理依赖者，再释放内部 IPC 监听；重新注册后由 Cordis 重新激活依赖者。还需验证异步初始化期间卸载和某个回调抛错不影响其他观察者。UI 组件通过 slots 注入的 props 接收状态和回调，不在组件内读取 ctx。

## 插件如何使用

提供者的 `./client` 入口负责服务注册。下例中的 `createDesktopRuntime` 是拟新增的包内函数，返回领域能力和幂等清理函数，不对第三方导出：

```ts
import type { Context } from '@deepseek-ai/cordis'
import { createDesktopRuntime } from './internal/runtime.js'

/** 为当前 Client Context 提供一份 Desktop 能力，并绑定生命周期。 */
export function apply(ctx: Context) {
  const runtime = createDesktopRuntime()
  try {
    ctx.effect(() => () => runtime.dispose(), 'desktop: native bridge')
    ctx.provide('desktop', runtime.capabilities)
  } catch (error) {
    runtime.dispose()
    throw error
  }
}
```

提供者的 `./client` 声明文件合并 Context 类型；消费者仅使用 type-only import 引入声明，不从其他插件导入运行时实现：

```ts
import type { DesktopCapabilities } from './contract.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    desktop: DesktopCapabilities
  }
}
```

第三方消费者在子作用域中等待服务，缺少提供者时外层插件仍能正常激活。示例将仓库提供的完整 `desktop-contract-v1.d.ts` 放入自己的工程，通过相对路径引入类型；下例的 `.js` 类型导入由 TypeScript 解析到同名声明文件，不产生运行时模块导入：

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { DesktopCapabilities } from './desktop-contract-v1.js'

/** 在能力存在且契约兼容时订阅状态，不阻塞外层插件启动。 */
export function apply(ctx: Context) {
  // 无提供者时保留外层插件的其他功能，不等待这个子作用域。
  void ctx.inject(['desktop'], scope => {
    const desktop: Partial<DesktopCapabilities> | undefined = scope.desktop
    const appIcon = desktop?.appIcon
    if (
      desktop?.apiVersion !== 1 ||
      typeof appIcon?.observe !== 'function' ||
      typeof appIcon?.setImage !== 'function' ||
      typeof appIcon?.reset !== 'function' ||
      typeof appIcon?.retryApply !== 'function'
    ) {
      // 当前消费者所需能力不可用，交由插件自己的界面呈现。
      return
    }

    scope.effect(
      () => appIcon.observe(snapshot => {
        // 更新插件自己的呈现数据；图标配置由 Desktop 持有。
      }),
      'icon-plugin: desktop state',
    )
    // 在本作用域内将 appIcon.setImage、reset、retryApply 接入插件界面。
    // 作用域清理时撤销对应界面和回调，避免继续持有已卸载服务。
  })
}
```

消费者的 package.json 同时记录包级关系：

```json
{
  "dsh": {
    "client": {
      "platform": "web",
      "inject": ["@cyunlab/dsh-desktop-capabilities"]
    }
  }
}
```

三个层次各司其职：开发期通过工程中的声明文件解析公共类型；`dsh.client.inject` 是包名形式的依赖元数据；源码中的 Cordis 注入才负责等待服务。第三方模板使用不阻塞外层插件的 `ctx.inject` 子作用域。只写包级元数据不会自动安装、挂载提供者或保证激活顺序，消费者也不需要将私有提供者写入 npm 运行时依赖。

不提供类型压缩包。开发资料以仓库中的说明、完整声明和接入示例交付：实现时从权威纯类型契约生成 `desktop-contract-v1.d.ts`，示例直接包含它，接入文档提供固定 tag 的文件链接。已有插件把该文件纳入自己的工程，通过相对路径的 type-only import 引入，编辑器即可获得 `ctx.desktop` 的类型提示；运行时仍消费 Desktop 内置服务。这不要求开发者从已安装的应用中提取声明，也不新增 SDK 压缩包的构建、上传或发布步骤。声明文件与示例尚待实现阶段交付。

现有 `lib/types/index.d.ts` 不能直接改名后充当这份文件：它引用 `./tauri-adapter.js`，也包含工厂和错误类的运行时声明。实现时须从 Adapter 入口拆出纯消费者契约，生成包含公共能力、快照、结果、版本与 Context 扩展的完整声明；仅保留消费者已有的 Cordis 类型依赖和 Client 的 DOM 标准类型。仓库当前没有独立 SDK 下载或类型发布流程，不能把已打包到应用中的声明视为第三方开发工程可自动发现的依赖。

Desktop 将提供者列入自己的 composition patch，并把包及 `lib/client.js` 放入 Runtime closure。内置更新插件和第三方消费者都使用相同实例。消费者不再把提供者或 Tauri Adapter 打包进自己的 bundle；`./client` 运行时仅导出 Cordis 所需入口，公开类型按 type-only 方式使用。

观察状态后，消费者可在 `unavailable` 时隐藏入口或解释原因，在 `busy` 时禁用重复提交，在部分失败时显示重试。组件通过 slots 的注入 props 获取回调；不需要把 ctx 传入组件。

DSH 插件之间的直接能力调用使用 ctx 服务，状态传播使用明确的订阅或类型化事件，界面组合使用 `ctx.slots`。Host 与 Client 是两个独立 Cordis Context，需要跨二者交互时使用既有 RPC/remote 通道；Client 提供的 `ctx.desktop` 不会自动出现在 Host 上。

## 能力探测与兼容

增加内部只读命令 `desktop_capabilities_info`，报告桥接协议主版本及逐项能力版本、支持情况。协议版本与提供者包版本独立，SDK 不通过操作系统字符串或应用版本字符串猜测某项能力是否存在。第三方消费者与 `ctx.desktop` 的契约兼容是另一个边界，不能仅靠提供者内部的 Tauri 协议探测覆盖。

用户已确认稳定 v1 契约：保持已有方法的参数、结果和失败语义兼容；新增能力允许消费者显式探测后使用。拟用 `ctx.desktop.apiVersion` 标识公共契约主版本，服务缺失、所需方法缺失或主版本不兼容时仅停用相关能力，不阻断整个 Web Client。消费者不能把开发时拥有类型声明等同于运行时能力必定存在。此决定见 [ADR-0022](./adr/0022-expose-a-compatible-contract-from-the-bundled-desktop-provider.md)。

- 普通浏览器中已经挂载能力提供者：仍提供 `ctx.desktop`，其原生能力使用 unavailable Adapter，消费者可以正常激活并显示不支持的状态。
- 首版 macOS Desktop：提供图标能力 v1；其他平台单项返回 `unsupported_platform`，更新能力继续独立工作。
- 旧 Desktop 没有能力探测命令：SDK 可通过既有只读更新快照入口识别旧更新能力，图标返回 `desktop_upgrade_required`。
- 桥接主版本不兼容：返回对应的 unavailable 原因。
- 单项探测失败：不影响已经成功建立的其他领域能力。

提供者的内部工厂封装这些分支。内置更新插件迁移为 `inject: ['desktop', ...]` 并消费 `ctx.desktop.appUpdate`，现有 `observe/open` 行为不变。直接创建 Tauri Adapter 的函数不再属于第三方运行时 Interface。

没有 Desktop 提供者的普通 DSH composition 与“提供者存在但能力不可用”不同。只有外层已保证提供者存在时，消费者才能安全地声明必需的 `desktop`；插件自称 Desktop 专用并不构成这项保证。第三方接入模板把 Desktop 功能放在 `ctx.inject(['desktop'], ...)` 的子作用域，外层插件不声明必需的 `desktop`，也不等待该子作用域。否则顶层 entry 会停在 PENDING，实际 Web boot 会判定启动失败。该子作用域会随服务出现、消失而激活和清理。不要编造 `inject: { desktop: { required: false } }`：当前 Cordis 的对象形式用于 intercept 配置，不是可选依赖声明。

## Desktop 内部实现

扩展现有 `packages/desktop-capabilities`，按 `app-update`、`app-icon` 两个领域组织 Interface 与 Adapter。新增 `dsh.client` 元数据、Node 侧空 `apply`、浏览器 `./client` 入口和 composition patch；浏览器产物采用 DSH Client loader 的 factory 包装。公开浏览器入口提供 Cordis 入口与类型，内部工厂不导出；测试使用内部 Adapter 或独立测试入口。

新增 `src-tauri/src/desktop_capabilities/app_icon/`，持有图片规范化、持久配置、两个图标目标的应用结果、串行操作和状态发布。主线程执行 AppKit 操作，后台执行图片与文件处理。

建议内部 IPC 使用 `app_icon_snapshot`、`app_icon_set_image`、`app_icon_reset`、`app_icon_retry_apply` 和 `app-icon:snapshot`。图片由 SDK 将 Blob 转为二进制请求体；本机已安装的 Tauri API 支持 `ArrayBuffer/Uint8Array` 参数。输入大小在 SDK 与 Rust 分别检查，默认上限沿用图片方案的 20 MiB，解码后尺寸另行限制。

插件不传本机图片路径、应用包路径或目标文件名。当前应用目标、PNG 保存位置和命名都由 Desktop 决定。IPC 的具体序列化、错误文本与命令名属于包内 Implementation，不进入公共兼容承诺。

首次恢复在 Desktop 启动阶段完成，不以插件连接、Host Ready 或 SDK 工厂被调用为触发条件；自动更新完成后复用同一图标 Module。

## 交付顺序与验收

1. 在现有能力包中确定 `ctx.desktop` 的公共 Interface、提供者生命周期、可用性与错误规则，补充内存 Adapter 和契约测试。
2. 实现 Rust 图标 Module、私有 IPC、启动恢复和更新恢复，连接 macOS 原生 Adapter。
3. 用一个通过正式 DSH Client loader 加载的开发验收插件，验证选图输入、状态订阅、重试和恢复默认；它仅为验证公共契约的 fixture，不属于本次要交付的 Desktop 产品界面。验证它停用后恢复能力仍由 Desktop 执行。
4. 将内置更新插件迁移到 `ctx.desktop.appUpdate`，验证更新入口与状态订阅不回退。
5. 使用仓库提供的完整声明和示例，在仓库外构建消费者插件，验证不访问私有 npm 包也能构建和安装，消费者产物只通过 ctx 调用服务，提供者由 Desktop 内置并经正式 Client loader 独立加载。交付仓库中的类型文件、示例和接入文档，不发布 npm 或类型压缩包。

验收覆盖普通浏览器、旧 Desktop、暂不支持图标的平台、提供者缺失或重新注册、多个消费者、多个插件连续设置、插件卸载与重载、图片/存储失败、单个图标目标失败，以及前一方案中的重装恢复。现有更新测试继续通过。

2026-09-22 已使用项目依赖中的 `@deepseek-ai/cordis 4.0.1` 做纯内存验证：必需消费者先等待，提供者注册后自动激活；消费者读取到共享对象；提供者卸载触发消费者清理；没有提供者时，可选依赖子作用域不阻止外层插件激活。这只验证 Cordis 协作机制，不代表 Desktop 能力插件已实现。未执行 npm 发布或 Rust 构建。

## 已确认范围与实现验证

2026-09-22 经 grill-with-docs 核查并逐项确认首版范围。当前产品决定已收敛，以下范围构成实现依据；具体实现与系统视觉效果仍须通过后面的验收，不能把设计决定等同于实现完成。

```text
Desktop 能力提供者
├── 分发：私有 workspace 包，随 Desktop 内置，无需 npm 发布
│   ├── Q5 已确认：稳定 v1 契约，缺服务或方法时局部降级
│   └── Q6 已确认：不提供类型压缩包；开发说明、声明与示例留在仓库
├── 调用边界：Q1 已确认，首版仅 Client
├── 界面归属：Q2 已确认，只做能力和第三方接口
│   └── Desktop 不交付图标界面；reset 保留为 API；fixture 仅用于验收
├── 调用时机：Q3 撤回，原问题引入了用户未要求的自动化场景
│   └── 只提供普通可编程接口；Desktop 自动执行的仅为启动和更新恢复
└── 图标状态与恢复边界
    ├── Q4 已确认：两个图标目标部分成功时保存新选择，返回分项结果并允许重试
    ├── Q7 已确认：同一 macOS 账号的相同应用共享一份选择
    ├── 自动更新但不立即重启时的恢复机会：已有明确接入位置，尚未实现
    └── 原生操作完成与 Finder／Dock 可见刷新：缺少固定 Dock、重启与真实跨版本验收
```

用户已确认 Q1 仅 Client；Q2 先只实现能力并暴露给第三方插件；Q4 保留部分成功的新选择；Q5 稳定 v1 并局部降级；Q6 不提供类型压缩包；Q7 同一 macOS 账号共享一份选择。Q3 因问题扩大到未要求的自动换图标场景而撤回，按普通 API 和既定恢复需求收敛。以上为设计阶段决策，后续实现与验证见本文开头的验收记录。

### 已核查的边界事实

- `dsh.client.inject` 的包名只进入图元数据，当前 Web boot 不用它实施服务依赖，也不会根据它安装 npm 包；普通 `dependencies` 的包安装要求仍是另一件事。新建 DSH profile 默认关闭自动安装 peer，不能据此假设外部开发环境或所有历史 profile 都相同。见 [Client graph](../deepseek-harness/packages/client/modules/src/index.ts)、[Web boot](../deepseek-harness/packages/client/web/src/boot.tsx)、[profile 初始化](../deepseek-harness/packages/boot/app-boot/src/profile.ts)。
- 已使用安装的 Cordis 4.0.1 再次确认：硬依赖缺失时父 entry 为 PENDING；不等待的 `ctx.inject` 子作用域可以等待服务而让父 entry ACTIVE。Web boot 将父 entry 未激活视为启动错误。
- `ctx.desktop` 存在只证明服务名称匹配，并不证明它具有某个方法或契约版本。需要单独解决消费者与提供者的兼容问题；两者不是一起升级的。
- 同一用户的同 identifier 安装使用同一数据目录。现有单实例处理只聚焦已运行窗口，所以另一个副本未必会真正启动并执行恢复。文件图标属于具体 `.app`，共享安装的多个 macOS 用户不能天然获得各自隔离的文件图标。
- [macOS 更新器](../src-tauri/src/desktop_capabilities/app_update/tauri_adapter.rs) 完成目录替换后有明确的文件图标恢复接入位置；正常退出安装并不会自动重启。仅在下一次冷启动恢复，会留下退出后尚未重开的间隔。
- 现有 [验证清单](./research/macos-custom-app-icon-validation/manifest.json) 支持 API 操作、读回与一次 Finder 视觉观察，尚未完成退出后固定 Dock、系统重启、真实跨版本更新以及集成版完整启动验收。不能将 `applied` 无条件解释为所有系统展示位置已立即刷新。

### 实现验收条件

- 提供者初始化或任一原生能力连接失败，不应使无关的 Web Client 功能无限等待；服务注册与能力就绪需要明确区分。
- 同一消费者连续提交大图、小图时，Blob 转换和 IPC 到达顺序可能不同；需定义并验证同一 Client Context 内的提交顺序，不能只靠 Rust 收到请求后的串行化声称保留用户调用顺序。
- 类型声明必须来自同一契约源，验证仓库外插件无需安装私有运行时包即可编译、安装和使用。最终消费者产物不得残留针对私有提供者的运行时 import/require。
