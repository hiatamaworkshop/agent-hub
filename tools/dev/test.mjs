// npm test (C199): runs the unit tests, through a lighthouse sender when LIGHTHOUSE_TEST_SENDER names one.
// The sender is dcp-lighthouse's server/scripts/lighthouse-test.mjs: it runs `node <arguments>` and, only when its own
// LIGHTHOUSE_INGEST_URL is set, posts the result to a lighthouse server, never changing the exit code. This repository
// holds no path to it; the variable does. Unset or empty, the tests run as `node --import tsx --test "src/**/*.test.ts"`,
// as before, which is what CI does. A variable naming a missing file costs one warning line and changes nothing else.
// npm run test:coverage does not come here: it starts its own run (tools/dev/coverage.mjs), and a second run of the same
// tests on the same commit would count as two runs in the lighthouse's persistence detector.
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
export const TEST_ARGS = ['--import', 'tsx', '--test', 'src/**/*.test.ts']
export const JOB = 'agent-hub'

const isFile = (p) => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

// The node arguments for this run, and the warning to print first if any
export function testCommand(env = process.env, exists = isFile) {
  const sender = env.LIGHTHOUSE_TEST_SENDER
  if (!sender) return { args: TEST_ARGS }
  if (!exists(sender)) return { args: TEST_ARGS, warning: `[test] LIGHTHOUSE_TEST_SENDER names no file (${sender}); running the tests without the sender` }
  return { args: [sender, '--job', JOB, '--', ...TEST_ARGS] }
}

function main() {
  const { args, warning } = testCommand()
  if (warning) console.error(warning)
  const run = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' })
  if (run.error) {
    console.error(`[test] could not start node: ${run.error.message}`)
    return 1
  }
  return run.status ?? 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main())
