import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BACKGROUND_MAX_MINUTES, EVENT_LABEL, NONE, STALE_HANDED_HOURS, absentTargets, addTally, eventDetailOf, humanTurnOf,
  itemRequestOf, itemsOf, lastSeenOf, needsOf, outgoingTargets, projectKeyOf, reflectedOf, runningOf, sectionsOf, staleEvent, staleHandedHours, stateOf, summaryOf, toSortOf,
} from './card-state.js'
import type { CardContext } from './card-state.js'
import { normalizeProjectPath } from './types.js'
import { readFileSync } from 'node:fs'

// The cases come from the scenes of tools/dev/ui-check.mjs. Each test names the scene (in English) and the card text it
// expects. The derivation takes the clock as `now`, so the time boundaries are passed in directly.
const T0 = Date.parse('2026-11-10T10:00:00.000Z')
const at = (minutes: number) => new Date(T0 + minutes * 60000).toISOString()
const NOW = T0 + 10 * 60000 // ten minutes after T0

// A Mailbox as the Hub describes it. Attached by session s1 at minute -60, unless an attachment is given
// The default Attachment is a claude-code one (C179: the unread rule depends on the client; the Hub always sends one)
function mb(backlog: Record<string, unknown> = {}, attachment: unknown = { id: 'a1', sessionId: 's1', attachedAt: at(-60), client: 'claude-code' }) {
  return {
    name: 'demo.leader',
    attachment,
    backlog: {
      unread: { count: 0, oldestAt: null },
      awaitingReply: { count: 0, oldestAt: null },
      outgoing: { count: 0, oldestAt: null, to: [] },
      lastHanded: null,
      ...backlog,
    },
  }
}

// An Event of this Mailbox, from session s1 unless given
function ev(kind: string, ts: string, extra: Record<string, unknown> = {}) {
  return { id: `e_${kind}_${ts}`, kind, ts, sessionId: 's1', mailbox: 'demo.leader', ...extra }
}

function ctx(over: Partial<CardContext> = {}): CardContext {
  return {
    now: NOW,
    hubStartedAt: null,
    readRetentionHours: null,
    mailboxes: [],
    lastEvent: null,
    lastTurnEnd: null,
    messageOf: () => null,
    ...over,
  }
}

// A request to the person, as the Hub counts it in outgoing.to
const toPerson = { type: 'user', id: 'browser', count: 1, oldestAt: at(0), oldestSeq: 5 }

// C183: a session that sent no Events, and whose hand-over was answered, is Idle; an open request is still Working? (a guess)
describe('stateOf: a session with no Events (C183)', () => {
  it('Idle, not Working?: a handed Message that is not open, nothing unread and no Events', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: false } })
    assert.deepEqual(stateOf(m, ctx()), { key: 'idle', since: null })
  })

  it('an open request still reads Working? (the guess), as before', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: true } })
    assert.deepEqual(stateOf(m, ctx({ messageOf: () => null })), { key: 'working', since: at(-1), guess: true, detail: '' })
  })

  it('a Mailbox with Events keeps the window rule: a hand-over that is not open still reads Working, and it is not a guess', () => {
    const start = ev('session.start', at(-5))
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: false } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: start })), { key: 'working', since: at(-1), guess: false, detail: '' })
  })

  it('with a turn end from hooks, a hand-over after it is Working, and one before it is Idle, whatever open says', () => {
    const end = ev('turn.end', at(-5))
    assert.equal(stateOf(mb({ lastHanded: { ts: at(-1), seq: 7, open: false } }), ctx({ lastEvent: end, lastTurnEnd: end })).key, 'working')
    assert.equal(stateOf(mb({ lastHanded: { ts: at(-9), seq: 7, open: false } }), ctx({ lastEvent: end, lastTurnEnd: end })).key, 'idle')
  })

  // The Mailbox's newest turn end is from an earlier Attachment (s0, minute -50). A client with no session_id attaches at minute -20
  // (no Events of its own), gets a request at -1 and replies. Its Events are none, so the earlier turn end must not hold it Working
  const oldEnd = ev('turn.end', at(-50), { sessionId: 's0' })
  const hookless = { id: 'a2', attachedAt: at(-20) }

  it('an earlier Attachment\'s turn end does not hold a session with no Events Working: answered, it is Idle', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: false } }, hookless)
    assert.deepEqual(stateOf(m, ctx({ lastEvent: oldEnd, lastTurnEnd: oldEnd })), { key: 'idle', since: at(-50) })
  })

  it('the same Mailbox with the request still open reads Working? (the guess)', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: true } }, hookless)
    assert.deepEqual(stateOf(m, ctx({ lastEvent: oldEnd, lastTurnEnd: oldEnd })), { key: 'working', since: at(-1), guess: true, detail: '' })
  })

  it('an older Hub that omits open: a fresh hand-over with no Events reads Working? (a missing flag is not an answer)', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7 } })
    assert.deepEqual(stateOf(m, ctx()), { key: 'working', since: at(-1), guess: true, detail: '' })
  })
})

// C187: a notice handed after an open request makes lastHanded not open. A session with no Events then reads the newest open request's
// time (awaitingReply.newestAt): Working? while it is in the window, Stopped, no reply past it, and Stopped for a request from before the
// Hub's start (C142). Sessions with Events keep their rule, and a Hub without newestAt gives the same result as before
describe('stateOf: a session with no Events and a notice handed after an open request (C187)', () => {
  // The request at minute -5 is still open, and a notice at minute -1 was handed after it (open: false)
  const awaiting = (ts: string, seq: number) => ({ count: 1, oldestAt: ts, oldestSeq: seq, newestAt: ts, newestSeq: seq })
  const notice = { ts: at(-1), seq: 8, open: false }

  it('the C191 sequence: an open request, then a notice handed → Working? since the request, the guess', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: notice })
    assert.deepEqual(stateOf(m, ctx({ messageOf: () => null })), { key: 'working', since: at(-5), guess: true, detail: '' })
  })

  it('the same with the request older than the window (12 hours by default) → Stopped, no reply', () => {
    const old = at(-(12 * 60 + 1))
    const m = mb({ awaitingReply: awaiting(old, 7), lastHanded: notice })
    const s = stateOf(m, ctx())
    assert.equal(s.key, 'stopped')
    assert.equal(s.since, old)
  })

  it('the request handed before this Hub started, and in the window → Stopped, Hub restarted after the hand-over (C142)', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: notice })
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0 })), { key: 'stopped', since: at(-5), detail: 'Hub restarted after the hand-over' })
  })

  it('a Hub without newestAt gives the result it gave before C187 (Stopped, since the oldest request)', () => {
    const m = mb({ awaitingReply: { count: 1, oldestAt: at(-5), oldestSeq: 7 }, lastHanded: notice })
    assert.deepEqual(stateOf(m, ctx()), { key: 'stopped', since: at(-5), detail: undefined })
  })

  it('a session with Events keeps its rule: the hand-over after the window is not Working? and nothing is read from newestAt', () => {
    const start = ev('session.start', at(-40))
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: { ts: at(-1), seq: 8, open: false } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: start })), { key: 'working', since: at(-1), guess: false, detail: '' })
  })

  it('the open hand-over itself still reads Working? (the guess) as before, even with a newestAt that is older', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: { ts: at(-1), seq: 8, open: true } })
    assert.deepEqual(stateOf(m, ctx({ messageOf: () => null })), { key: 'working', since: at(-1), guess: true, detail: '' })
  })

  // C193: the session answered a later request R2 (lastHanded open: false) and still owes an earlier one R1 (awaitingReply, at minute -5)
  it('C193: answered R2, still owing R1 inside the window → Working? since R1 (newestAt), the guess', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: { ts: at(-2), seq: 8, open: false } })
    assert.deepEqual(stateOf(m, ctx({ messageOf: () => null })), { key: 'working', since: at(-5), guess: true, detail: '' })
  })

  it('C193: the same with R1 (newestAt) past the window (12 hours by default) → Stopped, no reply', () => {
    const old = at(-(12 * 60 + 1))
    const m = mb({ awaitingReply: awaiting(old, 7), lastHanded: { ts: at(-2), seq: 8, open: false } })
    assert.deepEqual(stateOf(m, ctx()), { key: 'stopped', since: old, detail: undefined })
  })
})

