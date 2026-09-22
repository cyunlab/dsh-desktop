import { describe, expect, it } from 'vitest'
import { createUnavailableAppIconCapability } from '../src/app-icon.js'
import { createAppIconAdapter } from '../src/app-icon-adapter.js'

describe('AppIconCapability', () => {
  /** 部分失败保留结果，且旧响应不能覆盖新事件。 */
  it('keeps a saved choice when the file icon fails and does not replace a newer event with an older response', async () => {
    let publish: (value: unknown) => void = () => undefined
    const saved = { kind: 'custom', imageId: 'a'.repeat(64) }
    const result = { selection: saved, runtime: { kind: 'applied' }, installed: { kind: 'failed', code: 'native_failure', message: 'File icon could not be changed.' } }
    const latest = { kind: 'available', busy: false, selection: { kind: 'default' }, runtime: { kind: 'applied' }, installed: { kind: 'applied' } }
    const adapter = createAppIconAdapter({
      probe: async () => undefined,
      listen: async observer => { publish = observer; return () => undefined },
      snapshot: async () => ({ sequence: 0, snapshot: latest }),
      mutate: async (_operation, bytes) => {
        expect(bytes).toEqual(new Uint8Array([1, 2, 3]))
        publish({ sequence: 3, snapshot: latest })
        return { sequence: 2, snapshot: { ...latest, ...result }, result }
      },
    })
    const observed: unknown[] = []
    adapter.capability.observe(snapshot => observed.push(snapshot))
    await expect(adapter.capability.setImage(new Blob([new Uint8Array([1, 2, 3])]))).resolves.toEqual(result)
    expect(observed.at(-1)).toEqual(latest)
    adapter.dispose()
  })
  /** 普通浏览器仍有稳定接口，修改请求明确拒绝。 */
  it('reports unavailable in a browser and rejects changes without accepting a file', async () => {
    const capability = createUnavailableAppIconCapability('not_desktop')
    const snapshots: unknown[] = []
    const stop = capability.observe(snapshot => snapshots.push(snapshot))
    expect(snapshots).toEqual([{ kind: 'unavailable', reason: 'not_desktop' }])
    await expect(capability.setImage(new Blob(['image']))).rejects.toMatchObject({ code: 'unavailable' })
    await expect(capability.reset()).rejects.toMatchObject({ code: 'unavailable' })
    stop()
  })
})
