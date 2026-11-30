import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { sendStartIndex } from '../team/team.js'
import { MAX_INDEX_BYTES } from '../hub/indexes.js'
import { ledgerFindings } from './findings.js'
import { caseOnlyRealName, indexBody, sendLedgerIndex } from './send-index.js'

const TOKEN = 'test-token-0123456789'
const ROADMAP = ['### C1. 一つ目', '', '#### Done when', '- [ ] a', ''].join('\n')

// A stand-in Hub: records each PUT /indexes and answers with the status the test sets
let server: Server
let hubUrl: string
let nextStatus = 200
const puts: { auth: string | undefined; body: unknown }[] = []
// What GET /indexes answers (project and source of each index the stand-in Hub holds)
let held: { project: string; source: string }[] = []

function handle(req: IncomingMessage, res: ServerResponse) {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    if (req.method === 'PUT' && req.url === '/indexes') {
      puts.push({ auth: req.headers.authorization, body: JSON.parse(raw) })
    }
    if (req.method === 'GET' && req.url === '/indexes') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ indexes: held }))
      return
    }
    res.statusCode = nextStatus
    res.setHeader('content-type', 'application/json')
    res.end(nextStatus === 200 ? '{"ok":true}' : '{"error":"nope"}')
  })
}

before(async () => {
  server = createServer(handle)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()))
  hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => new Promise<void>((done) => server.close(() => done())))

// A project folder with the ledger at `source`
function project(source: string | null, text = ROADMAP): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-hub-send-index-'))
  if (source !== null) {
    mkdirSync(join(dir, source, '..'), { recursive: true })
    writeFileSync(join(dir, source), text)
  }
  return dir
}

test('sends the ledger the setting names, with the token and the project, and reports the item count', async () => {
  puts.length = 0
  nextStatus = 200
  const dir = project('docs/items.md')
  const r = await sendLedgerIndex({ project: dir, source: 'docs/items.md', hubUrl, token: TOKEN })
  assert.equal(r.sent, true)
  if (!r.sent) return
  assert.equal(r.items, 1)
  assert.equal(r.source, 'docs/items.md')
  assert.equal(puts.length, 1)
  assert.equal(puts[0]!.auth, `Bearer ${TOKEN}`)
  const body = puts[0]!.body as { project: string; source: string; items: { id: string }[] }
  assert.equal(body.project, dir)
  assert.equal(body.source, 'docs/items.md')
  assert.deepEqual(body.items.map((i) => i.id), ['C1'])
})

test('a missing ledger file is not sent, and says which file and folder', async () => {
  puts.length = 0
  const dir = project(null)
  const r = await sendLedgerIndex({ project: dir, source: 'docs/items.md', hubUrl, token: TOKEN })
  assert.equal(r.sent, false)
  if (r.sent) return
  assert.match(r.reason, /docs\/items\.md does not exist in /)
  assert.equal(puts.length, 0)
})

test('a Hub that is not reachable is a reason, not a throw', async () => {
  const dir = project('docs/roadmap.md')
  // a port that nothing listens on: open one, note it, close it
  const probe = createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', () => done()))
  const port = (probe.address() as AddressInfo).port
  await new Promise<void>((done) => probe.close(() => done()))
  const r = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl: `http://127.0.0.1:${port}`, token: TOKEN })
  assert.equal(r.sent, false)
  if (!r.sent) assert.match(r.reason, /Hub not reachable/)
})

test('a refused token and an old Hub without /indexes are reasons', async () => {
  const dir = project('docs/roadmap.md')
  nextStatus = 401
  const refused = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: 'wrong' })
  assert.equal(refused.sent, false)
  if (!refused.sent) assert.match(refused.reason, /refused the token/)
  nextStatus = 404
  const old = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: TOKEN })
  assert.equal(old.sent, false)
  if (!old.sent) assert.match(old.reason, /no \/indexes/)
  nextStatus = 200
})

test('team start: the summary line says what was sent, and why nothing was, without throwing', async () => {
  nextStatus = 200
  const dir = project('docs/items.md')
  const sent = await sendStartIndex(dir, 'docs/items.md', hubUrl, TOKEN)
  assert.equal(sent, `sent docs/items.md (1 items) to ${hubUrl}`)
  const none = await sendStartIndex(project(null), 'docs/roadmap.md', hubUrl, TOKEN)
  assert.match(none, /^not sent: docs\/roadmap\.md does not exist/)
})