// C179: on the inbox route (a client other than claude-code, which is pushed its Messages), unread Messages are the human's move unless a turn
// is known to be running. The claude-code case keeps S10 (quiet Working). The route is the Attachment's client, as the shim's routeFor decides it
describe('stateOf: unread Messages on the inbox route (C179)', () => {
  const inbox = { id: 'a3', sessionId: 's1', attachedAt: at(-60), client: 'antigravity-client' }
  // A session with no Events on the inbox route: its Attachment has no session_id and no hooks (C183)
  const noEvents = { id: 'a4', attachedAt: at(-60), client: 'antigravity-client' }
  // The request at minute -5 is still open, and a notice at minute -1 was handed after it (open: false), as in C187
  const awaiting = (ts: string, seq: number) => ({ count: 1, oldestAt: ts, oldestSeq: seq, newestAt: ts, newestSeq: seq })
  const notice = { ts: at(-1), seq: 8, open: false }

  it('(a) inbox route: a turn end, then an unread request → Needs you, check inbox (the human tells the client to check its inbox)', () => {
    const end = ev('turn.end', at(-5))
    const m = mb({ unread: { count: 1, oldestAt: at(-2) } }, inbox)
    assert.deepEqual(stateOf(m, ctx({ lastEvent: end, lastTurnEnd: end })), { key: 'you', since: at(-2), detail: 'check inbox' })
  })

  it('(b) inbox route: the same with a session.start Event after the turn end → a turn is running: Working (quiet)', () => {
    const end = ev('turn.end', at(-5))
    const start = ev('session.start', at(-3))
    const m = mb({ unread: { count: 1, oldestAt: at(-2) } }, inbox)
    assert.deepEqual(stateOf(m, ctx({ lastEvent: start, lastTurnEnd: end })), { key: 'working', since: at(-2), quiet: true })
  })

  it('(c) inbox route, no Events: unread only → Needs you, check inbox', () => {
    const m = mb({ unread: { count: 1, oldestAt: at(-2) } }, noEvents)
    assert.deepEqual(stateOf(m, ctx()), { key: 'you', since: at(-2), detail: 'check inbox' })
  })

  it('(d) inbox route, no Events: an open request, a later notice handed (C187) and an unread Message → Working? since the request, not Needs you', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: notice, unread: { count: 1, oldestAt: at(-2) } }, noEvents)
    assert.deepEqual(stateOf(m, ctx({ messageOf: () => null })), { key: 'working', since: at(-5), guess: true, detail: '' })
  })

  it('(d2) the same with the Hub restarted after that request (C142): Stopped stays ahead of unread', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: notice, unread: { count: 1, oldestAt: at(-2) } }, noEvents)
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0 })), { key: 'stopped', since: at(-5), detail: 'Hub restarted after the hand-over' })
  })

  it('(e) claude-code Attachment with unread, no Events: Working (quiet), as before (S10)', () => {
    const claude = { id: 'a5', attachedAt: at(-60), client: 'claude-code' }
    const m = mb({ unread: { count: 1, oldestAt: at(-2) } }, claude)
    assert.deepEqual(stateOf(m, ctx()), { key: 'working', since: at(-2), quiet: true })
  })

  it('an Event of an earlier Attachment does not make a turn running: a session.start from before the attach (s0) → Needs you', () => {
    const oldStart = ev('session.start', at(-50), { sessionId: 's0' })
    const m = mb({ unread: { count: 1, oldestAt: at(-2) } }, { ...inbox, sessionId: 's2', attachedAt: at(-40) })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: oldStart })), { key: 'you', since: at(-2), detail: 'check inbox' })
  })
})

// C194: the two C142 restart checks count a turn end since the Hub's start only when it is this Attachment's. A new Attachment (s2, attached
// at minute 4) that has no Events; the Hub started at minute 0. An earlier Attachment (s0) ended a turn at minute 2, after the start
describe('stateOf: the C142 restart check and a turn end of another Attachment (C194)', () => {
  const RESTART = 'Hub restarted after the hand-over'
  const newAtt = { id: 'a6', sessionId: 's2', attachedAt: at(4), client: 'claude-code' }
  const earlierEnd = ev('turn.end', at(2), { sessionId: 's0' })
  const currentEnd = ev('turn.end', at(6), { sessionId: 's2' })
  const awaiting = (ts: string, seq: number) => ({ count: 1, oldestAt: ts, oldestSeq: seq, newestAt: ts, newestSeq: seq })

  it('the hand-over rule: an earlier Attachment\'s turn end after the start does not hide the restart → Stopped, the restart reason', () => {
    const m = mb({ lastHanded: { ts: at(-5), seq: 7, open: true } }, newAtt)
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0, lastTurnEnd: earlierEnd })), { key: 'stopped', since: at(-5), detail: RESTART })
  })

  it('the hand-over rule: a turn end of the current Attachment after the start keeps the state it had (Working?, the guess)', () => {
    const m = mb({ lastHanded: { ts: at(-5), seq: 7, open: true } }, newAtt)
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0, lastTurnEnd: currentEnd, messageOf: () => null })), { key: 'working', since: at(-5), guess: true, detail: '' })
  })

  it('C187\'s no-Events branch: an earlier Attachment\'s turn end after the start does not hide the restart → Stopped, the restart reason', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: { ts: at(-1), seq: 8, open: false } }, newAtt)
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0, lastTurnEnd: earlierEnd })), { key: 'stopped', since: at(-5), detail: RESTART })
  })

  it('C187\'s no-Events branch: a turn end of the current Attachment after the start keeps the state it had (Working?, the guess)', () => {
    const m = mb({ awaitingReply: awaiting(at(-5), 7), lastHanded: { ts: at(-1), seq: 8, open: false } }, newAtt)
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0, lastTurnEnd: currentEnd, messageOf: () => null })), { key: 'working', since: at(-5), guess: true, detail: '' })
  })
})

