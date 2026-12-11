import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ScanQueue, type Cancelled } from './scanQueue.ts'

/** A fake scan per key that finishes when told to, or resolves cancelled when stopped. */
function fakes(): {
  q: ScanQueue<string>
  started: string[]
  finish: (key: string) => void
  progress: (key: string, p: unknown) => void
} {
  const started: string[] = []
  const finishers = new Map<string, () => void>()
  const reporters = new Map<string, (p: unknown) => void>()
  const q = new ScanQueue<string>((key, onProgress) => {
    started.push(key)
    reporters.set(key, onProgress)
    let resolve!: (r: string | Cancelled) => void
    const done = new Promise<string | Cancelled>((r) => (resolve = r))
    finishers.set(key, () => resolve(`result ${key}`))
    return { done, stop: () => resolve({ cancelled: true }) }
  })
  return {
    q,
    started,
    finish: (key) => finishers.get(key)!(),
    progress: (key, p) => reporters.get(key)!(p)
  }
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

test('one scan at a time; the next waits its turn', async () => {
  const { q, started, finish } = fakes()
  const a = q.run('C:')
  const b = q.run('D:')
  await tick()
  assert.deepEqual(started, ['C:'])
  finish('C:')
  assert.equal(await a, 'result C:')
  await tick()
  assert.deepEqual(started, ['C:', 'D:'])
  finish('D:')
  assert.equal(await b, 'result D:')
  assert.equal(q.has('C:') || q.has('D:'), false)
})

test('asking again for a running drive joins that run', async () => {
  const { q, started, finish } = fakes()
  const a = q.run('C:')
  await tick()
  const again = q.run('C:')
  assert.equal(again, a)
  finish('C:')
  assert.equal(await again, 'result C:')
  assert.deepEqual(started, ['C:'])
})

test('progress is kept while running and dropped after', async () => {
  const { q, finish, progress } = fakes()
  const a = q.run('C:')
  await tick()
  progress('C:', { done: 3 })
  assert.deepEqual(q.progress.get('C:'), { done: 3 })
  finish('C:')
  await a
  assert.equal(q.progress.has('C:'), false)
})

test('cancel stops the running scan, or skips a waiting one', async () => {
  const { q, started, finish } = fakes()
  const a = q.run('C:')
  const b = q.run('D:')
  const c = q.run('E:')
  await tick()
  q.cancel('D:')
  q.cancel('C:')
  assert.deepEqual(await a, { cancelled: true })
  assert.deepEqual(await b, { cancelled: true })
  await tick()
  assert.deepEqual(started, ['C:', 'E:'])
  finish('E:')
  assert.equal(await c, 'result E:')
  // A cancelled drive can be scanned again.
  const again = q.run('D:')
  await tick()
  finish('D:')
  assert.equal(await again, 'result D:')
})
