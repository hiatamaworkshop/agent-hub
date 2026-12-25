import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeArgs } from './agent.js'
import { claudeCommand, hookWarning, spawnArgs } from './checks.js'
import { hookState, hookTemplate, runHooks, writeMissingHooks } from './hooks.js'
import { envSetting, hubRolesFile, ROOT } from './env.js'
import { parse } from './options.js'
import { commandLine, quoteForPlatform } from './quote.js'
import { serve, type ServerType } from '@hono/node-server'
import { createApp } from '../hub/app.js'
import { Hub } from '../hub/hub.js'
import { Store } from '../hub/store.js'
import { hooksForStart, noTokenOutcome, printUiUrl, uiFragment, uiUrl } from './team.js'
import { sessionEnv, userTokenUiLine, withoutUserToken, withUserToken } from './session-env.js'
import { detectOpener, launchFor, withoutTokenInTmuxServer, wtSeparatorError } from './tabs.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'agent-hub-team-'))

test('options: roles split on commas, defaults, and errors', () => {
  const p = parse(['--roles', 'leader,deployer', '--roles', 'reviewer', '--project', 'x'])
  assert.equal(p.command, 'team')
  assert.deepEqual(p.roles, ['leader', 'deployer', 'reviewer'])
  assert.equal(p.attachTimeoutSec, 60)
  assert.equal(p.tabs, undefined)
  const a = parse(['agent', '--role', 'deployer', '--from-team', '--permission-mode', 'default'])
  assert.equal(a.command, 'agent')
  assert.equal(a.fromTeam, true)
  assert.equal(a.permissionMode, 'default')
  assert.throws(() => parse(['agent']), /--role/)
  assert.throws(() => parse(['--tabs', 'konsole']), /--tabs/)
  assert.throws(() => parse(['--attach-timeout', '0']), /attach-timeout/)
  assert.throws(() => parse(['start']), /Unknown command/)
})

test('env: environment wins over .env, and roles file paths resolve from the root', () => {
  const root = tmp()
  writeFileSync(join(root, '.env'), 'HUB_PORT=8000\nHUB_TOKEN="abc"\r\nHUB_PORT=9000\nHUB_ROLES_FILE=conf/roles.json\n')
  assert.equal(envSetting('HUB_PORT', '7777', root, {}), '9000')
  assert.equal(envSetting('HUB_TOKEN', '', root, {}), 'abc')
  assert.equal(envSetting('HUB_PORT', '7777', root, { HUB_PORT: '1234' }), '1234')
  assert.equal(envSetting('MISSING', 'd', root, {}), 'd')
  assert.equal(hubRolesFile(root, {}), join(root, 'conf', 'roles.json'))
  assert.equal(hubRolesFile(tmp(), {}).endsWith('roles.json'), true)
})

test('quote: each shell reads one argument back', () => {
  assert.equal(quoteForPlatform('plain/path.ts', 'posix'), 'plain/path.ts')
  assert.equal(quoteForPlatform("it's here", 'posix'), `'it'\\''s here'`)
  assert.equal(quoteForPlatform("C:\\a b\\it's", 'powershell'), `'C:\\a b\\it''s'`)
  assert.equal(quoteForPlatform('C:\\Program Files\\x\\', 'win32'), '"C:\\Program Files\\x\\\\"')
  assert.equal(quoteForPlatform('C:\\x\\node.exe', 'win32'), 'C:\\x\\node.exe')
  assert.equal(commandLine('/srv/hub', ['node', 'a b'], 'linux'), "cd /srv/hub && node 'a b'")
  assert.equal(commandLine('C:\\hub dir', ['C:\\n\\node.exe', '--role', 'x'], 'win32'), "Set-Location 'C:\\hub dir'; & C:\\n\\node.exe --role x")
})