// C183: a report to the person that asks for a decision or an action is Needs you, until the person writes to the Mailbox or the Mailbox
// sends a report without such a section. Its body is read by the page (messageOf); a body the page does not hold counts for nothing
describe('stateOf: Needs you from a report (C183)', () => {
  const report = (body: string) => ({ kind: 'reply', from: { type: 'mailbox', id: 'demo.leader' }, body })
  const withReport = (seq = 9, ts = at(-2)) => mb({ lastToUser: { seq, ts } })

  it('Needs you (decision): the report has a NEEDS DECISION section with content', () => {
    const got = stateOf(withReport(), ctx({ messageOf: () => report('RESULT: done\nNEEDS DECISION: pick A or B\nNOTES: -') }))
    assert.deepEqual(got, { key: 'you', since: at(-2), detail: 'decision' })
  })

  it('Needs you (action): NEEDS ACTION, and the Japanese heading 要操作 counts the same', () => {
    assert.deepEqual(stateOf(withReport(), ctx({ messageOf: () => report('NEEDS ACTION: run the migration') })), { key: 'you', since: at(-2), detail: 'action' })
    assert.deepEqual(stateOf(withReport(), ctx({ messageOf: () => report('要操作: 移行を流す') })), { key: 'you', since: at(-2), detail: 'action' })
    assert.deepEqual(stateOf(withReport(), ctx({ messageOf: () => report('要判断: A か B か') })), { key: 'you', since: at(-2), detail: 'decision' })
  })

  it('both sections with content give both details', () => {
    const got = stateOf(withReport(), ctx({ messageOf: () => report('NEEDS DECISION: A\nNEEDS ACTION: run it') }))
    assert.deepEqual(got, { key: 'you', since: at(-2), detail: 'decision, action' })
  })

  it('an empty mark does not count: NEEDS DECISION: -, none, なし, and a heading with no content', () => {
    for (const body of ['NEEDS DECISION: -', 'NEEDS DECISION: none', 'NEEDS DECISION: なし', 'NEEDS ACTION:', 'NEEDS DECISION: -\nNEEDS ACTION: none']) {
      assert.notEqual(stateOf(withReport(), ctx({ messageOf: () => report(body) })).key, 'you', body)
    }
  })

  it('a body without such a section is not Needs you, and nor is a section that is not a decision or an action', () => {
    assert.notEqual(stateOf(withReport(), ctx({ messageOf: () => report('just a status line') })).key, 'you')
    assert.notEqual(stateOf(withReport(), ctx({ messageOf: () => report('NOT VERIFIED: the browser check') })).key, 'you')
  })

  it('ends when the person writes to the Mailbox after the report', () => {
    const c = ctx({ messageOf: () => report('NEEDS DECISION: A'), personWroteAfter: (name, seq) => name === 'demo.leader' && seq === 9 })
    assert.notEqual(stateOf(withReport(), c).key, 'you')
  })

  it('a report that is not held yet counts for nothing; the page fetches it', () => {
    assert.notEqual(stateOf(withReport(), ctx({ messageOf: () => null })).key, 'you')
  })

  it('a Mailbox with no report to the person is unchanged', () => {
    assert.equal(stateOf(mb({}), ctx({ messageOf: () => report('NEEDS DECISION: A') })).key, 'idle')
  })

  // On a reload the page holds the report but not the person's later Messages until the history is read: nothing counts before that
  it('before the history is read (historyReady false) a report is not counted; once it is read it is', () => {
    const c = ctx({ messageOf: () => report('NEEDS DECISION: A') })
    assert.equal(stateOf(withReport(), { ...c, historyReady: false }).key, 'idle')
    assert.equal(stateOf(withReport(), { ...c, historyReady: true }).key, 'you')
    assert.equal(stateOf(withReport(), c).key, 'you') // absent means ready (the command's context)
  })
})

describe('needsOf and sectionsOf: the one heading rule (C183)', () => {
  it('needsOf lists the decision and action sections with content, in that order', () => {
    assert.deepEqual(needsOf('NEEDS ACTION: x\nNEEDS DECISION: y'), ['decide', 'op'])
    assert.deepEqual(needsOf('NEEDS DECISION: -\nNEEDS ACTION: none'), [])
    assert.deepEqual(needsOf('RESULT: ok'), [])
  })

  it('sectionsOf splits at the headings: kind, heading, empty, and the lines; a body without headings is one section', () => {
    const [head, decide, notes] = sectionsOf('intro\nNEEDS DECISION: A\nmore\nNOTES: -')
    assert.deepEqual([head!.kind, head!.heading, head!.empty], ['', false, false])
    assert.deepEqual([decide!.kind, decide!.heading, decide!.empty], ['decide', true, false])
    assert.deepEqual(decide!.lines[0], { pre: '', hd: 'NEEDS DECISION:', rest: ' A' })
    assert.equal(notes!.empty, true)
    const plain = sectionsOf('just text')
    assert.equal(plain.length, 1)
    assert.equal(plain[0]!.heading, false)
  })
})

describe('stateOf: Offline and Idle', () => {
  it('Offline: no session is attached', () => {
    assert.deepEqual(stateOf(mb({}, null), ctx()), { key: 'offline' })
  })

  it('Idle: "both idle" and a turn that ended with nothing pending', () => {
    const end = ev('turn.end', at(0))
    assert.deepEqual(stateOf(mb(), ctx({ lastEvent: end, lastTurnEnd: end })), { key: 'idle', since: at(0) })
  })

  it('Idle with no turn end known: since is null', () => {
    assert.deepEqual(stateOf(mb(), ctx()), { key: 'idle', since: null })
  })

  it('a Hub that sends no backlog gives no state (null)', () => {
    assert.equal(stateOf({ name: 'x', attachment: { id: 'a' }, backlog: { unread: { count: 0 } } }, ctx()), null)
  })
})

