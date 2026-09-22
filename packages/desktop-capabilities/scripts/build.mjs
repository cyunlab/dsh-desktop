import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'

const packageRoot = path.resolve(import.meta.dirname, '..')
const outputRoot = path.join(packageRoot, 'lib')

/** 运行声明生成器并保留真实退出状态。 */
function runTypeScript(argumentsList) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(packageRoot, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'), ...argumentsList], {
      cwd: packageRoot,
      stdio: 'inherit',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`tsc exited with ${code ?? signal ?? 'unknown'}`))
    })
  })
}

/** 将一个能力包入口构建为 Desktop 打包所需的 ESM。 */
async function buildEntry(source, output) {
  await build({
    entryPoints: [path.join(packageRoot, 'src', source)],
    outfile: path.join(outputRoot, output),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event'],
  })
}

await rm(outputRoot, { recursive: true, force: true })
await mkdir(outputRoot, { recursive: true })
await Promise.all([
  buildEntry('index.ts', 'index.js'),
  buildEntry('testing.ts', 'testing.js'),
])
await build({
  entryPoints: [path.join(packageRoot, 'src', 'client', 'index.ts')],
  outfile: path.join(outputRoot, 'client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  banner: { js: 'window.__ModuleLoader__.load({ id: "@cyunlab/dsh-desktop-capabilities", factory: (require) => { var module = { exports: {} }; var exports = module.exports;' },
  footer: { js: 'return module.exports; }});' },
})
await runTypeScript([
  '-p', 'tsconfig.build.json',
  '--declaration',
  '--emitDeclarationOnly',
  '--noEmit', 'false',
  '--outDir', 'lib/types',
])
const contract = await readFile(path.join(outputRoot, 'types', 'contract.d.ts'), 'utf8')
const declaration = `// Generated from src/contract.ts by pnpm build; keep this file in your Client plugin.\nimport type {} from '@deepseek-ai/cordis';\n${contract}\ndeclare module '@deepseek-ai/cordis' {\n    interface Context { desktop: DesktopCapabilities; }\n}\n`
for (const destination of [path.join(packageRoot, 'desktop-contract-v1.d.ts'), path.join(packageRoot, '../../examples/desktop-app-icon/src/desktop-contract-v1.d.ts')]) {
  await mkdir(path.dirname(destination), { recursive: true })
  await writeFile(destination, declaration)
}
