import { createAppUpdateCapabilityFacade } from './capability-facade.js'
import type { AppUpdateCapability, AppUpdateObserver, AppUpdateCapabilityErrorCode } from './contract.js'
export type * from './contract.js'

/** 隔离不稳定的原生错误文本并提供稳定分类。 */
export class AppUpdateCapabilityError extends Error {
  /** 创建带稳定错误码的更新能力错误。 */
  constructor(readonly code: AppUpdateCapabilityErrorCode, message: string) {
    super(message)
    this.name = 'AppUpdateCapabilityError'
  }
}

/** 表示当前页面不是 Desktop 可信运行环境。 */
class UnavailableAppUpdateCapability implements AppUpdateCapability {
  /** 立即告知调用方 Desktop 能力不可用。 */
  observe(observer: AppUpdateObserver): () => void {
    observer({ kind: 'unavailable' })
    return () => undefined
  }

  /** 拒绝在普通浏览器中打开 Desktop 更新界面。 */
  async open(): Promise<void> {
    throw new AppUpdateCapabilityError(
      'unavailable',
      'Desktop update capability is unavailable.',
    )
  }
}

/** 创建适用于普通浏览器的不可用 Adapter。 */
export function createUnavailableAppUpdateCapability(): AppUpdateCapability {
  return createAppUpdateCapabilityFacade(new UnavailableAppUpdateCapability())
}

export { createTauriAppUpdateCapability } from './tauri-adapter.js'
