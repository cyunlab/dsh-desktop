import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const workflowPath = '.github/workflows/test.yml'

async function workflow(): Promise<string> {
  return (await readFile(workflowPath, 'utf8')).replaceAll('\r\n', '\n')
}

describe('manual Desktop behavior workflow', () => {
  it('pins every third-party action to a reviewed commit with an exact version comment', async () => {
    const contents = await workflow()
    const uses = [...contents.matchAll(/uses:\s+(\S+?@\S+)(?:\s+#\s+(\S+))?\s*$/gm)]
    expect(uses).toHaveLength(10)
    expect(uses.map(match => `${match[1]} # ${match[2]}`)).toEqual([
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
      'pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86 # v6.0.10',
      'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0',
      'Swatinem/rust-cache@6323deb102c322ba6fcbdcafc7e3dddab59af2b6 # v2.9.2',
      'actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1',
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
      'pnpm/action-setup@0977fd99725f1db4007ccb2928dbb4e90d06cc86 # v6.0.10',
      'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0',
      'Swatinem/rust-cache@6323deb102c322ba6fcbdcafc7e3dddab59af2b6 # v2.9.2',
      'actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1'
    ])
    for (const match of uses) {
      expect(match[1]).toMatch(/@[0-9a-f]{40}$/)
      expect(match[2]).toMatch(/^v\d+\.\d+\.\d+$/)
    }
    expect(contents).not.toMatch(/^\s*uses:\s+\S+@(?:v\d+|main|master)\s*$/m)
  })

  it('supports manual and reusable invocation only', async () => {
    const contents = await workflow()
    const triggerBlock = contents.match(/^on:\n([\s\S]*?)\npermissions:/m)?.[1]
    expect(triggerBlock).toContain('  workflow_dispatch:\n  workflow_call:\n    inputs:\n      release_ref:')
    expect(contents).not.toMatch(/^\s+(?:push|pull_request):/m)
  })

  it('checks out an optional exact release ref for reusable release tests', async () => {
    const contents = await workflow()
    expect(contents.match(/ref: \$\{\{ inputs\.release_ref \|\| github\.sha \}\}/g)).toHaveLength(2)
  })

  it('uses an exact toolchain, frozen install, cache, and read-only submodule guard', async () => {
    const contents = await workflow()
    expect(contents).toContain('submodules: recursive')
    expect(contents).toContain('persist-credentials: false')
    expect(contents).toContain('version: 11.7.0')
    expect(contents).toContain('node-version: 24')
    expect(contents).toContain('cache: pnpm')
    expect(contents.match(/workspaces: src-tauri/g)).toHaveLength(2)
    expect(contents.match(/shared-key: dsh-desktop-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}/g)).toHaveLength(2)
    expect(contents).toContain('pnpm install --frozen-lockfile')
    expect(contents.match(/sudo find \/etc\/apt\/sources\.list\.d -maxdepth 1 -type f ! -name 'ubuntu\.sources' -delete/g)).toHaveLength(2)
    expect(contents).toContain('git -C deepseek-harness status --porcelain')
    expect(contents).toContain('git diff --exit-code --submodule=short -- deepseek-harness')
  })

  it('runs quality once on Linux and E2E in a non-fail-fast four-target matrix', async () => {
    const contents = await workflow()
    expect(contents).toContain('fail-fast: false')
    expect(contents).toContain('os: ubuntu-24.04')
    expect(contents).toContain('os: macos-14')
    expect(contents).toContain('os: macos-15-intel')
    expect(contents).toContain('os: windows-2022')
    expect(contents).toContain('pnpm typecheck')
    expect(contents).toContain('pnpm test\n')
    expect(contents).toContain('pnpm test:integration')
    expect(contents).toContain('pnpm ensure:official-node')
    expect(contents).toContain('pnpm build')
    expect(contents).toContain('pnpm smoke:dsh-cli')
    expect(contents.match(/e2e-command: pnpm test:e2e$/gm)).toHaveLength(3)
    expect(contents).toContain('pnpm test:e2e:xvfb')
    expect(contents).toContain('${{ matrix.e2e-command }} 2>&1')
    expect(contents).toMatch(/- name: Fail if an E2E check failed\n[\s\S]*?shell: bash\n\s+run: \|/)
    expect(contents).toContain('pnpm test:e2e:release-guard')
    expect(contents).toContain('cargo-agent.sh fmt --all')
    expect(contents).toContain('cargo-agent.sh clippy')
    expect(contents).toContain('cargo-agent.sh test --manifest-path src-tauri/Cargo.toml --all-targets')
    expect(contents).not.toContain('cargo-agent.sh test --manifest-path src-tauri/Cargo.toml --doc')
    expect(contents).toContain('--component rustfmt --component clippy')
    expect(contents).not.toContain('tauri-driver')
  })

  it('retains bounded diagnostics without building installer artifacts', async () => {
    const contents = await workflow()
    expect(
      contents.match(
        /- name: Retain (?:quality|E2E) diagnostics\n        if: always\(\)\n        continue-on-error: true\n        uses: actions\/upload-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+/g
      )
    ).toHaveLength(2)
    expect(contents).toContain('node scripts/sanitize-ci-artifacts.mjs')
    expect(contents).toContain('path: sanitized-artifacts/')
    expect(contents).not.toMatch(/^\s+path: (?:artifacts|test-results)\//m)
    expect(contents).toContain('retention-days: 7')
    expect(contents).not.toMatch(/pnpm package|electron-builder/)
  })
})
