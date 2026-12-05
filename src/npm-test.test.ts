// npm test's entry (tools/dev/test.mjs, C199): the sender is used only when LIGHTHOUSE_TEST_SENDER names a file.
// None of these cases starts the real test suite: the choice is a function, and the one run starts a stand-in sender.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { childEnv } from './test-child.js'
import { JOB, TEST_ARGS, testCommand } from '../tools/dev/test.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ENTRY = join(ROOT, 'tools', 'dev', 'test.mjs')

describe('testCommand', () => {
  it('runs the tests directly when the variable is unset or empty', () => {
    for (const env of [{}, { LIGHTHOUSE_TEST_SENDER: '' }]) {
      assert.deepEqual(testCommand(env, () => assert.fail('no file is looked up')), { args: TEST_ARGS })
    }
    assert.deepEqual(TEST_ARGS, ['--import', 'tsx', '--test', 'src/**/*.test.ts'])
  })

  it('runs the tests through the sender a variable names, as job agent-hub', () => {
    const sender = 'C:/somewhere/lighthouse-test.mjs'
    assert.deepEqual(testCommand({ LIGHTHOUSE_TEST_SENDER: sender }, (p) => p === sender), {
      args: [sender, '--job', JOB, '--', ...TEST_ARGS],
    })
    assert.equal(JOB, 'agent-hub')
  })

  it('warns once and runs the tests directly when the variable names a missing file', () => {
    const { args, warning } = testCommand({ LIGHTHOUSE_TEST_SENDER: 'C:/nowhere/lighthouse-test.mjs' }, () => false)
    assert.deepEqual(args, TEST_ARGS)
    assert.match(warning ?? '', /^\[test\] LIGHTHOUSE_TEST_SENDER names no file \(C:\/nowhere\/lighthouse-test\.mjs\)/)
    assert.doesNotMatch(warning ?? '', /\n/)
  })
})

describe('npm test entry', () => {
  it("passes the sender's output and exit code through, run from the repository folder", () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-hub-npm-test-'))
    try {
      // A stand-in sender: prints its arguments and folder, and exits 3
      const sender = join(dir, 'sender.mjs')
      writeFileSync(sender, 'console.log(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() })); process.exit(3)\n')
      const run = spawnSync(process.execPath, [ENTRY], { cwd: dir, encoding: 'utf8', env: { ...childEnv(), LIGHTHOUSE_TEST_SENDER: sender } })
      assert.equal(run.status, 3, run.stderr)
      assert.equal(run.stderr, '')
      const out = JSON.parse(run.stdout) as { args: string[]; cwd: string }
      assert.deepEqual(out.args, ['--job', 'agent-hub', '--', ...TEST_ARGS])
      assert.equal(join(out.cwd, '/'), join(ROOT, '/'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
