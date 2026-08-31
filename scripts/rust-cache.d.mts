/** 解析当前平台共用的 sccache 本地缓存目录。 */
export function resolveCacheDirectory(options?: {
  readonly environment?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
}): string

/** 验证待清理目录是具体的 sccache 缓存。 */
export function assertSafeCacheDirectory(cacheDirectory: string, options?: {
  readonly environment?: NodeJS.ProcessEnv
  readonly repositoryRoot?: string
}): string

/** 返回统一缓存目录、容量限制、路径归一化和 rustc wrapper 构建环境。 */
export function createBuildEnvironment(options?: {
  readonly environment?: NodeJS.ProcessEnv
  readonly repositoryRoot?: string
  readonly sccacheAvailable?: boolean
}): NodeJS.ProcessEnv