describe('stateOf: Needs you', () => {
  it('Needs you (request): leader asked the person through the Hub and ended its turn (C40)', () => {
    const end = ev('turn.end', at(0))
    const m = mb({ outgoing: { count: 1, oldestAt: at(0), to: [toPerson] } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: end, lastTurnEnd: end })), { key: 'you', since: at(0), detail: 'request' })
  })

  it('Needs you (question): leader asked a question in its terminal', () => {
    const q = ev('question', at(-1))
    assert.deepEqual(stateOf(mb(), ctx({ lastEvent: q })), { key: 'you', since: at(-1), detail: 'question' })
  })

  it('Needs you (permission): deployer asked for permission', () => {
    const p = ev('permission', at(-1))
    assert.deepEqual(stateOf(mb(), ctx({ lastEvent: p })), { key: 'you', since: at(-1), detail: 'permission' })
  })

  it('Needs you clears once the permission is granted: the tool runs, so the hand-over reads as Working', () => {
    const approved = ev('permission.resolved', at(-1))
    const m = mb({ lastHanded: { ts: at(-1.5), seq: 3, open: true } })
    const got = stateOf(m, ctx({ lastEvent: approved, messageOf: () => ({ kind: 'request', from: { id: 'role:leader' }, body: 'GOAL: go on' }) }))
    assert.equal(got?.key, 'working')
  })

  it('Needs you (usage limit, press Enter): the automatic resume does not go on', () => {
    const n = ev('notification', at(-1), { payload: { notification_type: 'quota_auto_resume_stale' } })
    assert.deepEqual(stateOf(mb(), ctx({ lastEvent: n })), { key: 'you', since: at(-1), detail: 'usage limit, press Enter' })
  })

  it('Needs you (usage limit, auto-resume off): the automatic resume is disabled', () => {
    const n = ev('notification', at(-1), { detail: 'quota_auto_resume_disabled' })
    assert.deepEqual(stateOf(mb(), ctx({ lastEvent: n })), { key: 'you', since: at(-1), detail: 'usage limit, auto-resume off' })
  })

  it('Needs you (demo.reviewer not connected): leader waits on a reviewer that is not connected (C49)', () => {
    const m = mb({ outgoing: { count: 1, oldestAt: at(0), to: [{ type: 'role', id: 'reviewer', count: 1, oldestAt: at(0), recipients: ['demo.reviewer'] }] } })
    const mailboxes = [{ name: 'demo.reviewer', attachment: null }]
    assert.deepEqual(stateOf(m, ctx({ mailboxes, lastTurnEnd: ev('turn.end', at(0)) })), { key: 'you', since: at(0), detail: 'demo.reviewer not connected' })
  })

  it('Needs you (auditor not connected) while a test runs in the background: the C109 exception does not apply (C49)', () => {
    const end = ev('turn.end', at(0), { running: { count: 1, description: 'npm test' } })
    const m = mb({ outgoing: { count: 1, oldestAt: at(0), to: [{ type: 'role', id: 'auditor', count: 1, oldestAt: at(0), recipients: ['auditor'] }] }, awaitingReply: { count: 1, oldestAt: at(0) } })
    const mailboxes = [{ name: 'auditor', attachment: null }]
    assert.deepEqual(stateOf(m, ctx({ mailboxes, lastTurnEnd: end, lastEvent: end, now: T0 + 5 * 60000 })), { key: 'you', since: at(0), detail: 'auditor not connected' })
  })

  it('a question of an earlier attachment is not counted: another session attached (C41) → Idle', () => {
    const q = ev('question', at(-120), { sessionId: 's-old' })
    assert.deepEqual(stateOf(mb(), ctx({ lastEvent: q })), { key: 'idle', since: null })
  })

  it('a question after the attach counts even with another session_id (after /clear) → Needs you (question)', () => {
    const q = ev('question', at(-30), { sessionId: 's-lead-3' })
    const m = mb({}, { id: 'a1', sessionId: 's-lead', attachedAt: at(-60) })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: q })), { key: 'you', since: at(-30), detail: 'question' })
  })
})

describe('stateOf: Paused', () => {
  it('Paused (usage limit): the stop is checked before Working, because the hand-over is kept after it', () => {
    const fail = ev('turn.failed', at(-1), { payload: { error: 'rate_limit' } })
    const m = mb({ lastHanded: { ts: at(-0.5), seq: 9, open: true } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: fail, messageOf: () => null })), { key: 'paused', since: at(-1), detail: 'usage limit' })
  })

  it('Paused is read from the Hub\'s lastEvent.detail when the Event has left the recent window', () => {
    const fail = ev('turn.failed', at(-1), { detail: 'rate_limit' })
    assert.equal(stateOf(mb(), ctx({ lastEvent: fail }))?.key, 'paused')
  })

  it('Working again after the automatic resume fired: Paused clears and the hand-over reads as Working', () => {
    const fired = ev('notification', at(-0.2), { payload: { notification_type: 'quota_auto_resume_fired' } })
    const m = mb({ lastHanded: { ts: at(-0.1), seq: 10, open: true } })
    assert.equal(stateOf(m, ctx({ lastEvent: fired, messageOf: () => null }))?.key, 'working')
  })
})

describe('stateOf: Working', () => {
  it('Working: a request was handed to deployer (unread, Working); the summary is the first line of the request', () => {
    const end = ev('turn.end', at(-5))
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: true } })
    const message = { kind: 'request', from: { id: 'role:leader' }, body: '\nGOAL: C150 make the derivation testable\nSCOPE: ...' }
    const got = stateOf(m, ctx({ lastEvent: end, lastTurnEnd: end, messageOf: (seq) => (seq === 7 ? message : null) }))
    assert.deepEqual(got, { key: 'working', since: at(-1), guess: false, detail: 'GOAL: C150 make the derivation testable' })
  })

  it('Working as a guess: the session sent no Events, so its turn end is not known', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: true } })
    assert.deepEqual(stateOf(m, ctx()), { key: 'working', since: at(-1), guess: true, detail: '' })
  })

  it('Working (quiet): unread messages alone are the agent\'s move, shown without the signal', () => {
    const m = mb({ unread: { count: 2, oldestAt: at(-2) } })
    assert.deepEqual(stateOf(m, ctx()), { key: 'working', since: at(-2), quiet: true })
  })

  it('Working in the background: a test was run in the background and the turn ended (C43), not Stopped', () => {
    const end = ev('turn.end', at(0), { running: { count: 1, description: 'npm test' } })
    const m = mb({ awaitingReply: { count: 1, oldestAt: at(-1) } })
    assert.deepEqual(stateOf(m, ctx({ lastTurnEnd: end, lastEvent: end, now: T0 + 5 * 60000 })), {
      key: 'working', since: at(0), until: T0 + BACKGROUND_MAX_MINUTES * 60000, detail: 'background: npm test',
    })
  })

  it('Working in the background, boundary: one millisecond before 60 minutes is still Working', () => {
    const end = ev('turn.end', at(0), { running: { count: 1, description: 'npm test' } })
    const m = mb({ awaitingReply: { count: 1, oldestAt: at(-1) } })
    assert.equal(stateOf(m, ctx({ lastTurnEnd: end, now: T0 + BACKGROUND_MAX_MINUTES * 60000 - 1 }))?.key, 'working')
  })

  it('Stopped after 61 minutes in the background: back to Stopped (C43)', () => {
    const end = ev('turn.end', at(0), { running: { count: 1, description: 'npm test' } })
    const m = mb({ awaitingReply: { count: 1, oldestAt: at(-1) } })
    assert.deepEqual(stateOf(m, ctx({ lastTurnEnd: end, lastEvent: end, now: T0 + 61 * 60000 })), { key: 'stopped', since: at(0), detail: undefined })
  })

  it('Working with two background tasks: the detail counts the others (+1)', () => {
    const end = ev('turn.end', at(0), { running: { count: 2, description: 'npm test' } })
    const m = mb({ awaitingReply: { count: 1, oldestAt: at(-1) } })
    assert.equal(stateOf(m, ctx({ lastTurnEnd: end, now: T0 + 5 * 60000 }))?.detail, 'background: npm test (+1)')
  })
})

