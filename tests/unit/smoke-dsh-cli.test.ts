import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { lstat, mkdtemp, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { directDshWebArgs, formatWindowsControllerExitError, ownProcessTree, processTreeHasExited, readPositiveMilliseconds, stopCliProcess, terminateProcessTree, waitForListenerClosed, windowsJobControllerArguments } from '../../scripts/smoke-dsh-cli.mjs'

const trustedDesktopPatch = readFileSync(new URL('../fixtures/desktop-update-client.patch.yml', import.meta.url), 'utf8')
const packagedDesktopPatch = readFileSync(new URL('../../packages/desktop-update-client/cordis.patch.yml', import.meta.url), 'utf8')

describe('published dsh CLI smoke cleanup', () => {
  /** 测试共享契约必须逐字节绑定 package-owned 生产 patch。 */
  it('keeps the shared trusted patch contract identical to the package source', () => {
    expect(trustedDesktopPatch).toBe(packagedDesktopPatch)
  })
  /** 创建包含 package-owned patch 与 canonical Client entry 的最小 runtime closure。 */
  async function writeDesktopPatchFixture(root: string, patch = trustedDesktopPatch) {
    const packageRoot = path.join(root, '@cyunlab', 'dsh-desktop-update-client')
    await mkdir(path.join(packageRoot, 'lib'), { recursive: true })
    await writeFile(path.join(packageRoot, 'cordis.patch.yml'), patch)
    await writeFile(path.join(packageRoot, 'lib', 'index.js'), 'export function apply() {}\n')
    const provider = path.join(root, '@cyunlab', 'dsh-desktop-capabilities', 'lib')
    await mkdir(provider, { recursive: true })
    await writeFile(path.join(provider, 'index.js'), 'export function apply() {}\n')
    for (const directory of [packageRoot, path.dirname(provider)]) {
      await writeFile(path.join(directory, 'package.json'), '{}')
      await writeFile(path.join(directory, 'lib', 'client.js'), 'client bundle')
    }
    return packageRoot
  }

  /** Desktop patch 保留包名，使 profile 标准包解析与 Client 图使用同一身份。 */
  it('materializes the packaged Desktop patch through dsh web --patch', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-root-'))
    const harnessHome = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-home-'))
    const packageRoot = await writeDesktopPatchFixture(path.join(root, 'runtime closure with 空格'))
    const nodeModulesRoot = path.resolve(packageRoot, '..', '..')
    const args = directDshWebArgs(nodeModulesRoot, harnessHome)
    const materializedPatch = args[2]
    expect(args).toEqual([
      'web',
      '--patch',
      materializedPatch,
      '--host', '127.0.0.1', '--port', '3080'
    ])
    expect(materializedPatch.startsWith(await realpath(harnessHome) + path.sep)).toBe(true)
    expect(await readFile(materializedPatch, 'utf8')).toBe(
      trustedDesktopPatch
    )
    expect(await readFile(path.join(harnessHome, 'node_modules', '@cyunlab', 'dsh-desktop-capabilities', 'lib', 'client.js'), 'utf8')).toBe('client bundle')
    await writeFile(path.join(nodeModulesRoot, '@cyunlab', 'dsh-desktop-capabilities', 'lib', 'client.js'), 'updated client bundle')
    directDshWebArgs(nodeModulesRoot, harnessHome)
    expect(await readFile(path.join(harnessHome, 'node_modules', '@cyunlab', 'dsh-desktop-capabilities', 'lib', 'client.js'), 'utf8')).toBe('updated client bundle')
  })

  /** 缺少提供者 Host 入口时拒绝启动，不能留下永久等待的内置更新消费者。 */
  it('requires the bundled Desktop provider entry', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-provider-entry-'))
    const home = await mkdtemp(path.join(tmpdir(), 'dsh-provider-home-'))
    try {
      await writeDesktopPatchFixture(root)
      await rm(path.join(root, '@cyunlab', 'dsh-desktop-capabilities', 'lib', 'index.js'))
      expect(() => directDshWebArgs(root, home)).toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(home, { recursive: true, force: true })
    }
  })

  /** 保留用户自行放置的同名包，禁止把它误认为 Desktop 可覆盖的缓存。 */
  it('refuses to overwrite an unmanaged package in Harness Home', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-client-owned-root-'))
    const home = await mkdtemp(path.join(tmpdir(), 'dsh-client-owned-home-'))
    try {
      await writeDesktopPatchFixture(root)
      const userFile = path.join(home, 'node_modules', '@cyunlab', 'dsh-desktop-capabilities', 'user.txt')
      await mkdir(path.dirname(userFile), { recursive: true })
      await writeFile(userFile, 'keep')
      expect(() => directDshWebArgs(root, home)).toThrow('unmanaged')
      expect(await readFile(userFile, 'utf8')).toBe('keep')
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(home, { recursive: true, force: true })
    }
  })

  /** 悬空缓存链接也必须拒绝，不能把它当作缺失文件覆盖。 */
  it.skipIf(process.platform === 'win32')('preserves and rejects dangling managed asset links', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-client-link-root-'))
    const home = await mkdtemp(path.join(tmpdir(), 'dsh-client-link-home-'))
    try {
      await writeDesktopPatchFixture(root)
      directDshWebArgs(root, home)
      const asset = path.join(home, 'node_modules', '@cyunlab', 'dsh-desktop-capabilities', 'lib', 'client.js')
      await rm(asset)
      await symlink(path.join(home, 'missing-client.js'), asset)
      expect(() => directDshWebArgs(root, home)).toThrow('regular file')
      expect((await lstat(asset)).isSymbolicLink()).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(home, { recursive: true, force: true })
    }
  })

  /** Windows checkout 的 CRLF 只属于文本传输差异，物化后仍必须写出 canonical LF 契约。 */
  it('accepts a trusted Desktop patch with Windows line endings', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-crlf-'))
    const harnessHome = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-home-'))
    try {
      const packageRoot = await writeDesktopPatchFixture(root, trustedDesktopPatch.replaceAll('\n', '\r\n'))
      const materializedPatch = directDshWebArgs(path.resolve(packageRoot, '..', '..'), harnessHome)[2]
      expect(await readFile(materializedPatch, 'utf8')).not.toContain('\r')
      expect(await readFile(materializedPatch, 'utf8')).toBe(trustedDesktopPatch)
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(harnessHome, { recursive: true, force: true })
    }
  })

  /** 任何偏离共享可信 composition contract 的 patch 必须在启动前失败。 */
  it('rejects missing, ambiguous, and structurally unexpected Desktop patches', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-invalid-'))
    const harnessHome = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-home-'))
    const packageRoot = await writeDesktopPatchFixture(root, '- insert: []\n')
    expect(() => directDshWebArgs(path.resolve(packageRoot, '..', '..'), harnessHome)).toThrow('trusted package-owned composition contract')
    await writeFile(path.join(packageRoot, 'cordis.patch.yml'), "- name: '@cyunlab/dsh-desktop-update-client'\n- name: '@cyunlab/dsh-desktop-update-client'\n")
    expect(() => directDshWebArgs(path.resolve(packageRoot, '..', '..'), harnessHome)).toThrow('trusted package-owned composition contract')
    await writeFile(path.join(packageRoot, 'cordis.patch.yml'), "- remove:\n    - name: '@cyunlab/dsh-desktop-update-client'\n")
    expect(() => directDshWebArgs(path.resolve(packageRoot, '..', '..'), harnessHome)).toThrow('trusted package-owned composition contract')
  })

  /** package patch 或 Client entry 经 symlink 越出 verified closure 时必须失败。 */
  it.skipIf(process.platform === 'win32')('rejects symlinked and escaping Desktop patch assets', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-symlink-'))
    const harnessHome = await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-home-'))
    const packageRoot = await writeDesktopPatchFixture(root)
    const outside = path.join(await mkdtemp(path.join(tmpdir(), 'dsh-smoke-patch-outside-')), 'index.js')
    await writeFile(outside, 'export function apply() {}\n')
    await writeFile(path.join(packageRoot, 'lib', 'placeholder.js'), '')
    await symlink(outside, path.join(packageRoot, 'lib', 'escaping.js'))
    await writeFile(path.join(packageRoot, 'lib', 'index.js'), '')
    await symlink(outside, path.join(packageRoot, 'lib', 'index-link.js'))
    await rm(path.join(packageRoot, 'lib', 'index.js'))
    await rename(path.join(packageRoot, 'lib', 'index-link.js'), path.join(packageRoot, 'lib', 'index.js'))
    expect(() => directDshWebArgs(root, harnessHome)).toThrow(/symbolic link|escapes/)
  })

  it('accepts a configurable Windows controller startup deadline', () => {
    expect(readPositiveMilliseconds(undefined, 60_000, 'TEST_TIMEOUT')).toBe(60_000)
    expect(readPositiveMilliseconds('90000', 60_000, 'TEST_TIMEOUT')).toBe(90_000)
    expect(() => readPositiveMilliseconds('0', 60_000, 'TEST_TIMEOUT')).toThrow('TEST_TIMEOUT must be a positive integer')
    expect(() => readPositiveMilliseconds('slow', 60_000, 'TEST_TIMEOUT')).toThrow('TEST_TIMEOUT must be a positive integer')
  })

  it('preserves bounded Windows controller stderr in startup failures', () => {
    expect(formatWindowsControllerExitError(1, null, 'AssignProcessToJobObject failed\r\n'))
      .toBe('Windows Job controller exited with 1: AssignProcessToJobObject failed')
    expect(formatWindowsControllerExitError(null, 'SIGKILL', '')).toBe('Windows Job controller exited with SIGKILL')
  })

  it('waits until the Harness listener actually stops accepting connections', async () => {
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Test listener did not expose a TCP port')
    const origin = `http://127.0.0.1:${address.port}`
    await expect(waitForListenerClosed(origin, 100)).rejects.toThrow('still accepts connections')
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await expect(waitForListenerClosed(origin, 1_000)).resolves.toBeUndefined()
  })

  it('force-terminates and awaits a CLI process group', async () => {
    const child = spawn(process.execPath, ['-e', "const {spawn}=require('node:child_process');spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)"], {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true
    })
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
    await terminateProcessTree(child, 5_000)
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  })

  it('keeps a Windows child owned after the Job root exits immediately', async () => {
    const fakeChild = { pid: 11, exitCode: null, signalCode: null } as ReturnType<typeof spawn>
    const responses = [1, 0]
    const ownership = ownProcessTree(fakeChild, {
      platformName: 'win32',
      rootPid: 22,
      controllerProcess: fakeChild,
      windowsController: { request: async () => responses.shift() ?? 0 }
    })
    await expect(processTreeHasExited(ownership)).resolves.toBe(false)
    await expect(processTreeHasExited(ownership)).resolves.toBe(true)
  })

  it('does not consult or signal a reused PID after the Windows Job becomes empty', async () => {
    const fakeChild = { pid: 11, exitCode: null, signalCode: null } as ReturnType<typeof spawn>
    const commands: string[] = []
    const ownership = ownProcessTree(fakeChild, {
      platformName: 'win32',
      rootPid: 22,
      controllerProcess: fakeChild,
      windowsController: { request: async command => { commands.push(command); return 0 } }
    })
    await expect(processTreeHasExited(ownership)).resolves.toBe(true)
    expect(commands).toEqual(['STATUS'])
  })

  it('bounds a hung Windows Job controller request by the caller deadline', async () => {
    const fakeChild = { pid: 11, exitCode: null, signalCode: null } as ReturnType<typeof spawn>
    const ownership = ownProcessTree(fakeChild, {
      platformName: 'win32',
      rootPid: 22,
      controllerProcess: fakeChild,
      windowsController: { request: async () => new Promise<never>(() => {}) }
    })
    await expect(processTreeHasExited(ownership, 25)).rejects.toThrow('STATUS exceeded 25ms')
  })

  it('kills the Job controller when its protocol fails so KILL_ON_JOB_CLOSE owns cleanup', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const ownership = ownProcessTree(child, {
      platformName: 'win32',
      rootPid: 22,
      controllerProcess: child,
      windowsController: { request: async () => { throw new Error('controller failed') } }
    })
    await terminateProcessTree(child, 2_000, ownership)
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  })

  it('forces the Windows Job when the graceful STOP request fails', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const commands: string[] = []
    let activeCount = 1
    const ownership = ownProcessTree(child, {
      platformName: 'win32',
      rootPid: 22,
      controllerProcess: child,
      windowsController: {
        request: async command => {
          commands.push(command)
          if (command === 'STOP') throw new Error('CTRL_BREAK unavailable')
          if (command === 'FORCE') activeCount = 0
          if (command === 'EXIT') child.kill('SIGKILL')
          return activeCount
        }
      }
    })
    await expect(stopCliProcess(child, ownership, 100)).resolves.toBeUndefined()
    expect(commands).toEqual(['STATUS', 'STOP', 'FORCE', 'STATUS', 'EXIT'])
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  })

  it('keeps the Win32 launch order suspended, assigned, then resumed', async () => {
    const source = await readFile(new URL('../../scripts/windows-job-controller.ps1', import.meta.url), 'utf8')
    const create = source.indexOf('::CreateProcess(')
    const assign = source.indexOf('::AssignProcessToJobObject(')
    const resume = source.indexOf('::ResumeThread(')
    expect(source).toContain('JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE')
    expect(source).toContain('CREATE_SUSPENDED')
    expect(create).toBeGreaterThanOrEqual(0)
    expect(assign).toBeGreaterThan(create)
    expect(resume).toBeGreaterThan(assign)
  })

  it('terminates and bounded-waits a suspended root when Job assignment fails', async () => {
    const source = await readFile(new URL('../../scripts/windows-job-controller.ps1', import.meta.url), 'utf8')
    const assign = source.indexOf('::AssignProcessToJobObject(')
    const terminate = source.indexOf('::TerminateProcess(', assign)
    const wait = source.indexOf('::WaitForSingleObject(', terminate)
    const resume = source.indexOf('::ResumeThread(', assign)
    expect(terminate).toBeGreaterThan(assign)
    expect(wait).toBeGreaterThan(terminate)
    expect(resume).toBeGreaterThan(wait)
    expect(source.slice(terminate, resume)).toContain('2000')
  })

  it('passes the packaged executable, exact argv and cwd through the Job controller', () => {
    const command = {
      executable: 'C:\\Program Files\\DeepSeek Harness Desktop\\resources\\node.exe',
      args: ['C:\\bundle\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js', 'web', '--host', '127.0.0.1', '--port', '3080'],
      environment: { DSH_HOME: 'C:\\fixture-home' }
    }
    const argumentsList = windowsJobControllerArguments(command, 'C:\\probe cwd')
    const executableIndex = argumentsList.indexOf('-Executable')
    const encodedArgumentsIndex = argumentsList.indexOf('-ArgumentsBase64')
    const workingDirectoryIndex = argumentsList.indexOf('-WorkingDirectory')
    expect(argumentsList[executableIndex + 1]).toBe(command.executable)
    expect(JSON.parse(Buffer.from(argumentsList[encodedArgumentsIndex + 1], 'base64').toString('utf8'))).toEqual(command.args)
    expect(argumentsList[workingDirectoryIndex + 1]).toBe('C:\\probe cwd')
  })

  it('decodes the Windows controller argv as a flat string array', async () => {
    const source = await readFile(new URL('../../scripts/windows-job-controller.ps1', import.meta.url), 'utf8')
    const decoder = source.slice(source.indexOf('function ConvertFrom-Base64Arguments'), source.indexOf('# 拼出 CreateProcessW'))
    expect(decoder).toContain('$decoded = $json | ConvertFrom-Json')
    expect(decoder).toContain('$decoded -isnot [System.Array]')
    expect(decoder).toContain('foreach ($argument in $decoded)')
    expect(decoder).toContain('$parsed.Add([string] $argument)')
    expect(decoder).toContain('return $parsed.ToArray()')
    expect(decoder).not.toContain('@($json | ConvertFrom-Json)')
  })
})
