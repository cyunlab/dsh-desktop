import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'

await mkdir('lib', { recursive: true })
await writeFile('lib/index.js', '/** Host 无需 Desktop 原生能力。 */\nexport function apply() {}\n')
await build({
  entryPoints: ['src/client.ts'], outfile: 'lib/client.js', bundle: true,
  format: 'cjs', platform: 'browser', target: 'es2022',
  banner: { js: 'window.__ModuleLoader__.load({ id: "dsh-desktop-app-icon-example", factory: (require) => { var module = { exports: {} }; var exports = module.exports;' },
  footer: { js: 'return module.exports; }});' },
})
