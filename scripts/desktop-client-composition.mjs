import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const packages = ['@cyunlab/dsh-desktop-capabilities', '@cyunlab/dsh-desktop-update-client']
const assets = ['package.json', 'lib/index.js', 'lib/client.js']
const owner = 'dsh-desktop-client-v1\n'

/** 解析 verified runtime closure 内不经过 symlink 的普通文件。 */
export function resolveClosureFile(nodeModulesRoot, relativePath, label) {
  const closureRoot = realpathSync(nodeModulesRoot)
  let cursor = closureRoot
  for (const component of relativePath.split(/[\\/]+/)) {
    cursor = path.join(cursor, component)
    if (lstatSync(cursor).isSymbolicLink()) throw new Error(`${label} must not be a symbolic link`)
  }
  const resolved = realpathSync(cursor)
  if (!resolved.startsWith(closureRoot + path.sep)) throw new Error(`${label} escapes the runtime closure`)
  if (!lstatSync(resolved).isFile()) throw new Error(`${label} must be a regular file`)
  return resolved
}

/** 只在真实父目录下创建普通目录，不跟随用户目录中的链接。 */
function directory(parent, name) {
  const target = path.join(parent, name)
  const stat = lstatSync(target, { throwIfNoEntry: false })
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Desktop client directory must be a regular directory')
  } else mkdirSync(target)
  return target
}

/** 检查目标文件并原子替换 Desktop 自己拥有的缓存文件。 */
function save(file, bytes) {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Desktop client asset must be a regular file')
    if (readFileSync(file).equals(Buffer.from(bytes))) return
  }
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  try { writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 }); renameSync(temporary, file) }
  finally { rmSync(temporary, { force: true }) }
}

/** 让 profile 的标准包解析器发现内置 Client 包，不改 profile manifest 或发起 npm 安装。 */
export function materializeDesktopClientPackages(nodeModulesRoot, harnessHome) {
  const scope = directory(directory(realpathSync(harnessHome), 'node_modules'), '@cyunlab')
  for (const name of packages) {
    const sources = assets.map(asset => readFileSync(resolveClosureFile(nodeModulesRoot, path.join(name, asset), 'Desktop Client package')))
    const target = directory(scope, name.split('/')[1])
    const marker = path.join(target, '.dsh-desktop-owned')
    const markerStat = lstatSync(marker, { throwIfNoEntry: false })
    if (markerStat) {
      if (markerStat.isSymbolicLink() || !markerStat.isFile() || readFileSync(marker, 'utf8') !== owner) throw new Error('Desktop client package ownership is invalid')
    } else {
      if (readdirSync(target).length) throw new Error('Desktop will not replace an unmanaged Client package')
      save(marker, owner)
    }
    directory(target, 'lib')
    assets.forEach((asset, index) => save(path.join(target, asset), sources[index]))
  }
}
