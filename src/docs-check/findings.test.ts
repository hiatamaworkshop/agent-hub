import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { codeNames } from './code-names.js'
import { checkOf, isOwnLedger, ledgerFindings, MAX_SENT_FINDINGS, REPO_ROOT, type Finding } from './findings.js'
import { hubRoutes } from './hub-routes.js'
import { checkRepo } from './repo.js'

const DUPLICATE = ['### C1. 一つ目', '#### Done when', '- [ ] a', '### C1. 二つ目', '#### Done when', '- [ ] b', ''].join('\n')

describe('checkOf: the check an index carries (C123)', () => {
  it('counts every finding by level, and keeps them in order', () => {
    const findings: Finding[] = [
      { level: 'error', file: 'docs/roadmap.md', line: 4, message: 'a' },
      { level: 'warning', file: 'docs/roadmap.md', line: 9, message: 'b' },
      { level: 'error', file: 'docs/roadmap.md', message: 'c' },
    ]
    assert.deepEqual(checkOf(findings), { errors: 2, warnings: 1, findings })
    assert.deepEqual(checkOf([]), { errors: 0, warnings: 0, findings: [] }, 'a clean check is 0 and 0, not an absent check')
  })

  it('caps the list at the Hub\'s limit but keeps the real counts; a long message is cut to the limit', () => {
    const many: Finding[] = Array.from({ length: MAX_SENT_FINDINGS + 5 }, (_, i) => ({ level: 'warning', file: 'f', message: `m${i}` }))
    const capped = checkOf(many)
    assert.equal(capped.warnings, MAX_SENT_FINDINGS + 5)
    assert.equal(capped.findings.length, MAX_SENT_FINDINGS)
    const long = checkOf([{ level: 'error', file: 'f', message: 'x'.repeat(1500) }])
    assert.equal(long.findings[0]!.message.length, 1000)
    assert.equal(long.errors, 1)
  })
})

describe('isOwnLedger and ledgerFindings: the one routine docs:check and docs:index share (C123)', () => {
  it('only agent-hub\'s own docs/roadmap.md is the own ledger', () => {
    assert.equal(isOwnLedger(resolve(REPO_ROOT, 'docs/roadmap.md')), true)
    assert.equal(isOwnLedger(resolve(REPO_ROOT, 'docs/items.md')), false)
    assert.equal(isOwnLedger(resolve('/somewhere/else', 'docs/roadmap.md')), false)
  })

  it('the roadmap rules on the ledger text, with the file as given; no repo checks without an own root', () => {
    const r = ledgerFindings(DUPLICATE, 'docs/items.md', null)
    assert.deepEqual(r.repo, [])
    assert.ok(r.roadmap.some((f) => f.level === 'error' && /defined twice/.test(f.message) && f.file === 'docs/items.md'))
  })

  it('with the own root, the repo findings are the checker\'s own (relative to the root)', () => {
    const text = DUPLICATE
    const r = ledgerFindings(text, 'docs/roadmap.md', REPO_ROOT)
    assert.deepEqual(r.repo, checkRepo(REPO_ROOT, hubRoutes(), codeNames()).map((p) => ({ level: p.level, file: p.file, line: p.line, message: p.message })))
  })
})
