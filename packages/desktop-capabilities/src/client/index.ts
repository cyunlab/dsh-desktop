import type { Context } from '@deepseek-ai/cordis'
import type { DesktopCapabilities } from '../contract.js'
import { createDesktopRuntime } from '../desktop-runtime.js'

export type * from '../contract.js'

declare module '@deepseek-ai/cordis' {
  interface Context { desktop: DesktopCapabilities }
}

/** 同步注册共享服务，原生连接在后台建立，不阻塞 Client 启动。 */
export function apply(ctx: Context): void {
  const runtime = createDesktopRuntime()
  try {
    ctx.effect(() => () => runtime.dispose(), 'desktop: native bridges')
    ctx.provide('desktop', runtime.capabilities)
  } catch (error) {
    runtime.dispose()
    throw error
  }
}