describe('stateOf: Stopped and Waiting on others', () => {
  it('Stopped, no reply: the turn ended with a request unanswered', () => {
    const end = ev('turn.end', at(0))
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: false }, awaitingReply: { count: 1, oldestAt: at(-1) } })
    assert.deepEqual(stateOf(m, ctx({ lastTurnEnd: end, lastEvent: end })), { key: 'stopped', since: at(0), detail: undefined })
  })

  it('Stopped (auditor not connected): a request unanswered and the auditor not connected (C109)', () => {
    const end = ev('turn.end', at(0))
    const m = mb({ outgoing: { count: 1, oldestAt: at(0), to: [{ type: 'role', id: 'auditor', count: 1, oldestAt: at(0), recipients: ['auditor'] }] }, awaitingReply: { count: 1, oldestAt: at(-1) } })
    const mailboxes = [{ name: 'auditor', attachment: null }]
    assert.deepEqual(stateOf(m, ctx({ mailboxes, lastTurnEnd: end, lastEvent: end })), { key: 'stopped', since: at(0), detail: 'auditor not connected' })
  })

  it('Waiting on others (deployer): leader handed to deployer and ended its turn', () => {
    const end = ev('turn.end', at(0))
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: true }, outgoing: { count: 1, oldestAt: at(0), to: [{ type: 'role', id: 'deployer', count: 1, oldestAt: at(0), recipients: ['demo.deployer'] }] } })
    const mailboxes = [{ name: 'demo.deployer', attachment: { id: 'd' } }]
    assert.deepEqual(stateOf(m, ctx({ mailboxes, lastTurnEnd: end, lastEvent: end })), { key: 'delegated', since: at(0), detail: 'deployer' })
  })

  it('Waiting on others (reviewer) once the reviewer is connected: "reviewer attached"', () => {
    const end = ev('turn.end', at(0))
    const m = mb({ outgoing: { count: 1, oldestAt: at(0), to: [{ type: 'role', id: 'reviewer', count: 1, oldestAt: at(0), recipients: ['demo.reviewer'] }] } })
    const mailboxes = [{ name: 'demo.reviewer', attachment: { id: 'r' } }]
    assert.equal(stateOf(m, ctx({ mailboxes, lastTurnEnd: end }))?.key, 'delegated')
  })

  it('a hand-over from before this Hub started, with no reply and no turn end since: Stopped (C142)', () => {
    const m = mb({ lastHanded: { ts: at(-1), seq: 7, open: true } })
    assert.deepEqual(stateOf(m, ctx({ hubStartedAt: T0, messageOf: () => null })), { key: 'stopped', since: at(-1), detail: 'Hub restarted after the hand-over' })
  })
})

describe('staleHandedHours and the time window of a hand-over', () => {
  it('the window is 12 hours, or the read retention when that is shorter', () => {
    assert.equal(STALE_HANDED_HOURS, 12)
    assert.equal(staleHandedHours(null), 12)
    assert.equal(staleHandedHours(0), 12, '0 means kept')
    assert.equal(staleHandedHours(24), 12)
    assert.equal(staleHandedHours(6), 6)
    assert.equal(staleHandedHours(-1), 12)
  })

  it('a hand-over 8 hours old with no turn end (the ui-check stale fixture): Working with a 24-hour retention, Idle with 6', () => {
    const m = mb({ lastHanded: { ts: new Date(NOW - 8 * 3600000).toISOString(), seq: 1, open: true } })
    assert.equal(stateOf(m, ctx({ readRetentionHours: 24, messageOf: () => null }))?.key, 'working')
    assert.equal(stateOf(m, ctx({ readRetentionHours: 6, messageOf: () => null }))?.key, 'idle')
  })

  it('boundary: 11 hours 59 minutes is still Working, 12 hours is not', () => {
    const handedAt = (hours: number) => mb({ lastHanded: { ts: new Date(NOW - hours * 3600000).toISOString(), seq: 1, open: true } })
    assert.equal(stateOf(handedAt(12 - 1 / 60), ctx({ messageOf: () => null }))?.key, 'working')
    assert.equal(stateOf(handedAt(12), ctx({ messageOf: () => null }))?.key, 'idle')
  })
})

describe('humanTurnOf, tallies and helpers', () => {
  it('humanTurnOf counts the question and the request to the person, with the reasons', () => {
    const q = ev('question', at(-1))
    const m = mb({ outgoing: { count: 1, oldestAt: at(-2), to: [{ type: 'user', id: 'browser', count: 1, oldestAt: at(-2), oldestSeq: 4 }] } })
    const got = humanTurnOf(m, ctx({ lastEvent: q }))
    assert.equal(got.count, 2)
    assert.equal(got.oldestAt, at(-2), 'the oldest of the two is kept')
    assert.equal(got.oldestSeq, 4)
    assert.equal(got.detail, `${EVENT_LABEL.question}, request`)
  })

  it('addTally keeps the oldest place to jump to, and NONE is the identity', () => {
    const a = { count: 1, oldestAt: at(-5), oldestSeq: 2, eventId: 'x' }
    const b = { count: 2, oldestAt: at(-9), oldestSeq: 3, eventId: 'y' }
    assert.deepEqual(addTally(a, b), { count: 3, oldestAt: at(-9), oldestSeq: 3, eventId: 'y' })
    assert.deepEqual(addTally(a, NONE), { count: 1, oldestAt: at(-5), oldestSeq: 2, eventId: 'x' })
  })

  it('staleEvent: the same session is never stale; another session is stale only before the attach', () => {
    const attachment = { sessionId: 's1', attachedAt: at(-60) }
    assert.equal(staleEvent({ attachment }, ev('question', at(-120), { sessionId: 's1' })), false)
    assert.equal(staleEvent({ attachment }, ev('question', at(-120), { sessionId: 's0' })), true)
    assert.equal(staleEvent({ attachment }, ev('question', at(-30), { sessionId: 's0' })), false)
    assert.equal(staleEvent({ attachment: null }, ev('question', at(-120), { sessionId: 's0' })), false)
  })

  it('staleEvent: an Attachment with no session_id (C183) treats an older session\'s Event as an earlier Attachment\'s; an Event with no session_id is not', () => {
    const attachment = { attachedAt: at(-60) }
    assert.equal(staleEvent({ attachment }, ev('turn.end', at(-120), { sessionId: 's0' })), true)
    assert.equal(staleEvent({ attachment }, ev('turn.end', at(-30), { sessionId: 's0' })), false)
    assert.equal(staleEvent({ attachment }, { id: 'x', kind: 'turn.end', ts: at(-120) }), false)
  })

  it('eventDetailOf reads the Hub\'s detail first, then the payload field of the kind', () => {
    assert.equal(eventDetailOf({ kind: 'turn.failed', detail: 'from-hub', payload: { error: 'x' } }), 'from-hub')
    assert.equal(eventDetailOf({ kind: 'turn.failed', payload: { error: 'rate_limit' } }), 'rate_limit')
    assert.equal(eventDetailOf({ kind: 'permission.resolved', payload: { tool_name: 'Bash' } }), 'Bash')
    assert.equal(eventDetailOf({ kind: 'question', payload: { error: 'not read for a question' } }), '')
  })

  it('runningOf takes the running background tasks from the payload when the Hub gives no running count', () => {
    const end = { payload: { background_tasks: [{ status: 'running', description: 'npm test' }, { status: 'done', description: 'lint' }] } }
    assert.deepEqual(runningOf(end), { count: 1, description: 'npm test' })
    assert.equal(runningOf({ payload: {} }), null)
    assert.equal(runningOf(null), null)
  })

  it('summaryOf: the first non-empty line of a request, or the kind and sender of another Message', () => {
    assert.equal(summaryOf({ kind: 'request', from: { id: 'x' }, body: '\n  \nGOAL: first\nlater' }), 'GOAL: first')
    assert.equal(summaryOf({ kind: 'notice', from: { id: 'hub' }, body: 'x' }), 'notice from hub')
    assert.equal(summaryOf(null), '')
  })

  it('absentTargets: the names of unconnected recipients, or null when one is connected, unknown, or not told', () => {
    const outgoing = { to: [{ type: 'role', id: 'reviewer', recipients: ['demo.reviewer'] }] }
    assert.equal(absentTargets(outgoing, [{ name: 'demo.reviewer', attachment: null }]), 'demo.reviewer')
    assert.equal(absentTargets(outgoing, [{ name: 'demo.reviewer', attachment: { id: 'r' } }]), null)
    assert.equal(absentTargets(outgoing, []), null, 'a recipient not in the list is not known to be absent')
    assert.equal(absentTargets({ to: [{ type: 'role', id: 'old' }] }, []), null, 'a Hub without recipients')
  })

  it('outgoingTargets: the distinct targets, without the person', () => {
    const outgoing = { to: [{ type: 'role', id: 'deployer' }, { type: 'user', id: 'browser' }, { type: 'role', id: 'deployer' }] }
    assert.equal(outgoingTargets(outgoing), 'deployer')
  })
})

