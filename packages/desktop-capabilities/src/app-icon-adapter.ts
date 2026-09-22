import type { AppIconApplyResult, AppIconCapability, AppIconError, AppIconErrorCode, AppIconSelection, AppIconSnapshot, AppIconTargetResult, AppIconUnavailableReason } from './contract.js'
import { iconError } from './app-icon.js'

/** 测试和生产共用的原生系统边界，仅允许图标领域操作。 */
export interface AppIconTransport {
  /** 只读探测原生协议与单项能力。 */
  probe(): Promise<AppIconUnavailableReason | undefined>
  /** 订阅完整有序状态并返回取消函数。 */
  listen(observer: (value: unknown) => void): Promise<() => void>
  /** 读取当前原生完整状态。 */
  snapshot(): Promise<unknown>
  /** 提交一个不接受文件路径的图标领域操作。 */
  mutate(operation: 'set_image' | 'reset' | 'retry_apply', bytes?: Uint8Array): Promise<unknown>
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

/** 保留每个图标目标各自的原生结果。 */
function target(value: unknown): AppIconTargetResult {
  const item = record(value)
  if (item.kind === 'applied') return { kind: 'applied' }
  if (item.kind !== 'failed' || (item.code !== 'not_writable' && item.code !== 'native_failure') || typeof item.message !== 'string') throw iconError('connection_lost', 'Invalid icon target result.')
  return { kind: 'failed', code: item.code, message: item.message.slice(0, 512) }
}

/** 验证可公开的不可用原因。 */
function unavailableReason(value: unknown): AppIconUnavailableReason {
  if (!['connecting', 'not_desktop', 'unsupported_platform', 'desktop_upgrade_required', 'incompatible_sdk', 'connection_failed'].includes(String(value))) throw iconError('connection_lost', 'Invalid icon availability.')
  return value as AppIconUnavailableReason
}

/** 验证完整状态，避免不完整事件覆盖已知状态。 */
function snapshot(value: unknown): AppIconSnapshot {
  const item = record(value)
  if (item.kind === 'unavailable') return { kind: 'unavailable', reason: unavailableReason(item.reason) }
  if (item.kind !== 'available' || typeof item.busy !== 'boolean') throw iconError('connection_lost', 'Invalid icon snapshot.')
  const problem = item.problem === undefined ? undefined : record(item.problem)
  if (problem && ((problem.code !== 'configuration_unreadable' && problem.code !== 'image_missing') || typeof problem.message !== 'string')) throw iconError('connection_lost', 'Invalid icon problem.')
  if (item.selection === null && problem?.code !== 'configuration_unreadable') throw iconError('connection_lost', 'Missing icon selection.')
  return {
    kind: 'available', busy: item.busy,
    selection: item.selection === null ? null : selection(item.selection),
    runtime: record(item.runtime).kind === 'pending' ? { kind: 'pending' } : target(item.runtime),
    installed: record(item.installed).kind === 'pending' ? { kind: 'pending' } : target(item.installed),
    ...(problem ? { problem: { code: problem.code as 'configuration_unreadable' | 'image_missing', message: String(problem.message).slice(0, 512) } } : {}),
  }
}

/** 隔离观察者异常和对共享快照的修改。 */
function notify(observer: (value: AppIconSnapshot) => void, value: AppIconSnapshot): void {
  try { observer(structuredClone(value)) } catch { /* 一个插件不能中断其他观察者。 */ }
}

/** 把动态 IPC 错误收窄为可公开的稳定错误码。 */
function mutationError(error: unknown): AppIconError {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  const known: AppIconErrorCode[] = ['unavailable', 'invalid_image', 'image_too_large', 'storage_failed', 'configuration_unreadable', 'connection_lost']
  return iconError(known.includes(code as AppIconErrorCode) ? code as AppIconErrorCode : 'connection_lost', 'Desktop could not complete the icon operation. Read its current state before retrying.')
}

/** 提供有序观察与提交，不让每个消费者分别创建原生连接。 */
export function createAppIconAdapter(transport: AppIconTransport): { capability: AppIconCapability; dispose(): void } {
  let current: AppIconSnapshot = { kind: 'unavailable', reason: 'connecting' }
  let sequence = -1
  let disposed = false
  let unlisten: (() => void) | undefined
  let connection: Promise<void> | undefined
  let queue: Promise<unknown> = Promise.resolve()
  const observers = new Set<(value: AppIconSnapshot) => void>()

  /** 发布一份完整的领域状态。 */
  function publish(next: AppIconSnapshot): void {
    if (disposed) return
    current = next
    for (const observer of observers) notify(observer, current)
  }

  /** 只接受比已知序号更新的完整快照。 */
  function accept(value: unknown): void {
    const item = record(value)
    if (!Number.isSafeInteger(item.sequence) || (item.sequence as number) < 0) throw iconError('connection_lost', 'Invalid icon sequence.')
    const next = snapshot(item.snapshot)
    if ((item.sequence as number) < sequence || (item.sequence === sequence && current.kind !== 'unavailable')) return
    sequence = item.sequence as number
    publish(next)
  }

  /** 先监听后读取快照，并清理初始化期间被卸载的连接。 */
  async function connect(): Promise<void> {
    const reason = await transport.probe()
    if (disposed) return
    if (reason) { publish({ kind: 'unavailable', reason }); return }
    const stop = await transport.listen(value => { try { accept(value) } catch { /* 丢弃非法事件。 */ } })
    if (disposed) { stop(); return }
    unlisten = stop
    accept(await transport.snapshot())
  }

  /** 合并并发连接请求，失败后允许下一次调用重新连接。 */
  function ensureConnected(): Promise<void> {
    if (connection) return connection
    if (unlisten) return Promise.resolve()
    if (!connection) connection = connect().catch(() => {
      unlisten?.()
      unlisten = undefined
      publish({ kind: 'unavailable', reason: 'connection_failed' })
    }).finally(() => { connection = undefined })
    return connection
  }

  /** 在读取 Blob 前排队，保持一个 Client Context 内的调用顺序。 */
  function mutate(operation: 'set_image' | 'reset' | 'retry_apply', image?: Blob): Promise<AppIconApplyResult> {
    const pending = queue.then(async () => {
      if (disposed) throw iconError('unavailable', 'Desktop capability was disposed.')
      if (operation === 'set_image' && (!(image instanceof Blob) || image.size === 0)) throw iconError('invalid_image', 'Choose a PNG or JPEG image.')
      if (image && image.size > 20 * 1024 * 1024) throw iconError('image_too_large', 'Image exceeds 20 MiB.')
      await ensureConnected()
      if (disposed || current.kind === 'unavailable') throw iconError('unavailable', 'Desktop app icon is unavailable.')
      let bytes: Uint8Array | undefined
      try { bytes = image ? new Uint8Array(await image.arrayBuffer()) : undefined }
      catch { throw iconError('invalid_image', 'The image could not be read.') }
      if (disposed) throw iconError('unavailable', 'Desktop capability was disposed.')
      try {
        const response = record(await transport.mutate(operation, bytes))
        const result = record(response.result)
        const applied = { selection: selection(result.selection), runtime: target(result.runtime), installed: target(result.installed) }
        accept(response)
        return applied
      } catch (error) {
        const failure = mutationError(error)
        if (failure.code === 'connection_lost') {
          unlisten?.()
          unlisten = undefined
          publish({ kind: 'unavailable', reason: 'connection_failed' })
          // 命令可能已经保存成功；只重新读取状态，不自动重放修改。
          void ensureConnected()
        }
        throw failure
      }
    })
    queue = pending.catch(() => undefined)
    return pending
  }

  return {
    capability: Object.freeze({
      /** 立即交付已知状态并确保共享监听已建立。 */
      observe(observer) {
        notify(observer, current)
        if (!disposed) { observers.add(observer); void ensureConnected() }
        return () => { observers.delete(observer) }
      },
      setImage: image => mutate('set_image', image),
      reset: () => mutate('reset'),
      retryApply: () => mutate('retry_apply'),
    } satisfies AppIconCapability),
    /** 释放提供者持有的共享连接并拒绝后续修改。 */
    dispose() {
      disposed = true
      observers.clear()
      unlisten?.()
      unlisten = undefined
    },
  }
}