test('tabs: the opener per platform, falling back to print', () => {
  const has = (...names: string[]) => (n: string) => names.includes(n)
  assert.equal(detectOpener('win32', {}, has('wt.exe')), 'wt')
  assert.equal(detectOpener('win32', {}, has()), 'window')
  assert.equal(detectOpener('darwin', {}, has()), 'terminal')
  assert.equal(detectOpener('darwin', { TMUX: '/tmp/x' }, has('tmux')), 'tmux')
  assert.equal(detectOpener('linux', {}, has('tmux')), 'tmux')
  assert.equal(detectOpener('linux', {}, has()), 'print')
  assert.equal(detectOpener('linux', { TMUX: '/tmp/x' }, has()), 'print')
})

test('tabs: the command that opens each kind of tab', () => {
  const argv = ['/usr/bin/node', '--import', 'tsx', '/hub/src/team/main.ts', 'agent', '--role', 'leader']
  assert.deepEqual(launchFor('wt', 'hub.leader', 'C:\\hub', argv).args.slice(0, 7), ['-w', 'agent-hub', 'new-tab', '--title', 'hub.leader', '-d', 'C:\\hub'])
  const win = launchFor('window', 'hub.leader', 'C:\\my hub', ['C:\\node.exe', 'x'])
  assert.equal(win.verbatim, true)
  assert.deepEqual(win.args, ['/d', '/s', '/c', '"start "hub.leader" /D "C:\\my hub" C:\\node.exe x"'])
  const mac = launchFor('terminal', 'hub.leader', '/Users/a/my hub', argv)
  assert.equal(mac.file, 'osascript')
  assert.match(mac.args[1]!, /^tell application "Terminal" to do script ".*cd '\/Users\/a\/my hub' && \/usr\/bin\/node --import tsx/)
  assert.deepEqual(launchFor('tmux', 't', '/hub', ['node', 'x'], { insideTmux: true }).args, ['new-window', '-n', 't', '-c', '/hub', 'node x'])
  assert.deepEqual(launchFor('tmux', 't', '/hub', ['node'], {}).args.slice(0, 4), ['new-session', '-d', '-s', 'agent-hub'])
  assert.deepEqual(launchFor('tmux', 't', '/hub', ['node'], { tmuxSessionExists: true }).args.slice(0, 4), ['new-window', '-d', '-t', 'agent-hub:'])
})

test('claude: claude.exe before claude.cmd on Windows, and a .cmd goes through cmd.exe', () => {
  const a = tmp()
  const b = tmp()
  writeFileSync(join(a, 'claude.cmd'), '')
  writeFileSync(join(b, 'claude.exe'), '')
  const sep = process.platform === 'win32' ? ';' : ':'
  assert.deepEqual(claudeCommand('win32', { PATH: [a, b].join(sep) }), { file: join(b, 'claude.exe'), viaCmd: false })
  assert.deepEqual(claudeCommand('win32', { PATH: a }), { file: join(a, 'claude.cmd'), viaCmd: true })
  assert.deepEqual(claudeCommand('linux', { PATH: b }), { file: 'claude', viaCmd: false })
  const s = spawnArgs({ file: 'C:\\n v\\claude.cmd', viaCmd: true }, ['--version', 'a b'])
  assert.deepEqual(s, { file: '"C:\\n v\\claude.cmd" --version "a b"', args: [], shell: true })
})

test('agent: claude arguments, with haiku for the deployer and --add-dir last', () => {
  const root = tmp()
  mkdirSync(join(root, 'tools', 'dev', 'roles'), { recursive: true })
  writeFileSync(join(root, 'tools', 'dev', 'roles', 'leader.md'), '')
  const leader = claudeArgs({ role: 'leader', projectDir: root, permissionMode: 'default' }, root, 'mcp.json', 'files')
  assert.deepEqual(leader, ['--mcp-config', 'mcp.json', '--dangerously-load-development-channels', 'server:agent-hub',
    '--append-system-prompt-file', join(root, 'tools', 'dev', 'roles', 'leader.md'), '--permission-mode', 'default', '--add-dir', 'files'])
  const deployer = claudeArgs({ role: 'deployer', projectDir: root }, root, 'mcp.json', 'files')
  assert.deepEqual(deployer.slice(4), ['--model', 'haiku', '--add-dir', 'files'])
})

test('hook warning: none, some events missing, a script that does not exist, and all set (C69)', () => {
  const home = tmp()
  const project = tmp()
  assert.match(hookWarning(project, ROOT, home)!, /No Hub hook settings found.*hooks --project .* --write/)
  mkdirSync(join(project, '.claude'))
  const local = join(project, '.claude', 'settings.local.json')
  writeFileSync(local, '{"hooks":{"Stop":[{"hooks":[{"type":"http","url":"http://127.0.0.1:7777/events/claude-code"}]}]}}')
  const partial = hookWarning(project, ROOT, home)!
  assert.match(partial, /Hub hooks missing for .*SessionStart/)
  assert.doesNotMatch(partial, /missing for Stop,/)
  writeFileSync(local, '{"hooks":{"Notification":[{"hooks":[{"type":"http","url":"http://127.0.0.1:7777/events"}]}]}}')
  assert.doesNotMatch(hookWarning(project, ROOT, home)!, /Notification/)
  writeFileSync(local, '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node","args":["${CLAUDE_PROJECT_DIR}/tools/hooks/post-event.mjs"]}]}]}}')
  assert.match(hookWarning(project, ROOT, home)!, /post-event\.mjs, which does not exist here/)
  rmSync(local)
  mkdirSync(join(home, '.claude'))
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(hookTemplate(ROOT, '7777')))
  assert.equal(hookWarning(project, ROOT, home), null)
})