// C182: Antigravity's Events (source antigravity, sessionId = its conversation). Its Stop is the turn end, so Working ends there
const agEvent = (kind: string, ts: string, extra: Record<string, unknown> = {}) => ({
  id: `ag_${kind}_${ts}`,
  kind,
  ts,
  source: 'antigravity',
  sessionId: 'conv-1',
  mailbox: 'demo.leader',
  ...extra,
})

describe('lastSeenOf: the model and effort on the card (C61, C182)', () => {
  it('Antigravity: modelName from session.start and turn.end, the newer one wins', () => {
    const events = [
      agEvent('session.start', at(-30), { payload: { modelName: 'gemini-a' } }),
      agEvent('turn.end', at(-5), { payload: { modelName: 'gemini-b', error: '' } }),
    ]
    assert.deepEqual(lastSeenOf(events, 'demo.leader'), { model: 'gemini-b', effort: null })
  })

  it('a turn end of Claude Code is not a model; the Claude session start keeps its model field; effort is read when valid', () => {
    const events = [
      ev('turn.end', at(-9), { payload: { modelName: 'not-for-claude' } }),
      ev('session.start', at(-8), { payload: { model: 'claude-opus-5', effort: { level: 'high' } } }),
      ev('model.switch', at(-7), { payload: { to_model: 'claude-sonnet-5-5', effort: { level: 'turbo' } } }),
    ]
    assert.deepEqual(lastSeenOf(events, 'demo.leader'), { model: 'claude-sonnet-5-5', effort: 'high' })
  })

  it('other Mailboxes and superseded Events do not count', () => {
    const events = [
      agEvent('turn.end', at(-1), { mailbox: 'other.deployer', payload: { modelName: 'gemini-x' } }),
      agEvent('turn.end', at(-2), { superseded: true, payload: { modelName: 'gemini-y' } }),
      agEvent('turn.end', at(-3), { payload: { modelName: 'gemini-z' } }),
    ]
    assert.deepEqual(lastSeenOf(events, 'demo.leader'), { model: 'gemini-z', effort: null })
    assert.deepEqual(lastSeenOf([], 'demo.leader'), { model: null, effort: null })
  })
})

describe('stateOf: an Antigravity session with Events ends Working at its turn end (C182)', () => {
  // attached as conversation conv-1 at minute -60; its Events carry the same session, so they are not stale
  const agMb = (backlog: Record<string, unknown>) => mb(backlog, { id: 'a3', sessionId: 'conv-1', attachedAt: at(-60) })
  const turnEnd = agEvent('turn.end', at(-5), { payload: { modelName: 'gemini-3.8-flash-low', error: '' } })

  it('a request answered before the turn end is Idle once the turn ends, not Working? (the turn end wins)', () => {
    const m = agMb({ lastHanded: { ts: at(-9), seq: 7, open: false } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: turnEnd, lastTurnEnd: turnEnd })), { key: 'idle', since: at(-5) })
  })

  it('a request handed after the turn end is Working, not a guess, because the session has Events', () => {
    const m = agMb({ lastHanded: { ts: at(-1), seq: 8, open: true } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: turnEnd, lastTurnEnd: turnEnd })), { key: 'working', since: at(-1), guess: false, detail: '' })
  })

  it('a reply sent during the turn (after the last turn end) reads Working until the turn\'s Stop arrives', () => {
    const m = agMb({ lastHanded: { ts: at(-1), seq: 8, open: false } })
    assert.deepEqual(stateOf(m, ctx({ lastEvent: turnEnd, lastTurnEnd: turnEnd })), { key: 'working', since: at(-1), guess: false, detail: '' })
  })
})

// C22: "reflected" on an item card (design.md §3.16). A request the human wrote, with the item's done count at send time (meta.item.done)
const PROJECT = 'c:/proj'
// A Message as the page holds it: the human's request by default (from user:browser), with a meta.item when given
function reqMsg(seq: number, item: Record<string, unknown> | null, over: Record<string, unknown> = {}) {
  return { seq, kind: 'request', from: { type: 'user', id: 'browser' }, to: [{ type: 'mailbox', id: 'demo.deployer' }], body: `GOAL: ${seq}`, ...(item ? { meta: { item } } : {}), ...over }
}
const itemOfReq = (done?: number) => ({ id: 'C22', project: PROJECT, source: 'docs/roadmap.md', promise: null, ...(done === undefined ? {} : { done }) })

