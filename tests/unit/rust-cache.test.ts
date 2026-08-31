import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  assertSafeCacheDirectory,
  createBuildEnvironment,
  resolveCacheDirectory,
} from '../../scripts/rust-cache.mjs'

describe('Rust build cache environment', () => {
  // 验证 Cargo Agent 与 Tauri 公开入口使用同一个缓存环境，而不绕过既有构建契约。
  it('wires Cargo and Tauri entry points through the cache runner', async () => {
    const [manifestContents, cargoAgent] = await Promise.all([
      readFile(new URL('../../package.json', import.meta.url), 'utf8'),
      readFile(new URL('../../scripts/cargo-agent.sh', import.meta.url), 'utf8'),
    ])
    const scripts = JSON.parse(manifestContents).scripts as Record<string, string>

    expect(scripts['tauri:dev']).toContain('rust-cache.mjs run node scripts/run-tauri.mjs dev')
    expect(scripts['tauri:build']).toContain('rust-cache.mjs run node scripts/run-tauri.mjs build')
    expect(scripts['rust:cache:status']).toBe('node scripts/rust-cache.mjs status')
    expect(scripts['rust:cache:clean']).toBe('node scripts/rust-cache.mjs clean')
    expect(cargoAgent).toContain('node "$rust_cache_runner" run cargo "$@"')
    expect(cargoAgent).toContain('dsh-desktop-cargo-agent.lock')
  })

  // 验证 macOS 默认使用单个本地 sccache 服务的官方用户缓存目录。
  it('uses the shared macOS sccache directory', () => {
    expect(resolveCacheDirectory({
      environment: { HOME: '/Users/developer' },
      platform: 'darwin',
    })).toBe(path.join('/Users/developer', 'Library', 'Caches', 'Mozilla.sccache'))
  })

  // 验证调用者能显式覆盖默认缓存目录。
  it('honors an explicit SCCACHE_DIR', () => {
    expect(resolveCacheDirectory({
      environment: { HOME: '/Users/developer', SCCACHE_DIR: '/tmp/team-sccache' },
      platform: 'darwin',
    })).toBe('/tmp/team-sccache')
  })

  // 验证构建环境设置容量、worktree 路径归一化和可用的 rustc wrapper。
  it('creates the bounded cross-worktree build environment', () => {
    const environment = createBuildEnvironment({
      environment: { HOME: '/Users/developer' },
      repositoryRoot: '/workspace/dsh-desktop/.worktrees/feature',
      sccacheAvailable: true,
    })

    expect(environment.SCCACHE_CACHE_SIZE).toBe('2G')
    expect(environment.SCCACHE_DIR).toBe('/Users/developer/Library/Caches/Mozilla.sccache')
    expect(environment.SCCACHE_BASEDIRS).toBe('/workspace/dsh-desktop/.worktrees/feature')
    expect(environment.RUSTC_WRAPPER).toBe('sccache')
  })

  // 验证缺少 sccache 时不会伪造 wrapper，也不会关闭 Cargo incremental。
  it('degrades without changing incremental behavior', () => {
    const environment = createBuildEnvironment({
      environment: { HOME: '/Users/developer' },
      repositoryRoot: '/workspace/dsh-desktop',
      sccacheAvailable: false,
    })

    expect(environment.RUSTC_WRAPPER).toBeUndefined()
    expect(environment.CARGO_INCREMENTAL).toBeUndefined()
  })

  // 验证清理保护只接受名称明确的具体 sccache 目录。
  it('rejects broad or unrelated cleanup paths', () => {
    expect(assertSafeCacheDirectory('/tmp/dsh/sccache', {
      environment: { HOME: '/Users/developer' },
      repositoryRoot: '/workspace/dsh-desktop',
    })).toBe('/tmp/dsh/sccache')
    expect(() => assertSafeCacheDirectory('/Users/developer', {
      environment: { HOME: '/Users/developer' },
      repositoryRoot: '/workspace/dsh-desktop',
    })).toThrow(/过于宽泛/)
    expect(() => assertSafeCacheDirectory('/tmp/build-cache', {
      environment: { HOME: '/Users/developer' },
      repositoryRoot: '/workspace/dsh-desktop',
    })).toThrow(/不像 sccache/)
  })
})