test('a ledger with no items is not sent unless the Hub already holds an index of that file (2026-11-02, cairn)', async () => {
  const dir = project('docs/roadmap.md', '# Roadmap\n\nNothing here.\n')
  nextStatus = 200
  held = []
  const before = puts.length
  const r = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: TOKEN })
  assert.equal(r.sent, false)
  assert.match(r.sent ? '' : r.reason, /has no `### C<n>\.` items.*\.agent-hub\.json/)
  assert.equal(puts.length, before, 'nothing was PUT')
  // The same file already on the Hub: the empty index is sent, so a ledger whose last item closed does not stay stale
  held = [{ project: dir, source: 'docs/roadmap.md' }]
  const again = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: TOKEN })
  assert.equal(again.sent, true)
  assert.equal(puts.length, before + 1)
  held = []
})

// C131: a file that differs from the configured name only by letter case is named in the reason. The real names are injected, so
// these tests run the same on a case-sensitive disk (Linux CI): no file that differs only by case is made
const CASE_ONLY = (p: string) => p.replace(/roadmap\.md$/, 'ROADMAP.md') // the disk gives docs\ROADMAP.md for docs\roadmap.md

test('caseOnlyRealName: the real name when it differs only by case, and nothing otherwise (C131)', () => {
  assert.equal(caseOnlyRealName({ project: '/work/x', source: 'docs/roadmap.md' }, CASE_ONLY), 'docs/ROADMAP.md')
  // the same name: no difference
  assert.equal(caseOnlyRealName({ project: '/work/x', source: 'docs/roadmap.md' }, (p) => p), undefined)
  // a missing file does not resolve: no name to give
  assert.equal(caseOnlyRealName({ project: '/work/x', source: 'docs/roadmap.md' }, () => { throw new Error('ENOENT') }), undefined)
  // a different name, not only by case: not this case
  assert.equal(caseOnlyRealName({ project: '/work/x', source: 'docs/roadmap.md' }, (p) => p.replace(/roadmap\.md$/, 'other.md')), undefined)
})

test('a case-only difference: the no-items reason names the file that was read (C131)', async () => {
  const dir = project('docs/roadmap.md', '# Roadmap\n\nNothing here.\n')
  held = []
  const before = puts.length
  const r = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: TOKEN, realPath: CASE_ONLY })
  assert.equal(r.sent, false)
  assert.match(r.sent ? '' : r.reason, /^docs\/roadmap\.md opened docs\/ROADMAP\.md \(letter case differs\), which has no `### C<n>\.` items, so nothing was sent\./)
  assert.equal(puts.length, before, 'nothing was PUT')
})

test('no difference: the no-items reason is unchanged (C131)', async () => {
  const dir = project('docs/roadmap.md', '# Roadmap\n\nNothing here.\n')
  held = []
  const r = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: TOKEN, realPath: (p) => p })
  assert.equal(r.sent, false)
  assert.equal(r.sent ? '' : r.reason.startsWith('docs/roadmap.md has no `### C<n>.` items, so nothing was sent.'), true)
  assert.doesNotMatch(r.sent ? '' : r.reason, /opened/)
})

test('a missing file: the reason is unchanged, and no name is given (C131)', async () => {
  const dir = project(null)
  held = []
  const r = await sendLedgerIndex({ project: dir, source: 'docs/roadmap.md', hubUrl, token: TOKEN, realPath: CASE_ONLY })
  assert.equal(r.sent, false)
  assert.match(r.sent ? '' : r.reason, /^docs\/roadmap\.md does not exist in /)
})

// C123: docs:index sends the checks docs:check runs on the ledger, with the index. The same routine (findings.ts) makes both
const DUPLICATE = ['### C1. 一つ目', '#### Done when', '- [ ] a', '### C1. 二つ目', '#### Done when', '- [ ] b', ''].join('\n')

test('sends the check with the index: the same findings as the docs:check routine, and a ledger with errors is still sent (C123)', async () => {
  puts.length = 0
  nextStatus = 200
  const dir = project('docs/items.md', DUPLICATE)
  const r = await sendLedgerIndex({ project: dir, source: 'docs/items.md', hubUrl, token: TOKEN })
  assert.equal(r.sent, true, 'a ledger with errors is still sent')
  assert.equal(puts.length, 1)
  const body = puts[0]!.body as { check: { errors: number; warnings: number; findings: { level: string; file: string; line?: number; message: string }[] } }
  const expected = ledgerFindings(DUPLICATE, 'docs/items.md', null).roadmap
  assert.ok(expected.some((f) => f.level === 'error' && /defined twice/.test(f.message)), 'the rule is one the checker reports')
  assert.deepEqual(body.check.findings, expected, 'the findings are the checker\'s, not a second copy')
  assert.equal(body.check.errors, expected.filter((f) => f.level === 'error').length)
  assert.equal(body.check.warnings, expected.filter((f) => f.level === 'warning').length)
  assert.equal(body.check.findings[0]!.file, 'docs/items.md', 'the file is the ledger as the index names it')
})

