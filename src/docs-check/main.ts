// ドキュメントの決定的な検査 (design.md §3.12 の層 1)。roadmap の項目の規則 (roadmap.md 冒頭、§3.15) を検査し、
// 検査する台帳がこのリポジトリの docs/roadmap.md のときは agent-hub 自身の文書の検査 (地図、protocol.md の表と names、§9 の日付。C9、C124、repo.ts) も加える
// npm run docs:check [-- <roadmap.md のパス>] [--index]
//   パス: 相対なら npm を呼んだフォルダ (INIT_CWD) から読む。docs:index の --file と同じ基準 (npm --prefix で別のプロジェクトから呼んでも、そのプロジェクトのファイル)
//   --index: 検査の代わりに項目の索引を JSON で出す
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { parseRoadmap, reviewDebtLine } from '../shared/roadmap.js'
import { isOwnLedger, ledgerFindings, REPO_ROOT } from './findings.js'

const args = process.argv.slice(2)
const indexOnly = args.includes('--index')
const path = args.find((a) => !a.startsWith('--')) ?? 'docs/roadmap.md'
const full = resolve(process.env.INIT_CWD ?? process.cwd(), path)
const text = readFileSync(full, 'utf8')

const ownLedger = isOwnLedger(full)

// process.exit は使わない。パイプへの書き込みが終わる前に止まり、出力の終わりが欠けうるため (exitCode を置いて自然に終わる)
if (indexOnly) {
  process.stdout.write(JSON.stringify(parseRoadmap(text), null, 2) + '\n')
} else {
  // The same routine docs:index sends from (findings.ts, C123)
  const { roadmap, repo } = ledgerFindings(text, path, ownLedger ? REPO_ROOT : null)
  // 表示はこのリポジトリからの相対パス。台帳と同じ書き方にそろえるため、呼んだフォルダから見た形にする
  const base = process.env.INIT_CWD ?? process.cwd()
  const problems = [...roadmap, ...repo.map((p) => ({ ...p, file: relative(base, resolve(REPO_ROOT, p.file)).replace(/\\/g, '/') }))]
  for (const p of problems) console.log(`${p.file}:${p.line}: ${p.level}: ${p.message}`)
  const errors = problems.filter((p) => p.level === 'error').length
  const { items, closed } = parseRoadmap(text)
  console.log(`${items.length} items, ${errors} errors, ${problems.length - errors} warnings${ownLedger ? ' (with the checks of agent-hub\'s own docs)' : ''}`)
  // C203: info only, not a finding, so the exit code and the warning count stay as they are
  console.log(reviewDebtLine(closed))
  if (errors > 0) process.exitCode = 1
}
