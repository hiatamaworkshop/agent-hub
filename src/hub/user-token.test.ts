// HUB_USER_TOKEN: the human's own token (C207, design.md §4). Without it nothing changes; with it only that token is the human
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import type { Message } from '../shared/types.js'
import { createApp } from './app.js'
import { COOKIE_NAME } from './auth.js'
import { Hub } from './hub.js'
import { IndexStore } from './indexes.js'
import { Store } from './store.js'
import { childEnv, tsNodeArgs } from '../test-child.js'
import { uiLine, userTokenProblem, USER_TOKEN_NOT_SET_WARNING } from './user-token.js'

const TOKEN = 'agent-token-0123456789'
const USER = 'human-token-0123456789'
const agent = { authorization: `Bearer ${TOKEN}` }
const human = { authorization: `Bearer ${USER}` }
const notice = { kind: 'notice', to: { type: 'topic', id: 'user.message' }, body: 'hi' }
const stopEvent = { hook_event_name: 'Stop', session_id: 's1', cwd: 'C:\\w', last_assistant_message: 'x' }

function setup(userToken: string | undefined) {
  const hub = new Hub(new Store())
  const app = createApp({ hub, token: TOKEN, ...(userToken ? { userToken } : {}), uiHtml: async () => '<html>ui</html>', indexes: new IndexStore() })
  const send = (path: string, body: unknown, headers: Record<string, string>, method = 'POST') =>
    app.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  return { hub, app, send }
}

describe('HUB_USER_TOKEN set', () => {
  it('the user token sends as user:cli without an Attachment; HUB_TOKEN without one is 403 user_token_required', async () => {
    const { send } = setup(USER)
    const ok = await send('/messages', notice, human)
    assert.equal(ok.status, 201)
    assert.deepEqual(((await ok.json()) as Message).from, { type: 'user', id: 'cli', role: null })

    const refused = await send('/messages', notice, agent)
    assert.equal(refused.status, 403)
    assert.equal(((await refused.json()) as { error: string }).error, 'user_token_required')
  })

  it('HUB_TOKEN with an Attachment sends as that Mailbox, for a message and for a forward', async () => {
    const { hub, send } = setup(USER)
    hub.store.ensureMailbox('rev-a', 'reviewer')
    hub.attachments.set('at_1', { attachmentId: 'at_1', mailbox: 'rev-a', client: 'claude-code', attachedAt: '', leaseUntil: '' })
    const res = await send('/messages', notice, { ...agent, 'x-hub-attachment': 'at_1' })
    assert.equal(res.status, 201)
    const m = (await res.json()) as Message
    assert.deepEqual(m.from, { type: 'mailbox', id: 'rev-a', role: 'reviewer' })

    const fwd = { to: { type: 'topic', id: 'user.message' } }
    assert.equal((await send(`/messages/${m.id}/forward`, fwd, agent)).status, 403)
    assert.equal((await send(`/messages/${m.id}/forward`, fwd, human)).status, 201)
    assert.equal((await send(`/messages/${m.id}/forward`, fwd, { ...agent, 'x-hub-attachment': 'at_1' })).status, 201)
  })

  it('HUB_TOKEN can still attach, read, post Events and PUT /indexes; a wrong token is still 401', async () => {
    const { send, app } = setup(USER)
    const at = await send('/mailboxes/mb-a/attach', { client: 'claude-code' }, agent)
    assert.equal(at.status, 200)
    assert.equal((await app.request('/messages', { headers: agent })).status, 200)
    assert.equal((await send('/events', stopEvent, { ...agent, 'x-hub-mailbox': 'leader' })).status, 200)
    const idx = await send('/indexes', { project: 'C:\\w', source: 'docs/roadmap.md', items: [], phases: [], closed: [] }, agent, 'PUT')
    assert.notEqual(idx.status, 401)
    assert.notEqual(idx.status, 403)
    assert.equal((await app.request('/messages', { headers: { authorization: 'Bearer nope' } })).status, 401)
  })

  it('the cookie and ?token= come from the user token only', async () => {
    const { app, send } = setup(USER)
    assert.equal((await app.request(`/?token=${TOKEN}`)).status, 401, 'HUB_TOKEN no longer opens the UI')
    const res = await app.request(`/?token=${USER}`)
    assert.equal(res.status, 302)
    const set = res.headers.get('set-cookie') ?? ''
    assert.match(set, new RegExp(`^${COOKIE_NAME}=`))
    const cookie = set.split(';')[0]!

    const post = await app.request('/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: 'http://localhost' },
      body: JSON.stringify(notice),
    })
    assert.equal(post.status, 201)
    assert.deepEqual(((await post.json()) as Message).from, { type: 'user', id: 'browser', role: null })
    void send
  })

  it('a cookie computed from HUB_TOKEN is refused', async () => {
    const plain = setup(undefined)
    const forged = ((await plain.app.request(`/?token=${TOKEN}`)).headers.get('set-cookie') ?? '').split(';')[0]!
    const { app } = setup(USER)
    assert.equal((await app.request('/messages', { headers: { cookie: forged } })).status, 401)
  })
})

