import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { createAppIconAdapter } from './app-icon-adapter.js'
import { createUnavailableAppIconCapability } from './app-icon.js'
import { createTauriAppUpdateCapability, createUnavailableAppUpdateCapability } from './app-update.js'
import type { AppUpdateCapability, AppUpdateObserver, DesktopCapabilities } from './contract.js'
import { bounded, boundedListener } from './bridge.js'

/** 隔离更新能力初始化和观察者异常，公开对象始终保持稳定。 */
function createUpdateRuntime(native: boolean): { capability: AppUpdateCapability; dispose(): void } {
  let current = createUnavailableAppUpdateCapability()
  let disposed = false
  const observers = new Map<AppUpdateObserver, () => void>()

  /** 包装单个插件的观察者，避免异常传播到共享桥接。 */
  function observe(observer: AppUpdateObserver): () => void {
    if (disposed) return () => undefined
    const safe: AppUpdateObserver = value => { try { observer(structuredClone(value)) } catch { /* 隔离消费者。 */ } }
    observers.set(safe, current.observe(safe))
    return () => { observers.get(safe)?.(); observers.delete(safe) }
  }

  if (native) void createTauriAppUpdateCapability().then(capability => {
    if (disposed) return
    current = capability
    for (const [observer, stop] of observers) { stop(); observers.set(observer, current.observe(observer)) }
  }).catch(() => { /* 单项连接失败保留 unavailable，不影响其他能力。 */ })

  return {
    capability: Object.freeze({ observe, open: () => current.open() }),
    /** 释放所有更新订阅。 */
    dispose() { disposed = true; for (const stop of observers.values()) stop(); observers.clear() },
  }
}

/** 创建一个 Client Context 内唯一的 Desktop 能力提供者。 */
export function createDesktopRuntime(): { capabilities: DesktopCapabilities; dispose(): void } {
  const native = typeof window !== 'undefined' && isTauri()
  const update = createUpdateRuntime(native)
  const icon = native ? createAppIconAdapter({
    /** 只读探测协议和图标能力，旧 Desktop 无此命令时正常降级。 */
    async probe() {
      try {
        const info = await bounded(invoke<{ protocolVersion: number; appIcon: number | null }>('desktop_capabilities_info'))
        if (info.protocolVersion !== 1) return 'incompatible_sdk'
        if (info.appIcon === null) return 'unsupported_platform'
        return info.appIcon === 1 ? undefined : 'incompatible_sdk'
      } catch {
        try { await bounded(invoke('app_update_snapshot')); return 'desktop_upgrade_required' }
        catch { return 'connection_failed' }
      }
    },
    listen: observer => boundedListener(listen<unknown>('app-icon:snapshot', event => observer(event.payload))),
    snapshot: () => bounded(invoke('app_icon_snapshot')),
    mutate: (operation, bytes) => bounded(invoke(`app_icon_${operation}`, bytes), 30_000),
  }) : { capability: createUnavailableAppIconCapability('not_desktop'), dispose() {} }
  return {
    capabilities: Object.freeze({ apiVersion: 1, appUpdate: update.capability, appIcon: icon.capability }),
    /** 按提供者生命周期释放全部领域桥接。 */
    dispose() { icon.dispose(); update.dispose() },
  }
}