test('hooks: the template points at agent-hub by absolute path, and --write adds only what is missing (C69)', () => {
  const t = hookTemplate(ROOT, '7795')
  const text = JSON.stringify(t)
  assert.ok(!text.includes('${CLAUDE_PROJECT_DIR}'))
  assert.ok(text.includes(`${ROOT.replace(/\\/g, '/')}/tools/hooks/post-event.mjs`))
  assert.ok(text.includes('127.0.0.1:7795') && !text.includes(':7777'))
  const home = tmp()
  const project = tmp()
  mkdirSync(join(project, '.claude'))
  const local = join(project, '.claude', 'settings.local.json')
  const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: [`${ROOT}/tools/hooks/post-event.mjs`] }] }] }, permissions: { allow: ['Bash(ls)'] } }
  writeFileSync(local, JSON.stringify(mine))
  const log = console.log
  console.log = () => {}
  try {
    assert.equal(runHooks(project, ROOT, false, home), 1)
    assert.deepEqual(JSON.parse(readFileSync(local, 'utf8')), mine)
    assert.equal(runHooks(project, ROOT, true, home), 0)
    const after = JSON.parse(readFileSync(local, 'utf8')) as { hooks: Record<string, unknown[]>; permissions: unknown }
    assert.deepEqual(after.permissions, mine.permissions)
    assert.deepEqual(after.hooks.Stop, mine.hooks.Stop)
    assert.deepEqual(Object.keys(after.hooks).sort(), Object.keys(t.hooks!).sort())
    assert.deepEqual(JSON.parse(readFileSync(`${local}.bak`, 'utf8')), mine)
    assert.equal(runHooks(project, ROOT, true, home), 0)
  } finally {
    console.log = log
  }
})

test('hooks: a project set before the session-restore group existed gets only that group, not a second post-event group (C129)', () => {
  const home = tmp()
  const project = tmp()
  mkdirSync(join(project, '.claude'))
  const local = join(project, '.claude', 'settings.local.json')
  // what an install from before C129 wrote: every event, with SessionStart holding the post-event group only
  const old = hookTemplate(ROOT, '7777')
  old.hooks!.SessionStart = [old.hooks!.SessionStart![0]!]
  writeFileSync(local, JSON.stringify(old))
  const st = hookState(project, hookTemplate(ROOT, '7777'), home)
  assert.deepEqual(st.missing, ['SessionStart'])
  assert.equal(st.missingGroups.length, 1)
  assert.match(JSON.stringify(st.missingGroups[0]!.group), /session-restore\.mjs/)
  assert.equal(writeMissingHooks(project, ROOT, home).kind, 'added')
  const after = JSON.parse(readFileSync(local, 'utf8')) as { hooks: { SessionStart: unknown[] } }
  assert.equal(after.hooks.SessionStart.length, 2)
  assert.equal(hookState(project, hookTemplate(ROOT, '7777'), home).missing.length, 0)
  assert.equal(writeMissingHooks(project, ROOT, home).kind, 'set')
})

