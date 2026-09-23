import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  type AppUpdateCapability,
  createUnavailableAppUpdateCapability,
} from '../src/app-update.js'
import type { AppIconCapability } from '../src/contract.js'
import { createUnavailableAppIconCapability } from '../src/app-icon.js'
import { createInMemoryAppUpdateCapability } from '../src/testing.js'

describe('AppUpdateCapability public surface', () => {
  it('has exactly observe and open at type and runtime boundaries', () => {
    expectTypeOf<keyof AppUpdateCapability>().toEqualTypeOf<'observe' | 'open'>()
    const capabilities = [
      createUnavailableAppUpdateCapability(),
      createInMemoryAppUpdateCapability({ kind: 'none' }).capability,
    ]

    for (const capability of capabilities) {
      expect(Object.keys(capability).sort()).toEqual(['observe', 'open'])
      expect('invoke' in capability).toBe(false)
      expect('publish' in capability).toBe(false)
      expect('download' in capability).toBe(false)
      expect('install' in capability).toBe(false)
      expect('restart' in capability).toBe(false)
    }
  })
})

describe('AppIconCapability public surface', () => {
  /** 第三方图标能力只暴露设置与恢复默认两个操作。 */
  it('has exactly setImage and reset at type and runtime boundaries', () => {
    expectTypeOf<keyof AppIconCapability>().toEqualTypeOf<'setImage' | 'reset'>()
    expect(Object.keys(createUnavailableAppIconCapability()).sort()).toEqual(['reset', 'setImage'])
  })
})
