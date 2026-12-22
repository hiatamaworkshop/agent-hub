// Hub の起動。設定は環境変数だけで受け取る (design.md §3.8)
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { FileStore } from './files.js'
import { HubLogFile, installExitHandlers, resolveHubLogFile, teeConsole } from './log.js'
import { Hub } from './hub.js'
import { IndexStore } from './indexes.js'
import { loadConfig } from './config.js'
import { uiLine, userTokenProblem, USER_TOKEN_NOT_SET_WARNING } from './user-token.js'
import { loadRoles, RolesError, type Roles } from './roles.js'
import { SettingsStore } from './settings.js'
import { Store } from './store.js'
import { normalizeLanguage } from '../shared/language.js'
import { envOverrides, overrideWarning } from '../shared/env-override.js'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))

// Outside Docker, the console output is also kept in logs/hub.log (C143), or in HUB_LOG_FILE when it is set (C158). Docker keeps its output in `docker logs` and is left as it is.
// The file is installed before anything else prints, so the start's warnings are in it too
if (!existsSync('/.dockerenv')) {
  const log = new HubLogFile(resolveHubLogFile(ROOT, process.env.HUB_LOG_FILE), [process.env.HUB_TOKEN ?? '', process.env.HUB_USER_TOKEN ?? ''])
  teeConsole(log)
  installExitHandlers(log)
  log.write(`[hub] start: pid ${process.pid}, node ${process.version}`)
}

// A variable in this terminal that overrides agent-hub's .env (C119): the environment's value is the one the Hub uses. Names only
for (const name of envOverrides(ROOT)) console.warn(`[hub] WARNING: ${overrideWarning(name)}`)

const host = process.env.HUB_HOST ?? '127.0.0.1'
const port = Number(process.env.HUB_PORT ?? 7777)
const token = process.env.HUB_TOKEN ?? ''
const userToken = process.env.HUB_USER_TOKEN || undefined
const dataDir = resolve(process.env.HUB_DATA_DIR ?? join(ROOT, 'data'))

if (token.length < 16) {
  console.error('Set HUB_TOKEN (16 characters or more) in .env or in the environment. See .env.example')
  process.exit(1)
}
// The human's own token (C207). Unset keeps the old behavior and says so; equal to HUB_TOKEN stops the start
const userTokenError = userTokenProblem(token, userToken)
if (userTokenError) {
  console.error(userTokenError)
  process.exit(1)
}
if (!userToken) console.warn(`[hub] WARNING: ${USER_TOKEN_NOT_SET_WARNING}`)
else console.log('[hub] HUB_USER_TOKEN is set: only it sends as the human and opens the UI; HUB_TOKEN needs an Attachment to send')
if (!['127.0.0.1', '::1', 'localhost'].includes(host)) {
  // Docker 内の 0.0.0.0 は想定どおり。その場合は公開側を 127.0.0.1:<port> に限定すること
  console.warn(`[hub] HUB_HOST=${host} also binds to a non-loopback address. Make sure it cannot be reached from outside`)
}

// 画像の長辺の上限 (px) と、揮発ファイルの保存期間 (日、0 なら掃除しない)
const maxEdge = Number(process.env.HUB_FILE_MAX_EDGE ?? 1568)
const ttlDays = Number(process.env.HUB_FILE_TTL_DAYS ?? 1)
if (!Number.isInteger(maxEdge) || maxEdge < 16 || maxEdge > 8192) {
  console.error('Set HUB_FILE_MAX_EDGE to an integer from 16 to 8192')
  process.exit(1)
}
if (!Number.isFinite(ttlDays) || ttlDays < 0) {
  console.error('Set HUB_FILE_TTL_DAYS to a number of 0 or more (0 means no cleanup)')
  process.exit(1)
}

// attach 時に流す未読の上限: 日数 (小数可) と件数。0 なら制限なし。超えた古い未読は放棄済みにする (design.md §3.3)
const unreadMaxAgeDays = Number(process.env.HUB_UNREAD_MAX_AGE_DAYS ?? 7)
const unreadMax = Number(process.env.HUB_UNREAD_MAX ?? 50)
if (!Number.isFinite(unreadMaxAgeDays) || unreadMaxAgeDays < 0) {
  console.error('Set HUB_UNREAD_MAX_AGE_DAYS to a number of 0 or more (0 means no limit)')
  process.exit(1)
}
if (!Number.isInteger(unreadMax) || unreadMax < 0) {
  console.error('Set HUB_UNREAD_MAX to an integer of 0 or more (0 means no limit)')
  process.exit(1)
}