describe('reflectedOf: an open item whose done count grew after the request (C22)', () => {
  it('done increased: the index shows more done than the request carried, so it is reflected, with the request', () => {
    const r = reqMsg(4, itemOfReq(1))
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 2, total: 3 } }, PROJECT, [r]), { req: r, reflected: true })
  })

  it('done unchanged: not reflected, and the request is still the latest (the card keeps requested / reported)', () => {
    const r = reqMsg(4, itemOfReq(2))
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 2, total: 3 } }, PROJECT, [r]), { req: r, reflected: false })
  })

  it('no done in meta (a request from before this change): not reflected; no count in the index is not reflected either', () => {
    const r = reqMsg(4, itemOfReq())
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 5, total: 6 } }, PROJECT, [r]), { req: r, reflected: false })
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: null }, PROJECT, [reqMsg(4, itemOfReq(0))]).reflected, false)
  })

  it('the latest request decides: an older request with less done does not reflect while the newer one is not behind', () => {
    const older = reqMsg(4, itemOfReq(0))
    const newer = reqMsg(9, itemOfReq(2))
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 2, total: 3 } }, PROJECT, [newer, older]), { req: newer, reflected: false })
  })

  it('requests of another item or project, and a request from a Mailbox, are not counted (a request from a Mailbox: not counted)', () => {
    const mailbox = reqMsg(5, itemOfReq(0), { from: { type: 'mailbox', id: 'demo.leader' } })
    const otherItem = reqMsg(6, { ...itemOfReq(0), id: 'C23' })
    const otherProject = reqMsg(7, { ...itemOfReq(0), project: 'c:/other' })
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 3, total: 3 } }, PROJECT, [mailbox, otherItem, otherProject]), { req: null, reflected: false })
  })

  it('an unedited forward carries the original meta but is not counted (C77)', () => {
    const fwd = reqMsg(8, itemOfReq(0), { forwardedFrom: 3, forwardedSender: 'demo.leader' })
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 3, total: 3 } }, PROJECT, [fwd]), { req: null, reflected: false })
  })
})

describe('reflectedOf: a closed entry of the index (C22)', () => {
  it('closed x: a request on the item shows reflected, with its seq, whatever the count', () => {
    const r = reqMsg(11, itemOfReq(2))
    assert.deepEqual(reflectedOf({ id: 'C22', mark: 'x' }, PROJECT, [r]), { req: r, reflected: true })
  })

  it('closed -: a rejected item with a request is reflected too', () => {
    const r = reqMsg(12, itemOfReq(0))
    assert.deepEqual(reflectedOf({ id: 'C22', mark: '-' }, PROJECT, [r]), { req: r, reflected: true })
  })

  it('closed with no request on it: nothing (the closed row stays as it was)', () => {
    assert.deepEqual(reflectedOf({ id: 'C22', mark: 'x' }, PROJECT, [reqMsg(13, itemOfReq(0), { from: { type: 'mailbox', id: 'demo.leader' } })]), { req: null, reflected: false })
    assert.deepEqual(reflectedOf({ id: 'C22', mark: 'x' }, PROJECT, []), { req: null, reflected: false })
  })
})

describe('itemRequestOf: which Messages count toward an item (C22, C77)', () => {
  it('a human request with meta.item counts; a notice, a reply and a Mailbox request do not', () => {
    assert.deepEqual(itemRequestOf(reqMsg(1, itemOfReq(0))), itemOfReq(0))
    assert.equal(itemRequestOf(reqMsg(2, itemOfReq(0), { kind: 'notice' })), null)
    assert.equal(itemRequestOf(reqMsg(3, itemOfReq(0), { from: { type: 'mailbox', id: 'demo.leader' } })), null)
    assert.equal(itemRequestOf(reqMsg(4, null)), null)
  })
})

// C22: the project is matched by the normalized key, so a request and an index spelled differently still meet (the Hub stores the
// index under the normalized key, but the request's project and the index's project string keep the sender's spelling)
describe('reflectedOf: the project is compared by its normalized key (C22)', () => {
  const WIN = 'C:\\Users\\kazuh\\Desktop\\Various\\programming\\DockerFiles\\agent-hub'
  const LOWER = 'c:/users/kazuh/desktop/various/programming/dockerfiles/agent-hub'

  it('open item: a request spelled C:\\… and an index spelled c:/… still give reflected when done increased', () => {
    const r = reqMsg(4, { ...itemOfReq(1), project: WIN })
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 2, total: 3 } }, LOWER, [r]), { req: r, reflected: true })
    assert.deepEqual(reflectedOf({ id: 'C22', conditions: { done: 2, total: 3 } }, WIN, [reqMsg(4, { ...itemOfReq(1), project: LOWER })]).reflected, true)
  })

  it('closed x: the same spelling difference still reads reflected with the request seq', () => {
    const r = reqMsg(11, { ...itemOfReq(0), project: WIN })
    assert.deepEqual(reflectedOf({ id: 'C22', mark: 'x' }, LOWER, [r]), { req: r, reflected: true })
  })

  it('a different project is still not counted, after normalizing', () => {
    const r = reqMsg(11, { ...itemOfReq(0), project: 'C:/Users/kazuh/other' })
    assert.deepEqual(reflectedOf({ id: 'C22', mark: 'x' }, LOWER, [r]), { req: null, reflected: false })
  })
})

// C23: the requests to sort (design.md §3.16, open question 2). A request the human wrote, without meta.item, with a reply to it
describe('toSortOf: the requests to sort (C23)', () => {
  // A Message as the page holds it: its id and seq, the human's request by default, and a Mailbox's reply by default
  const msg = (id: string, seq: number, over: Record<string, unknown> = {}) => ({ id, seq, kind: 'request', from: { type: 'user', id: 'browser' }, body: `body ${id}`, ...over })
  const reply = (id: string, seq: number, replyTo: string, over: Record<string, unknown> = {}) => ({ id, seq, kind: 'reply', replyTo, from: { type: 'mailbox', id: 'demo.deployer' }, body: `reply ${id}`, ...over })

  it('includes a human request without an item that has a reply, with that reply', () => {
    const req = msg('r1', 1)
    const rep = reply('p1', 2, 'r1')
    assert.deepEqual(toSortOf([req, rep]), [{ request: req, reply: rep }])
  })

  it('gives the latest reply (the highest seq) when a request has several replies', () => {
    const req = msg('r1', 1)
    const first = reply('p1', 2, 'r1')
    const second = reply('p2', 5, 'r1')
    assert.deepEqual(toSortOf([second, req, first]), [{ request: req, reply: second }])
  })

  it('excludes a request with meta.item: it is an item request, counted on its card', () => {
    assert.deepEqual(toSortOf([msg('r1', 1, { meta: { item: { id: 'C1', project: '/w/a' } } }), reply('p1', 2, 'r1')]), [])
  })

  it('excludes an unedited forward of a request (forwardedFrom), even with a reply to the original', () => {
    assert.deepEqual(toSortOf([msg('r1', 1, { forwardedFrom: 9, forwardedSender: 'demo.leader' }), reply('p1', 2, 'r1')]), [])
  })

  it('excludes a request from a Mailbox (an agent\'s question is not the human\'s to sort)', () => {
    assert.deepEqual(toSortOf([msg('r1', 1, { from: { type: 'mailbox', id: 'demo.leader' } }), reply('p1', 2, 'r1')]), [])
  })

  it('excludes a request with no reply yet, and a reply that names another request', () => {
    assert.deepEqual(toSortOf([msg('r1', 1)]), [])
    assert.deepEqual(toSortOf([msg('r1', 1), reply('p1', 2, 'r0')]), [])
  })

  it('lists several requests in the order of their seq', () => {
    const a = msg('r2', 4)
    const b = msg('r1', 1)
    const out = toSortOf([a, reply('p2', 6, 'r2'), b, reply('p1', 3, 'r1')])
    assert.deepEqual(out.map((x) => x.request.seq), [1, 4])
  })
})

