import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import type { DesktopCapabilities } from '../../packages/desktop-capabilities/src/contract.js'
import type { IconExample } from '../../examples/desktop-app-icon/src/client.js'

const root = path.resolve(import.meta.dirname, '../..')
const execute = promisify(execFile)
const providerId = '@cyunlab/dsh-desktop-capabilities'
const exampleId = 'dsh-desktop-app-icon-example'
type ClientPlugin = { apply(ctx: Context): void }
interface Loader {
  /** 使用 DSH 的正式模块表加载浏览器插件。 */
  import(id: string): Promise<ClientPlugin>
  /** 清除提供者 factory，模拟 HMR 后重新加载。 */
  invalidate(id: string): void
  loadCache: Map<string, { edges: Set<string> }>
}

/** 在仓库外安装公开开发依赖，并经真实 DSH loader 检查两个独立 Client bundle。 */
it('builds an external consumer without the private package and reloads the shared provider through DSH', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-icon-consumer-'))
  const ctx = new Context()
  try {
    await cp(path.join(root, 'examples/desktop-app-icon'), directory, { recursive: true, filter: file => !file.includes('/node_modules') && !file.includes('/lib/') })
    const pnpm = process.env.npm_execpath
    const executable = pnpm ? process.execPath : 'pnpm'
    const prefix = pnpm ? [pnpm] : []
    const options = { cwd: directory, shell: !pnpm && process.platform === 'win32' }
    await execute(executable, [...prefix, 'install', '--offline', '--ignore-scripts'], options)
    await execute(executable, [...prefix, 'run', 'build'], options)
    const consumerBundle = await readFile(path.join(directory, 'lib/client.js'), 'utf8')
    expect(consumerBundle).not.toMatch(/require\(["'](?:@cyunlab|@tauri-apps)/)
    expect(await readFile(path.join(directory, 'src/desktop-contract-v1.d.ts'), 'utf8'))
      .toBe(await readFile(path.join(root, 'packages/desktop-capabilities/desktop-contract-v1.d.ts'), 'utf8'))

    let bootstrap!: (require: (id: string) => never) => { ClientModuleSystem: new (options: unknown) => Loader }
    const sandbox = vm.createContext({ console, structuredClone, Blob, setTimeout, clearTimeout })
    sandbox.window = sandbox
    sandbox.__ModuleLoader__ = { load: (handoff: { factory: typeof bootstrap }) => { bootstrap = handoff.factory } }
    const require = createRequire(import.meta.url)
    const web = createRequire(require.resolve('@deepseek-ai/dsh-web-app/package.json'))
    vm.runInContext(await readFile(web.resolve('@deepseek-ai/dsh-client-modules/client'), 'utf8'), sandbox)
    const { ClientModuleSystem } = bootstrap(id => { throw new Error(`Unexpected loader dependency: ${id}`) })
    delete sandbox.__ModuleLoader__
    const modules = [
      { id: providerId, url: path.join(root, 'packages/desktop-capabilities/lib/client.js'), rev: 'test' },
      { id: exampleId, url: path.join(directory, 'lib/client.js'), rev: 'test' },
    ]
    const loader = new ClientModuleSystem({
      modules, staticModules: {},
      loadBundle: async (url: string) => { vm.runInContext(await readFile(url, 'utf8'), sandbox) },
    })
    const consumer = ctx.plugin(await loader.import(exampleId))
    // Cordis 的公开 FiberState.ACTIVE = 2 是声明中的 const enum，没有运行时导出。
    await vi.waitFor(() => expect(consumer.state).toBe(2))
    expect(ctx.get('desktopIconExample')).toBeUndefined()
    const provider = ctx.plugin(await loader.import(providerId))
    await vi.waitFor(() => expect(ctx.get('desktopIconExample')).toBeDefined())
    const service = ctx.get('desktopIconExample') as IconExample
    expect(service.appIcon).toBe((ctx.get('desktop') as DesktopCapabilities).appIcon)
    expect(service.snapshot()).toEqual({ kind: 'unavailable', reason: 'not_desktop' })
    await expect(service.appIcon.setImage(new Blob(['image']))).rejects.toMatchObject({ code: 'unavailable' })
    expect(loader.loadCache.get(exampleId)?.edges.size).toBe(0)
    expect(loader.loadCache.get(providerId)?.edges.size).toBe(0)
    await provider.dispose()
    await vi.waitFor(() => expect(ctx.get('desktopIconExample')).toBeUndefined())
    loader.invalidate(providerId)
    const reloaded = ctx.plugin(await loader.import(providerId))
    await vi.waitFor(() => expect(ctx.get('desktopIconExample')).toBeDefined())
    expect((ctx.get('desktopIconExample') as IconExample).appIcon).not.toBe(service.appIcon)
    await reloaded.dispose()
    await consumer.dispose()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 60_000)
