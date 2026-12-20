// roadmap の項目 (`### C<n>. 題`) の索引と、書き方の規則の検査 (design.md §3.15、roadmap.md 冒頭)。
// ブラウザでもホストでも使えるよう、文字列だけを受け取り Node の API に依存しない

export type ItemStatus = 'decided' | 'proposed' | 'held' | 'blocked'

export interface RoadmapItem {
  id: string // `C7`
  num: number
  title: string
  status: ItemStatus
  statusReason?: string
  // `#### 完了条件` のチェックボックス。見出しがなければ null
  conditions: { done: number; total: number } | null
  // 完了条件の各行の文言 (チェックボックスを除く)。request の DONE WHEN に写す
  conditionTexts: string[]
  // 同じ並びのチェックの有無 (true は [x])。約束の指紋には入れない (チェックを付けても約束は変わらない)
  conditionChecks: boolean[]
  // 約束の指紋: 完了条件の文言だけから取る。チェックを付けても変わらず、文言を変えると変わる。完了条件がなければ null
  promise: string | null
  line: number // 見出しの行 (1 始まり)
  endLine: number // 節の最後の行
}

// フェーズや既知の問題にある `- [ ] C<n> …` / `- [x] C<n> …`
export interface ItemRef {
  id: string
  checked: boolean
  line: number
}

// `## 予定` の並び。取りかかる順 (design.md §3.15)
export interface PlanEntry {
  id: string
  line: number
}

// 節の外の閉じた行 (`[x] C<n>` / `[-] C<n>`)。日付は行にある `YYYY-MM-DD`。なければ null
export interface ClosedItem {
  id: string
  mark: 'x' | '-'
  date: string | null
  // 却下の行だけ: 日付の後の理由 (`(rejected YYYY-MM-DD, 理由)`)。形が崩れていれば null (C24)
  reason?: string | null
  // C203: closed with no review (the marker in the trailing group or the record's `Not checked:` line), not yet `reviewed YYYY-MM-DD`. A rejection is false
  unreviewed: boolean
  line: number
}

export interface RoadmapIndex {
  items: RoadmapItem[]
  refs: ItemRef[]
  // `## 予定` の見出しがなければ null
  plan: PlanEntry[] | null
  closed: ClosedItem[]
}

export interface RoadmapProblem {
  level: 'error' | 'warning'
  line: number
  message: string
}

const ITEM_HEADING = /^### C(\d+)\. (\S.*)$/
const LOOSE_ITEM_HEADING = /^###\s+C\d+\b/
const HEADING = /^(#{1,6})\s/
// 語彙は日本語と英語の 2 組 (design.md §3.15 の対応表)。1 つの台帳に混ざっていても行ごとに読む。
// 字下げしていても状態の行として読む (決定と取り違えないため)。字下げは checkRoadmap が error にする
const STATUS_LINE = /^\s*(?:状態\s*[:：]|status\s*:)/i
// 見出しの後ろに離れて現れた状態の行を探す方。本文の `status: …` を拾わないよう、英語は `Status:` の大文字だけ
const STRAY_STATUS_LINE = /^\s*(?:状態\s*[:：]|Status\s*:)/
const STATUS_VALUE =/^(?:状態: (提案|保留|ブロック)|Status: (proposed|held|blocked))(?:\((.+)\))?$/
const CONDITIONS_HEADING = /^#### (?:完了条件|Done when)\s*$/
const CHECKBOX = /^\s*[-*] \[( |x|X)\] /
const REF = /^\s*[-*] \[( |x|X)\] C(\d+)\b/
const CLOSED = /^\s*[-*] \[([xX-])\] C(\d+)\b/
// 閉じた日は行末の括弧の先頭 (却下なら `却下 YYYY-MM-DD`)。題の中の日付は数えない (design.md §3.15)
const TRAILING_PAREN = /\(([^()]*)\)\s*$/
const CLOSED_DATE = /^(?:(?:却下|rejected)\s+)?(\d{4}-\d{2}-\d{2})(?!\d)/
// 却下の行の括弧: `却下 YYYY-MM-DD、理由` か `rejected YYYY-MM-DD, reason` (C24)
const REJECTED_PAREN = /^(?:却下|rejected)\s+\d{4}-\d{2}-\d{2}\s*[,、]\s*(\S.*)$/
// 行末の括弧が日付で始まる括弧なら、その中身を返す (C152)。最後の `)` に対応する `(` を深さで探し、その直後が日付 (却下 / rejected の後も可) のときだけ。
// 行の途中の `(` (題の後ろの `(see note)` など) は行末の括弧ではないので見ない。TRAILING_PAREN は中の括弧を読まないので、closedDateMessage がその崩れを名指す
function trailingDatedGroup(line: string): string | null {
  const s = line.trimEnd()
  if (!s.endsWith(')')) return null
  let depth = 0
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] === ')') depth++
    else if (s[i] === '(') {
      depth--
      if (depth === 0) {
        const inner = s.slice(i + 1, -1)
        return CLOSED_DATE.test(inner) ? inner : null
      }
    }
  }
  return null
}

