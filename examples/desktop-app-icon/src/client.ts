import type { Context } from '@deepseek-ai/cordis'
import type { AppIconCapability, DesktopCapabilities } from './desktop-contract-v1.js'

/** 验收用服务，可把这些回调作为 props 接入插件自己的界面。 */
export interface IconExample {
  readonly appIcon: AppIconCapability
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
      typeof appIcon?.setImage !== 'function' || typeof appIcon?.reset !== 'function') return

    scope.provide('desktopIconExample', { appIcon })
    // 例如将 event.target.files[0] 交给 appIcon.setImage(file)。
    // scope 清理时 Cordis 撤销验收服务。
  })
}