// A ledger the checker finds nothing in: the items come before a ## Plan that lists the decided item
const CLEAN = ['## Items', '', '### C1. 一つ目', '#### Done when', '- [ ] a', '', '## Plan', '', '- [ ] C1', ''].join('\n')

test('a clean ledger sends a check with no findings: 0 errors and 0 warnings (not "not checked")', async () => {
  puts.length = 0
  const dir = project('docs/items.md', CLEAN)
  const r = await sendLedgerIndex({ project: dir, source: 'docs/items.md', hubUrl, token: TOKEN })
  assert.equal(r.sent, true)
  const body = puts[0]!.body as { check: unknown }
  assert.deepEqual(body.check, { errors: 0, warnings: 0, findings: [] })
})

// C123 review: the body sent never exceeds the Hub's limit because of the check (the counts stay the real ones)
const BASE = { project: '/w/big', source: 'docs/roadmap.md', items: [], plan: null, closed: [] }

test('1000 findings of 1000 ASCII characters: the body is cut under the Hub\'s limit, and the counts stay the real ones (C123)', () => {
  const findings = Array.from({ length: 1000 }, (_, i) => ({ level: 'error', file: 'docs/roadmap.md', line: i + 1, message: 'x'.repeat(1000) }))
  // the case is real: uncut, the body is over the limit
  assert.ok(Buffer.byteLength(JSON.stringify({ ...BASE, check: { errors: 1000, warnings: 0, findings } })) > MAX_INDEX_BYTES)
  const r = indexBody(BASE, { errors: 1000, warnings: 0, findings })
  assert.ok(Buffer.byteLength(r.text) <= MAX_INDEX_BYTES, 'the body the Hub takes')
  const body = JSON.parse(r.text) as { check: { errors: number; warnings: number; findings: unknown[] } }
  assert.equal(body.check.errors, 1000, 'the count is the real one, not the number of findings sent')
  assert.equal(body.check.warnings, 0)
  assert.equal(body.check.findings.length, 1000 - r.left)
  assert.ok(r.left > 0 && body.check.findings.length > 0, 'some are cut, and some are kept')
})

test('500 findings of long multi-byte (Japanese) messages: under the Hub\'s limit by bytes, and the counts stay the real ones (C123)', () => {
  const findings = Array.from({ length: 500 }, (_, i) => ({ level: 'warning', file: 'docs/design.md', line: i + 1, message: 'あ'.repeat(1000) }))
  assert.ok(Buffer.byteLength(JSON.stringify({ ...BASE, check: { errors: 0, warnings: 500, findings } })) > MAX_INDEX_BYTES, 'the case is real')
  const r = indexBody(BASE, { errors: 0, warnings: 500, findings })
  assert.ok(Buffer.byteLength(r.text) <= MAX_INDEX_BYTES)
  const body = JSON.parse(r.text) as { check: { errors: number; warnings: number; findings: unknown[] } }
  assert.equal(body.check.warnings, 500)
  assert.equal(body.check.errors, 0)
  assert.equal(body.check.findings.length, 500 - r.left)
  assert.ok(r.left > 0)
})

test('a small check is sent whole: nothing is cut when the body fits (C123)', () => {
  const findings = [{ level: 'error', file: 'docs/roadmap.md', line: 3, message: 'one' }]
  const r = indexBody(BASE, { errors: 1, warnings: 0, findings })
  assert.equal(r.left, 0)
  assert.equal(r.text, JSON.stringify({ ...BASE, check: { errors: 1, warnings: 0, findings } }))
})

test('an index that is over the limit without findings is sent with none, as before, and the items are not cut (C123)', () => {
  const big = { ...BASE, items: 'y'.repeat(MAX_INDEX_BYTES) }
  const findings = [{ level: 'error', file: 'docs/roadmap.md', line: 1, message: 'a' }]
  const r = indexBody(big, { errors: 1, warnings: 0, findings })
  assert.equal(r.left, 1)
  const body = JSON.parse(r.text) as { items: string; check: { errors: number; findings: unknown[] } }
  assert.equal(body.items.length, MAX_INDEX_BYTES, 'the items are whole')
  assert.equal(body.check.errors, 1)
  assert.deepEqual(body.check.findings, [])
})

test('team start: the summary line passes the same reason on (C131)', async () => {
  const dir = project('docs/roadmap.md', '# Roadmap\n\nNothing here.\n')
  held = []
  const summary = await sendStartIndex(dir, 'docs/roadmap.md', hubUrl, TOKEN, CASE_ONLY)
  assert.match(summary, /^not sent: docs\/roadmap\.md opened docs\/ROADMAP\.md \(letter case differs\), which has no `### C<n>\.` items/)
})