// C203: the review-debt marker and its clearing (English and Japanese vocabulary, design.md §3.15)
// C206: a Japanese writer also puts 無し for なし and adds は, so both markers take those variants
const NO_REVIEW = /\bno review(?:er)?\b|\bwithout (?:a )?review\b|レビュー(?:は)?(?:なし|無し)/i
const REVIEWED = /\breviewed \d{4}-\d{2}-\d{2}\b|レビュー(?:は)?済み?\s*\d{4}-\d{2}-\d{2}/
const NOT_CHECKED_LINE = /^\s+[-*]\s+(?:Not checked|未確認)\s*[:：]/
const CHILD_LINE = /^\s+\S/

const PLAN_HEADING = /^##\s+(?:予定|Plan)\s*$/
const PLAN_LIST = /^\s*[-*]\s/
const PLAN_ITEM = /^[-*] \[ \] C(\d+)\b/
const FENCE = /^\s*(```|~~~)/

const STATUS_WORDS: Record<string, ItemStatus> = {
  提案: 'proposed', 保留: 'held', ブロック: 'blocked',
  proposed: 'proposed', held: 'held', blocked: 'blocked',
}

interface Line {
  text: string
  no: number
}

// コードブロックの中は見出しや参照として読まない
function contentLines(text: string): Line[] {
  const out: Line[] = []
  let fenced = false
  text.split(/\r?\n/).forEach((t, i) => {
    if (FENCE.test(t)) {
      fenced = !fenced
      return
    }
    if (!fenced) out.push({ text: t, no: i + 1 })
  })
  return out
}

function headingLevel(t: string): number {
  return HEADING.exec(t)?.[1]?.length ?? 0
}

interface Section {
  head: Line
  body: Line[]
}

// `### C<n>.` の節 (次の ### 以上の見出しまで) と、節の外の行に分ける
function split(lines: Line[]): { sections: Section[]; outside: Line[] } {
  const sections: Section[] = []
  const outside: Line[] = []
  let cur: Section | null = null
  for (const l of lines) {
    const lv = headingLevel(l.text)
    if (lv > 0 && lv <= 3) {
      cur = LOOSE_ITEM_HEADING.test(l.text) ? { head: l, body: [] } : null
      if (cur) sections.push(cur)
      else outside.push(l)
      continue
    }
    if (cur) cur.body.push(l)
    else outside.push(l)
  }
  return { sections, outside }
}

function readStatus(sec: Section): { status: ItemStatus; reason?: string; valid: boolean; present: boolean } {
  const first = sec.body[0]
  if (!first || !STATUS_LINE.test(first.text)) return { status: 'decided', valid: true, present: false }
  const m = STATUS_VALUE.exec(first.text.trim())
  if (!m) return { status: 'decided', valid: false, present: true }
  return { status: STATUS_WORDS[(m[1] ?? m[2])!]!, reason: m[3], valid: true, present: true }
}

function readConditions(sec: Section): { counts: { done: number; total: number } | null; texts: string[]; checks: boolean[] } {
  let inside = false
  let found = false
  let done = 0
  const texts: string[] = []
  const checks: boolean[] = []
  for (const l of sec.body) {
    const lv = headingLevel(l.text)
    if (lv > 0) {
      inside = CONDITIONS_HEADING.test(l.text)
      if (inside) found = true
      continue
    }
    if (!inside) continue
    const m = CHECKBOX.exec(l.text)
    if (!m) continue
    texts.push(l.text.slice(m[0].length).trim())
    checks.push(m[1] !== ' ')
    if (m[1] !== ' ') done++
  }
  return { counts: found ? { done, total: texts.length } : null, texts, checks }
}

// 約束の指紋。空白の揺れは同じとみなす。改ざん検知ではなく「変わったか」を見るだけなので FNV-1a (32 bit) で足りる
export function promiseFingerprint(texts: readonly string[]): string {
  const s = texts.map((t) => t.replace(/\s+/g, ' ').trim()).join('\n')
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

function endLine(sec: Section): number {
  let end = sec.head.no
  for (const l of sec.body) if (l.text.trim() !== '') end = l.no
  return end
}

// 閉じた行の日付: 行末の括弧の先頭。なければ null
function closedDate(text: string): string | null {
  const m = TRAILING_PAREN.exec(text)
  return m ? (CLOSED_DATE.exec(m[1]!)?.[1] ?? null) : null
}

// 却下の行の理由。括弧が `却下 日付、理由` / `rejected date, reason` の形でなければ null (C24)
function rejectedReason(text: string): string | null {
  const m = TRAILING_PAREN.exec(text)
  return m ? (REJECTED_PAREN.exec(m[1]!.trim())?.[1]?.trim() ?? null) : null
}

// `## 予定` の節 (次の ## 以上の見出しまで)。節の行は refs に入れない。
// headings は予定の見出しの行 (2 つ以上は error)、stray は `- [ ] C<n>` の形でない箇条書きの行 (checkRoadmap が error にする)
// titled は `- [ ] C<n> 題` のように C<n> の後に字がある行 (checkRoadmap が warning にする。C<n> としては読む)
interface PlanRead {
  plan: PlanEntry[] | null
  planLines: Set<number>
  headings: Line[]
  stray: Line[]
  titled: { id: string; no: number }[]
}
function readPlan(lines: Line[]): PlanRead {
  let inPlan = false
  const headings: Line[] = []
  const entries: PlanEntry[] = []
  const planLines = new Set<number>()
  const stray: Line[] = []
  const titled: { id: string; no: number }[] = []
  for (const l of lines) {
    const lv = headingLevel(l.text)
    if (lv > 0 && lv <= 2) {
      inPlan = PLAN_HEADING.test(l.text)
      if (inPlan) headings.push(l)
      continue
    }
    if (!inPlan) continue
    planLines.add(l.no)
    if (!PLAN_LIST.test(l.text)) continue // 説明の文は読まない
    const m = PLAN_ITEM.exec(l.text)
    if (m) {
      const id = `C${m[1]}`
      entries.push({ id, line: l.no })
      if (l.text.slice(m[0].length).trim() !== '') titled.push({ id, no: l.no })
    } else stray.push(l)
  }
  return { plan: headings.length ? entries : null, planLines, headings, stray, titled }
}

export function parseRoadmap(text: string): RoadmapIndex {
  const lines = contentLines(text)
  const { sections, outside } = split(lines)
  const items: RoadmapItem[] = []
  for (const sec of sections) {
    const m = ITEM_HEADING.exec(sec.head.text)
    if (!m) continue
    const st = readStatus(sec)
    const cond = readConditions(sec)
    items.push({
      id: `C${m[1]}`,
      num: Number(m[1]),
      title: m[2]!.trim(),
      status: st.status,
      ...(st.reason !== undefined ? { statusReason: st.reason } : {}),
      conditions: cond.counts,
      conditionTexts: cond.texts,
      conditionChecks: cond.checks,
      promise: cond.counts ? promiseFingerprint(cond.texts) : null,
      line: sec.head.no,
      endLine: endLine(sec),
    })
  }
  const { plan, planLines } = readPlan(lines)
  const refs: ItemRef[] = []
  const closed: ClosedItem[] = []
  // The unreviewed-so-far closed line whose record (its indented child lines) is being read
  let rec: ClosedItem | null = null
  for (const l of outside) {
    if (planLines.has(l.no)) continue
    const m = REF.exec(l.text)
    if (m) refs.push({ id: `C${m[2]}`, checked: m[1] !== ' ', line: l.no })
    const c = CLOSED.exec(l.text)
    if (c) {
      const mark = c[1] === '-' ? '-' : 'x'
      const group = trailingDatedGroup(l.text) ?? ''
      const item: ClosedItem = { id: `C${c[2]}`, mark, date: closedDate(l.text), ...(mark === '-' ? { reason: rejectedReason(l.text) } : {}), unreviewed: false, line: l.no }
      const reviewed = REVIEWED.test(group)
      if (mark === 'x' && !reviewed && NO_REVIEW.test(group)) item.unreviewed = true
      closed.push(item)
      rec = mark === 'x' && !reviewed ? item : null
      continue
    }
    if (!rec || !CHILD_LINE.test(l.text)) {
      if (l.text.trim() !== '') rec = null
      continue
    }
    if (NOT_CHECKED_LINE.test(l.text) && NO_REVIEW.test(l.text)) rec.unreviewed = true
  }
  return { items, refs, plan, closed }
}

// C203: the one info line docs:check prints, `review debt: <n> (C<a>, …)`
export function reviewDebtLine(closed: ClosedItem[]): string {
  const ids = closed.filter((c) => c.unreviewed).map((c) => c.id)
  return `review debt: ${ids.length}${ids.length ? ` (${ids.join(', ')})` : ''}`
}

// 案内の言葉 (C141)。台帳の語彙 (`## 予定`、`状態:`、`#### 完了条件` のどれか) が日本語なら日本語、なければ英語 (C152。以前は `## Plan` の有無だけで決めた)。語彙の読み方は行ごとだが、案内の言葉は台帳ごとに 1 つ
const pick = (english: boolean, ja: string, en: string): string => (english ? en : ja)

// 閉じた行の日付がないときの案内 (C141)。行末が全角の `）` なら、末尾の括弧は半角で囲むと言う。どちらも形の例を出す
function closedDateMessage(line: string, mark: string, id: string, english: boolean): string {
  const head = `\`[${mark}] ${id}\``
  const example = '`(2026-11-09、ユーザーの依頼)`'
  const exampleEn = '`(2026-11-09, closed after the review)`'
  if (line.trimEnd().endsWith('）')) {
    return pick(
      english,
      `${head} の行末は全角の \`）\` で閉じている。末尾の括弧は半角の \`(\` \`)\` で囲み、日付 (YYYY-MM-DD) を先頭にする。例: ${example}。括弧の中の括弧は全角でよい`,
      `${head} ends with a full-width \`）\`. The trailing group must use ASCII parentheses \`(\` \`)\`, with the date (YYYY-MM-DD) first, for example ${exampleEn}. Parentheses inside it may be full-width`,
    )
  }
  const inner = trailingDatedGroup(line)
  if (inner !== null && /[()]/.test(inner)) {
    return pick(
      english,
      `${head} の行末の括弧の中に半角の括弧 \`(\` \`)\` がある。括弧の中の括弧は全角 \`（\` \`）\` にする。末尾の括弧は半角のまま、日付 (YYYY-MM-DD) を先頭にする。例: ${example}`,
      `${head} has ASCII parentheses inside its trailing group. Write the parentheses inside it full-width \`（\` \`）\`; the outer group stays ASCII, with the date (YYYY-MM-DD) first, for example ${exampleEn}`,
    )
  }
  return pick(
    english,
    `${head} の行末の括弧の先頭に日付 (YYYY-MM-DD) がない。末尾の括弧は半角の \`(\` \`)\` で囲み、日付を先頭にする。例: ${example}。括弧の中の括弧は全角でよい`,
    `${head} has no date (YYYY-MM-DD) at the head of the trailing parentheses. Write the trailing group with ASCII parentheses and the date first, for example ${exampleEn}. Parentheses inside it may be full-width`,
  )
}

// 規則の崩れ。error は直すべきもの、warning は人が見て判断するもの
export function checkRoadmap(text: string): RoadmapProblem[] {
  const problems: RoadmapProblem[] = []
  const err = (line: number, message: string) => problems.push({ level: 'error', line, message })
  const warn = (line: number, message: string) => problems.push({ level: 'warning', line, message })

  const { sections } = split(contentLines(text))
  const { items, refs, plan, closed } = parseRoadmap(text)
  const lineText = new Map(contentLines(text).map((l) => [l.no, l.text]))
  // 言葉は台帳の語彙で決まる (C152): 予定の見出し・状態の行・完了条件の見出しのどれかが日本語なら日本語、なければ英語 (HUB_LANGUAGE は見ない)。読み手と同じく fence の中は見ない
  const outsideFences = contentLines(text)
  const english = !outsideFences.some((l) => /^##\s+予定\s*$/.test(l.text) || /^\s*状態\s*[:：]/.test(l.text) || /^#### 完了条件\s*$/.test(l.text))
  // 状態の行が崩れた項目は、決定とみなした検査を重ねない
  const badStatus = new Set<number>()

  for (const sec of sections) {
    if (!ITEM_HEADING.test(sec.head.text)) err(sec.head.no, pick(english, `項目の見出しは \`### C<n>. 題\` の形にする: ${sec.head.text}`, `An item heading must be \`### C<n>. Title\`: ${sec.head.text}`))
    const st = readStatus(sec)
    if (st.present && !st.valid) {
      badStatus.add(sec.head.no)
      err(sec.body[0]!.no, pick(english, `状態の語彙は \`状態: 提案 | 保留(再開の条件) | ブロック(C<n> の後)\` か \`Status: proposed | held(…) | blocked(after C<n>)\`: ${sec.body[0]!.text.trim()}`, `The status words are \`Status: proposed | held(…) | blocked(after C<n>)\` or \`状態: 提案 | 保留(再開の条件) | ブロック(C<n> の後)\`: ${sec.body[0]!.text.trim()}`))
    }
    if (st.present && /^\s/.test(sec.body[0]!.text)) err(sec.body[0]!.no, pick(english, '状態の行は字下げしない', 'A status line is not indented'))
    for (const l of sec.body.slice(st.present ? 1 : 0)) {
      if (STRAY_STATUS_LINE.test(l.text)) err(l.no, pick(english, '状態の行は見出しの直後に 1 行だけ書く', 'Write one status line only, right after the heading'))
    }
  }

  const seen = new Map<string, number>()
  for (const it of items) {
    const prev = seen.get(it.id)
    if (prev !== undefined) err(it.line, pick(english, `${it.id} が重複している (先の定義は ${prev} 行目)`, `${it.id} is defined twice (the first is at line ${prev})`))
    else seen.set(it.id, it.line)

    if (it.status === 'blocked' && !it.statusReason) err(it.line + 1, pick(english, `${it.id}: ブロックには理由を書く`, `${it.id}: a blocked item needs a reason`))
    // ブロックはほかの項目を待つときだけ。外の出来事を待つものは保留 (design.md §3.15)
    else if (it.status === 'blocked' && !/C\d+/.test(it.statusReason ?? '')) {
      err(it.line + 1, pick(english, `${it.id}: ブロックは他の項目を待つときだけ。理由に C<n> を書く (外の出来事を待つなら保留)`, `${it.id}: blocked is only for waiting on another item. Write C<n> in the reason (for an outside event, use held)`))
    }
    // ブロックは決定の項目だけ。決まっていない項目がほかを待つなら保留(C<n> の後)
    if (it.status === 'blocked' && !it.conditions) err(it.line, pick(english, `${it.id}: ブロックは決定の項目 (完了条件を持つ) だけ。決まっていない項目は保留(C<n> の後)`, `${it.id}: blocked is only for a decided item (one with done-when conditions). An item not decided yet that waits on another is held(after C<n>)`))
    if (it.status === 'held' && !it.statusReason) err(it.line + 1, pick(english, `${it.id}: 保留には再開の条件を書く`, `${it.id}: held needs the condition to resume`))
    if (it.status === 'decided' && !badStatus.has(it.line)) {
      if (!it.conditions) err(it.line, pick(english, `${it.id}: 決定の項目には \`#### 完了条件\` が要る (未決なら \`状態: 提案\` か \`Status: proposed\` を書く。英語の台帳では \`#### Done when\`)`, `${it.id}: a decided item needs a \`#### Done when\` section (if it is not decided, write \`Status: proposed\`; in a Japanese ledger, \`#### 完了条件\`)`))
      else if (it.conditions.total === 0) err(it.line, pick(english, `${it.id}: \`#### 完了条件\` にチェックボックスがない`, `${it.id}: the \`#### Done when\` section has no checkbox`))
      else if (it.conditions.done === it.conditions.total) {
        warn(it.line, pick(english, `${it.id}: 完了条件が全部埋まっている。節を消し、フェーズの行を \`[x] ${it.id}\` にして記録を書く`, `${it.id}: all done-when conditions are checked. Remove the section, set the phase line to \`[x] ${it.id}\` and write the record`))
      }
    }
    // 決定の項目 (状態の行がないものと、ブロック) は予定に載る (design.md §3.15)。見出しがなければ下で 1 度だけ言う
    const decided = it.status === 'decided' || it.status === 'blocked'
    if (plan && decided && !badStatus.has(it.line) && !plan.some((p) => p.id === it.id)) {
      err(it.line, pick(english, `${it.id}: 決定の項目が \`## 予定\` (英語の台帳では \`## Plan\`) にない`, `${it.id}: a decided item is not in \`## Plan\``))
    }
  }

  const planRead = readPlan(contentLines(text))
  if (items.length > 0 && !plan) err(1, pick(english, '項目があるのに `## 予定` (英語の台帳では `## Plan`) がない (決定の項目を取りかかる順に `- [ ] C<n>` で並べる。決定の項目がなければ見出しだけでよい)', 'There are items but no `## Plan` heading. List the decided items as `- [ ] C<n>` in the order to take them; if there are no decided items, the heading alone is enough'))
  if (planRead.headings.length > 1) err(planRead.headings[1]!.no, pick(english, '`## 予定` が 2 つ以上ある。1 つにまとめる', '`## Plan` appears more than once. Merge it into one'))
  for (const s of planRead.stray) {
    // 閉じた行 (`[x]` / `[-]`) は予定から外す。記録は閉じた項目の一覧に残す (C141)
    const closedLine = CLOSED.exec(s.text)
    if (closedLine) {
      const id = `C${closedLine[2]}`
      err(s.no, pick(english, `\`${id}\` は \`## 予定\` に残さない。予定の行から外し、記録は閉じた項目の一覧に書く`, `\`${id}\` stays under \`## Plan\`. Remove the line from the plan and keep the record in the closed list`))
    } else err(s.no, pick(english, '予定の行は `- [ ] C<n>` の形にする (完了や却下は並べない)', 'A plan line must be `- [ ] C<n>` (do not list finished or rejected items)'))
  }
  for (const t of planRead.titled) warn(t.no, pick(english, `${t.id}: 予定の行に題を書かない (\`- [ ] C<n>\` だけにする。題は項目の節にある)`, `${t.id}: do not write a title on a plan line (only \`- [ ] C<n>\`; the title is in the item's section)`))
  const planAt = new Map<string, PlanEntry>()
  for (const p of plan ?? []) {
    const prev = planAt.get(p.id)
    if (prev) {
      err(p.line, pick(english, `${p.id}: \`## 予定\` に 2 度載っている (先は ${prev.line} 行目)`, `${p.id}: listed twice in \`## Plan\` (the first is at line ${prev.line})`))
      continue
    }
    planAt.set(p.id, p)
    const it = items.find((x) => x.id === p.id)
    if (!it) err(p.line, pick(english, `${p.id}: \`## 予定\` に載せたが、項目の節がない`, `${p.id}: listed in \`## Plan\`, but it has no item section`))
    else if (it.status === 'proposed' || it.status === 'held') {
      err(p.line, pick(english, `${p.id}: 決定でない項目 (${it.status === 'proposed' ? '提案' : '保留'}) は \`## 予定\` に載せない`, `${p.id}: an item that is not decided (${it.status === 'proposed' ? 'proposed' : 'held'}) is not listed in \`## Plan\``))
    }
  }
  // ブロックは待つ項目の後に並ぶ。待つ項目がもう閉じていれば (節がない)、ブロックを外す
  for (const it of items) {
    if (it.status !== 'blocked' || !it.statusReason) continue
    const waits = /C\d+/.exec(it.statusReason)?.[0]
    if (!waits) continue
    const at = planAt.get(it.id)?.line ?? it.line
    if (!seen.has(waits)) err(at, pick(english, `${it.id}: 待つ項目 ${waits} は閉じている (節がない)。ブロックを外す`, `${it.id}: the item it waits for, ${waits}, is closed (no section). Remove the block`))
    else if (planAt.has(it.id) && planAt.has(waits) && planAt.get(waits)!.line > at) {
      err(at, pick(english, `${it.id}: 待つ項目 ${waits} より前に並んでいる。${waits} の後に置く`, `${it.id}: listed before ${waits}, the item it waits for. Place it after ${waits}`))
    }
  }

  for (const r of refs) {
    const exists = seen.has(r.id)
    if (!r.checked && !exists) err(r.line, pick(english, `\`[ ] ${r.id}\` が指す項目の節がない`, `\`[ ] ${r.id}\` points to an item with no section`))
    if (r.checked && exists) err(r.line, pick(english, `\`[x] ${r.id}\` は終わった印だが、項目の節が残っている`, `\`[x] ${r.id}\` is marked done, but its item section is still there`))
  }

  const closedAt = new Map<string, number>()
  for (const c of closed) {
    if (!c.date) err(c.line, closedDateMessage(lineText.get(c.line) ?? '', c.mark, c.id, english))
    else if (c.mark === '-' && !c.reason) {
      err(c.line, pick(english, `\`[-] ${c.id}\` の行末の括弧は \`(却下 YYYY-MM-DD、理由)\` か \`(rejected YYYY-MM-DD, reason)\` の形にする`, `The trailing parentheses of \`[-] ${c.id}\` must be \`(rejected YYYY-MM-DD, reason)\` or \`(却下 YYYY-MM-DD、理由)\``))
    }
    // 節が残っている却下 ([x] は refs の検査が言う) と、閉じた番号の使い回し (C24)
    if (c.mark === '-' && seen.has(c.id)) err(c.line, pick(english, `\`[-] ${c.id}\` は却下の印だが、項目の節が残っている (番号は使い回さない)`, `\`[-] ${c.id}\` marks a rejection, but its item section is still there (numbers are not reused)`))
    const prev = closedAt.get(c.id)
    if (prev !== undefined) err(c.line, pick(english, `${c.id} は ${prev} 行目でも閉じている。番号は使い回さない`, `${c.id} is also closed at line ${prev}. Numbers are not reused`))
    else closedAt.set(c.id, c.line)
  }

  return problems.sort((a, b) => a.line - b.line)
}
