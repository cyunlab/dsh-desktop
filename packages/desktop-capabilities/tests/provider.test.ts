import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import * as provider from '../src/client/index.js'

/** 让 Cordis 的服务依赖重建完成本轮微任务。 */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 20))
}

it('shares a browser-safe service and cleans its consumers when the provider unloads', async () => {
  const ctx = new Context()
  const observed: unknown[] = []
  let cleanups = 0
  const consumer = ctx.plugin({
    inject: ['desktop'],
    /** 通过消费者的公共服务访问能力。 */
    apply(scope) {
      observed.push(scope.desktop)
      scope.effect(() => () => { cleanups++ })
    },
  })
  await settle()
  expect(observed).toEqual([])
  const loaded = ctx.plugin(provider)
  await settle()
  expect(observed).toEqual([ctx.desktop])
  expect(Object.keys(ctx.desktop.appIcon).sort()).toEqual(['reset', 'setImage'])
  await expect(ctx.desktop.appIcon.reset()).rejects.toMatchObject({ code: 'unavailable' })
  await loaded.dispose()
  await settle()
  expect(cleanups).toBe(1)
  await consumer.dispose()
})
