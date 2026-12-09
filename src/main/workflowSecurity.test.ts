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

const runsNpm = (body: string): boolean =>
  /^\s*(-\s*)?run:.*\bnp[mx]\b/m.test(body) || /^\s+np[mx] /m.test(body)
const writes = (body: string): boolean => /contents:\s*write/.test(body)

// A tag like @v4 can be moved by whoever controls that action's repository; a
// commit SHA cannot. The release job holds the signing key, so every action
// it runs must be exactly the code that was reviewed.
test('every action is pinned to a full commit SHA', () => {
  for (const { file, text } of workflows) {
    for (const m of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      assert.match(m[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${file}: ${m[1]} is not pinned to a commit`)
    }
  }
})

test('the job parser sees every job', () => {
  const jobs = jobsOf(
    'on: push\njobs:\n  a:\n    steps:\n      - run: npm ci\n  b:\n    permissions:\n      contents: write\n'
  )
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
      if (/uses:\s*actions\/checkout@/.test(s) && !/persist-credentials:\s*false/.test(s))
        bad.push(`${file} step ${i}`)
    })
  }
  assert.deepEqual(bad, [])
})

// ${{ github.event.* }} inside `run:` is pasted into the script before the
// shell runs it (script injection). Pass such values through `env:`.
export const injectedSteps = (text: string): string[] =>
  text
    .split(/\n(?=\s*- )/)
    .filter((step) => /\$\{\{\s*github\.event\./.test(step.split(/\brun:/)[1] ?? ''))
    .map((step) => step.trim().split('\n')[0])

test('the injection check finds event text in run: and allows it in env:', () => {
  const bad =
    '      - name: x\n        run: gh release download "${{ github.event.release.tag_name }}"\n'
  const ok =
    '      - name: x\n        env:\n          TAG: ${{ github.event.release.tag_name }}\n        run: gh release download "$TAG"\n'
  assert.equal(injectedSteps(bad).length, 1)
  assert.equal(injectedSteps(ok).length, 0)
})

test('no event text is interpolated into a shell script', () => {
  const bad = workflows.flatMap(({ file, text }) => injectedSteps(text).map((s) => `${file}: ${s}`))
  assert.deepEqual(bad, [])
})

test('release.yml has the build, publish and published jobs', () => {
  const release = workflows.find((w) => w.file === 'release.yml')
  assert.deepEqual(
    jobsOf(release?.text ?? '').map((j) => j.name),
    ['build', 'publish', 'published']
  )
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

// Security finding U-1: the update-signing key reaches only the job that runs
// no npm, the draft is signed before it exists, and the public assets are
// checked again after publishing.
test('only the publish job gets the signing key, and it signs before creating the draft', () => {
  const release = workflows.find((w) => w.file === 'release.yml')
  const jobs = jobsOf(release?.text ?? '')
  assert.deepEqual(
    workflows.flatMap(({ file, text }) => jobsOf(text).filter((j) => /DF_UPDATE_SIGNING_KEY/.test(j.body)).map((j) => `${file}:${j.name}`)),
    ['release.yml:publish']
  )
  // Environment secrets reach only jobs that declare the environment.
  assert.deepEqual(
    workflows.flatMap(({ file, text }) =>
      jobsOf(text)
        .filter((j) => /^\s{4}environment:/m.test(j.body))
        .map((j) => `${file}:${j.name}`)
    ),
    ['release.yml:publish']
  )
  const publish = jobs.find((j) => j.name === 'publish')?.body ?? ''
  const signAt = publish.indexOf('node scripts/sign-update.mts dist')
  assert.ok(signAt > 0 && signAt < publish.indexOf('gh release create'), 'signed before the draft is created')
  assert.match(publish, /environment:\s*release/)
  const published = jobs.find((j) => j.name === 'published')?.body ?? ''
  assert.match(published, /node scripts\/sign-update\.mts published --check/)
})
