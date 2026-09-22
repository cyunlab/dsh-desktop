import { afterEach, expect, it, vi } from 'vitest'
import type { AppIconSnapshot } from '../src/contract.js'

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen }))
import { createDesktopRuntime } from '../src/desktop-runtime.js'

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks() })

/** 图标能力的协议或平台不兼容不能阻止提供者注册和更新能力工作。 */
it.each([
  ['legacy', undefined, 'desktop_upgrade_required'],
  ['other platform', { protocolVersion: 1, appIcon: null }, 'unsupported_platform'],
  ['new protocol', { protocolVersion: 2, appIcon: 1 }, 'incompatible_sdk'],
  ['new icon API', { protocolVersion: 1, appIcon: 2 }, 'incompatible_sdk'],
])('keeps updates working on %s', async (_name, info, reason) => {
  vi.stubGlobal('window', {})
  listen.mockResolvedValue(() => undefined)
  invoke.mockImplementation(async (command: string) => {
    if (command === 'desktop_capabilities_info') {
      if (!info) throw new Error('Command not found')
      return info
    }
    if (command === 'app_update_snapshot') return { sequence: 0, state: { kind: 'idle' } }
    if (command === 'app_update_open_surface') return
    throw new Error(`Unexpected command: ${command}`)
  })
  const runtime = createDesktopRuntime()
  const icons: AppIconSnapshot[] = []
  runtime.capabilities.appIcon.observe(value => icons.push(value))
  const updates: unknown[] = []
  runtime.capabilities.appUpdate.observe(value => updates.push(value))
  await vi.waitFor(() => expect(icons.at(-1)).toEqual({ kind: 'unavailable', reason }))
  await vi.waitFor(() => expect(updates.at(-1)).toEqual({ kind: 'none' }))
  await runtime.capabilities.appUpdate.open()
  expect(invoke).toHaveBeenCalledWith('app_update_open_surface')
  await expect(runtime.capabilities.appIcon.reset()).rejects.toMatchObject({ code: 'unavailable' })
  runtime.dispose()
})

/** 整体原生连接失败时，服务对象仍同步可用且单项返回 unavailable。 */
it('registers immediately even when the native connection fails', async () => {
  vi.stubGlobal('window', {})
  listen.mockRejectedValue(new Error('No bridge'))
  invoke.mockRejectedValue(new Error('No bridge'))
  const runtime = createDesktopRuntime()
  expect(runtime.capabilities.apiVersion).toBe(1)
  const states: AppIconSnapshot[] = []
  runtime.capabilities.appIcon.observe(value => states.push(value))
  await vi.waitFor(() => expect(states.at(-1)).toEqual({ kind: 'unavailable', reason: 'connection_failed' }))
  runtime.dispose()
})
