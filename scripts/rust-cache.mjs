#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const DEFAULT_CACHE_SIZE = '2G'
const SCRIPT_PATH = fileURLToPath(import.meta.url)
const REPOSITORY_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..')

/** 解析当前平台共用的 sccache 本地缓存目录。 */
export function resolveCacheDirectory({ environment = process.env, platform = process.platform } = {}) {
  if (environment.SCCACHE_DIR) return path.resolve(environment.SCCACHE_DIR)
  if (platform === 'win32') {
    if (!environment.LOCALAPPDATA) throw new Error('Windows 环境缺少 LOCALAPPDATA，无法确定 sccache 缓存目录')
    return path.join(environment.LOCALAPPDATA, 'Mozilla', 'sccache')
  }
  const userHome = environment.HOME || homedir()
  if (!userHome) throw new Error('无法确定用户目录，不能配置 sccache 缓存')
  if (platform === 'darwin') return path.join(userHome, 'Library', 'Caches', 'Mozilla.sccache')
  return path.join(environment.XDG_CACHE_HOME || path.join(userHome, '.cache'), 'sccache')
}

/** 验证待清理目录是具体的 sccache 缓存，而不是仓库、用户目录或文件系统根。 */
export function assertSafeCacheDirectory(cacheDirectory, {
  environment = process.env,
  repositoryRoot = REPOSITORY_ROOT,
} = {}) {
  if (!path.isAbsolute(cacheDirectory)) throw new Error('sccache 缓存目录必须是绝对路径')
  const resolved = path.resolve(cacheDirectory)
  const filesystemRoot = path.parse(resolved).root
  const userHome = path.resolve(environment.HOME || homedir())
  const components = resolved.toLowerCase().split(path.sep).filter(Boolean)
  const namesSccache = components.some(component => component === 'sccache' || component === 'mozilla.sccache')
  if (resolved === filesystemRoot || resolved === userHome || resolved === path.resolve(repositoryRoot)) {
    throw new Error(`拒绝清理过于宽泛的路径：${resolved}`)
  }
  if (!namesSccache) throw new Error(`拒绝清理名称不像 sccache 缓存的路径：${resolved}`)
  return resolved
}

/** 检查 sccache 是否已安装且可以执行。 */
function hasSccache() {
  return spawnSync('sccache', ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: 'ignore',
  }).status === 0
}

/** 返回统一缓存目录、容量限制、路径归一化和 rustc wrapper 构建环境。 */
export function createBuildEnvironment({
  environment = process.env,
  repositoryRoot = REPOSITORY_ROOT,
  sccacheAvailable = hasSccache(),
} = {}) {
  const result = {
    ...environment,
    SCCACHE_CACHE_SIZE: environment.SCCACHE_CACHE_SIZE || DEFAULT_CACHE_SIZE,
    SCCACHE_DIR: resolveCacheDirectory({ environment }),
    SCCACHE_BASEDIRS: environment.SCCACHE_BASEDIRS || path.resolve(repositoryRoot),
  }
  if (!result.RUSTC_WRAPPER && sccacheAvailable) result.RUSTC_WRAPPER = 'sccache'
  return result
}

/** 输出当前平台的 sccache 安装提示。 */
function printInstallHint() {
  if (process.platform === 'darwin') return console.error('安装命令：brew install sccache')
  if (process.platform === 'win32') return console.error('安装命令：winget install Mozilla.sccache')
  console.error('请通过系统包管理器安装 sccache，或执行：cargo install sccache --locked')
}

/** 在统一 Rust 缓存环境中运行命令，并保留调用方退出状态。 */
function runCommand(command, args) {
  const environment = createBuildEnvironment()
  if (!environment.RUSTC_WRAPPER) {
    console.error('warning: 未找到 sccache，本次 Rust 构建将继续但不能复用跨 worktree 缓存')
    printInstallHint()
  } else if (environment.RUSTC_WRAPPER !== 'sccache') {
    console.error(`warning: 保留已有 RUSTC_WRAPPER=${environment.RUSTC_WRAPPER}，未强制改为 sccache`)
  }
  const child = spawn(command, args, {
    env: environment,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  })
  child.once('error', error => {
    console.error(`无法启动命令 ${command}：${error.message}`)
    process.exitCode = 1
  })
  child.once('exit', (code, signal) => {
    if (signal) {
      console.error(`命令 ${command} 被信号 ${signal} 终止`)
      process.exitCode = 1
      return
    }
    process.exitCode = code ?? 1
  })
}

/** 显示 sccache 位置、容量约束、路径归一化和命中统计。 */
function showStatus() {
  if (!hasSccache()) {
    console.error('sccache 尚未安装，Rust 构建会自动降级为普通 Cargo 编译。')
    printInstallHint()
    process.exitCode = 1
    return
  }
  const environment = createBuildEnvironment()
  console.log(`缓存目录：${environment.SCCACHE_DIR}`)
  console.log(`容量上限：${environment.SCCACHE_CACHE_SIZE}`)
  console.log(`路径归一化根：${environment.SCCACHE_BASEDIRS}`)
  console.log('Cargo incremental：遵循 dev/test profile 默认值，本脚本不关闭它')
  const result = spawnSync('sccache', ['--show-stats'], {
    env: environment,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  })
  process.exitCode = result.status ?? 1
}

/** 停止本地服务并只删除 sccache 内容，不触碰任何 worktree target。 */
function cleanCache() {
  if (!hasSccache()) {
    console.error('sccache 尚未安装，没有可清理的 sccache 缓存。')
    process.exitCode = 1
    return
  }
  const environment = createBuildEnvironment()
  const cacheDirectory = assertSafeCacheDirectory(environment.SCCACHE_DIR)
  spawnSync('sccache', ['--stop-server'], {
    env: environment,
    shell: process.platform === 'win32',
    stdio: 'ignore',
  })
  if (existsSync(cacheDirectory)) rmSync(cacheDirectory, { force: true, recursive: true })
  mkdirSync(cacheDirectory, { recursive: true })
  console.log(`已清理 sccache 缓存：${cacheDirectory}`)
  console.log('各 worktree 的 target 和 Cargo incremental 数据均未删除。')
}

/** 解析 CLI action 并分派缓存操作。 */
function main() {
  const [action, ...args] = process.argv.slice(2)
  if (action === 'run') {
    const [command, ...commandArgs] = args
    if (!command) throw new Error('用法：rust-cache.mjs run <command> [args...]')
    runCommand(command, commandArgs)
    return
  }
  if (action === 'status') return showStatus()
  if (action === 'clean') return cleanCache()
  throw new Error('用法：rust-cache.mjs <run|status|clean>')
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  try { main() } catch (error) {
    console.error(`错误：${error.message}`)
    process.exitCode = 1
  }
}