// Finding 4: each template group is judged by its own script, so a restore-only SessionStart does not count as the post-event group
test('hooks: a SessionStart with only the session-restore group reports the post-event group missing, and --write adds it (C129)', () => {
  const home = tmp()
  const project = tmp()
  mkdirSync(join(project, '.claude'))
  const local = join(project, '.claude', 'settings.local.json')
  const only = hookTemplate(ROOT, '7777')
  only.hooks!.SessionStart = [only.hooks!.SessionStart![1]!] // the session-restore group alone
  writeFileSync(local, JSON.stringify(only))
  const st = hookState(project, hookTemplate(ROOT, '7777'), home)
  assert.deepEqual(st.missing, ['SessionStart'])
  assert.equal(st.missingGroups.length, 1)
  assert.match(JSON.stringify(st.missingGroups[0]!.group), /post-event\.mjs/)
  assert.doesNotMatch(JSON.stringify(st.missingGroups[0]!.group), /session-restore/)
  assert.equal(writeMissingHooks(project, ROOT, home).kind, 'added')
  const after = JSON.parse(readFileSync(local, 'utf8')) as { hooks: { SessionStart: unknown[] } }
  assert.equal(after.hooks.SessionStart.length, 2)
  assert.equal(hookState(project, hookTemplate(ROOT, '7777'), home).missing.length, 0)
})

test('wt: an argument with ; is refused because wt would split the command there', () => {
  assert.equal(wtSeparatorError(['agent-hub', 'C:\work\a', 'node', '--role', 'leader']), null)
  assert.match(wtSeparatorError(['t', 'C:\work\a;b', 'node']) ?? '', /a;b/)
})

test('uiUrl: the project goes in the fragment, normalized like the page and URL-encoded (C72)', () => {
  assert.equal(uiUrl('http://127.0.0.1:7777', 'tok', 'C:\\Users\\a\\my hub\\'),'http://127.0.0.1:7777/?token=tok#project=c%3A%2Fusers%2Fa%2Fmy%20hub')
  assert.equal(uiUrl('http://127.0.0.1:7777', 'tok', '/home/a/x"<b>'), 'http://127.0.0.1:7777/?token=tok#project=%2Fhome%2Fa%2Fx%22%3Cb%3E')
})

test('options: --no-hooks is off by default and on when given (C111)', () => {
  assert.equal(parse(['--roles', 'leader']).noHooks, false)
  assert.equal(parse(['--roles', 'leader', '--no-hooks']).noHooks, true)
})

test('team start hooks: the missing ones are written like --write, a backup is kept, a set project is not touched (C111)', () => {
  const home = tmp()
  const project = tmp()
  const local = join(project, '.claude', 'settings.local.json')
  const template = Object.keys(hookTemplate(ROOT, envSetting('HUB_PORT', '7777', ROOT)).hooks ?? {}).sort()

  // a project with no hook settings: written, no backup (there was no file), the summary says so and no warning is left
  const first = hooksForStart(project, ROOT, false, home)
  assert.deepEqual(first.warnings, [])
  assert.equal(first.infos.length, 1)
  assert.match(first.infos[0]!, /Hub hooks written to .*settings\.local\.json/)
  assert.ok(!first.infos[0]!.includes('previous file'))
  assert.equal(existsSync(`${local}.bak`), false)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(local, 'utf8')).hooks).sort(), template)

  // the same start again: the hooks are set, so the file is not touched at all
  const before = readFileSync(local, 'utf8')
  assert.deepEqual(hooksForStart(project, ROOT, false, home), { infos: [], warnings: [] })
  assert.equal(readFileSync(local, 'utf8'), before)

  // a project with its own settings: those stay, and a backup of the previous file is kept
  const other = tmp()
  mkdirSync(join(other, '.claude'))
  const otherLocal = join(other, '.claude', 'settings.local.json')
  const mine = { permissions: { allow: ['Bash(ls)'] } }
  writeFileSync(otherLocal, JSON.stringify(mine))
  const kept = hooksForStart(other, ROOT, false, home)
  assert.deepEqual(kept.warnings, [])
  assert.match(kept.infos[0]!, /previous file is .*settings\.local\.json\.bak/)
  assert.deepEqual(JSON.parse(readFileSync(`${otherLocal}.bak`, 'utf8')), mine)
  const after = JSON.parse(readFileSync(otherLocal, 'utf8')) as { permissions: unknown; hooks: Record<string, unknown> }
  assert.deepEqual(after.permissions, mine.permissions)
  assert.deepEqual(Object.keys(after.hooks).sort(), template)
})

