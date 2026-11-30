// The checks `npm run docs:check` runs on a ledger, as one routine (C123). docs:check prints these findings and docs:index sends the
// same findings to the Hub with the index, so the two cannot report different things. Nothing is decided here: the rules are
// src/shared/roadmap.ts, and the checks of agent-hub's own documents are repo.ts (design.md §3.12 layer 1).
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRoadmap } from '../shared/roadmap.js'
import { codeNames } from './code-names.js'
import { hubRoutes } from './hub-routes.js'
import { checkRepo } from './repo.js'

/** agent-hub's folder: the root of the repository whose own documents the repo checks read. */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** One finding, as docs:check prints it and as the index sends it (`check.findings`, protocol.md §3). */
export interface Finding {
  level: 'error' | 'warning'
  file: string
  line?: number
  message: string
}

// Windows names are compared without letter case (the disk does not tell them apart), as docs:check always did
const sameFile = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** Whether a ledger's full path is this repository's own docs/roadmap.md, the file whose repo checks run (C9). */
export function isOwnLedger(fullPath: string): boolean {
  return sameFile(resolve(fullPath), resolve(REPO_ROOT, 'docs/roadmap.md'))
}

/**
 * The findings for one ledger. `roadmap` are the roadmap rules on the ledger's text, with `file` as the caller names the ledger.
 * `repo` are the checks of agent-hub's other documents, run only when `ownRoot` is given (the root they are relative to; the repo
 * findings' `file` is relative to it). docs:check and docs:index both call this.
 */
export function ledgerFindings(text: string, file: string, ownRoot: string | null): { roadmap: Finding[]; repo: Finding[] } {
  const roadmap: Finding[] = checkRoadmap(text).map((p) => ({ level: p.level, file, line: p.line, message: p.message }))
  const repo: Finding[] =
    ownRoot === null ? [] : checkRepo(ownRoot, hubRoutes(), codeNames()).map((p) => ({ level: p.level, file: p.file, line: p.line, message: p.message }))
  return { roadmap, repo }
}

// The most the index carries per check (the Hub's limit, protocol.md §3). The counts are still the real ones
export const MAX_SENT_FINDINGS = 1000
// The most characters of a message the index carries (the Hub's limit)
const MAX_MESSAGE = 1000

/**
 * The `check` of an index (protocol.md §3): the counts of all findings, and the findings themselves (capped at MAX_SENT_FINDINGS,
 * messages cut at MAX_MESSAGE, so the Hub's limits hold and the index is never refused for its check).
 */
export function checkOf(findings: Finding[]): { errors: number; warnings: number; findings: Finding[] } {
  return {
    errors: findings.filter((f) => f.level === 'error').length,
    warnings: findings.filter((f) => f.level === 'warning').length,
    findings: findings.slice(0, MAX_SENT_FINDINGS).map((f) => ({ ...f, message: f.message.slice(0, MAX_MESSAGE) })),
  }
}
