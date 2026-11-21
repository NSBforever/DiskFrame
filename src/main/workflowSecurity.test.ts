// Security finding S-1: a job that can write releases must not run npm. npm ci
// runs every dependency's install scripts, and a checkout that persists its
// token leaves that token in .git/config for them to read. A token with
// contents:write can replace the assets of an already published release, which
// every installed copy then downloads as an update.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), '.github', 'workflows')
const workflows = readdirSync(dir)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n') }))

/** Jobs as { name, body } from the two-space-indented keys under `jobs:`. */
export function jobsOf(text: string): { name: string; body: string }[] {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l === 'jobs:')
  const jobs: { name: string; body: string }[] = []
  for (const line of lines.slice(start + 1)) {
    const m = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/)
    if (m) jobs.push({ name: m[1], body: '' })
    else if (jobs.length) jobs[jobs.length - 1].body += line + '\n'
  }
  return jobs
}

const runsNpm = (body: string): boolean => /^\s*(-\s*)?run:.*\bnp[mx]\b/m.test(body) || /^\s+np[mx] /m.test(body)
const writes = (body: string): boolean => /contents:\s*write/.test(body)

test('the job parser sees every job', () => {
  const jobs = jobsOf('on: push\njobs:\n  a:\n    steps:\n      - run: npm ci\n  b:\n    permissions:\n      contents: write\n')
  assert.deepEqual(
    jobs.map((j) => [j.name, runsNpm(j.body), writes(j.body)]),
    [
      ['a', true, false],
      ['b', false, true]
    ]
  )
})

test('no job that can write contents runs npm or npx', () => {
  const bad = workflows.flatMap(({ file, text }) =>
    jobsOf(text)
      .filter((j) => writes(j.body) && runsNpm(j.body))
      .map((j) => `${file}:${j.name}`)
  )
  assert.deepEqual(bad, [])
})

test('every checkout drops its token (persist-credentials: false)', () => {
  const bad: string[] = []
  for (const { file, text } of workflows) {
    const steps = text.split(/\n(?=\s*- )/)
    steps.forEach((s, i) => {
      if (/uses:\s*actions\/checkout@/.test(s) && !/persist-credentials:\s*false/.test(s)) bad.push(`${file} step ${i}`)
    })
  }
  assert.deepEqual(bad, [])
})

test('the draft release is created by a job that does not install packages', () => {
  const release = workflows.find((w) => w.file === 'release.yml')
  assert.ok(release)
  const creators = jobsOf(release.text).filter((j) => /gh release create/.test(j.body))
  assert.equal(creators.length, 1)
  assert.equal(runsNpm(creators[0].body), false)
  assert.equal(writes(creators[0].body), true)
  // The job that runs npm ci builds the installer read-only.
  const builders = jobsOf(release.text).filter((j) => runsNpm(j.body))
  assert.ok(builders.length >= 1)
  for (const b of builders) assert.match(b.body, /contents:\s*read/)
})
