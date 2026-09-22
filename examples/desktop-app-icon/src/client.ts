import type { Context } from '@deepseek-ai/cordis'
import type { AppIconCapability, AppIconSnapshot, DesktopCapabilities } from './desktop-contract-v1.js'

/** 验收用服务，可把这些回调作为 props 接入插件自己的界面。 */
export interface IconExample {
  readonly appIcon: AppIconCapability
  /** 返回已经收到的最新完整状态。 */
  snapshot(): AppIconSnapshot
}

declare module '@deepseek-ai/cordis' {
  interface Context { desktopIconExample: IconExample }
}

/** 可选子作用域只在兼容服务存在时激活；外层插件不会阻塞 Web boot。 */
export function apply(ctx: Context): void {
  void ctx.inject(['desktop'], scope => {
    const desktop: Partial<DesktopCapabilities> | undefined = scope.desktop
    const appIcon = desktop?.appIcon
    if (desktop?.apiVersion !== 1 ||
      typeof appIcon?.observe !== 'function' || typeof appIcon?.setImage !== 'function' ||
      typeof appIcon?.reset !== 'function' || typeof appIcon?.retryApply !== 'function') return

    let latest: AppIconSnapshot = { kind: 'unavailable', reason: 'connecting' }
    scope.effect(() => appIcon.observe(value => { latest = value }), 'icon-example: observe')
    scope.provide('desktopIconExample', {
      appIcon,
      /** 给消费界面一份副本，避免界面代码修改已保存的状态。 */
      snapshot: () => structuredClone(latest),
    })
    // 例如将 event.target.files[0] 交给 appIcon.setImage(file)。
    // scope 清理时 Cordis 同时撤销验收服务与观察者。
  })
}
