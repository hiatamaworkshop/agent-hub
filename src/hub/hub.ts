// Hub の振る舞い (配信・購読・Attachment)。HTTP から独立させ、app.ts は入出力の変換だけにする
import { isValidName, mailboxFromFolder, normalizeProjectPath, type Address, type Attachment, type HubEvent, type InboxResult, type Mailbox, type Message, type PostMessageInput, type Sender, type UiEventName } from '../shared/types.js'
import { CONVERTERS, DEFAULT_SOURCE } from './events.js'
import { newId } from './ids.js'
import type { Roles } from './roles.js'
import type { Store } from './store.js'

// details は本文に足す項目 (C181: 409 project_mismatch の holder / refused / graceMs)。code と message は変えない
export class HubError extends Error {
  readonly status: 400 | 403 | 404 | 409
  readonly code: string
  readonly details: Record<string, unknown>

  constructor(status: 400 | 403 | 404 | 409, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

// UI 向け SSE の 1 件 (protocol.md §7)
export interface UiEvent {
  event: UiEventName
  data: unknown
}

// 接続中の Mailbox は削除できない (409) ので、mailbox_deleted で終わる stream はない。
// stream を開いている間はリースが切れないので、lease_expired は今は送らない (protocol.md §3)
export type TerminateReason = 'superseded' | 'lease_expired'

// detached になった理由。closed: shim が DELETE で切った / disconnected: stream が切れて猶予が過ぎた /
// lease_expired: stream なしでリースが切れた
export type DetachReason = 'closed' | 'disconnected' | 'lease_expired'

// 最後に detached になった Attachment。Mailbox に次の attach があるまで GET /mailboxes に出す (メモリのみ)
export interface DetachedAttachment extends Attachment {
  detachedAt: string
  reason: DetachReason
}

// 今の Attachment が takeover で切り離した旧 Attachment。その Attachment が続く間 GET /mailboxes に出す (メモリのみ)
export interface Takeover {
  at: string
  previous: Attachment
}

// 直近の attach が前の project と違うフォルダからだったとき。次の attach か削除まで GET /mailboxes に出す (メモリのみ)
export interface ProjectChange {
  at: string
  from: string
}

// 最後に project_mismatch で refuse された attach (C181): いつ、どのフォルダから、どのフォルダが持っているか、どの client か。
// 次の成功した attach か Mailbox の削除まで GET /mailboxes に出す (メモリのみ。protocol.md §3)
export interface AttachRefusal {
  at: string
  folder: string
  holder: string
  client: string
}

// Attachment の stream 1 本ぶん (protocol.md §3 shim 向け SSE)
export interface AttachmentSink {
  message(m: Message): void
  // reason があれば terminated を送ってから閉じる
  close(reason?: TerminateReason): void
}

export interface AttachInput {
  client: string
  role?: string | null
  sessionId?: string
  cwd?: string
  // 流し込み量の上限。省略したら Hub の既定、0 なら制限なし (design.md §3.3)
  maxAgeMs?: number
  maxUnread?: number
  // attach し直しのとき、失った前の Attachment ID。その間に後継が attach していれば取り返さない (design.md §3.3)
  previous?: string
}

// POST /events の結果。ignored は変換が取り込まなかった理由 (hook の判断には関与しない)
export type AddEventResult =
  | { id: string; kind: HubEvent['kind']; mailbox: string | null; duplicate: boolean }
  | { ignored: string }

export interface AttachResult {
  attachmentId: string
  role: string | null
  roleDescription: string | null
  // 人宛ての本文の言語 (HUB_LANGUAGE。C66)。未設定なら null
  language: string | null
  cursor: number
  truncated: boolean
  skipped: number
  leaseUntil: string
  superseded: string | null
}

export interface HubOptions {
  now?: () => Date
  // stream が切れた Attachment をこの時間で detach する。shim の kill (Windows では終了処理が走らない) に備える
  disconnectGraceMs?: number
  // リースの長さ。stream を開いている間は保ち、stream がなければ attach・heartbeat・ack で延ばす (protocol.md §4)
  leaseMs?: number
  // roles.json の内容。null (ファイルなし) なら role 名を検証せず、説明も返さない
  roles?: Roles | null
  // attach 時の流し込み量の既定 (0 なら制限なし)。超えた古い未読は放棄済みとして cursor を進める (design.md §3.3)
  unreadMaxAgeMs?: number
  unreadMax?: number
  // 渡し終えた Message と Event の保存期間。0 なら自動では消さない (design.md §3.14)
  readRetentionMs?: number
  // 人宛ての本文の言語 (正規化した BCP 47 のタグ)。attach の応答で shim に渡す (design.md §3.5、C66)
  language?: string | null
}

// 消した件数 (POST /messages/purge の応答と掃除のログ)
export interface PurgeResult {
  messages: number
  events: number
}

export const DEFAULT_UNREAD_MAX_AGE_MS = 7 * 24 * 60 * 60_000
export const DEFAULT_UNREAD_MAX = 50
export const DEFAULT_READ_RETENTION_MS = 24 * 60 * 60_000
// inbox の nextPollMs (続きがないとき)。目安で、Hub は間隔を強制しない
export const INBOX_POLL_MS = 5000

export class Hub {
  private readonly uiListeners = new Set<(e: UiEvent) => void>()
  private readonly sinks = new Map<string, AttachmentSink>()
  private readonly graceTimers = new Map<string, NodeJS.Timeout>()
  private readonly leaseTimers = new Map<string, NodeJS.Timeout>()
  readonly attachments = new Map<string, Attachment>()
  // Mailbox 名 → 最後に detached になった Attachment。attach・削除で消す。Hub の再起動では残らない
  private readonly lastDetached = new Map<string, DetachedAttachment>()
  // takeover した Attachment の ID → 切り離した旧 Attachment。その Attachment が終わったら消す
  private readonly takeovers = new Map<string, Takeover>()
  // Mailbox 名 → 前と違うフォルダからの attach。起動の間違いに気づけるよう警告するだけで、拒まない (design.md §3.3)
  private readonly projectChanges = new Map<string, ProjectChange>()
  // Mailbox 名 → 最後に project_mismatch で refuse された attach (C181)。次の成功した attach・削除で消す
  private readonly attachRefusals = new Map<string, AttachRefusal>()
  // takeover で切り離された Attachment の sessionId。そのセッションの Event に superseded を付ける。
  // 同じセッションが attach し直したら外す。永続化はしない
  private readonly supersededSessions = new Set<string>()
  // sessionId → Mailbox 名。attach の申告と、ヘッダー・cwd で解決できた Event から覚える。
  // detach 後も残す (セッションは shim が切れても続きうる)。永続化はしない
  private readonly sessionMailbox = new Map<string, string>()
  private readonly now: () => Date
  // When this Hub process started (ISO). GET /mailboxes returns it, so the UI can tell a hand-over made before a restart (C142)
  readonly startedAt: string
  private readonly disconnectGraceMs: number
  private readonly leaseMs: number
  private readonly roles: Roles | null
  private readonly unreadMaxAgeMs: number
  private readonly unreadMax: number
  private readonly readRetentionMs: number
  private readonly language: string | null
  readonly store: Store

  constructor(store: Store, opts: HubOptions = {}) {
    this.store = store
    this.now = opts.now ?? (() => new Date())
    this.startedAt = this.now().toISOString()
    this.roles = opts.roles ?? null
    this.disconnectGraceMs = opts.disconnectGraceMs ?? 15_000
    this.leaseMs = opts.leaseMs ?? 2 * 60_000
    this.unreadMaxAgeMs = opts.unreadMaxAgeMs ?? DEFAULT_UNREAD_MAX_AGE_MS
    this.unreadMax = opts.unreadMax ?? DEFAULT_UNREAD_MAX
    this.readRetentionMs = opts.readRetentionMs ?? DEFAULT_READ_RETENTION_MS
    this.language = opts.language ?? null
  }

  // GET /roles 向け。roles.json がなければ null (role 名を検証しないので、候補も出せない)
  listRoles(): { name: string; description: string; subscribe: string[] }[] | null {
    if (!this.roles) return null
    return [...this.roles].map(([name, def]) => ({ name, description: def.description, subscribe: def.subscribe }))
  }

  onUi(fn: (e: UiEvent) => void): () => void {
    this.uiListeners.add(fn)
    return () => this.uiListeners.delete(fn)
  }

  // Hub の外の状態 (roadmap の索引など) の変化も、同じ UI 向け SSE で流す
  emitUi(event: UiEventName, data: unknown): void {
    for (const fn of this.uiListeners) fn({ event, data })
  }

  private mustAttachment(id: string): Attachment {
    const at = this.attachments.get(id)
    if (!at) throw new HubError(404, 'attachment_not_found', `attachment ${id} does not exist`)
    return at
  }

  private mustMailbox(name: string): Mailbox {
    const mb = this.store.getMailbox(name)
    if (!mb) throw new HubError(404, 'mailbox_not_found', `mailbox ${name} does not exist`)
    return mb
  }

  // X-Hub-Attachment の Attachment から送り手を決める。from はリクエストから受け取らない
  senderOf(attachmentId: string): Sender {
    const at = this.mustAttachment(attachmentId)
    return { type: 'mailbox', id: at.mailbox, role: this.store.getMailbox(at.mailbox)?.role ?? null }
  }

  postMessage(input: PostMessageInput, from: Sender): Message {
    const original = input.replyTo === undefined ? undefined : this.store.getMessage(input.replyTo)
    if (input.replyTo !== undefined && !original) {
      // 保存期間で消えた Message もここに来る (design.md §3.14)。to を付ければ送れる
      throw new HubError(400, 'reply_to_not_found', `replyTo ${input.replyTo} does not exist (if the Message was deleted, send it with to)`)
    }
    // Mailbox からの返信は、その Mailbox が受け取った Message か、自分が送った Message への分だけ (C86)。人の返信は制限しない
    if (original && from.type === 'mailbox') this.checkReplyTarget(from.id, original)
    // to の省略は replyTo があるときだけ許す (schema で検証済み)。元の送り手に返す
    const to = this.scopeRole(input.to ?? { type: original!.from.type, id: original!.from.id }, from)
    // C192: a Mailbox does not send a Message to itself. The check is on the resolved address, so a reply to its own Message with to omitted is refused too.
    // Nothing is stored or delivered. A role or topic that includes the sender is not this case; a human sender is not affected
    if (from.type === 'mailbox' && to.type === 'mailbox' && to.id === from.id) {
      throw new HubError(400, 'self_address', `${from.id} cannot send a Message to itself. To answer a request, omit to (the reply goes to the request's sender); otherwise name another address in to`)
    }
    // やりとりの Message なら、store が追記と同時に送り手の受領の確認を進める (C39、protocol.md §4)
    const post = () => this.deliver(this.store.appendMessage({ ...input, to, from }))
    return from.type === 'mailbox' ? this.acking(from.id, post) : post()
  }

  // 返信先の判定 (C86): name が受け取った Mailbox か (送った時点か今の受け手。store の hasReceived。C99, C114)、name が送ったものでなければ 400。何も保存・配信しない。
  // 案内には name が受け取った、まだ閉じていない request の最も古いもの (id・seq・送り手) を入れ、正しい replyTo で送り直せるようにする
  private checkReplyTarget(name: string, original: Message): void {
    if ((original.from.type === 'mailbox' && original.from.id === name) || this.store.hasReceived(name, original)) return
    const open = this.store.oldestOpenRequestTo(name)
    const hint = open
      ? `the oldest unanswered request ${name} has received is #${open.seq} (id ${open.id}, from ${open.from.type}:${open.from.id}). Send again with replyTo set to it`
      : `${name} has no unanswered request received. Send with to, not as a reply`
    throw new HubError(400, 'reply_not_received', `replyTo ${original.id} (#${original.seq}) is neither a Message ${name} received nor one it sent. ${hint}`)
  }

  // 無編集転送 (protocol.md §3)。本文・kind・replyTo・meta を元のまま写し、送り手は転送した人にする。
  // 元の送り手は forwardedSender に分けて持つ。転送の転送は大元を指す (本文の出どころを 1 段で示すため)
  forwardMessage(id: string, to: Address, from: Sender): Message {
    const src = this.store.getMessage(id)
    if (!src) throw new HubError(404, 'message_not_found', `message ${id} does not exist`)
    const resolved = this.scopeRole(to, from)
    // C195: the same refusal as C192 (postMessage). A Mailbox does not forward an unedited Message to itself; checked on the resolved address,
    // before anything is stored or delivered. A role or topic that includes the sender is not this case; a human sender is not affected
    if (from.type === 'mailbox' && resolved.type === 'mailbox' && resolved.id === from.id) {
      throw new HubError(400, 'self_address', `${from.id} cannot forward a Message to itself. Name another address in to`)
    }
    return this.deliver(
      this.store.appendMessage({
        kind: src.kind,
        from,
        to: resolved,
        body: src.body,
        ...(src.replyTo ? { replyTo: src.replyTo } : {}),
        forwardedFrom: src.forwardedFrom ?? src.id,
        forwardedSender: src.forwardedSender ?? src.from,
        ...(src.meta ? { meta: src.meta } : {}),
      }),
    )
  }

  // エージェントの role 宛ては送り手のプロジェクトに絞る。明示の project と、project のない送り手はそのまま (design.md §9-7)
  private scopeRole(to: Address, from: Sender): Address {
    if (to.type !== 'role' || to.project !== undefined || from.type !== 'mailbox') return to
    const project = this.store.getMailbox(from.id)?.project
    return project ? { ...to, project } : to
  }

  private deliver(m: Message): Message {
    this.emitUi('message', m)
    for (const [id, sink] of this.sinks) {
      const at = this.attachments.get(id)
      if (at && this.store.isRecipient(at.mailbox, m)) sink.message(m)
    }
    return m
  }

  // 配信先の Mailbox 名 (未接続も含む。次の attach で未読として届く)。user 宛ては常に空
  recipientsOf(m: Message): string[] {
    return this.store.recipientsOf(m)
  }

  // 送信の応答に付ける配信先。unattached は recipients のうち今 attach していない Mailbox (C49)
  deliveryOf(m: Message): { recipients: string[]; unattached: string[] } {
    const recipients = this.recipientsOf(m)
    return { recipients, unattached: recipients.filter((name) => !this.store.getMailbox(name)?.attachment) }
  }

  // --- Event ---

  // hook の入力を source の変換で揃えて記録し、UI に流す。Mailbox には配信しない (design.md §9-2)
  addEvent(input: Record<string, unknown>, headerMailbox?: string, source: string = DEFAULT_SOURCE): AddEventResult {
    const convert = CONVERTERS.get(source)
    if (!convert) throw new HubError(404, 'unknown_source', `no event converter for source: ${source}`)
    const sessionId = typeof input.session_id === 'string' && input.session_id !== '' ? input.session_id : undefined
    const previous = sessionId ? this.store.lastEventOf(sessionId) : undefined
    const converted = convert(input, previous, this.now())
    if ('ignored' in converted) return converted
    const draft = converted.event

    const existing = draft.id ? this.store.getEvent(draft.id) : undefined
    if (existing) return { id: existing.id, kind: existing.kind, mailbox: existing.mailbox ?? null, duplicate: true }

    const mailbox = this.resolveMailbox(draft.sessionId, headerMailbox, draft.cwd)
    const event: HubEvent = {
      id: draft.id ?? newId('e'),
      ts: this.now().toISOString(),
      kind: draft.kind,
      source: draft.source,
      ...(draft.sessionId ? { sessionId: draft.sessionId } : {}),
      ...(mailbox ? { mailbox } : {}),
      ...(draft.changes ? { changes: draft.changes } : {}),
      ...(draft.sessionId && this.supersededSessions.has(draft.sessionId) ? { superseded: true as const } : {}),
      payload: draft.payload ?? input,
    }
    this.store.addEvent(event)
    this.emitUi('event', event)
    return { id: event.id, kind: event.kind, mailbox: mailbox ?? null, duplicate: false }
  }

  // 優先順: sessionId (shim の申告か記録済み) → X-Hub-Mailbox → cwd のフォルダ名 (protocol.md §2 Event、design.md §3.4)。
  // cwd からの推測は、その名前の Mailbox があるときだけ使う
  private resolveMailbox(sessionId: string | undefined, header: string | undefined, cwd: string | undefined): string | undefined {
    if (sessionId && this.sessionMailbox.has(sessionId)) return this.sessionMailbox.get(sessionId)
    const name = this.lookupMailbox(sessionId, header, cwd)
    if (!name) return undefined
    // 第二・第三手段で解決できたら session を覚え、以後は第一手段と同じに扱う
    if (sessionId) {
      this.sessionMailbox.set(sessionId, name)
      const atId = this.store.getMailbox(name)?.attachment
      const at = atId ? this.attachments.get(atId) : undefined
      if (at && !at.sessionId) at.sessionId = sessionId
    }
    return name
  }

  // resolveMailbox と同じ順で引くだけ (覚えない)。GET /mailboxes/resolve と SessionStart の復元 hook が使う (C161)。
  // ヘッダーの名前は Event と同じく形だけを見る (まだ無い Mailbox でも返す。呼ぶ側が一覧で探す)
  lookupMailbox(sessionId: string | undefined, header: string | undefined, cwd: string | undefined): string | undefined {
    const known = sessionId ? this.sessionMailbox.get(sessionId) : undefined
    if (known) return known
    if (header && isValidName(header)) return header
    if (cwd && this.store.getMailbox(mailboxFromFolder(cwd))) return mailboxFromFolder(cwd)
    return undefined
  }

  // --- Mailbox / Attachment ---

  // 接続中 (attach 中) の Mailbox は消さない。消すのは購読・role・cursor・未読の状態で、ログの Message は残す。
  // 同名で作り直したときの cursor は削除時点の seq から始まる (store.ts deletedAt)
  deleteMailbox(name: string): void {
    const mb = this.mustMailbox(name)
    if (mb.attachment) throw new HubError(409, 'mailbox_attached', `mailbox ${name} cannot be deleted while it is attached. Detach it first`)
    this.store.deleteMailbox(name)
    this.lastDetached.delete(name)
    this.projectChanges.delete(name)
    this.attachRefusals.delete(name)
    // C188: the sessions learned for this Mailbox are forgotten, so their later Events do not resolve to it (protocol.md §2 Event)
    for (const [sessionId, owner] of this.sessionMailbox) if (owner === name) this.sessionMailbox.delete(sessionId)
    this.emitUi('mailbox.deleted', { name })
  }

  // 人の操作で 1 件消す。未読でも返信待ちでも消す (design.md §3.14)。詰め直しは次の掃除で行う
  deleteMessage(id: string): void {
    if (!this.store.deleteMessage(id)) throw new HubError(404, 'message_not_found', `message ${id} does not exist`)
    this.emitUi('message.deleted', { ids: [id] })
  }

  // 保存期間の掃除 (起動時と 1 時間ごと)。保存期間が 0 なら何もしない
  sweep(): PurgeResult {
    if (this.readRetentionMs <= 0) return { messages: 0, events: 0 }
    return this.purgeBefore(this.now().getTime() - this.readRetentionMs)
  }

  // 保存期間を待たずに今消す (UI の Purge read)。渡し終えていない・返信待ちの request は残す
  purgeNow(): PurgeResult {
    return this.purgeBefore(this.now().getTime())
  }

  private purgeBefore(cutoff: number): PurgeResult {
    const messages = this.store.deleteMessages(this.store.expiredMessages(cutoff).map((m) => m.id))
    const events = this.store.deleteEvents(this.store.expiredEvents(cutoff).map((e) => e.id))
    this.store.compact()
    if (messages.length) this.emitUi('message.deleted', { ids: messages })
    if (events.length) this.emitUi('event.deleted', { ids: events })
    return { messages: messages.length, events: events.length }
  }

  // 冪等。未読は Mailbox の cursor から再送されるので、attach し直しても失われない
  attach(name: string, input: AttachInput): AttachResult {
    // 定義にない role は拒む (typo で黙って何も届かない事故を防ぐ)。role を省いた (undefined) と null は通す
    if (this.roles && typeof input.role === 'string' && !this.roles.has(input.role)) {
      throw new HubError(400, 'unknown_role', `role ${input.role} is not in roles.json`)
    }
    // 切れている間に別の Attachment が attach していたら、戻ってきた旧 shim は取り返さない (新しい方が勝つ、を守る)。
    // 前の Attachment ID を示さない attach (新しいセッション) は今どおり takeover する
    const current = this.store.getMailbox(name)?.attachment
    if (input.previous && current && current !== input.previous) {
      throw new HubError(409, 'successor_attached', `another session attached to mailbox ${name} while it was disconnected. Do not attach it again`)
    }
    // 接続中の Mailbox に、別のフォルダ (project) からは attach させない (C103)。同じフォルダの takeover、接続のない Mailbox への attach
    // (移動したフォルダ。projectChanged の警告つき)、cwd のない attach は今のとおり
    const owner = current ? this.store.getMailbox(name) : undefined
    if (owner?.project && input.cwd && normalizeProjectPath(owner.project) !== normalizeProjectPath(input.cwd)) {
      // C181: the refusal is kept (and shown) until the next successful attach; the 409 says what the shim needs to retry (graceMs)
      const refusal: AttachRefusal = { at: this.now().toISOString(), folder: input.cwd, holder: owner.project, client: input.client }
      this.attachRefusals.set(name, refusal)
      this.emitUi('attachment.refused', { mailbox: name, ...refusal })
      throw new HubError(
        409,
        'project_mismatch',
        `mailbox ${name} is connected, and a session in ${owner.project} is using it. It cannot be attached from ${input.cwd}. Start under another Mailbox name (for team, pass --mailbox <name>)`,
        { holder: owner.project, refused: input.cwd, graceMs: this.disconnectGraceMs },
      )
    }
    const { mailbox, created } = this.store.ensureMailbox(name, input.role)
    if (created) this.emitUi('mailbox.created', mailbox)

    // takeover: 排他・新しい方が勝つ (design.md §9-1)
    const superseded = mailbox.attachment
    const previous = superseded ? this.attachments.get(superseded) : undefined
    if (superseded) this.endAttachment(superseded, 'superseded')
    // 同じセッションの attach し直し (shim の再起動など) は切り離しではない
    if (previous?.sessionId && previous.sessionId !== input.sessionId) this.supersededSessions.add(previous.sessionId)
    if (input.sessionId) this.supersededSessions.delete(input.sessionId)

    const at: Attachment = {
      attachmentId: newId('at'),
      mailbox: name,
      client: input.client,
      sessionId: input.sessionId,
      cwd: input.cwd,
      attachedAt: this.now().toISOString(),
      leaseUntil: '',
    }
    this.attachments.set(at.attachmentId, at)
    // 同じセッションの attach し直し (/mcp の再接続などで古い方が猶予中に残っていた) は交代ではないので出さない
    if (previous && !(previous.sessionId && previous.sessionId === input.sessionId)) this.takeovers.set(at.attachmentId, { at: at.attachedAt, previous })
    this.store.setAttachment(name, at.attachmentId)
    this.lastDetached.delete(name)
    this.attachRefusals.delete(name)
    this.recordProject(name, mailbox.project, input.cwd, at.attachedAt)
    // attach ツールで Mailbox を切り替えても、session の対応は最新の attach に追従する
    if (input.sessionId) this.sessionMailbox.set(input.sessionId, name)
    // stream を開かないクライアント (polling) もあるので、切断の猶予ではなくリースで待つ
    this.renewLease(at.attachmentId)
    this.emitUi('attachment.attached', at)
    const skipped = this.trimUnread(name, input.maxAgeMs ?? this.unreadMaxAgeMs, input.maxUnread ?? this.unreadMax)

    return {
      attachmentId: at.attachmentId,
      role: mailbox.role,
      roleDescription: (mailbox.role && this.roles?.get(mailbox.role)?.description) || null,
      language: this.language,
      // 省いた分だけ進んでいる (store の Mailbox は書き込みのたびに差し替わる)
      cursor: this.mustMailbox(name).cursor,
      truncated: skipped > 0,
      skipped,
      leaseUntil: at.leaseUntil,
      superseded,
    }
  }

  // 長く離れた後の attach に古い未読を一度に流し込まない (design.md §3.3)。maxAgeMs より古いものと、
  // 新しい maxUnread 件より前のものを放棄済みとして cursor を進める。未読は seq 順なので、捨てるのは常に先頭の連続した範囲。
  // Message のログは消さない (UI からは見える)。戻り値は捨てた件数
  private trimUnread(name: string, maxAgeMs: number, maxUnread: number): number {
    const unread = this.store.unread(name)
    let drop = maxUnread > 0 ? Math.max(0, unread.length - maxUnread) : 0
    if (maxAgeMs > 0) {
      const cutoff = this.now().getTime() - maxAgeMs
      while (drop < unread.length && Date.parse(unread[drop]!.ts) < cutoff) drop++
    }
    if (drop === 0) return 0
    // 放棄した分は渡していないので、受領の確認待ちにも数えない (received も進める)
    this.acking(name, () => this.store.advanceReceived(name, unread[drop - 1]!.seq))
    return drop
  }

  detach(attachmentId: string): void {
    this.mustAttachment(attachmentId)
    this.endAttachment(attachmentId, 'closed')
  }

  // attach の後に分かったクライアント名を記録する。shim は role の説明を取るため initialize より前に attach する (protocol.md §3)
  updateAttachment(attachmentId: string, patch: { client: string }): Attachment {
    const at = this.mustAttachment(attachmentId)
    if (at.client !== patch.client) {
      at.client = patch.client
      this.emitUi('attachment.updated', at)
    }
    return at
  }

  // リースを延ばす。応答は延ばした後の期限
  heartbeat(attachmentId: string): { leaseUntil: string } {
    this.mustAttachment(attachmentId)
    return { leaseUntil: this.renewLease(attachmentId) }
  }

  // 期限に来たとき stream が開いていれば延ばし直す (stream が生きている間はリースを保つ)。なければ detach する
  private renewLease(attachmentId: string): string {
    const at = this.mustAttachment(attachmentId)
    at.leaseUntil = new Date(this.now().getTime() + this.leaseMs).toISOString()
    clearTimeout(this.leaseTimers.get(attachmentId))
    const t = setTimeout(() => {
      this.leaseTimers.delete(attachmentId)
      if (!this.attachments.has(attachmentId)) return
      if (this.sinks.has(attachmentId)) this.renewLease(attachmentId)
      else this.endAttachment(attachmentId, 'lease_expired')
    }, this.leaseMs)
    t.unref()
    this.leaseTimers.set(attachmentId, t)
    return at.leaseUntil
  }

  // stream が切れた状態が disconnectGraceMs 続いたら detach する
  private armGrace(attachmentId: string): void {
    this.clearGrace(attachmentId)
    const t = setTimeout(() => {
      this.graceTimers.delete(attachmentId)
      if (!this.sinks.has(attachmentId)) this.endAttachment(attachmentId, 'disconnected')
    }, this.disconnectGraceMs)
    t.unref()
    this.graceTimers.set(attachmentId, t)
  }

  private clearGrace(attachmentId: string): void {
    clearTimeout(this.graceTimers.get(attachmentId))
    this.graceTimers.delete(attachmentId)
  }

  // superseded だけ stream に terminated を送ってから閉じる。ほかは detached として Mailbox に残す
  private endAttachment(attachmentId: string, reason: 'superseded' | DetachReason): void {
    const at = this.attachments.get(attachmentId)
    if (!at) return
    this.clearGrace(attachmentId)
    clearTimeout(this.leaseTimers.get(attachmentId))
    this.leaseTimers.delete(attachmentId)
    this.attachments.delete(attachmentId)
    this.takeovers.delete(attachmentId)
    const mb = this.store.getMailbox(at.mailbox)
    if (mb?.attachment === attachmentId) this.store.setAttachment(at.mailbox, null)
    const sink = this.sinks.get(attachmentId)
    this.sinks.delete(attachmentId)
    if (reason === 'superseded') {
      sink?.close('superseded')
      this.emitUi('attachment.superseded', { ...at, reason })
      return
    }
    sink?.close()
    const detached: DetachedAttachment = { ...at, detachedAt: this.now().toISOString(), reason }
    this.lastDetached.set(at.mailbox, detached)
    this.emitUi('attachment.detached', detached)
  }

  // stream を開く。after より後の未読を seq 順に送ってから新着を流す。
  // 同じ Attachment で開き直したら古い stream は閉じる。戻り値で登録を外す
  openStream(attachmentId: string, after: number, sink: AttachmentSink): () => void {
    const at = this.mustAttachment(attachmentId)
    const old = this.sinks.get(attachmentId)
    this.sinks.set(attachmentId, sink)
    this.clearGrace(attachmentId)
    this.renewLease(attachmentId)
    old?.close()
    // store の追記と配信は同期的に進むので、未読の送信と登録の間に新着が割り込むことはない
    for (const m of this.store.unread(at.mailbox, after)) sink.message(m)
    // 相手から切られたときだけここに来る (開き直し・終了では先に sinks から外れている)
    return () => {
      if (this.sinks.get(attachmentId) !== sink) return
      this.sinks.delete(attachmentId)
      this.armGrace(attachmentId)
    }
  }

  // received (inbox で返した範囲) があれば受領の確認として received も進める (protocol.md §4)。
  // 範囲が received の直後から続いているときだけ進める。間に確認のない分 (channel で渡しただけ) があれば飛び越えない
  ack(attachmentId: string, upTo: number, received?: { first: number; last: number }): { cursor: number; received: number } {
    const name = this.mustAttachment(attachmentId).mailbox
    this.renewLease(attachmentId)
    this.acking(name, () => {
      if (received) {
        const next = this.store.addressed(name, this.mustMailbox(name).received, 1)[0]
        if (!next || next.seq >= received.first) this.store.advanceReceived(name, received.last)
      }
      this.store.advanceCursor(name, upTo)
    })
    const after = this.mustMailbox(name)
    return { cursor: after.cursor, received: after.received }
  }

  // cursor と received を進める経路 (やりとりの Message・inbox の ack・attach の放棄。protocol.md §4) は、すべてここを通す。
  // 実際に進んだときだけ mailbox.acked を UI に流す (未読数・確認待ちの数が変わるのはこのとき)
  // Mailbox がなければ知らせずに change だけ行う (知らせのために送信や ack を失敗させない)
  private acking<T>(name: string, change: () => T): T {
    const before = this.store.getMailbox(name)
    const out = change()
    const after = this.store.getMailbox(name)
    if (before && after && (after.cursor > before.cursor || after.received > before.received)) this.emitAcked(name)
    return out
  }

  private emitAcked(name: string): void {
    const mb = this.mustMailbox(name)
    this.emitUi('mailbox.acked', { name, cursor: mb.cursor, received: mb.received, unconfirmed: this.store.unconfirmed(name).length })
  }

  // polling 経路 (protocol.md §3 の inbox)。読むだけで cursor は進めない (進めるのは ack)。
  // unconfirmed なら、渡したが受領の確認がない分 (received より後) も返す (channel が捨てられたときの取り直し)。
  // 残りがなければ、宛先でない分も含めて採番済みの seq まで見終えているので、次の after をそこまで進める (同じ範囲を走査し直さない)
  inbox(name: string, after: number, limit: number, unconfirmed = false): InboxResult {
    const mb = this.mustMailbox(name)
    const start = Math.max(after, unconfirmed ? mb.received : mb.cursor)
    const found = this.store.addressed(name, start, limit + 1)
    const hasMore = found.length > limit
    const messages = found.slice(0, limit)
    return {
      messages,
      cursor: hasMore ? messages.at(-1)!.seq : Math.max(start, this.store.lastSeq),
      truncated: false,
      hasMore,
      nextPollMs: hasMore ? 0 : INBOX_POLL_MS,
    }
  }

  cursorOf(attachmentId: string): number {
    const at = this.mustAttachment(attachmentId)
    return this.mustMailbox(at.mailbox).cursor
  }

  subscribe(name: string, topic: string): Mailbox {
    this.mustMailbox(name)
    if (this.store.subscribe(name, topic)) this.emitUi('subscription.changed', this.store.getMailbox(name))
    return this.mustMailbox(name)
  }

  unsubscribe(name: string, topic: string): Mailbox {
    this.mustMailbox(name)
    if (this.store.unsubscribe(name, topic)) this.emitUi('subscription.changed', this.store.getMailbox(name))
    return this.mustMailbox(name)
  }

  // cwd のない attach (cwd を申告しないクライアント) では project を変えず、前の警告も外す
  private recordProject(name: string, before: string | null, cwd: string | undefined, at: string): void {
    this.projectChanges.delete(name)
    if (!cwd) return
    if (before && normalizeProjectPath(before) !== normalizeProjectPath(cwd)) this.projectChanges.set(name, { at, from: before })
    this.store.setProject(name, cwd)
  }

  // GET /mailboxes 向け。実効購読・未読数・溜まりの材料 (backlog)・Attachment と、接続していなければ最後に detached になった Attachment、
  // 接続中の Attachment が takeover で始まったなら切り離した旧 Attachment を添える
  describeMailboxes() {
    return this.store.listMailboxes().map((mb) => {
      const attachment = mb.attachment ? (this.attachments.get(mb.attachment) ?? null) : null
      const { unread, unconfirmed, backlog } = this.store.summary(mb.name)
      return {
        ...mb,
        effectiveSubscriptions: this.store.effectiveSubscriptions(mb.name),
        unread,
        unconfirmed,
        backlog,
        attachment,
        detached: attachment ? null : (this.lastDetached.get(mb.name) ?? null),
        takeover: attachment ? (this.takeovers.get(attachment.attachmentId) ?? null) : null,
        projectChanged: this.projectChanges.get(mb.name) ?? null,
        attachRefused: this.attachRefusals.get(mb.name) ?? null,
      }
    })
  }
}
