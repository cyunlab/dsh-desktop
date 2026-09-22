/** 为桥接调用设置期限，并释放超时后才创建的监听资源。 */
export function bounded<T>(operation: Promise<T>, milliseconds = 5_000, disposeLate?: (value: T) => void): Promise<T> {
  let expired = false
  let timer: ReturnType<typeof setTimeout>
  const result = operation.then(value => {
    if (expired) disposeLate?.(value)
    return value
  })
  return Promise.race([result, new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { expired = true; reject(new Error('Desktop bridge timed out.')) }, milliseconds)
  })]).finally(() => clearTimeout(timer))
}

/** 监听建立也必须有界，迟到的取消函数不能泄漏原生订阅。 */
export function boundedListener(operation: Promise<() => void>): Promise<() => void> {
  return bounded(operation, 5_000, stop => stop())
}
