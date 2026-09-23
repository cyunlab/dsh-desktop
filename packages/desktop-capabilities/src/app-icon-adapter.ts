import type { AppIconApplyResult, AppIconCapability, AppIconError, AppIconErrorCode, AppIconSelection, AppIconTargetResult } from './contract.js'
import { iconError } from './app-icon.js'

/** 测试和生产共用的原生边界；图标 Client 只有两个修改操作。 */
export interface AppIconTransport {
  /** 探测当前 Desktop 是否支持这版图标命令。 */
  probe(): Promise<boolean>
  /** 向 Rust 提交图片或恢复默认，不接受插件提供的本机路径。 */
  mutate(operation: 'set_image' | 'reset', bytes?: Uint8Array): Promise<unknown>
}

/** 要求动态原生值是对象。 */
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw iconError('connection_lost', 'Invalid icon response.')
  return value as Record<string, unknown>
}

/** 收窄并复制原生图片选择，不暴露文件路径。 */
function selection(value: unknown): AppIconSelection {
  const item = record(value)
  if (item.kind === 'default') return { kind: 'default' }
  if (item.kind !== 'custom' || typeof item.imageId !== 'string' || !/^[a-f0-9]{64}$/.test(item.imageId)) throw iconError('connection_lost', 'Invalid icon selection.')
  const preview = item.previewDataUrl
  if (preview !== undefined && (typeof preview !== 'string' || !preview.startsWith('data:image/png;base64,') || preview.length > 128_000)) throw iconError('connection_lost', 'Invalid icon preview.')
  return { kind: 'custom', imageId: item.imageId, ...(typeof preview === 'string' ? { previewDataUrl: preview } : {}) }
}

/** 保留运行态和应用文件各自的原生应用结果。 */
function target(value: unknown): AppIconTargetResult {
  const item = record(value)
  if (item.kind === 'applied') return { kind: 'applied' }
  if (item.kind !== 'failed' || (item.code !== 'not_writable' && item.code !== 'native_failure') || typeof item.message !== 'string') throw iconError('connection_lost', 'Invalid icon target result.')
  return { kind: 'failed', code: item.code, message: item.message.slice(0, 512) }
}

/** 把动态 IPC 错误收窄为可公开的稳定错误码。 */
function mutationError(error: unknown): AppIconError {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const known: AppIconErrorCode[] = ['unavailable', 'invalid_image', 'image_too_large', 'storage_failed', 'connection_lost']
  return iconError(known.includes(code as AppIconErrorCode) ? code as AppIconErrorCode : 'connection_lost', 'Desktop could not complete the icon operation.')
}

/** 让一个 Client Context 的修改请求按调用顺序进入原生队列。 */
export function createAppIconAdapter(transport: AppIconTransport): { capability: AppIconCapability; dispose(): void } {
  let available = false
  let disposed = false
  let queue: Promise<unknown> = Promise.resolve()

  /** 按需探测能力；连接中断后的下一次调用重新探测。 */
  async function ensureAvailable(): Promise<void> {
    if (disposed) throw iconError('unavailable', 'Desktop capability was disposed.')
    if (available) return
    let supported = false
    try { supported = await transport.probe() } catch { /* 无法连接时保留图标能力不可用语义。 */ }
    if (disposed || !supported) throw iconError('unavailable', 'Desktop app icon is unavailable.')
    available = true
  }

  /** 在读取 Blob 前入队，避免大小不同的图片反转提交顺序。 */
  function mutate(operation: 'set_image' | 'reset', image?: Blob): Promise<AppIconApplyResult> {
    const pending = queue.then(async () => {
      if (disposed) throw iconError('unavailable', 'Desktop capability was disposed.')
      if (operation === 'set_image' && (!(image instanceof Blob) || image.size === 0)) throw iconError('invalid_image', 'Choose a PNG or JPEG image.')
      if (image && image.size > 20 * 1024 * 1024) throw iconError('image_too_large', 'Image exceeds 20 MiB.')
      await ensureAvailable()
      let bytes: Uint8Array | undefined
      try { bytes = image ? new Uint8Array(await image.arrayBuffer()) : undefined }
      catch { throw iconError('invalid_image', 'The image could not be read.') }
      if (disposed) throw iconError('unavailable', 'Desktop capability was disposed.')
      try {
        const result = record(await transport.mutate(operation, bytes))
        return { selection: selection(result.selection), runtime: target(result.runtime), installed: target(result.installed) }
      } catch (error) {
        const failure = mutationError(error)
        if (failure.code === 'connection_lost' || failure.code === 'unavailable') available = false
        // 断线时请求可能已经提交；后续调用只重新探测，不自动重放。
        throw failure
      }
    })
    queue = pending.catch(() => undefined)
    return pending
  }

  return {
    capability: Object.freeze({
      setImage: image => mutate('set_image', image),
      reset: () => mutate('reset'),
    } satisfies AppIconCapability),
    /** 卸载提供者后拒绝尚未进入原生队列的修改。 */
    dispose() { disposed = true },
  }
}
