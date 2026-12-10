import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs'
import os from 'os'
import { join } from 'path'
import { KEEP_FILES, walkDisk } from './diskUsage.ts'
import { duView, findNode, squarify, type DuNode } from './treemap.ts'

function tempTree(): string {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'df-du-'))
  fs.mkdirSync(join(root, 'Photos', '2024'), { recursive: true })
  fs.writeFileSync(join(root, 'Photos', '2024', 'a.jpg'), Buffer.alloc(3000))
  fs.writeFileSync(join(root, 'Photos', 'b.jpg'), Buffer.alloc(1000))
  fs.writeFileSync(join(root, 'top.bin'), Buffer.alloc(500))
  return root
}

test('sizes and counts add up folder by folder', async (t) => {
  const root = tempTree()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const r = await walkDisk(root)
  assert.equal(r.tree.size, 4500)
  assert.equal(r.tree.count, 3)
  assert.equal(r.files, 3)
  const photos = findNode(r.tree, ['Photos'])!
  assert.equal(photos.size, 4000)
  assert.equal(findNode(r.tree, ['Photos', '2024'])!.size, 3000)
  assert.equal(findNode(r.tree, ['Nope']), null)
})

test('a junction is not followed, a hard link is counted once', async (t) => {
  const root = tempTree()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.symlinkSync(join(root, 'Photos'), join(root, 'Shortcut'), 'junction')
  fs.linkSync(join(root, 'top.bin'), join(root, 'Photos', 'same.bin'))
  const r = await walkDisk(root)
  assert.equal(r.tree.size, 4500)
  assert.equal(findNode(r.tree, ['Shortcut']), null)
})

test(`a folder keeps its ${KEEP_FILES} largest files by name and lumps the rest`, async (t) => {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'df-du-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (let i = 1; i <= KEEP_FILES + 10; i++) fs.writeFileSync(join(root, `f${i}`), Buffer.alloc(i))
  const r = await walkDisk(root)
  const rest = r.tree.kids!.filter((k) => k.rest)
  assert.equal(rest.length, 1)
  assert.equal(rest[0].count, 10)
  assert.equal(rest[0].size, 55) // 1 + ... + 10
  assert.equal(r.tree.kids!.length, KEEP_FILES + 1)
  assert.equal(r.tree.count, KEEP_FILES + 10)
})

test('duView cuts depth and merges what is too small to see', () => {
  const tree: DuNode = {
    name: 'C:',
    size: 10_000,
    count: 4,
    kids: [
      {
        name: 'big',
        size: 9_000,
        count: 2,
        kids: [
          { name: 'deep', size: 9_000, count: 2, kids: [{ name: 'x', size: 9_000, count: 1 }] }
        ]
      },
      { name: 'small1', size: 5, count: 1 },
      { name: 'small2', size: 4, count: 1 },
      { name: 'mid', size: 991, count: 1 }
    ]
  }
  const v = duView(tree, 2, 0.001)
  assert.deepEqual(
    v.kids!.map((k) => [k.name, k.size, !!k.rest]),
    [
      ['big', 9000, false],
      ['mid', 991, false],
      ['', 9, true]
    ]
  )
  assert.equal(v.kids![2].count, 2)
  // Two levels: big's child is there, its own children are not sent.
  assert.deepEqual(v.kids![0].kids![0].kids, [])
})

test('squarify fills the box exactly, proportionally, without overlap', () => {
  const items = [500, 300, 120, 60, 15, 5, 0].map((size) => ({ size }))
  const box = { x: 10, y: 20, w: 400, h: 250 }
  const out = squarify(items, box)
  assert.equal(out.length, 6) // size 0 left out
  const total = 1000
  let area = 0
  for (const r of out) {
    area += r.w * r.h
    assert.ok(Math.abs((r.w * r.h) / (box.w * box.h) - r.item.size / total) < 1e-9)
    assert.ok(r.x >= box.x - 1e-9 && r.y >= box.y - 1e-9)
    assert.ok(r.x + r.w <= box.x + box.w + 1e-9 && r.y + r.h <= box.y + box.h + 1e-9)
  }
  assert.ok(Math.abs(area - box.w * box.h) < 1e-6)
  for (let i = 0; i < out.length; i++)
    for (let j = i + 1; j < out.length; j++) {
      const a = out[i]
      const b = out[j]
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      assert.ok(ox <= 1e-9 || oy <= 1e-9, `rects ${i} and ${j} overlap`)
    }
  assert.deepEqual(squarify([], box), [])
})
