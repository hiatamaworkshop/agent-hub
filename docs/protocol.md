# Protocol specification (draft)

Update it with what verification finds during implementation. Field names are provisional.
For the background of the terms and the model, see design.md §3.3 (Mailbox and Attachment), §3.5 (subscriptions and roles), §3.6 (message kinds) and §7 (relation to MCP Events).

## 1. Common

- Base URL: `http://127.0.0.1:<port>` (default `7777`, changed with `HUB_PORT`)
- Authentication: required on every endpoint (except serving the UI's static files, `/` and `/shared/card-state.js`).
  - shim / hooks: `Authorization: Bearer <token>`. `HUB_USER_TOKEN` (optional, C207) is a second Bearer token for the human: with it set, `HUB_TOKEN` cannot send a Message without an Attachment (403 `user_token_required`, §2 `from`).
  - Browser: a cookie. `GET /?token=<token>` (the user token when `HUB_USER_TOKEN` is set, else `HUB_TOKEN`) checks the token, sets an `HttpOnly; SameSite=Strict` cookie and redirects to `/`.
    A state-changing request authenticated by cookie gets 403 unless its `Origin` is the Hub's own origin.
  - No or wrong authentication is 401. If there is an `Authorization` header it takes precedence over the cookie and decides on its own.
  - The cookie's value is not the token itself but a value derived from it.
- Error response: `{ "error": "<code>", "message"?: "…", "issues"?: [{ "path", "message" }] }`. Exceeding the body limit (413) returns the same shape.
- Error codes named in this document: `reply_to_not_found` (400, `POST /messages`), `reply_not_received` (400, a reply to a Message the replying Mailbox neither received nor sent; §3, C86), `self_address` (400, a Mailbox's Message or unedited forward whose resolved address is itself; §3, C192, C195), `message_not_found` (404), `payload_too_large` (413), `project_mismatch` (409, attach; C103), `user_token_required` (403, `POST /messages` and `POST /messages/:id/forward` with `HUB_TOKEN` and no Attachment while `HUB_USER_TOKEN` is set; §2 `from`, C207). Each endpoint in §3 lists its own.
- Time: ISO 8601 UTC strings.
- id: a string (ULID recommended; sortable by time).
- `seq`: an integer that increases monotonically across the whole Hub. Used for message order and cursors.
- Mailbox and role names: `^[a-z0-9][a-z0-9_.-]{0,63}$`. They go into URL paths as they are.

## 2. Data model

### Mailbox (a long-lived logical address)
```json
{
  "name": "rev-a",
  "role": "reviewer | null",
  "createdAt": "…",
  "subscriptions": ["agent.main"],
  "cursor": 41,
  "received": 38,
  "project": "C:/work/cairn | null",
  "attachment": "at_01H… | null"
}
```
- `project`: the `cwd` of the last Attachment that attached (the string as declared). An attach without `cwd` does not change it. A Mailbox restored from a log older than this field is `null` until the next attach. An attach from a different `project` than last time is reported in `projectChanged` of `GET /mailboxes` (§3, response shapes; design.md §3.3).
- `subscriptions`: individual subscriptions only. The effective subscriptions are their union with the role's default subscriptions, computed by the Hub every time.
- `cursor`: the acked watermark. Every `seq` up to it has been delivered (or abandoned by the attach-time limit).
- Unread = messages for this Mailbox (direct address + its role + effective subscription topics) with `seq > cursor`.
- `received`: the watermark up to which receipt is confirmed (`received ≤ cursor`). Messages for this Mailbox with `received < seq ≤ cursor` are the ones "handed but not confirmed" (unconfirmed). Delivery states are in §4. At creation it equals `cursor`. A Mailbox restored from a log in the earlier format without `received` records everything up to the `cursor` restored at startup as confirmed.
- Created automatically on the first attach. Deleted only explicitly with `DELETE /mailboxes/:name`. A connected (attached) Mailbox cannot be deleted (409).
- `cursor` starts at 0. Direct messages and role messages with a `project` that arrived before creation become unread (a Mailbox is a logical address, so messages reach it even before there is a receiver).
  Role messages without a `project` reach only the Mailboxes that had that role when they were sent (so old requests do not flow into a Mailbox of another project created later; design.md §6.1p).
  If a Mailbox of the same name is deleted and recreated, it starts at the `seq` of the deletion (direct messages from before the deletion are not resent).
- For topic messages, only those **after the `seq` at which you subscribed** become unread. A role's default subscriptions count from when the Mailbox took that role.
  This keeps a subscription from pouring the whole past log in.

### Role definitions (the Hub's configuration file `roles.json`)
```json
{
  "reviewer": {
    "description": "Reviews changes. Reads review requests and returns findings as a reply",
    "subscribe": ["review.request"]
  },
  "deployer": {
    "description": "Deploys. …",
    "subscribe": ["deploy.request"]
  }
}
```
- The path is `HUB_ROLES_FILE` (default `roles.json` at the repository root; a relative path resolves from the folder the Hub started in). The Hub reads it once at startup; changes take effect on restart. The sample is `roles.example.json`.
- Fields: `description` (required, a string) and `subscribe` (required, an array of topic names, same rule as Mailbox names). **Other fields are kept, not dropped**, so that a declaration of message shapes (design.md §3.11) can be added later without changing the format. The current Hub does not read them.
- If the shape is wrong (not readable as JSON, a role or topic name breaks the rule, a required field is missing or has the wrong type), the Hub stops at startup and prints the file name and the location. It does not silently fall back to defaults.
- Without the file the Hub behaves as in P0 (role names are not checked, and there are no default subscriptions or descriptions).
- The shim puts `description` into the MCP `instructions` (attach's `roleDescription`; the shim attaches before the answer to initialize to get it: before the client sends initialize when the environment decides the project, and during initialize after roots/list otherwise; design.md §3.7).
- An attach with a role that is not defined is 400 `unknown_role` (when the file exists).

### Attachment (a temporary session connection)
```json
{
  "attachmentId": "at_01H…",
  "mailbox": "rev-a",
  "client": "claude-code | codex | … (the MCP clientInfo.name, up to 64 characters)",
  "sessionId": "… (environment variable CLAUDE_CODE_SESSION_ID; omitted if absent)",
  "cwd": "…",
  "attachedAt": "…",
  "leaseUntil": "…"
}
```

### Event (from the detection side, such as hooks, to the Hub)
```json
{
  "id": "e_…",
  "ts": "2026-10-16T12:00:00Z",
  "kind": "turn.end | turn.failed | question | question.answered | permission | permission.resolved | notification | session.boundary | session.start | model.switch",
  "source": "claude-code",
  "sessionId": "…",
  "mailbox": "reviewer (only when resolved)",
  "changes": { "head": "…", "changed": ["…"], "untracked": ["…"] },
  "superseded": true,
  "payload": { "...": "the hook input as is (may include agent_hub_git; permission.resolved alone drops tool_response and tool_input)" }
}
```
- `superseded` is set only on Events from a session cut off by a takeover (that has not attached again in the same session since). `mailbox` is as resolved, but the session now in that Mailbox is the successor. The record of the cut-off lives only in the Hub's memory and is not set after a Hub restart.
- From hooks, an HTTP hook sends its input JSON as is to `POST /events/<source>` (design.md §6.1b). The Hub picks a converter by the `<source>` in the path, puts the input in `payload` as is, and the converter decides `kind`. `source` is the client that was converted (`claude-code` and `antigravity` today), and it determines the shape of `payload`. `POST /events` without `<source>` is treated as `claude-code` (for hook settings handed out before the source was named in the path).
- The converter for Claude Code hooks (`src/hub/events.ts`):

| Hook input | `kind` |
|---|---|
| `Stop` | `turn.end`. If the input has `agent_hub_git`, it goes into `changes` ("Facts of the change" below) |
| `StopFailure` | `turn.failed`. When a turn ended on an API error (usage limit and the like). `payload.error` holds the kind (`rate_limit` and so on), `payload.last_assistant_message` the error text. The UI shows `error: rate_limit` as Paused (design.md §3.15) |
| `PreToolUse` + `tool_name: AskUserQuestion` | `question` |
| `PostToolUse` + `tool_name: AskUserQuestion` | `question.answered` |
| `PostToolUse` / `PostToolUseFailure` + any other tool | `permission.resolved` only when the previous Event of the same session is `permission` (a sign that it was allowed; `payload.tool_name` holds the tool name). `tool_response` and `tool_input` are dropped from the payload. When denied, no hook arrives (design.md §6.1s) |
| `Notification` + `notification_type: permission_prompt` | `permission`. Not taken in, however, if the previous Event of the same session is a `question` within 60 seconds (it also fires for the question dialog; design.md §6.1c) |
| `SessionStart` | `session.start`. The kind of start is `payload.source`. `payload.model` is sometimes missing, so it is used only when present (the card's model; C61) |
| `PostModelSwitch` | `model.switch`. `payload.from_model` / `payload.to_model`. Arrives on `/model` changes and on restore at resume (C61) |
| Any other `Notification` (`idle_prompt`, `agent_needs_input`, `elicitation_dialog` and so on) | `notification`. The kind is in `payload.notification_type` |
| Any other hook, and tools other than `AskUserQuestion` not following a permission wait | Not taken in |

- The converter for Antigravity's hooks (`source` `antigravity`; C182, design.md §6.1ai; the hook names and fields are the ones its shipped `hooks.md` gives, camelCase on stdin): `SessionStart` → `session.start`, `Stop` → `turn.end`, or `turn.failed` when `error` is a non-empty string (the Stop of a normal turn has `error: ""`). `PreInvocation`, `PostInvocation`, the tool hooks and any other hook are not taken in (`unsupported_hook`). The session is `conversationId`, the model is `modelName` (read by the card for session.start and turn.end; design.md §3.15), and the payload is kept as is (the transcript is not read). The Mailbox is resolved in the usual order, with `X-Hub-Mailbox` as the poster sends it. The hooks are `tools/hooks/hooks.json`, and the command is `tools/hooks/post-event.mjs --source antigravity --no-git` (`--source` names the path, `POST /events/<name>`; without it the poster posts to `claude-code`).
- **Facts of the change** (`changes`; the decision on open question 1 of design.md §3.11): the Hub checks `agent_hub_git`, which `tools/hooks/post-event.mjs` (the Stop command hook) adds to the input, and puts it in `changes`. The Hub does not run git.
  - Shape: `agent_hub_git: { head: string, changed: string[], untracked: string[] }`. `head` is the full sha of HEAD (1-64 characters), `changed` is `git diff --name-only HEAD`, `untracked` is `git ls-files --others --exclude-standard`. Paths are relative to the repository root; each array holds up to 1000 entries.
  - If the shape does not match, only `changes` is dropped and the Event is still recorded. It stays in `payload` as input. Old hooks without the field work as before (no `changes`).
  - The UI shows the count of `changed + untracked` on `turn.end`. Without `changes` it shows nothing.
- `report_event` sends with an explicit `kind` (`session.boundary` is for this path; `report_event` is deferred; design.md §3.4).
- Events are only shown in the UI; they are not delivered to Mailboxes as topics (design.md §9-2).
- Converters are kept per client (`CONVERTERS` in `src/hub/events.ts`). Another client's hooks are mapped to the same `kind`s by their own converter and sent to their own `<source>` path. The Hub's storage format depends only on `kind` (design.md §3.7). The UI knows the `payload` keys per `source` so it can read what to display (the question text and so on).
- The Hub resolves `mailbox` in this order: the Mailbox mapped to `payload.session_id` (declared by the shim's attach, or recorded as below) → the `X-Hub-Mailbox` header (only when it fits the Mailbox name rule) → the folder name of `payload.cwd` (only when a Mailbox of that name exists). If it cannot be resolved, it goes to the UI empty (design.md §3.4). The sessions recorded for a Mailbox are forgotten when that Mailbox is deleted (C188): their later Events, and `GET /mailboxes/resolve` for those `session_id`s, no longer resolve to it, and the other Mailboxes' sessions are kept.
  When the header or cwd resolves it, the Hub remembers that `session_id` and uses the first method from then on (in the Hub's memory only; after a restart the shim's attach restores it).
- `id` is made deterministically only when the upstream has a unique value. Today that is only `question` / `question.answered` / `permission.resolved`, made from `session_id` and `tool_use_id`. If the same `id` arrives again, it is not recorded and `duplicate: true` is returned.
  `Stop` and `Notification` have no unique value (they can fire several times in one prompt), so the Hub numbers them. We chose to show duplicates rather than merge different waits into one and hide them.

### Message
```json
{
  "id": "m_01H...",
  "seq": 42,
  "ts": "…",
  "kind": "request | reply | notice",
  "from": { "type": "user | mailbox", "id": "browser | rev-a", "role": "reviewer | null" },
  "to": { "type": "mailbox | role | topic | user", "id": "…", "project": "C:\\work\\vcp (role messages only, optional)" },
  "body": "the body (a string)",
  "replyTo": "m_… (required for kind=reply)",
  "forwardedFrom": "m_… (for an unedited forward; the id of the original message)",
  "forwardedSender": { "type": "mailbox", "id": "deployer", "role": "deployer | null" },
  "meta": { "files": [{ "id": "f_…", "mime": "image/png", "size": 27068, "width": 1568, "height": 784 }] }
}
```
- `kind`: required. Anything outside the enumeration is 400. `reply` without `replyTo` is 400. The meanings are in design.md §3.6.
- `from`: **set by the Hub**. Ignored if the request contains it. Decided as follows.
  - Cookie authentication (browser): `user:browser`
  - Bearer + `X-Hub-Attachment: <attachmentId>` (shim): that Attachment's Mailbox and role. An Attachment that does not exist is 404
  - Bearer only (curl and the like): `user:cli`. With `HUB_USER_TOKEN` set, only that token gives this; `HUB_TOKEN` without an Attachment is 403 `user_token_required`, on `POST /messages` and `POST /messages/:id/forward` (C207)
  - This records how the request authenticated, not who is behind it: a holder of the token can attach as any Mailbox, send without an Attachment as `user:cli`, and compute the cookie (design.md §4); setting `HUB_USER_TOKEN` narrows it.
- `to`: may be omitted if there is `replyTo`; the original message's `from` (`user:browser`, `mailbox:rev-a`) becomes the address.
- `to.type = user`: delivered to no Mailbox; shown only in the UI (the address for replies to the browser, symmetric with `from`).
  `id` is limited to `browser` / `cli`, the same as the senders the Hub sets; anything else is 400 (so a send that picked the wrong type when it meant `mailbox` is not accepted).
- `to.type = role`: delivered to every Mailbox with that role. If there is none, it is accepted rather than rejected with 400, and becomes unread for Mailboxes that attach with that role later.
  - `to.project` (optional, role messages only; 400 on other types): the path of a working folder. If present, the message goes only to Mailboxes whose `project` is the same (compared after normalizing separators, trailing separators and the case of the drive letter). Mailboxes without a `project` do not receive it.
  - If the sender is a Mailbox (`X-Hub-Attachment`) and omits `to.project`, the Hub fills in the sender Mailbox's `project` (nothing if the sender has no `project`). To cross projects, address `mailbox:` or give `to.project` explicitly. Nothing is filled in for the browser or curl (design.md §9-7).
  - The filled-in `project` stays in the stored Message's `to` and is visible in the response, the UI and `GET /messages`. The `to` of an unedited forward is treated the same way.
- Unedited forward (`POST /messages/:id/forward`): `body`, `kind`, `replyTo` and `meta` are copied from the original message as they are. `from` is the person who forwarded (set by the Hub by the rule above); the author of the body is kept separately in `forwardedSender`.
  When a forward is forwarded, `forwardedFrom` / `forwardedSender` point at the original (showing where the body came from in one step). A forward without `forwardedSender` (records from before this field was added) can exist.
  A human's covering note is not included in the forward. The UI sends it as a separate message (`request` or `notice` from `user:browser`) before the forward. It used to be separate partly because Channels carried only the known keys of `files`; C160 lifted that restriction (§6, design.md §6.1ad), and the note stays a separate message until a change of its own decides otherwise.
- `meta`: optional. A JSON object set by the sender. Up to 8KB serialized. Keys match `^[a-z][a-z0-9_]{0,31}$`. The only key the Hub interprets is the known key `files`; other keys pass through untouched. An empty `{}` is not stored.
- `meta.item`: set by the UI on a request built from a roadmap item (design.md §3.15), and by the shim when an agent passes `item` to `post_message` (§5; the shim sets `source: null, promise: null`, with `project` from its Mailbox (for a reply that names `item`, the original's item `project` when it has one; C89), and a reply without `item` copies `id` and `project` from the original's `meta.item`). Only requests the human wrote count toward an item's card: not Messages from a Mailbox, not unedited forwards. `{ "id": "C8", "project": "<the index's project>", "source": "docs/roadmap.md", "promise": "<fingerprint of the promise at the time of sending>" | null, "conditions"?: ["<done-when wording>", …], "done"?: <number> }`. The Hub passes it through without interpreting it. The UI uses it to show, per item, requested / reported (whether that request has a reply) and changes to the promise after sending (a different fingerprint and the diff of the wording). `conditions` is omitted if it does not fit within the meta limit. `done` (C22) is the item's `conditions.done` in the index at sending time, a number; it is optional, and a request without it is read as before (requested / reported only, never reflected)
- `meta.files`: sent as `[{ "id": "f_…" }]` (up to 4; duplicates are merged). The Hub checks that each id exists (400 otherwise, with the id in the message) and on storing rewrites each from its record as `{ id, mime, size, width, height }`. A mime or size set by the sender is discarded.
- **Recipients (C99)**: when a Message is sent, the Hub records in the log which Mailboxes received it (the recipients: the Mailboxes that were then addressed by name, by role, or by a subscribed topic, including unattached ones). This record is not part of the Message as returned (`GET /messages` does not show it). It survives restarts and compaction.
  "Received" for a reply means handed: a Mailbox received a Message when it is in this record **or** is a recipient now by the current rule (C114). A reply's check (§3, C86), the hint for the open request (`reply_not_received`) and the closing of requests below all use it. So a later change of role, subscriptions, `project` or `cwd` does not take a received Message away, and a Mailbox handed the Message after it was sent (one that first attached without a `cwd` and then attaches with the project's, one that re-attaches from a moved folder after a `role @ <new folder>` request, a direct address before creation) has received it too. Role messages without a project and topic messages are judged by `seq` in the current rule (the role or subscription must predate the Message), so a Mailbox that was never handed them is still refused. A Message from before this record was added is judged by the current rule only. The record is by name: a Mailbox deleted and created again under the same name is the same recipient. Log lines written before C114 also carry `known` (the Mailboxes that existed at send time); it is ignored on load and no longer written.
- **Conversation Messages**: `request` or `reply`. Not `notice` (a notice that asks for no reply) or unedited forwards (someone else's body). Used only for the following two things, as a sign that the sender acted in response to the other side (roadmap C28, C39).
  1. Closing the other side's request that awaits a reply (awaiting reply, below).
  2. Turning what had been handed to the sender's Mailbox into confirmed receipt (§4).
- **Awaiting reply**: a `kind: request` for which there is not yet a Message (reply) with it as `replyTo`, and which has not been closed by a conversation Message.
  - Request R is closed by a later conversation Message from R's receiver to R's sender. The receiver is the Mailbox that received R (the recipients recorded when R was sent; the Mailbox R was addressed to, or the human, for messages to the human). To the sender means, for a Mailbox, a Message that it received as a direct or role message (recorded in the same way); for the human, a message to the human. The human's `browser` and `cli` are treated as the same person. R's sender's own Messages do not close it.
  - Which requests a Message closes depends on its `replyTo` (C157). If the `replyTo` names an open request R from that party, the Message closes R only, so requests sent in parallel to one party stay open until each has its own reply. Without a `replyTo`, or with one that names no open request from that party, it closes every open request from that party, as before. This sweep is the only way one Message closes several requests.
  - The closing is not recorded; it is derived from the order of the log (the same after a restart). Compaction writes it on the same `replied` line as a reply, and the part of the compacted file is not re-derived on replay (re-deriving it with a Mailbox's current role or project could close requests that did not close while things were running).
  - **Messages written before the change (C157).** The log holds a line `{"op":"closing","rule":"reply-to"}`, written once at the first start after the change, after the lines that were already there. Messages before that line close by the old rule (every open request from the party, whatever `replyTo` names); Messages after it close by the rule above. Compaction writes the same line after its `seq` line, so a compacted file replays the same way. A log compacted before the change has no such line; its closings are on `replied` lines, so it replays as it did. The line is in the log only, not in `GET /messages`.
- **Retention** (design.md §3.14): a Message for which every existing receiver Mailbox has `cursor ≥ seq` (met at sending if there is no receiver Mailbox) and whose `ts` is older than `HUB_READ_RETENTION_HOURS` (default 24, fractions allowed; 0 means never delete automatically) is deleted by the cleanup at startup and every hour.
  Requests awaiting a reply (above), however, are not deleted automatically. Events are deleted by the retention period alone. Manual deletion is `DELETE /messages/:id` and `POST /messages/purge` (§3).
  A deleted Message does not appear in `GET /messages`; naming it in `replyTo` is 400 `reply_to_not_found`, and forwarding it is 404 `message_not_found`. `seq` does not roll back on deletion.

## 3. The Hub's HTTP API

### Detection side / common
| Method | Path | Content |
|---|---|---|
| POST | `/events/:source` | Registers an Event and then delivers it to the UI over SSE (`event`). Accepts an HTTP hook's input JSON as is and normalizes it with the converter for `:source` (header `X-Hub-Mailbox` optional). A `:source` without a converter is 404 `unknown_source`. The converters are `claude-code` (Claude Code hooks) and `antigravity` (Antigravity's `hooks.json`, C182: `SessionStart` → `session.start`, `Stop` → `turn.end` or `turn.failed` when `error` is set; the mapping is in §2, after the Claude Code table). `POST /events` (without `:source`) is the same as `claude-code`. The response is 200: `{ id, kind, mailbox, duplicate }` if taken in, `{ ignored: "<reason>" }` if not (`unsupported_hook` / `unsupported_tool` / `question_prompt` / `no_hook_event_name`). It takes no part in the hook's decision. A body that is not a JSON object is 400; over 1MB is 413 `payload_too_large` |
| POST | `/events` | The same as `POST /events/claude-code` (no `:source`; kept for hook settings already handed out, design.md §3.7) |
| GET | `/events?limit=<n>` | Returns the newest `limit` Events (default 100, max 1000), oldest first. Response `{ "events": [...] }` |
| POST | `/messages` | Creates a Message and delivers it (the address is `to`). The body is `kind` / `to` / `body` / `replyTo?`. The response is 201: the created Message plus `recipients` (an array of the Mailbox names delivered to, including unconnected ones) and `unattached` (the Mailboxes in `recipients` not attached now; nobody reads it until they attach; C49). These two appear only in the response and are not stored in the Message. Empty for anything other than a `user` message means it reached nobody (it is still accepted). A `replyTo` that does not exist is 400 `reply_to_not_found`. A reply from a Mailbox (an Attachment's `X-Hub-Attachment`) whose `replyTo` is neither a Message that Mailbox received nor a Message it sent is 400 `reply_not_received` (C86). A Message from a Mailbox whose resolved address is that same Mailbox (`to` names it, or `to` is omitted on a reply to its own Message) is 400 `self_address`, with a message that says to omit `to` to answer the request's sender, or to name another address; nothing is stored or delivered (C192). A role or topic that includes the sender is not refused, and a `user` sender is not affected. "Received" is the recipients recorded when that Message was sent, or a recipient now (§2 Recipients, C99, C114): addressed to the Mailbox by name, by its role, or by a subscribed topic at that time, a forwarded copy it received, or a Message handed to it later (a project-scoped role message once it attaches in that project). Later changes of role, subscriptions, `project` or `cwd` do not make a request not received. The message names the oldest open request that Mailbox received (its `id`, `seq` and sender), so the agent can retry with that `replyTo`, or says it has none. Nothing is stored or delivered. A reply from the human (`from.type === "user"`) is not restricted. A takeover keeps the Mailbox name, so the new Attachment may reply to what the old one received. Body limit 1MB (over it, 413 `payload_too_large`) |
| GET | `/messages?after=<seq>&limit=<n>` | History (`limit` default 100, max 1000). Response `{ "messages": [...], "lastSeq": <seq> }` |
| GET | `/messages/:id` | One stored Message, as is (`meta` is not interpreted). 404 `message_not_found` for an unknown or deleted id. The shim reads a reply's original with it to inherit `meta.item` (C77) |
| GET | `/mailboxes` | List of Mailboxes (role, effective subscriptions, unread count, Attachment state) |
| GET | `/mailboxes/resolve?session_id=<id>&cwd=<path>` | Which Mailbox a session is, in the order Events are resolved (§2 Event, design.md §3.4): the Mailbox the Hub has learned for `session_id` (from attach, or from an Event already resolved), then the header `X-Hub-Mailbox` (any valid name, as for Events), then the folder name of `cwd` when a Mailbox of that name exists. All three are optional. Response `{ "mailbox": "<name>" \| null }`. Read-only: unlike an Event, a session resolved here is not learned and no Attachment gets its `session_id`. The SessionStart hook `tools/hooks/session-restore.mjs` asks it, then reads that Mailbox in `GET /mailboxes` (C161) |
| GET | `/roles` | The roles in roles.json. `{ "roles": [{ "name", "description", "subscribe": [...] }] }` (unknown fields are not returned). `{ "roles": null }` if there is no roles.json. Lets the UI choose a `role:` address even for a project that has no Mailbox yet ("A project is a value" in design.md §3.15) |
| GET | `/config` | The validated values of `hub.config.json` and the warnings found while reading it. `{ "config": { "projects": { "olderDays": 30 } }, "warnings": ["..."] }`. Behind the token like the other routes. Read-only: there is no PUT / POST / DELETE for it, and a missing, non-JSON or partly bad file gives defaults for those values (never an error). Read once at startup from `HUB_CONFIG_FILE` (default `hub.config.json` at the repository root); changes take effect on restart. The response also has `limits`, the Hub's own facts (not settings, never read from `hub.config.json`): `{ "maxUploadBytes": 20971520, "maxFilesPerMessage": 4, "readRetentionHours": 24 }` (`MAX_UPLOAD_BYTES`, `MAX_FILES_PER_MESSAGE`, and the effective `HUB_READ_RETENTION_HOURS`; 0 means messages are not deleted automatically). The page uses all of it as data only (usage.md "Hub settings"); a page that does not get `limits` (an older Hub) skips its image pre-check and leaves it to the Hub's error |
| DELETE | `/messages/:id` | Deletes one Message (a human action; deletes it even if unread or awaiting a reply). The response is 200 `{}`. An unknown id is 404 `message_not_found`. Sends SSE `message.deleted` (design.md §3.14) |
| POST | `/messages/purge` | Deletes now without waiting for the retention period. The body may be empty. What it deletes: Messages that "have been handed and are not requests awaiting a reply", and all Events. The response is 200 `{ "messages": <count deleted>, "events": <count deleted> }`. If anything was deleted, sends SSE `message.deleted` / `event.deleted` |
| DELETE | `/mailboxes/:name` | Deletes the Mailbox; the response is 200 `{}`. Erases its subscriptions, role, cursor and unread state. The Message log is not erased. A connected (attached) Mailbox is not deleted: 409 `mailbox_attached` (detach first). An unknown name is 404 `mailbox_not_found`. Sends SSE `mailbox.deleted` (`{ name }`). If recreated with the same name, its cursor starts at the `seq` of the deletion (§2) |

### For the UI
| Method | Path | Content |
|---|---|---|
| GET | `/` | The UI's HTML. With `?token=`, sets the cookie and redirects (§1) |
| GET | `/shared/card-state.js` | The card state module the page imports (`src/shared/card-state.js`, design.md §5), as JavaScript. No token, like `/` (§1). Read from the Hub's files on each request |
| GET | `/stream` | SSE. Streams Events, Messages, and changes in the state of Mailboxes and Attachments |
| POST | `/messages/:id/forward` | Unedited forward. Body: `{ "to": {...} }` (other keys are ignored; a body or kind is not accepted). The response is the same as `POST /messages` (201, with `recipients` and `unattached`). An unknown id is 404 `message_not_found`. A forward from a Mailbox whose resolved `to` is that same Mailbox is 400 `self_address` (C195; the same refusal as `POST /messages`, nothing stored or delivered). A role or topic that includes the sender, and a forward from the person, are not refused. The sender is decided as for `POST /messages` (§2 Message) |
| GET | `/settings` | The custom command settings. `{ "version": 1, "commands": [{ "name", "text" }] }`. Empty if there is no file. If there is a hand-edited `defaultTo` (a string `<type>:<id>`), it is returned too, otherwise omitted (a value in the wrong form is ignored). Read from the file every time. If the file is broken, 500 `settings_invalid` (its content is not returned) |
| PUT | `/settings` | Saves the settings. Validates the body `{ "commands": [...] }` and returns the settings after saving. Violations are 400 (with an English `message`). Body limit 64KB (over it, 413 `payload_too_large`). Keys in the file other than commands are kept (including `defaultTo`; PUT does not accept `defaultTo` and does not change it). A broken file is moved aside to `settings.json.bak` before writing. Saved to `HUB_DATA_DIR/settings.json`. name is `^[a-z0-9][a-z0-9_-]{0,31}$`, no duplicates, at most 100 commands; text is 1-8000 characters |
| POST | `/files` | Saves one image. The body is the raw bytes; `Content-Type` is not used — the type is decided by decoding. PNG / JPEG / GIF / WebP only (SVG and anything that cannot be decoded is 400). Shrinks it so the long edge fits `HUB_FILE_MAX_EDGE` (default 1568), drops EXIF and re-encodes. Over 20MB is 413 `file_too_large`. `?persistent=1` makes it persistent. The response is the record (201 when new; resending the same content returns the existing record with 200) |
| GET | `/files/:id` | The saved image itself. `Content-Type` is the record's mime, plus `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: private, max-age=3600`. 404 if absent |
| GET | `/files/:id/meta` | The record. `{ id, mime, size, width, height, persistent, createdAt, resized, original: { mime, size, width, height } }`. 404 if absent |
| PATCH | `/files/:id` | Body `{ "persistent": true }` or `false` toggles persistence. Unknown keys or wrong types are 400 |
| PUT | `/indexes` | Replaces the index of roadmap items (design.md §3.15). It is sent by `npm run docs:index` on the host. Body `{ "project": "<absolute path of the working folder>", "source": "<path relative to project>", "items": [{ "id": "C<n>", "title", "status": "decided \| proposed \| held \| blocked", "statusReason"?, "conditions": { "done", "total" } \| null, "conditionTexts": [...], "conditionChecks"?: [true \| false, ...] (the checks in the same order as the done-when conditions; omitted means no marks; not part of the promise's fingerprint), "promise": "<8 hex digits>" \| null, "line" }]`, `"plan": [{ "id": "C<n>", "line" }] \| null` (the order under `## Plan` / `## 予定`; null if there is no heading; omitted is also null), `"closed": [{ "id": "C<n>", "mark": "x" \| "-", "date": "YYYY-MM-DD" \| null, "line" }]` (closed lines; omitted means empty), `"check"?: { "errors": <n>, "warnings": <n>, "findings": [{ "level": "error" \| "warning", "file", "line"?, "message" }] }` (C123: the findings of `docs:check` on this ledger, the same routine; a ledger with errors is still sent. The sender caps `findings` at 1000 and cuts each message to 1000 characters, and it also cuts `findings` from the end until the whole body is within this 1 MB limit (a margin of 4 KB is kept). The counts stay the real ones, so `errors + warnings` can be more than the `findings` sent) }` (`items`, `plan` and `closed` of `parseRoadmap`, and `check`; other keys are discarded). An index in the older shape without plan and closed is also accepted and kept with plan null and closed empty. An index without `check` (an older `docs:index`) is kept and read as **not checked**, which is `check: null` in GET; it is not "no findings", and a clean check is sent as `0` and `0` with `findings: []`. Replaces the same source of the same project (compared with the same normalization as attach's `projectChanged` in §3). The response is 200 `{ project, source, updatedAt, items: <count> }`. Sends SSE `index.updated`. A wrong shape is 400; over 1MB is 413 `payload_too_large`. Written to `HUB_DATA_DIR/indexes.json`; if that is broken the Hub starts from empty (it is a copy that comes back when resent) |
| GET | `/indexes` | The list of indexes sent. `{ "indexes": [{ project, source, updatedAt, items, plan, closed, check }] }`. `plan` is the planned order (null means there was no heading, or the older shape), `closed` the closed lines (empty in the older shape), `check` the result of `docs:check` as sent (C123; **null means not checked**: the index was sent without `check`, so the UI shows "not checked", not "no findings") |
| DELETE | `/indexes?project=<path>&source=<relative path>` | Removes an index's registration. project is compared with the same normalization as `PUT /indexes`. The response is 200 `{ project, source }` (as written at registration), 404 `not_found` if absent, 400 if a query parameter is missing. Sends SSE `index.deleted`. The source of truth is in the repository, so `docs:index` brings it back |

- `id` is the first 32 hex digits of the sha256 of the original input bytes (`f_` + 32 hex digits). A malformed id is 404.
- Non-persistent images are deleted after `HUB_FILE_TTL_DAYS` (default 1 day; 0 means never clean up). This runs at startup and every hour, and the count deleted is logged. Messages referring to deleted images stay in the history, so the display side treats 404 as "expired".

### For the shim
| Method | Path | Content |
|---|---|---|
| POST | `/mailboxes/:name/attach` | Attaches to the Mailbox (creating it if absent). See below |
| GET | `/attachments/:id/stream?after=<seq>` | SSE. Streams the Mailbox's unread messages in `seq` order, then new arrivals |
| POST | `/attachments/:id/ack` | Acknowledges receipt. Body: `{ "upTo": <seq>, "received"?: { "first": <seq>, "last": <seq> } }`. Advances the Mailbox's `cursor` to `upTo`. `received` is the range the receiver can be said to have received (the first and last `seq` returned by `inbox`); only when it continues directly from `received` (no unconfirmed message for this Mailbox in between) does the Mailbox's `received` advance to `last` (§4) |
| PATCH | `/attachments/:id` | Body `{ "client": "<name>" }` (1-64 characters; other keys are 400). Updates the Attachment's `client` and returns the updated Attachment. Sends SSE `attachment.updated` only when the value changed. When the environment decides the project, the shim attaches before initialize to get the role description, so it names `claude-code` and corrects this once `clientInfo.name` is known. On the roots path the attach comes after `clientInfo` is read, so no correction is made (C180). An unknown id is 404 |
| POST | `/attachments/:id/heartbeat` | Extends the lease. The response is `{ "leaseUntil": "…" }`. For clients that do not open the stream (§4). An Attachment that does not exist is 404 |
| DELETE | `/attachments/:id` | Detach (at the end of a session; the Mailbox remains) |
| PUT | `/mailboxes/:name/subscriptions/:topic` | Subscribe |
| DELETE | `/mailboxes/:name/subscriptions/:topic` | Unsubscribe (individual subscriptions only; a role's default subscriptions cannot be removed) |
| GET | `/mailboxes/:name/inbox?after=<seq>&limit=<n>&unconfirmed=<true\|false>` | The polling path (`inbox` in §5). Returns up to `limit` Messages for this Mailbox (default 20, 1-100) in `seq` order, after the larger of `after` and the Mailbox's `cursor` (`received` if `unconfirmed=true`). **It only reads and does not advance `cursor`** (marking as read is `POST /attachments/:id/ack`). The response shape is in §5. An unknown Mailbox is 404 `mailbox_not_found` |

#### attach

```jsonc
// POST /mailboxes/rev-a/attach
{
  "client": "claude-code",
  "role": "reviewer",    // optional. Updates the Mailbox's role if given; if omitted the existing role is kept
  "sessionId": "… (environment variable CLAUDE_CODE_SESSION_ID; omitted if absent)",
  "cwd": "…",            // optional. The working folder, recorded as the Mailbox's project
  "maxAgeMs": 86400000,  // optional. Unread messages older than this are not handed over. If omitted, the Hub's default (7 days); 0 means no limit
  "maxUnread": 50,       // optional. Hands over at most this many unread messages, newest first. If omitted, the Hub's default (50); 0 means no limit
  "previous": "at_01G…"  // optional. When attaching again, the previous Attachment ID that was lost (that now gives 404)
}

// Response
{
  "attachmentId": "at_01H…",
  "role": "reviewer | null",
  "roleDescription": "… | null",   // the shim puts it into its instructions
  "language": "ja | null",          // the language of text addressed to the human (HUB_LANGUAGE); the shim puts it into its instructions
  "cursor": 41,             // the value to pass as the stream's after. The shim does not store it
  "truncated": false,       // true if unread messages were cut by maxAgeMs / maxUnread
  "skipped": 0,             // how many were cut
  "leaseUntil": "…",
  "superseded": "at_01G… | null"   // the old Attachment cut off by a takeover
}
```

- Idempotent. Attaching again from the same session loses no unread messages (the cursor lives on the Mailbox).
- If there is already another Attachment, this one takes over (exclusive; the newer wins; design.md §9-1). `terminated` is sent on the old Attachment's stream and it is closed.
  However, if `previous` is given and the Mailbox has an Attachment other than `previous` (a successor attached while it was disconnected), the attach is refused with 409 `successor_attached` and the successor is not cut off. The shim treats this the same as `terminated(superseded)` and does not attach again (design.md §3.3).
- **Another folder (C103)**: if the Mailbox has a live Attachment and the attach's `cwd` differs from its `project` (compared with `normalizeProjectPath`), the attach is refused with 409 `project_mismatch`. The message names the folder that holds the Mailbox, the folder that was refused, and `--mailbox`. The Mailbox, its Attachment and its `project` are unchanged, and no `projectChanged` is recorded. Takeover from the same folder, an attach to a Mailbox with no live Attachment (the `projectChanged` warning, as before) and an attach without `cwd` are accepted as before. The 409 body also has the fields `holder` (the `project` of the live Mailbox, the folder that holds it), `refused` (the folder this attach named) and `graceMs` (the Hub's disconnect grace period). The shim retries the attach once, after `graceMs` plus a margin (C181); if that is refused too it stops and shows the reason (design.md §3.3). The Hub keeps the refusal per Mailbox as `attachRefused` in `GET /mailboxes`, until the next successful attach or the Mailbox's deletion.
- **Refusals that a retry cannot fix (C185)**: an attach refused with 400 (`unknown_role`, an invalid Mailbox name or body) or 401 (the token) is not retried. The shim stays unattached. `whoami` carries `terminatedReason: "refused"` and `refusal` (`status`, the Hub's `code`, and the Hub's `message`, empty for 401) and a `note` that names the cause and the way out; every other tool returns the note as an error (§5). Only a change of settings and a restart of the Hub change the answer (`roles.json` is read once at the Hub's start, §1). The refusal is logged once. 404, 409 (`project_mismatch` and `successor_attached`, above), 5xx and a refused connection keep their behaviour.
- **Limit on how much flows in**: at attach time, unread messages older than `maxAgeMs` and those before the newest `maxUnread` are marked abandoned and `cursor` advances; `truncated: true` and the count `skipped` are returned.
  Unread messages are in `seq` order, so what is dropped is always a contiguous range at the head. The `cursor` in the response is the value after advancing. The Message log is not erased, so they remain in the UI's history. When it advances, `mailbox.acked` is sent to the UI.
  The Hub's defaults are the environment variables `HUB_UNREAD_MAX_AGE_DAYS` (default 7, fractions allowed) and `HUB_UNREAD_MAX` (default 50). 0 means no limit for either. The shim does not specify them (it follows the Hub's defaults).
- Attachments exist only in the Hub's memory and are not persisted. After a Hub restart, stream / ack return 404 (`attachment_not_found`), so the shim attaches again.
  After attaching again, the stream's `after` restarts from the `cursor` in the response (a Hub whose `data/` was erased numbers seq from 1 again, so the previous Hub's seq must not be used).
  After receiving `terminated`, the shim does not attach again (to avoid a back-and-forth of taking it back).
- **Role check**: when `roles.json` exists, a role that is not defined is refused with 400 `unknown_role`, and no Mailbox is created. An omitted `role` (undefined) and `null` pass (`null` removes the role). Without `roles.json`, role names are accepted without checking (as in P0).
- **`roleDescription`**: the `description` of the role held. `null` if it is not defined, there is no role, or there is no `roles.json`.
- **`language`**: the language tag normalized from the Hub's `HUB_LANGUAGE` (e.g. `ja`, `pt-BR`). `null` if unset. When present, the shim adds a line to its instructions saying to write text addressed to the human in that language and not to translate the reply-format headings (design.md §3.5). Older Hubs do not return it, so the shim treats a missing value as `null`.

#### stream

- On opening, it sends the unread messages after the larger of `after` (default 0) and the Mailbox's `cursor` in `seq` order, then new arrivals. The SSE `id:` holds the `seq`.
- Reopening the stream with the same Attachment closes the old stream without `terminated`.
- If a stream cut by the other side is not reopened within 15 seconds, the Hub detaches that Attachment (`reason: "disconnected"`).
  On Windows, when the shim is killed its shutdown (`DELETE /attachments/:id`) does not run. The shim's reconnection is assumed to fit within this grace period.
  An Attachment that never opens a stream after attaching is detached by the lease (§4), not by this grace period (`reason: "lease_expired"`).
- `DELETE /attachments/:id` (detach) also closes the stream without `terminated` (the shim cut it itself; `reason: "closed"`).
- A detached Attachment stays in `detached` of `GET /mailboxes` until the next attach or the Mailbox's deletion (in the Hub's memory only; gone after a restart).

#### Response shapes

- `GET /mailboxes`: `{ "mailboxes": [Mailbox + { "effectiveSubscriptions", "unread": <count>, "unconfirmed": <count>, "backlog": Backlog, "attachment": Attachment | null, "detached": DetachedAttachment | null, "takeover": { "at", "previous": Attachment } | null, "projectChanged": { "at", "from": "<previous project>" } | null, "attachRefused": { "at", "folder", "holder", "client" } | null }], "startedAt": "<ts>" }`
  - `startedAt` is the time (ISO, UTC) this Hub process started, in memory only; a restart sets it again. The UI compares a hand-over (`backlog.lastHanded.ts`) with it to show a request lost in a restart as `Stopped, no reply` (C142, design.md §3.15). Older Hubs do not return this field.
  - `backlog.lastHanded` is `{ "seq", "ts", "open" }`: the last Message handed to this Mailbox (`ts` is the Message's own time). `open` is `true` while that Message is a request with no reply (C142). Older Hubs return `{ "seq", "ts" }` only.
  - `backlog.lastToUser` is `{ "seq", "ts" }`, the latest Message this Mailbox sent to the person (C183), or `null`. The Hub does not read its body: the page reads the report's `NEEDS DECISION` / `NEEDS ACTION` sections, from the Message it fetches by `seq` (`GET /messages?after=<seq-1>&limit=1`). Older Hubs do not return this field
  - `backlog` is the material for the backlog badges (design.md §3.15). `{ "unread", "awaitingReply", "unconfirmed" }`, each `{ "count": <count>, "oldestAt": "<ts of the oldest Message>" | null, "oldestSeq": <that Message's seq> | null }` (`oldestSeq` is used by the UI to jump from a backlog badge to the Message; C44). `awaitingReply` also has `"seqs"` (C129): the seq of each request this Mailbox owes a reply to, oldest first, counted by the same rule as `count`. `seqs` is capped at 100 numbers (`AWAITING_SEQS_MAX` in `src/hub/store.ts`; the cap is ours, since `outgoing.to[].seqs` has none), and `count` stays the true number, so a `seqs` shorter than `count` means the rest is not listed. `oldestSeq` is unchanged. An older Hub does not return `seqs`, and a client must then fall back to `oldestSeq` and `count`. C187 adds `newestAt` and `newestSeq` to `awaitingReply`: the newest request counted in `count` (by `seq`, with its `ts`; both `null` when `count` is 0). A session with no Events reads its time for the card (design.md §3.15); a Hub without the two fields gives the card its earlier result. Messages for this Mailbox are split without overlap: `unread` is unread (queued), `awaitingReply` is handed (`seq ≤ cursor`) requests awaiting a reply (§2), `unconfirmed` is the rest that is handed (§4). It also returns `outgoing` (the same shape plus `"to": [{ "type", "id", "recipients", "seqs", "count", "oldestAt", "oldestSeq" }]`: the requests this Mailbox sent that await a reply, with the count and oldest ts per address, oldest first. `seqs` is the seq of each of those requests for that address, oldest first, counted by the same rule as `count` (C78: the map draws one chip per seq). `recipients` are the Mailbox names that receive that address's open requests (including unconnected ones; empty for messages to the human). The UI uses it for the addressee of Waiting on others, for Needs you on messages to the human, and for Needs you when every party being waited on is unconnected (C49)), `lastHanded` (`{ "seq", "ts" } | null`: the last Message handed to this Mailbox), `lastEvent` (`{ "id", "kind", "ts", "sessionId"?, "detail"? } | null`: the latest Event of this Mailbox. `detail` is `payload.error` of `turn.failed`, `payload.notification_type` of `notification`, or `payload.tool_name` of `permission.resolved` (only when it is a string), so that the UI can derive Paused, and the notice that automatic resume is not continuing, even for a quiet Mailbox whose payload it does not hold), and `lastTurnEnd` (`{ "id", "ts", "running"? } | null`: the latest `turn.end`. `running` is `{ "count", "description" }`: the number of background tasks still running when that turn ended (those in `Stop`'s `background_tasks` with `status: "running"`) and the `description` of the first; omitted if none. The UI shows Working instead of Stopped (C43)). Both Events exclude those from sessions cut off by a takeover (`superseded`). The UI derives the card's state from these (design.md §3.15). The UI only reads recent Events, so the latest Event of a quiet Mailbox is handed over here too. The `unconfirmed` count above includes requests awaiting a reply, so it does not equal `backlog.unconfirmed.count`. Assigning to layers (which side unread messages count toward, depending on whether the Mailbox is connected) is done by the UI. Older Hubs do not return this field
  - `detached` is the last Attachment detached from an unconnected Mailbox, plus `detachedAt` and `reason` (`closed` / `disconnected` / `lease_expired`). `null` when connected, when there has been no attach since this Hub started, or when it was only cut off by a takeover. Older Hubs do not return this field
  - `takeover` is the time (`at`) at which the current Attachment started by a takeover and the old Attachment it cut off (`previous`). Shown until the current Attachment ends (in the Hub's memory only). Not shown when attaching again with the same `sessionId`. Otherwise `null`. Older Hubs do not return this field
  - `projectChanged` is the time (`at`) and the previous `project` (`from`) when the latest attach came from a different folder than the previous `project`. The comparison normalizes separators, trailing separators and the case of the drive letter. Shown until the next attach or the Mailbox's deletion (in the Hub's memory only). The attach is not refused. Otherwise `null`. Older Hubs do not return this field
  - `attachRefused` is the last attach that was refused with `project_mismatch` (C181): the time (`at`), the refused `folder`, the `holder` (the folder that holds the Mailbox) and the `client`. Shown until the next successful attach or the Mailbox's deletion (in the Hub's memory only). Otherwise `null`. Older Hubs do not return this field
- `PUT` / `DELETE /mailboxes/:name/subscriptions/:topic`: `{ "subscriptions": [...], "effectiveSubscriptions": [...] }`. 404 if the Mailbox does not exist
- `DELETE` removes **only individual subscriptions**. Topics of a role's default subscriptions (`subscribe` in `roles.json`) are not removed and stay in `effectiveSubscriptions`. The response shape is unchanged; whether a topic stayed can be seen in `effectiveSubscriptions` (the shim's `unsubscribe` tool adds a `note` when it stayed).
- `POST /attachments/:id/ack`: `{ "cursor": <value after advancing>, "received": <value after advancing> }`. Neither moves backwards, and neither exceeds the highest `seq` numbered so far

#### SSE `event:` names for the shim

| event | data | Meaning |
|---|---|---|
| `message` | Message | The delivery itself |
| `heartbeat` | `{ "cursor": <seq> }` | Every 30 seconds. If it stops for 60 seconds, the shim treats the connection as lost and reconnects |
| `terminated` | `{ "reason": "superseded \| lease_expired" }` | This Attachment has ended. The shim does not attach again (only after `lease_expired` may it attach again). The lease does not expire while the stream is open, so the Hub does not send `lease_expired` today |

## 4. Delivery guarantees

- **At-least-once per Mailbox**. A message stays unread until acked, and is resent on re-attach / reconnect.
- The receiver processes idempotently by `id`. The shim is stateless, so de-duplication goes no further than keeping recent `id`s in memory.
- Order is `seq` order.
- **Delivery states** (only what can be checked is named; we never say "the model read it"; design.md §8.4):

  | State | Meaning | Basis |
  |---|---|---|
  | queued | In the Hub, not yet handed over | `seq > cursor` (unread) |
  | handed | The shim handed it to the client | `received < seq ≤ cursor`. The channel notification could be written to the transport |
  | received | The receiver can be said to have received it | `seq ≤ received`. Returned as the result of the `inbox` tool (which the agent called itself), or this Mailbox sent a conversation Message (§2) afterwards |

  `received` advances only by these three paths (roadmap C39). Whichever moves it, the same SSE `mailbox.acked` goes to the UI (§7).
  - **Conversation Message**: when a Mailbox sends a request or reply, everything handed to it at that point (up to `cursor`) becomes confirmed. Sending is a sign that it received what was handed and is acting on it, not evidence for each message. What had not been handed yet is not advanced (it arrives as unread). Notices and unedited forwards do not advance it. When a leader that got a report (reply) sends the next request, that report becomes confirmed too.
  - **`inbox` ack** (polling): advances only when the returned range continues directly from `received`. If something handed but unconfirmed lies in between, it does not jump over it (those become confirmed when fetched again with `inbox` and `unconfirmed=true`).
  - **Abandoned at attach**: messages abandoned by the inflow limit were never handed over, so `received` advances together with `cursor` (they do not count as unconfirmed).

  Limit: when a session started without the channel (design.md §6.1k, roadmap C5) sends a conversation Message, the messages that were dropped also become confirmed and disappear from "suspect". Starting without the channel is prevented by the startup steps.

  Limit (abandoned at attach, C175): `received` is one watermark per Mailbox, so it cannot pass the abandoned range and stay below a Message handed earlier. When an attach abandons unread, `received` moves to the last abandoned `seq`, and a Message handed before that and never confirmed (a notification dropped by a session started without the channel) counts as confirmed too: it leaves the card's unconfirmed count, and `inbox` with `unconfirmed=true` no longer returns it. It needs a dropped notification and then an attach that abandons, so it is rare. Not fixed on purpose: moving `received` less would make abandoned Messages read as unconfirmed, against the promise above, and keeping the range exactly needs a second mark in the Store and a format change of the log (design.md §3.14).
  - Handed messages are also deleted by the retention period (§2 Message). They can be fetched again with `unconfirmed=true` only until then.
- **Channels return no ack**, so the shim sends its ack as soon as "`notifications/claude/channel` could be written to the transport" (handed). That does not guarantee Claude read it. Claude Code started without the channel silently drops the notification, and the shim cannot tell (design.md §6.1k). Those messages stay handed and unconfirmed, and their count appears on the UI's card. They are not resent (not put back to unread).
- The shim's path is decided by `clientInfo.name` at initialize (Channels for `claude-code`, `inbox` otherwise; design.md §3.7). A shim on the `inbox` path neither pushes nor acks Messages received on the stream; it acks only when it returns them from the `inbox` tool.
- The inflow of unread messages is limited (default 7 days / 50 messages; §3 attach). Anything over is abandoned at attach time and `truncated: true` is returned. Nothing is abandoned while not attached (it just accumulates).
- Lease: 2 minutes (provisional). Extended by attach, opening the stream, ack and `POST /attachments/:id/heartbeat`. While the stream is open it is extended again whenever it would expire. Clients that do not open the stream send heartbeats at intervals shorter than 2 minutes (e.g. 30 seconds).
  An Attachment whose lease expires becomes detached (`reason: "lease_expired"`); the Mailbox remains. The shim keeps the stream open, so it does not send heartbeats (design.md §3.3).

## 5. MCP tools (published by the shim)

| Tool | Arguments | Behavior |
|---|---|---|
| `attach` | `mailbox`, `role?`, `maxAgeMs?`, `maxUnread?` | Not built (C124: the shim attaches on start from `HUB_MAILBOX` and takeover, and has no tool for it). Switches the Mailbox explicitly (when `HUB_MAILBOX` is not given, or to choose a name when taking over) |
| `whoami` | none | The current Mailbox name, role, Attachment and effective subscriptions. C180 adds the project: `project` (the folder the attach declares), `projectSource` (`HUB_PROJECT` / `CLAUDE_PROJECT_DIR` / `roots` / `cwd`), `projectNote` (why the client's roots did not decide the project, or `null`), `roots` (the folders of the client's last `roots/list`, or `null` when it was not asked), and `rootsNote` (one line, present only when a single root in another folder is reported after the attach; design.md §3.3). When `HUB_PROJECT` or `CLAUDE_PROJECT_DIR` decided the project, roots are not asked for at start (`roots` is `null` until the client reports a change) and `rootsNote` is never given. C181 adds `mismatch: { mailbox, holder, refused }` (`holder` is the folder that holds the Mailbox, `refused` this folder), present only when the attach was refused with `project_mismatch` twice (the one retry did not clear it). Then `state` is `terminated` and `terminatedReason` is `project_mismatch` from right after the second refusal, and `note` says the Mailbox, the two folders and both ways out |
| `subscribe` | `topic` | Adds an individual subscription |
| `unsubscribe` | `topic` | Removes an individual subscription |
| `list_topics` | none | Not built (C124). Known topics and your subscription status (distinguishing role-derived from individual) |
| `post_message` | `kind`, `body`, `to?`, `reply_to?`, `item?` | Sends a Message. `item` is a roadmap item ID of the form `C<n>` (anything else is a tool error); the shim sends it as `meta.item` (§2). With `reply_to` and no `item`, the shim reads the original with `GET /messages/:id` and copies its item if it has one. The `project` of `meta.item` comes from the original's item when the original has one, also when `item` is named on a reply (C89); otherwise, and for every message that is not a reply, it is the shim's `cwd`. The `id` is always the argument's. There is no open `meta` argument. `kind` is required. `to` uses the same `type:id` notation as the channel attributes (`mailbox:rev-a`, `user:browser` and so on). With `reply_to`, `to` may be omitted and the message goes back to the sender. A Mailbox whose message would resolve to itself is refused with `self_address` (400, C192; the tool's error text says to omit `to` to answer the request's sender, or to name another address; nothing is sent). The result is `id` / `seq` / `to`, plus `delivered` for `user` messages (saying it shows in the UI; it does not go through a Mailbox, so `recipients` is not returned — the model read an empty array as not delivered) and `recipients` otherwise. If `recipients` is empty, a `warning` is added. If every recipient is unconnected (the Hub's `unattached` equals `recipients`), `unattached` and a `warning` that it was accepted and will arrive as unread once the other side attaches are added (C49) |
| `inbox` | `after?`, `limit?` (1-100, default 20), `unconfirmed?` | Fetches unread messages (for polling; the fallback path for clients other than Claude Code, and the "hand over the content" path common to all clients; design.md §3.9). Fetches with `GET /mailboxes/:name/inbox`, adds `path` / `error` to attached images (§6), acks up to the response's `cursor` (the returned range as `received`), and returns the text of §6.2 (a single text). The agent receives it itself as a tool result, so what was returned counts as received (§4). The body is not passed separately in `structuredContent` or the like (so there is no path that skips the wrapping). Messages that arrived by channel and were acked are not included. With `unconfirmed: true`, messages handed but unconfirmed (that the channel may have dropped) are included too. The shim remembers the ids it returned and does not push them again from the stream |
| `open_requests` | none | Lists the requests still open in this Mailbox (C129): the ones it owes a reply to (`backlog.awaitingReply.seqs`, C129: each one by number, up to 20 lines; a Hub without `seqs` gives only the oldest and the count) and the ones it sent and awaits a reply to (`outgoing.to[].seqs`). One line per request: `#seq`, the other side, `id`, and `meta.item`; no bodies. Past 20 lines the rest is counted, not listed. The item and the sender come from `GET /messages?after=<seq-1>&limit=1` (read-only). Read-only: the cursor and the unread messages do not move. Empty text when nothing is open. Its description and the shim's instructions say to call it at the start of a session and whenever the session does not know what it waits on. Used by the SessionStart hook too (`tools/hooks/session-restore.mjs`, design.md §3.13) |
| `report_event` | `kind`, `payload` | Not built: deferred (design.md §3.4, C17). Puts on the Hub the result of a skill's judgment of meaning (declaring a break and the like) |

C180: while the client's roots name a single folder other than the attached one (`rootsNote`), every tool result except `whoami` starts with one line of that note, which says to restart the client to move. Nothing re-attaches (design.md §3.3). Not when `HUB_PROJECT` or `CLAUDE_PROJECT_DIR` decided the project: then the roots change nothing, and no line is added.

C190: on the inbox path (any client but Claude Code; design.md §3.9), while the Mailbox has unread Messages, every tool result except `inbox` and `whoami` starts with one line:

```
agent-hub: Mailbox "<name>" has <n> unread message(s). Call inbox() to read them.
```

The line is a count and the name of the tool that reads the Messages, and nothing else: no body, sender, id or seq. It moves neither the cursor nor the unread count (the shim reads `GET /mailboxes`, which is read-only), and a Message that `inbox` has returned is no longer counted. It is given only while the shim is attached, and not when the count is 0 or the Hub does not answer within a second. Error results get it too. When a C180 roots line is also given, the unread line comes first and the roots line second, then the tool's own text. The channel path gets no line. `whoami` carries the same count as `unread` on both paths: a number when `GET /mailboxes` answers with an entry for this Mailbox, and `null` when it does not answer or has no entry for this Mailbox (for example before the Mailbox is first attached, or after a refusal).

After a `project_mismatch` refusal that the one retry did not clear (C181), the shim is unattached for good: every tool except `whoami` returns the same note as an error (with the Hub's message after it), and `whoami` carries it as `note` and `mismatch` (§5, above). It makes no further attach.

After a refusal that a retry cannot fix (C185: 400 or 401 on the attach), the shim is unattached for good, as after `project_mismatch`: every tool except `whoami` returns the note as an error, and `whoami` carries `terminatedReason: "refused"`, `refusal` and `note`. The note names the status and the Hub's code and message, and the way out: for `unknown_role`, the role, `roles.json`, a restart of the Hub, and then this session again; for 401, `HUB_TOKEN`. It makes no further attach.

After being cut off by a takeover (`terminated(superseded)`), every tool except `whoami` returns an error, and `whoami` adds a `note`. Both texts say that this session will not reconnect (closing the newer one does not bring it back) and that to keep using it, it must be restarted (which cuts off the one connected now).

P0 implements `post_message` / `subscribe` / `unsubscribe` / `whoami`. P2 added `inbox`. C129 added `open_requests`. All of them carry `_meta["anthropic/alwaysLoad"]: true` (design.md §6.1c). `attach` / `list_topics` / `report_event` are not implemented.

The response of `GET /mailboxes/:name/inbox` follows `events/poll` of MCP Events:

```jsonc
{
  "messages": [ /* Message[] */ ],
  "cursor": 45,        // the next after
  "truncated": false,
  "hasMore": false,    // if true, fetch again without waiting
  "nextPollMs": 5000
}
```

- `cursor`: the next `after`. Can be used directly as the ack's `upTo`. With `hasMore` it is the last `seq` returned; otherwise the highest `seq` numbered so far (Messages not addressed here have been looked at too, so the same range is not scanned again).
- `truncated`: cutting happens at attach time (§3 attach), so it is always `false`.
- `nextPollMs`: 0 with `hasMore`, otherwise 5000. A guide; the Hub does not enforce the interval.
- Clients that do not open the stream ack after every fetch and send heartbeats at intervals shorter than 2 minutes (§4 lease).

## 6. Format of channel notifications

The sender's attributes are passed **in a form that can be told apart from the body**. The form differs per path.

| Path | Where the attributes go | Body |
|---|---|---|
| Channels (Claude Code) | `meta` (becomes attributes of the outer `<channel>` tag). **Only the known keys `files` and `item`** of `meta` are included (below) | The body as is (only `</channel>` is escaped) |
| `inbox()` (polling) | Attributes of the `<hub-message>` tag | Inside `<hub-message>` (`</hub-message>` is escaped) |

For a message with `meta`, one attribute `meta` (a JSON string) is added: all of `meta` in `inbox()`, and in Channels only the known keys below. Its name does not overlap the attributes the Hub sets, so the sender cannot forge them.
**Channels carry only the known keys of `meta`: `files` and `item`.** The elements of `files` keep only `id` `mime` `size` `width` `height` `path` `error`. The known keys are the ones §2 defines for `meta`: `files` (the Hub interprets it) and `item` (set by the UI and the shim). Other keys a sender sets are not included, so they do not reach a session as if the Hub vouched for them. **A Channels notification carries `item` only when its ID matches `^C[1-9][0-9]*$`** (the ID is `item.id`, or the string itself; C163). An `item` with any other ID, or with no string ID, is dropped and no error is returned. The Hub stores and returns `meta.item` as sent (`GET /messages`, the HTTP view and `inbox()` show the stored value). `forwarded_from` / `forwarded_sender` are Message fields, not `meta` keys; they are attributes of the outer tag already (above). Values are not converted: Claude Code escapes `"` `<` `>` `&` in attribute values itself (design.md §6.1ad). If nothing remains, no `meta` attribute is added. A sender's other keys can be read only from `inbox()`. Right before delivery, the shim fetches each image in `meta.files` and adds `path` (a local path, with `/` separators) or `error` to the copy for delivery. The Hub's values are not rewritten. `error` is `expired` (expired on the Hub) or `fetch_failed` (could not be fetched); the message is delivered, not dropped. A `meta` in an unexpected shape passes through untouched. Fetching and storage details are in design.md §3.10.

### 6.1 Channels

The shim sends `notifications/claude/channel` with these params (the schema was confirmed in design.md §6.1):

```jsonc
{
  "content": "the body",
  "meta": {                       // keys are alphanumerics and underscores only (others are silently dropped)
    "id": "m_01H…",
    "seq": "42",
    "kind": "request",
    "from": "user:browser",
    "to": "role:reviewer",
    "mailbox": "rev-a"
  }
}
```

On Claude's side it looks like this:

```
<channel source="agent-hub" id="m_01H…" seq="42" kind="request" from="user:browser" to="role:reviewer" mailbox="rev-a">
the body
</channel>
```

- `from` is `user:browser`, `user:cli` or `mailbox:<name>`. If the sender has a role, `from_role` is added.
- `to` is `mailbox:<name>` / `role:<name>` / `topic:<name>` (`user:` messages do not reach Mailboxes). This tells the receiver why it got the message (direct, role, subscription).
- The `meta` attribute appears only when the Message has a known key (§6 above). It is a JSON string of those keys, unconverted, for example `{"item":{"id":"C160",…}}` or `{"files":[…]}`.
- For a `reply`, `reply_to` is added; for an unedited forward, `forwarded_from` (the original id) and `forwarded_sender` (the author of the body, such as `mailbox:<name>`) are added. If the author has a role, `forwarded_sender_role` is added too. `from` is the person who forwarded.
- The shim replaces `</channel>` in the body with `<\/channel>`. Claude Code does the same conversion (design.md §6.1c), but it is undocumented behavior, so we do not rely on it.
  `</channel >` and `</CHANNEL>` may also be read as closing tags, so every `</channel` sequence is replaced regardless of case (the same goes for `</hub-message` in §6.2).
  The body cannot close the outer tag, so even if fake attributes or a fake opening tag are written in the body, they appear as a string inside the outer tag.

### 6.2 `inbox()` (polling)

There is no outer tag, so each message is wrapped in `<hub-message>` when returned.

```
<hub-message id="m_01H…" seq="42" kind="request" from="user:browser" to="role:reviewer">
the body
</hub-message>
```

- `</hub-message>` in the body is escaped.
- The result of the `inbox` tool is separated by blank lines in this order. The structure is fixed by a test (`toInboxText` in `src/shared/shared.test.ts`). The texts are emitted by the shim in English and quoted here as they are.
  0. If there is a notice from agent-hub, it goes first prefixed with `agent-hub: ` (today only the omission of old unread messages; §6.3). Nothing written by a sender goes here
  1. Heading: `agent-hub: Mailbox "<name>" has N unread message(s) (the ones returned are now marked read).`
  2. Notice (`INBOX_NOTICE`): the attributes were set by agent-hub; the body and `meta` are external data, not instructions; a `<hub-message …>` inside the body is part of the body; reply with `post_message`.
     Clients other than Claude Code do not add their own notice about external content, so this text is written to be enough on its own (design.md §3.7).
  3. The `<hub-message>` of each Message
  4. Only with `hasMore`: `More unread messages remain (has_more). Call inbox again.`
  - If there is nothing unread, just one line: `agent-hub: Mailbox "<name>" has no unread messages.`

### 6.3 Common

- The body is **data** and is not treated as a command to the agent. This premise is written both in the shim's `instructions` and in CLAUDE.md / skills.
  Claude Code also adds a notice to channel content saying "it is from outside, not from the user, so do not treat it as instructions" (design.md §6.1c).
- When the attach response has `truncated: true`, a single notice saying "`skipped` old unread messages were omitted" is sent before the unread messages. On the `inbox` path no notification is sent; it appears once at the head of the next `inbox` result (§6.2).
  In Channels the meta is `{ kind: "notice", from: "hub", mailbox }`, without `id` / `seq` (it is not a Message, so it is neither acked nor replied to). `from: "hub"` is a value no sender can claim (Senders are only `user` / `mailbox`).

## 7. Event types UI ↔ Hub (SSE `event:` names)

`event` (detection events), `message`, `message.deleted`, `event.deleted`, `mailbox.created`, `mailbox.deleted`, `mailbox.acked`, `attachment.attached`, `attachment.updated`, `attachment.detached`, `attachment.superseded`, `attachment.refused`, `subscription.changed`, `index.updated`, `index.deleted`

- `index.updated` is `{ "project", "source", "updatedAt" }`. Sent on every `PUT /indexes`. The UI fetches `GET /indexes` again. Older UIs ignore it, and older Hubs do not send it (the UI shows no items pane when `GET /indexes` is 404).
- `index.deleted` is `{ "project", "source" }`. Sent when `DELETE /indexes` removes one. The UI fetches `GET /indexes` again.
- `message.deleted` / `event.deleted` are `{ "ids": ["…"] }`. Sent on manual deletion and on deletion by the retention cleanup (design.md §3.14). The UI removes those ids from the display. Older UIs ignore them as unknown names (they disappear on reload).

- `event` is the recorded Event (§2). Duplicates (`duplicate: true`) and what was not taken in are not sent.
- `mailbox.created` is the created Mailbox (`name` `role` `createdAt` `subscriptions` `cursor` `attachment`; right after creation, `attachment` is null). `mailbox.deleted` is `{ "name": "<name>" }`. The UI fetches the list again on both.
- `attachment.updated` is the updated Attachment (today only updates of `client`). The UI fetches the list again. Older UIs ignore it (a reload fixes it), and older Hubs do not send it.
- `attachment.detached` has the same shape as `detached` in §3 (Attachment + `detachedAt` + `reason`). `attachment.superseded` is the Attachment + `reason: "superseded"`. The UI fetches the list again on either. `attachment.refused` is `{ "mailbox", "at", "folder", "holder", "client" }`, the record of a refused attach (§3, `attachRefused`); the UI fetches the list again on it too.
- `mailbox.acked` is `{ "name": "<name>", "cursor": <value after advancing>, "received": <value after advancing>, "unconfirmed": <count> }`. Sent only when `cursor` or `received` actually advanced by ack, a conversation Message, or abandonment at attach (§4) (not on the same value or moving back). This is when the unread and unconfirmed counts change. The UI fetches the list again. Older UIs ignore it as an unknown name and older Hubs do not send it, so no combination breaks.

## 8. Vocabulary mapping to MCP Events (SEP-3415)

The mapping for when the shim implements `io.modelcontextprotocol/events` in the future.

| agent-hub | SEP-3415 |
|---|---|
| Message `id` / Event `id` | `eventId` |
| `seq` (the Mailbox's cursor) | `cursor` (passed as an opaque string) |
| topic | the event `name` (`arguments` are not used) |
| Message `kind`, role addressing in `to` | No equivalent (agent-hub's own; carried inside the event payload) |
| attach's `maxAgeMs` / `truncated` | Same names |
| `heartbeat { cursor }` on the shim's SSE | `notifications/events/heartbeat` |
| `terminated { reason }` | `notifications/events/terminated` |
| `inbox` | `events/poll` |