describe('HUB_USER_TOKEN not set', () => {
  it('HUB_TOKEN stays the human as before: user:cli without an Attachment, the cookie from ?token=', async () => {
    const { app, send } = setup(undefined)
    const res = await send('/messages', notice, agent)
    assert.equal(res.status, 201)
    assert.deepEqual(((await res.json()) as Message).from, { type: 'user', id: 'cli', role: null })
    assert.equal((await app.request(`/?token=${TOKEN}`)).status, 302)
    assert.equal((await app.request(`/?token=${USER}`)).status, 401)
  })
})

describe('start-up rules', () => {
  it('equal or short user tokens stop the start; unset is fine and warns', () => {
    assert.equal(userTokenProblem(TOKEN, undefined), null)
    assert.equal(userTokenProblem(TOKEN, ''), null)
    assert.equal(userTokenProblem(TOKEN, USER), null)
    assert.match(userTokenProblem(TOKEN, TOKEN) ?? '', /same as HUB_TOKEN/)
    assert.match(userTokenProblem(TOKEN, 'short') ?? '', /16 characters/)
    assert.match(USER_TOKEN_NOT_SET_WARNING, /any holder of HUB_TOKEN/)
  })

  it('the Hub prints the UI URL with HUB_TOKEN only when there is no user token, and never the user token', () => {
    assert.equal(uiLine('127.0.0.1', 7777, TOKEN, undefined), `[hub] UI: http://127.0.0.1:7777/?token=${TOKEN}`)
    const line = uiLine('127.0.0.1', 7777, TOKEN, USER)
    assert.ok(!line.includes(TOKEN) && !line.includes(USER))
  })
})

// main.ts is where HUB_USER_TOKEN is read and handed to the app, so run the real entry point once (C207)
describe('the Hub process', () => {
  const ROOT = fileURLToPath(new URL('../..', import.meta.url))

  function start(extra: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'hub-ut-'))
    const port = 20000 + Math.floor(Math.random() * 20000)
    const env = { ...childEnv(), HUB_PORT: String(port), HUB_DATA_DIR: dir, HUB_LOG_FILE: join(dir, 'hub.log'), HUB_TOKEN: TOKEN, HUB_USER_TOKEN: '', ...extra }
    const child = spawn(process.execPath, [...tsNodeArgs(), 'src/hub/main.ts'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d.toString() })
    child.stderr.on('data', (d: Buffer) => { out += d.toString() })
    const ready = new Promise<void>((resolve, reject) => {
      const t = setInterval(() => { if (out.includes('listening on')) { clearInterval(t); resolve() } }, 50)
      child.on('exit', () => { clearInterval(t); reject(new Error('the Hub exited: ' + out)) })
    })
    ready.catch(() => {}) // a start that is meant to stop is never awaited
    return { child, port, ready, output: () => out, dir }
  }

  it('with HUB_USER_TOKEN set, HUB_TOKEN alone cannot send as the human, and neither token is printed', async () => {
    const h = start({ HUB_USER_TOKEN: USER })
    try {
      await h.ready
      const url = `http://127.0.0.1:${h.port}`
      const hdr = (t: string) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json' })
      const body = JSON.stringify(notice)
      assert.equal((await fetch(`${url}/messages`, { method: 'POST', headers: hdr(TOKEN), body })).status, 403)
      assert.equal((await fetch(`${url}/messages`, { method: 'POST', headers: hdr(USER), body })).status, 201)
      assert.equal((await fetch(`${url}/?token=${TOKEN}`, { redirect: 'manual' })).status, 401)
      assert.equal((await fetch(`${url}/?token=${USER}`, { redirect: 'manual' })).status, 302)
      assert.ok(!h.output().includes(USER) && !h.output().includes(TOKEN), 'the start-up output holds no token')
      assert.ok(!readFileSync(join(h.dir, 'hub.log'), 'utf8').includes(USER), 'the log holds no user token')
    } finally {
      h.child.kill()
    }
  })

  it('without it HUB_TOKEN sends as before and the start says so; equal tokens stop the start', async () => {
    const h = start({})
    try {
      await h.ready
      const r = await fetch(`http://127.0.0.1:${h.port}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(notice) })
      assert.equal(r.status, 201)
      assert.match(h.output(), /HUB_USER_TOKEN is not set/)
    } finally {
      h.child.kill()
    }
    const same = start({ HUB_USER_TOKEN: TOKEN })
    const code = await new Promise<number | null>((resolve) => same.child.on('exit', resolve))
    assert.equal(code, 1)
    assert.match(same.output(), /same as HUB_TOKEN/)
  })
})
