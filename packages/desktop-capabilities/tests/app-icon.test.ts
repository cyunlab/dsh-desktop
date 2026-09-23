import { describe, expect, it } from 'vitest'
import { createUnavailableAppIconCapability } from '../src/app-icon.js'
import { createAppIconAdapter } from '../src/app-icon-adapter.js'

describe('AppIconCapability', () => {
  /** 原生文件图标失败仍返回已保存选择和两个目标的独立结果。 */
  it('returns a saved choice when applying the installed icon fails', async () => {
    const result = {
      selection: { kind: 'custom', imageId: 'a'.repeat(64) },
      runtime: { kind: 'applied' },
      installed: { kind: 'failed', code: 'native_failure', message: 'File icon could not be changed.' },
    }
    const adapter = createAppIconAdapter({
      probe: async () => true,
      mutate: async (operation, bytes) => {
        expect(operation).toBe('set_image')
        expect(bytes).toEqual(new Uint8Array([1, 2, 3]))
        return result
      },
    })
    await expect(adapter.capability.setImage(new Blob([new Uint8Array([1, 2, 3])]))).resolves.toEqual(result)
    adapter.dispose()
  })

  /** 普通浏览器保留两个稳定方法，并明确拒绝修改请求。 */
  it('reports unavailable in a browser', async () => {
    const capability = createUnavailableAppIconCapability()
    expect(Object.keys(capability).sort()).toEqual(['reset', 'setImage'])
    await expect(capability.setImage(new Blob(['image']))).rejects.toMatchObject({ code: 'unavailable' })
    await expect(capability.reset()).rejects.toMatchObject({ code: 'unavailable' })
  })
})