test('team start hooks: --no-hooks only warns and writes nothing; a file that is not JSON is not touched and the start goes on (C111)', () => {
  const home = tmp()
  const project = tmp()
  const off = hooksForStart(project, ROOT, true, home)
  assert.deepEqual(off.infos, [])
  assert.match(off.warnings[0]!, /No Hub hook settings found.*hooks --project .* --write/)
  assert.equal(existsSync(join(project, '.claude', 'settings.local.json')), false)

  const broken = tmp()
  mkdirSync(join(broken, '.claude'))
  const brokenLocal = join(broken, '.claude', 'settings.local.json')
  writeFileSync(brokenLocal, '{ not json')
  const failed = hooksForStart(broken, ROOT, false, home)
  assert.deepEqual(failed.infos, [])
  assert.match(failed.warnings[0]!, /Could not write the Hub hooks: .*is not valid JSON, so it was not changed\. The start goes on/)
  assert.equal(readFileSync(brokenLocal, 'utf8'), '{ not json')
  assert.equal(existsSync(`${brokenLocal}.bak`), false)
})

test('noTokenOutcome: without a token the print opener is printed and a tab opener is started (C100, C115)', () => {
  assert.equal(noTokenOutcome('print'), 'printed')
  for (const opener of ['wt', 'window', 'terminal', 'tmux']) assert.equal(noTokenOutcome(opener), 'started')
})

test('a session\'s environment never has HUB_USER_TOKEN, and the UI line for a user-token Hub has no token (C207)', () => {
  const env = sessionEnv({ PATH: 'p', HUB_USER_TOKEN: 'human-secret', HUB_TOKEN: 'old' }, { HUB_TOKEN: 'agent', HUB_ROLE: 'leader' })
  assert.equal(env.HUB_USER_TOKEN, undefined)
  assert.equal(env.HUB_TOKEN, 'agent')
  assert.equal(env.PATH, 'p')
  assert.equal(withoutUserToken({ HUB_USER_TOKEN: 'x', A: '1' }).HUB_USER_TOKEN, undefined)
  // Windows finds the variable by any case of its name (C211)
  assert.deepEqual(withoutUserToken({ hub_user_token: 'x', Hub_User_Token: 'y', A: '1' }), { A: '1' })
  const line = userTokenUiLine('http://127.0.0.1:7777', 'C:\\w', uiFragment('C:\\w'))
  assert.match(line, /HUB_USER_TOKEN/)
  assert.ok(!line.includes('?token=agent') && !/token=[A-Za-z0-9]{8,}/.test(line))
})