// 渡し終えた Message と Event の保存期間 (時間、小数可)。0 なら自動では消さない (design.md §3.14)
const readRetentionHours = Number(process.env.HUB_READ_RETENTION_HOURS ?? 24)
if (!Number.isFinite(readRetentionHours) || readRetentionHours < 0) {
  console.error('Set HUB_READ_RETENTION_HOURS to a number of 0 or more (0 means no automatic deletion)')
  process.exit(1)
}

// 人宛ての本文の言語 (BCP 47 のタグ、例 ja)。未設定なら shim は言語の行を差し込まない (design.md §3.5、C66)
const languageRaw = process.env.HUB_LANGUAGE?.trim() || null
const language = languageRaw === null ? null : normalizeLanguage(languageRaw)
if (languageRaw !== null && language === null) {
  console.error(`HUB_LANGUAGE=${languageRaw} is not a readable language tag. Set a BCP 47 tag such as ja, en or pt-BR (unset means no language is specified)`)
  process.exit(1)
}
if (language) console.log(`[hub] language: ${language}`)

// role 定義。読めない・形が違うなら黙って既定に戻さず、ファイル名と理由を出して止まる (ファイルがなければ P0 と同じ)
const rolesFile = resolve(process.env.HUB_ROLES_FILE ?? join(ROOT, 'roles.json'))
let roles: Roles | null
try {
  roles = loadRoles(rolesFile)
} catch (e) {
  if (!(e instanceof RolesError)) throw e
  console.error(`[hub] ${e.message}`)
  process.exit(1)
}
if (roles) console.log(`[hub] roles: ${rolesFile} (${roles.size} roles)`)

// hub.config.json (C74)。なくても壊れていても止まらない。値ごとに既定へ戻し、理由を起動ログに出す (UI にも警告で出る)
const configFile = resolve(process.env.HUB_CONFIG_FILE ?? join(ROOT, 'hub.config.json'))
const configResult = loadConfig(configFile)
if (configResult.file) console.log(`[hub] config: ${configFile}`)
else if (!configResult.warnings.length) console.log(`[hub] config: ${configFile} does not exist, so everything uses the defaults`)
for (const w of configResult.warnings) console.warn(`[hub] config: ${w}`)

const store = new Store({
  file: join(dataDir, 'hub.jsonl'),
  roleSubscriptions: (role) => roles?.get(role)?.subscribe ?? [],
})
const settings = new SettingsStore(join(dataDir, 'settings.json'))
const files = new FileStore({ dir: join(dataDir, 'files'), maxEdge, ttlDays })
const indexes = new IndexStore(join(dataDir, 'indexes.json'))
const hub = new Hub(store, {
  roles,
  unreadMaxAgeMs: Math.round(unreadMaxAgeDays * 24 * 60 * 60_000),
  unreadMax,
  readRetentionMs: Math.round(readRetentionHours * 60 * 60_000),
  language,
})
const app = createApp({
  hub,
  token,
  ...(userToken ? { userToken } : {}),
  settings,
  files,
  indexes,
  config: configResult,
  readRetentionHours,
  uiHtml: async () => {
    try {
      return await readFile(join(ROOT, 'public', 'index.html'), 'utf8')
    } catch {
      return null
    }
  },
})

// 揮発ファイルの掃除: 起動時と 1 時間ごと。タイマーは終了を妨げない
const sweep = () =>
  files.sweep().then(
    (n) => { if (n > 0) console.log(`[hub] expired files removed: ${n}`) },
    (e) => console.error('[hub] file sweep failed:', (e as Error).message),
  )
void sweep()
setInterval(sweep, 60 * 60 * 1000).unref()

// 渡し終えた Message と Event の掃除: 起動時と 1 時間ごと。消したらログを詰め直す
const purge = () => {
  try {
    const r = hub.sweep()
    if (r.messages || r.events) console.log(`[hub] expired messages removed: ${r.messages}, events: ${r.events}`)
  } catch (e) {
    console.error('[hub] message sweep failed:', (e as Error).message)
  }
}
purge()
setInterval(purge, 60 * 60 * 1000).unref()

serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  const shown = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  console.log(`[hub] listening on ${info.address}:${info.port} (data: ${dataDir}, lastSeq: ${store.lastSeq})`)
  console.log(uiLine(shown, info.port, token, userToken))
})
