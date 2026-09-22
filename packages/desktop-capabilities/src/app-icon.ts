import type { AppIconCapability, AppIconError, AppIconErrorCode, AppIconUnavailableReason } from './contract.js'

/** 创建不泄露原生路径或内部错误的领域错误。 */
export function iconError(code: AppIconErrorCode, message: string): AppIconError {
  return Object.assign(new Error(message), { name: 'AppIconError', code })
}

/** 在没有原生能力的环境中仍提供稳定的领域 Interface。 */
export function createUnavailableAppIconCapability(reason: AppIconUnavailableReason): AppIconCapability {
  /** 拒绝不可用能力的修改请求。 */
  const unavailable = async (): Promise<never> => { throw iconError('unavailable', 'Desktop app icon is unavailable.') }
  return Object.freeze({
    /** 立即交付不可用状态。 */
    observe(observer) {
      try { observer({ kind: 'unavailable', reason }) } catch { /* 与原生 Adapter 一样隔离消费者异常。 */ }
      return () => undefined
    },
    setImage: unavailable,
    reset: unavailable,
    retryApply: unavailable,
  } satisfies AppIconCapability)
}
