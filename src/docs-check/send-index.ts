// Sends a project's roadmap index to the Hub (PUT /indexes, design.md §3.15). Used by `npm run docs:index` and by team start (C107).
// It never throws: a failure comes back as { sent: false, reason }, so a start or a commit is not stopped by it.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { refusedTokenMessage } from '../shared/env-override.js'
import { parseRoadmap } from '../shared/roadmap.js'
import { normalizeProjectPath } from '../shared/types.js'
import { MAX_INDEX_BYTES } from '../hub/indexes.js'
import { checkOf, isOwnLedger, ledgerFindings, REPO_ROOT } from './findings.js'

// The body the Hub takes (C123 review): the Hub's own limit, less a margin for what is not counted. The sender keeps its body under it.
export const BODY_LIMIT_BYTES = MAX_INDEX_BYTES - 4096

/**
 * The body of `PUT /indexes` as sent (C123). The check's findings are cut from the end until the whole body fits under BODY_LIMIT_BYTES
 * (a binary search, since the size grows with each finding). The counts stay the real ones, so `errors + warnings` can exceed the
 * findings sent. If the index with no findings is itself over the limit, it is sent with none, as before (the items are not cut).
 * Returns the text and how many findings were left out.
 */
export function indexBody(base: { project: string; source: string; items: unknown; plan: unknown; closed: unknown }, check: { errors: number; warnings: number; findings: unknown[] }): { text: string; left: number } {
  const text = (n: number) => JSON.stringify({ ...base, check: { errors: check.errors, warnings: check.warnings, findings: check.findings.slice(0, n) } })
  const fits = (n: number) => Buffer.byteLength(text(n)) <= BODY_LIMIT_BYTES
  if (!fits(0)) return { text: text(0), left: check.findings.length }
  let lo = 0
  let hi = check.findings.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid)) lo = mid
    else hi = mid - 1
  }
  return { text: text(lo), left: check.findings.length - lo }
}

export interface SendOptions {
  project: string
  source: string
  hubUrl: string
  token: string
  // the token came from the environment, so a refusal says so (C119)
  tokenFromEnv?: boolean
  // the name a path really has on disk (C131). Injectable, so a test can simulate a case-insensitive disk without making one
  realPath?: (path: string) => string
}

export type SendResult =
  // left: the findings cut from the check to keep the body under the Hub's limit (0 unless the check was big)
  | { sent: true; source: string; items: number; warnings: string[]; left: number }
  | { sent: false; source: string; reason: string }

// The name the file really has, when it differs from the configured one only by letter case. On Windows and macOS the default
// docs/roadmap.md opens docs/ROADMAP.md (C131). Undefined when the names match, or when they differ in more than case (e.g. a missing file)
export function caseOnlyRealName(o: { project: string; source: string }, realPath: (p: string) => string = realpathSync.native): string | undefined {
  let real: string
  try {
    real = realPath(join(o.project, o.source))
  } catch {
    return undefined
  }
  let root = o.project
  try {
    root = realPath(o.project)
  } catch {
    // the project folder did not resolve: compare against the folder as configured
  }
  const rel = relative(root, real).replace(/\\/g, '/')
  if (rel === o.source || rel.toLowerCase() !== o.source.toLowerCase()) return undefined
  return rel
}

export async function sendLedgerIndex(o: SendOptions): Promise<SendResult> {
  const path = join(o.project, o.source)
  if (!existsSync(path)) return { sent: false, source: o.source, reason: `${o.source} does not exist in ${o.project}` }
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (e) {
    return { sent: false, source: o.source, reason: `${path} cannot be read: ${(e as Error).message}` }
  }
  // 予定の並びと閉じた行も送る (Hub は作業ツリーを読まない。design.md §3.15)
  const { items, plan, closed } = parseRoadmap(text)
  // A ledger with no items is sent only to clear an index of the same file the Hub already holds. Otherwise it is most likely
  // the default file of a project whose ledger is elsewhere, and sending it would put an empty index beside the real one (2026-11-02, cairn)
  if (items.length === 0 && !(await hubHolds(o))) {
    // A file that differs from the configured name only by letter case is named, so the reason says which file was read (C131)
    const real = caseOnlyRealName(o, o.realPath)
    const opened = real ? `${o.source} opened ${real} (letter case differs), which` : o.source
    return { sent: false, source: o.source, reason: `${opened} has no \`### C<n>.\` items, so nothing was sent. If the ledger is another file, name it in .agent-hub.json ({ "ledger": "docs/items.md" })` }
  }
  // The checks docs:check runs on this ledger, the same routine (findings.ts, C123). A ledger with errors is still sent (the errors
  // are shown in Items, and their rules are the ledger's own). Its warnings in the terminal are the errors only, as before
  const { roadmap, repo } = ledgerFindings(text, o.source, isOwnLedger(path) ? REPO_ROOT : null)
  const findings = [...roadmap, ...repo]
  const warnings = roadmap.filter((p) => p.level === 'error').map((p) => `${path}:${p.line}: ${p.message}`)
  // The body as the Hub takes it: findings are cut from the end if the whole body would be over the Hub's limit (indexBody)
  const sent = indexBody({ project: o.project, source: o.source, items, plan, closed }, checkOf(findings))
  let res: Response
  try {
    res = await fetch(`${o.hubUrl}/indexes`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json' },
      body: sent.text,
      signal: AbortSignal.timeout(5000),
    })
  } catch (e) {
    return { sent: false, source: o.source, reason: `Hub not reachable (${o.hubUrl}): ${(e as Error).message}` }
  }
  if (res.status === 401) return { sent: false, source: o.source, reason: refusedTokenMessage(!!o.tokenFromEnv) }
  // 404 は /indexes を持たない古い Hub
  if (res.status === 404) return { sent: false, source: o.source, reason: 'the Hub has no /indexes (an old Hub; restart it)' }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    return { sent: false, source: o.source, reason: `the Hub answered ${res.status}${body ? `: ${body}` : ''}` }
  }
  return { sent: true, source: o.source, items: items.length, warnings, left: sent.left }
}

// Whether the Hub already holds an index of this project and file. An unreadable list counts as not held (nothing is sent)
async function hubHolds(o: SendOptions): Promise<boolean> {
  try {
    const r = await fetch(`${o.hubUrl}/indexes`, { headers: { authorization: `Bearer ${o.token}` }, signal: AbortSignal.timeout(5000) })
    if (!r.ok) return false
    const { indexes } = (await r.json()) as { indexes: { project: string; source: string }[] }
    const me = normalizeProjectPath(o.project)
    return indexes.some((ix) => ix.source === o.source && normalizeProjectPath(ix.project) === me)
  } catch {
    return false
  }
}
