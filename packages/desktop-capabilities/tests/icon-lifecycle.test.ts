import { afterEach, expect, it, vi } from 'vitest'
import { createAppIconAdapter, type AppIconTransport } from '../src/app-icon-adapter.js'
import { boundedListener } from '../src/bridge.js'

const defaultState = { kind: 'available', busy: false, selection: { kind: 'default' }, runtime: { kind: 'applied' }, installed: { kind: 'applied' } } as const

/** 在系统边界模拟确定性的有序原生响应。 */
function memoryTransport(): AppIconTransport {
  let sequence = 0
  return {
    probe: async () => undefined,
    listen: async () => () => undefined,
    snapshot: async () => ({ sequence, snapshot: defaultState }),
    mutate: async () => ({ sequence: ++sequence, snapshot: defaultState, result: defaultState }),
  }
}

afterEach(() => vi.useRealTimers())

/** 同一共享能力在读取 Blob 前排序，较早慢读的文件不会被较晚文件反向覆盖。 */
it('preserves call order before asynchronous Blob reads', async () => {
  const first = new Blob(['first'])
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const original = first.arrayBuffer.bind(first)
  vi.spyOn(first, 'arrayBuffer').mockImplementation(async () => { await gate; return original() })
  const transport = memoryTransport()
  const called: string[] = []
  const mutate = transport.mutate
  transport.mutate = async (operation, bytes) => { called.push(new TextDecoder().decode(bytes)); return mutate(operation, bytes) }
  const adapter = createAppIconAdapter(transport)
  const earlier = adapter.capability.setImage(first)
  const later = adapter.capability.setImage(new Blob(['second']))
  await vi.waitFor(() => expect(first.arrayBuffer).toHaveBeenCalled())
  expect(called).toEqual([])
  release()
  await Promise.all([earlier, later])
  expect(called).toEqual(['first', 'second'])
  adapter.dispose()
})

/** 提供者在监听初始化期间卸载，迟到的监听也必须释放。 */
it('cleans listeners that arrive after the provider is disposed', async () => {
  const transport = memoryTransport()
  let finish!: (stop: () => void) => void
  transport.listen = vi.fn(() => new Promise<() => void>(resolve => { finish = resolve }))
  const adapter = createAppIconAdapter(transport)
  adapter.capability.observe(() => undefined)
  await vi.waitFor(() => expect(transport.listen).toHaveBeenCalled())
  adapter.dispose()
  const stop = vi.fn()
  finish(stop)
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
  await expect(adapter.capability.reset()).rejects.toMatchObject({ code: 'unavailable' })
})

/** 一个观察者修改快照或抛错不应影响其他插件收到的完整状态。 */
it('isolates consumers and reconciles an interrupted mutation without replaying it', async () => {
  const transport = memoryTransport()
  const saved = { ...defaultState, selection: { kind: 'custom', imageId: 'f'.repeat(64) } }
  transport.mutate = vi.fn(async () => { throw new Error('reply lost after saving') })
  let reads = 0
  transport.snapshot = async () => ({ sequence: reads++, snapshot: reads === 1 ? defaultState : saved })
  const adapter = createAppIconAdapter(transport)
  const values: unknown[] = []
  adapter.capability.observe(value => { Object.assign(value, { kind: 'corrupted' }); throw new Error('consumer error') })
  adapter.capability.observe(value => values.push(value))
  await expect(adapter.capability.setImage(new Blob(['image']))).rejects.toMatchObject({ code: 'connection_lost' })
  await vi.waitFor(() => expect(values.at(-1)).toEqual(saved))
  expect(transport.mutate).toHaveBeenCalledOnce()
  adapter.dispose()
})

/** 超时不是取消原生监听建立，迟到结果仍需调用清理函数。 */
it('bounds listening and releases late subscriptions', async () => {
  vi.useFakeTimers()
  let finish!: (stop: () => void) => void
  const listening = boundedListener(new Promise(resolve => { finish = resolve }))
  const failure = expect(listening).rejects.toThrow('timed out')
  await vi.advanceTimersByTimeAsync(5_000)
  await failure
  const stop = vi.fn()
  finish(stop)
  await Promise.resolve()
  expect(stop).toHaveBeenCalledOnce()
})

/** 断线期间没有状态变更时，重连的相同序号快照也能重新确认能力可用。 */
it('reconnects when the native sequence has not changed', async () => {
  const transport = memoryTransport()
  transport.mutate = vi.fn().mockRejectedValueOnce(new Error('disconnected')).mockResolvedValue({ sequence: 1, snapshot: defaultState, result: defaultState })
  const adapter = createAppIconAdapter(transport)
  const values: unknown[] = []
  adapter.capability.observe(value => values.push(value))
  await expect(adapter.capability.reset()).rejects.toMatchObject({ code: 'connection_lost' })
  await vi.waitFor(() => expect(values.at(-1)).toEqual(defaultState))
  await expect(adapter.capability.retryApply()).resolves.toMatchObject({ selection: { kind: 'default' } })
  adapter.dispose()
})
