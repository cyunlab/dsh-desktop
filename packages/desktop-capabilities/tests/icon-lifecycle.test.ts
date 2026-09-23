import { afterEach, expect, it, vi } from 'vitest'
import { createAppIconAdapter, type AppIconTransport } from '../src/app-icon-adapter.js'
import { boundedListener } from '../src/bridge.js'

const defaultResult = { selection: { kind: 'default' }, runtime: { kind: 'applied' }, installed: { kind: 'applied' } } as const

/** 在系统边界模拟原生图标能力。 */
function memoryTransport(): AppIconTransport {
  return { probe: async () => true, mutate: async () => defaultResult }
}

afterEach(() => vi.useRealTimers())

/** 在读取 Blob 前排序，较早的慢读文件不会被较晚文件反向覆盖。 */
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

/** 卸载提供者时，尚未进入原生调用的请求不再修改图标。 */
it('rejects a pending operation after the provider is disposed', async () => {
  const transport = memoryTransport()
  let finish!: (supported: boolean) => void
  transport.probe = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
  transport.mutate = vi.fn(async () => defaultResult)
  const adapter = createAppIconAdapter(transport)
  const pending = adapter.capability.reset()
  await vi.waitFor(() => expect(transport.probe).toHaveBeenCalled())
  adapter.dispose()
  finish(true)
  await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
  expect(transport.mutate).not.toHaveBeenCalled()
})

/** 断线可能发生在提交之后；下一次显式调用重新探测，但不重放旧图片。 */
it('reprobes after connection loss without replaying the mutation', async () => {
  const transport = memoryTransport()
  transport.probe = vi.fn(async () => true)
  transport.mutate = vi.fn().mockRejectedValueOnce(new Error('reply lost after saving')).mockResolvedValue(defaultResult)
  const adapter = createAppIconAdapter(transport)
  await expect(adapter.capability.setImage(new Blob(['image']))).rejects.toMatchObject({ code: 'connection_lost' })
  expect(transport.mutate).toHaveBeenCalledTimes(1)
  await expect(adapter.capability.reset()).resolves.toMatchObject({ selection: { kind: 'default' } })
  expect(transport.probe).toHaveBeenCalledTimes(2)
  expect(transport.mutate).toHaveBeenCalledTimes(2)
  expect(vi.mocked(transport.mutate).mock.calls[1]?.[0]).toBe('reset')
  adapter.dispose()
})

/** 更新能力的事件监听仍需在超时后释放迟到订阅。 */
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