test('printUiUrl: against a Hub with a user token it prints no token, against one without it prints the old URL (C207)', async () => {
  const TOKEN = 'agent-token-0123456789'
  const lines: string[] = []
  const orig = console.log
  for (const userToken of ['human-token-0123456789', undefined]) {
    const app = createApp({ hub: new Hub(new Store()), token: TOKEN, ...(userToken ? { userToken } : {}), uiHtml: async () => '<html></html>' })
    const server = await new Promise<ServerType>((resolve) => { const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(s)) })
    const port = (server.address() as { port: number }).port
    lines.length = 0
    console.log = (...a: unknown[]) => { lines.push(a.join(' ')) }
    try { await printUiUrl(`http://127.0.0.1:${port}`, TOKEN, 'C:\\w') } finally { console.log = orig }
    server.close()
    const out = lines.join('\n')
    if (userToken) {
      assert.ok(!out.includes(TOKEN) && !out.includes('?token=' + TOKEN), out)
      assert.match(out, /HUB_USER_TOKEN/)
    } else {
      assert.match(out, new RegExp(`/\\?token=${TOKEN}#project=`))
    }
  }
})

test('withUserToken: the variable exists only while the Hub\'s tab is opened, and is gone after, even on a throw (C210)', () => {
  delete process.env.HUB_USER_TOKEN
  let seen: string | undefined
  assert.equal(withUserToken('human-secret', () => { seen = process.env.HUB_USER_TOKEN; return 'opened' }), 'opened')
  assert.equal(seen, 'human-secret')
  assert.equal(process.env.HUB_USER_TOKEN, undefined)
  assert.throws(() => withUserToken('human-secret', () => { throw new Error('no tab') }), /no tab/)
  assert.equal(process.env.HUB_USER_TOKEN, undefined)
  withUserToken(undefined, () => { seen = process.env.HUB_USER_TOKEN })
  assert.equal(seen, undefined)
})

test('withoutTokenInTmuxServer: a token the Hub\'s tab put in the tmux server is removed, also on a throw; one that was there before stays (C211)', () => {
  const fake = (inServer: boolean) => {
    const s = { inServer, removed: 0 }
    const tmux = (args: string[]): number => {
      if (args[0] === 'show-environment') return s.inServer ? 0 : 1
      assert.deepEqual(args, ['set-environment', '-gu', 'HUB_USER_TOKEN'])
      s.inServer = false
      s.removed++
      return 0
    }
    return { s, tmux }
  }
  const fresh = fake(false)
  assert.equal(withoutTokenInTmuxServer(fresh.tmux, () => { fresh.s.inServer = true; return 'opened' }), 'opened')
  assert.deepEqual(fresh.s, { inServer: false, removed: 1 })
  assert.throws(() => withoutTokenInTmuxServer(fresh.tmux, () => { fresh.s.inServer = true; throw new Error('no tab') }), /no tab/)
  assert.equal(fresh.s.inServer, false)
  const running = fake(false)
  withoutTokenInTmuxServer(running.tmux, () => undefined)
  assert.equal(running.s.removed, 0)
  const users = fake(true)
  withoutTokenInTmuxServer(users.tmux, () => undefined)
  assert.deepEqual(users.s, { inServer: true, removed: 0 })
})

test('printUiUrl: a Hub not using the user token that this terminal has gets one warning; a Hub using it, or no token here, none (C210)', async () => {
  const TOKEN = 'agent-token-0123456789'
  const origLog = console.log
  const origWarn = console.warn
  const run = async (hubUserToken: string | undefined, here: boolean): Promise<string[]> => {
    const app = createApp({ hub: new Hub(new Store()), token: TOKEN, ...(hubUserToken ? { userToken: hubUserToken } : {}), uiHtml: async () => '<html></html>' })
    const server = await new Promise<ServerType>((resolve) => { const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(s)) })
    const warnings: string[] = []
    console.log = () => {}
    console.warn = (...a: unknown[]) => { warnings.push(a.join(' ')) }
    try { await printUiUrl(`http://127.0.0.1:${(server.address() as { port: number }).port}`, TOKEN, 'C:\\w', false, here) } finally { console.log = origLog; console.warn = origWarn }
    server.close()
    return warnings
  }
  const unused = await run(undefined, true)
  assert.equal(unused.length, 1)
  assert.match(unused[0]!, /HUB_USER_TOKEN is set in this terminal, but the Hub is not using it/)
  assert.deepEqual(await run('human-token-0123456789', true), [])
  assert.deepEqual(await run(undefined, false), [])
})