describe('projectKeyOf: the same keys as normalizeProjectPath (types.ts, the Hub) (C22)', () => {
  const samples = [
    'C:\\Users\\kazuh\\agent-hub', 'c:/users/kazuh/agent-hub', 'C:/Users/kazuh/agent-hub/', 'c:\\Users\\\\kazuh\\agent-hub\\',
    'D:\\', 'd:', 'C:/a//b\\\\c/', '/home/u/proj/', '/home/u/proj', '/', '\\\\server\\share\\x', '//server/share/', 'relative\\path/x', '',
    'Mixed/Case/Path', 'x:', '/a/b/', 'C:\\a/b\\c\\',
  ]
  it('agrees with normalizeProjectPath on every sample (upper and lower drive letters, mixed and trailing separators, POSIX, /)', () => {
    for (const s of samples) assert.equal(projectKeyOf(s), normalizeProjectPath(s), `input ${JSON.stringify(s)}`)
  })

  it('the page\'s fallback copy (public/index.html, projectKeyFallback) gives the same keys as projectKeyOf', () => {
    const html = readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8')
    const m = /function projectKeyFallback\(p\) \{\n([\s\S]*?)\n\}/.exec(html)
    assert.ok(m, 'projectKeyFallback is in public/index.html')
    const fallback = new Function('p', m[1]) as (p: string) => string
    for (const s of samples) assert.equal(fallback(s), projectKeyOf(s), `input ${JSON.stringify(s)}`)
  })
})

// C200: which item a card is about, from the meta.item of the Messages behind it
describe('itemsOf (C200)', () => {
  const PROJ = 'c:/work/demo'
  const item = (id: string, project = PROJ) => ({ meta: { item: { id, project } } })
  const card = (backlog: Record<string, unknown> = {}) => ({ ...mb(backlog), project: 'C:\\work\\demo' })
  const held = (...seqs: number[]) => ({ count: seqs.length, oldestAt: at(0), seqs })
  const sentTo = (type: string, id: string, ...seqs: number[]) => ({ count: seqs.length, oldestAt: at(0), to: [{ type, id, count: seqs.length, oldestAt: at(0), seqs, recipients: [] }] })
  const byss = (messages: Record<number, unknown>) => ctx({ messageOf: (seq: number) => messages[seq] ?? null })
  const ids = (got: { items: { id: string }[] }) => got.items.map((i) => i.id)

  it('gives the items of the requests owed and sent, the latest first, each once; a request without an item adds none', () => {
    const got = itemsOf(card({ awaitingReply: held(1, 4), outgoing: sentTo('role', 'deployer', 2, 3) }), byss({ 1: item('C44'), 2: {}, 3: item('C50'), 4: item('C44') }), { key: 'delegated' })
    assert.deepEqual(got, { items: [{ id: 'C44', project: PROJ }, { id: 'C50', project: PROJ }], missing: [] })
  })

  it('on Needs you, the report that asks for something names the item, not the other open requests', () => {
    const report = { body: 'NEEDS ACTION: push', ...item('C44') }
    const got = itemsOf(card({ awaitingReply: held(1), lastToUser: { seq: 9, ts: at(1) } }), byss({ 1: item('C50'), 9: report }), { key: 'you', detail: 'action' })
    assert.deepEqual(ids(got), ['C44'])
  })

  it('on Needs you, a request to the person without an item falls back to the open requests', () => {
    const got = itemsOf(card({ awaitingReply: held(1), outgoing: sentTo('user', 'browser', 5) }), byss({ 1: item('C44'), 5: {} }), { key: 'you', detail: 'request' })
    assert.deepEqual(ids(got), ['C44'])
  })

  it('a report that asks for nothing does not name an item (an answered request leaves the card)', () => {
    const got = itemsOf(card({ lastToUser: { seq: 9, ts: at(1) } }), byss({ 9: { body: 'RESULT: done', ...item('C44') } }), { key: 'idle' })
    assert.deepEqual(ids(got), [])
  })

  it('check inbox names the item of the oldest unread Message', () => {
    const got = itemsOf(card({ unread: { count: 1, oldestAt: at(0), oldestSeq: 7 } }), byss({ 7: item('C44') }), { key: 'you', detail: 'check inbox' })
    assert.deepEqual(ids(got), ['C44'])
  })

  it('leaves out another project’s item and an id of another shape, and lists the seqs it does not hold', () => {
    const got = itemsOf(card({ awaitingReply: held(1, 2, 3) }), byss({ 1: item('C44', 'c:/work/other'), 2: item('x<y') }), { key: 'working' })
    assert.deepEqual(got, { items: [], missing: [3] })
  })

  it('with no open item, a card that is not at rest names the item of the Message last handed to it (C201)', () => {
    const b = card({ lastToUser: { seq: 9, ts: at(1) }, lastHanded: { seq: 5, ts: at(0), open: false } })
    const messages = byss({ 5: item('C46'), 9: { body: 'NEEDS ACTION: push' } })
    assert.deepEqual(ids(itemsOf(b, messages, { key: 'you', detail: 'action' })), ['C46'])
    for (const key of ['working', 'delegated', 'stopped', 'paused']) assert.deepEqual(ids(itemsOf(b, messages, { key })), ['C46'], key)
  })

  it('an idle or offline card, or one without a state, takes no item from the last Message handed (C201)', () => {
    const b = card({ lastHanded: { seq: 5, ts: at(0), open: false } })
    for (const state of [{ key: 'idle' }, { key: 'offline' }, null]) assert.deepEqual(ids(itemsOf(b, byss({ 5: item('C46') }), state)), [])
  })

  it('an open item wins over the last Message handed, and an open Message still to fetch is waited for (C201)', () => {
    const b = card({ awaitingReply: held(1), lastHanded: { seq: 5, ts: at(0), open: false } })
    assert.deepEqual(ids(itemsOf(b, byss({ 1: item('C44'), 5: item('C46') }), { key: 'working' })), ['C44'])
    assert.deepEqual(itemsOf(b, byss({ 5: item('C46') }), { key: 'working' }), { items: [], missing: [1] })
    assert.deepEqual(itemsOf(card({ lastHanded: { seq: 5, ts: at(0), open: false } }), byss({}), { key: 'working' }), { items: [], missing: [5] })
  })

  it('gives nothing for a Hub without a backlog', () => {
    assert.deepEqual(itemsOf({ name: 'x' }, ctx(), null), { items: [], missing: [] })
  })
})
