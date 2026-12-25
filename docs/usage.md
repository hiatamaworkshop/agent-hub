# Usage guide

Reference for running agent-hub day to day. The first start (setup, Hub, one session, a round trip) is in the [README](../README.md).

Sections: [Reading the cards](#reading-the-cards-in-the-browser-state-and-backlog) · [Custom commands](#custom-commands) · [Pasting images](#pasting-images) · [Hooks](#show-question-waits-permission-waits-and-turn-ends-in-the-browser-hooks) · [Forward](#carry-an-agents-output-to-another-agent-forward) · [Subscriptions](#subscribing-once-per-mailbox-is-enough) · [Takeover](#replacing-an-agent-takeover) · [Deleting Mailboxes](#deleting-mailboxes-you-no-longer-use) · [Retention](#message-retention-and-deletion) · [Teams](#try-a-round-trip-between-roles-with-two-agents-leader--deployer) · [Items](#request-work-from-roadmap-items-items) · [roles.json](#role-definitions-rolesjson) · [hub.config.json](#hub-settings-hubconfigjson) · [HUB_LANGUAGE](#the-language-agents-write-to-the-human-in-hub_language) · [inbox](#using-it-with-agents-other-than-claude-code-inbox) · [HUB_USER_TOKEN](#separating-the-humans-token-hub_user_token) · [curl](#using-curl-notes-for-windows) · [Start warnings](#start-warnings-logsstart-warningsjsonl) · [Hub log](#hub-log-outside-docker-logshublog) · [Development](#development)

## Reading the cards in the browser (state and backlog)

Each Mailbox card on the left shows, as one state and by the color of its frame, whose move it is in that session now. The Hub holds no state; the UI derives it from the delivery material (`backlog` of `GET /mailboxes`) and the hook Events (design.md §3.15).

| State | Meaning |
|---|---|
| `Needs you` (amber, steady frame) | The human's move. A question or permission wait in the terminal, or a request the agent sent to the human on the Hub that has no reply. Also when automatic resume after a usage limit is not continuing or is off. Also when every party it is waiting for is unconnected, with `(<Mailbox> not connected)` added (start that party's session). On a session that is not Claude Code (its Messages come through the inbox tool, not pushed), unread Messages with no turn known to be running also read `Needs you (check inbox)` (C179): tell that session to check its inbox |
| `Paused` (⏸, no frame, muted) | Stopped by a usage limit (`error: rate_limit` of `StopFailure`). If automatic resume works, it continues by itself. Checked before `Working` |
| `Working` (blue, pulsing frame) | A Message handed over is newer than the last turn end. `Working?` (a guess) for sessions without hook Events. Also, for up to 60 minutes, when a turn ended with a request still unanswered while a background task such as tests is running; `background: <task>` is added (when the task ends, the next turn starts) |
| `Waiting on others` (blue, pulsing frame) | The turn ended and it is waiting for replies to requests it sent. The addressee is added |
| `Stopped, no reply` (amber, steady frame) | The turn ended without replying to a request it was handed. Look at the terminal or nudge it. Shown even when a request it also sent is waiting on an unconnected party, which is then named after it: `Stopped, no reply (<Mailbox or role> not connected)` (C109). Not while a background task is still running: then it is `Needs you (<Mailbox or role> not connected)`. `Stopped, no reply (Hub restarted after the hand-over)` means the Hub restarted while the session was working on a request, so its reply may have been lost: press Health check to ask for it again (C142) |
| `Your move` (the map's You node only; thin tinted frame, no pulse) | Nothing needs an answer and no connected session is working, waiting on another or paused, so the next move is yours (send a request). Needs `Needs you` to be 0 in every project and at least one connected card on the map. A `Stopped` card does not hide it; a `Paused` card (usage limit) does, since it resumes by itself. When `Needs you` is above 0 the node shows it instead |
| `Idle` / `Offline` | Nothing left / the session is not connected (no frame, no emphasis) |

- Which item it is about (C200). On a line under the name, a card of the list and a role node of the map name the roadmap items of the requests still open in that Mailbox (the ones it owes a reply to and the ones it sent), the latest first, and a `Needs you` line names them too: `Needs you (decision, action) · C44 · 29m`. When a request to you or a report that asks for something is what makes it your turn, the items of those Messages are named; if they name none, the items of the open requests are. The map's You node lists the items waited on under `Needs you N` (with the folder name when two projects are involved). Up to 3 ids are shown, then `+N`. Pressing an id opens the item's card; an id with no open item in an index (closed, or `docs:index` not run) is plain text. The id comes from the request's `meta.item` (**Draft request**, or a session's `item`), so a request typed by hand names none. The ids are badges, and when there is one indexed item its title follows on the same line. When no open request or report names an item, a card that is neither `Idle` nor `Offline` names the item of the Message last handed to it (C201), so a `Needs you` after all requests are answered still says what it was about. An `Idle` card shows none.
- Two signals (roadmap C71). The frame and the state line of a card use only two colors: the human's move (`Needs you`, `Stopped, no reply`) is amber and does not pulse; someone's move (`Working`, `Waiting on others`) is blue and its frame pulses slowly, about every 2 seconds, so several working cards are not loud. With reduced motion (the OS or browser setting `prefers-reduced-motion`) the pulse stops and a steady blue ring remains. `Idle`, `Paused` and `Offline` have no frame.
- An agent's unread messages are not a signal (the human's move is the only amber) when the session is Claude Code, which is pushed its Messages. A connected Claude Code card with only unread messages, not yet handed over, says `Working` in plain text with no frame, pulse or flash, and the sidebar's `Working` count leaves it out. Once the message is handed over, the card becomes a signal `Working`.
- A session that is not Claude Code (for example Antigravity, which reads its Messages with the inbox tool) is different (C179). Nothing fetches its unread Messages unless someone asks, so a card with unread messages and no turn known to be running reads `Needs you (check inbox)`, in the amber frame. What to do: tell that session to check its inbox (in words such as "check your inbox", so it calls the inbox tool). Its unread Messages are then handed over, and the card follows the rules above. The Hub sends nothing by itself. While a turn is running (a session Event after its last turn end), the card reads `Working` in plain text, as for Claude Code.
- A card flashes for about 1.5 seconds when its signal changes: amber when it goes to the human's move, blue when it starts working, and a brief green when it goes to `Idle` (finished; no frame stays). The first render after loading the page and renders with no change do not flash. The previous signal is kept per Mailbox name in the page, so a re-render does not repeat the flash. With reduced motion there is no flash.
- Where to recolor: the block of CSS variables at the top of `public/index.html` (`--st-you` for the human's move, `--st-working` for working, and `--st-ring` for the frame width). Dark mode redefines the two colors in its own block. Frames and state lines read only these three, so the block is the whole recoloring surface; the flash's green uses the existing `--reply`.
- Health check (roadmap C76): the button at the top right of the page header shows `Health check (N)`, N = Mailboxes in `Stopped, no reply` across all projects (disabled at 0). Pressing it sends one `notice` from `user:browser` to each of them, and to no Mailbox in another state (`Working`, `Waiting on others`, `Idle` and so on). The text is fixed: `Health check: #<seq> has no reply in the Hub. If you have its result, send it now with post_message (kind=reply, reply_to=<id>). If you cannot finish it, reply with one line saying why. Do not re-check or re-run anything for this.`, naming that Mailbox's oldest request with no reply. It is sent only when a human presses it (no timer), adds no open request, and the agent's reply to the original request closes the card as usual. The template is `HEALTH_CHECK_TEMPLATE` at the top of the script in `public/index.html`.
- The browser tab shows the same two signals (roadmap C70). Its icon is an amber count badge with a white outline while the human is awaited (`Needs you`, `Stopped`, and new messages that arrived while the tab was hidden, summed), a hub icon in the working color while someone is working and nobody waits on the human, and a plain hub otherwise. It does not blink. The colors are read from `--st-you` and `--st-working`; the plain hub is `TAB_ICON_IDLE` at the top of the script in `public/index.html`, which holds SVG text (empty gives the browser default). The page's CSP only allows `blob:` images, so the icons are built as Blob URLs, not `data:` URIs. The title counts `Needs you` (`N waiting`).

- A reply whose `reply_to` names an open request closes that request only. A request or reply from the other side without a `reply_to`, or one that names no open request from that party, closes every open request from that party (for example when the human answers a question with a new request; protocol.md §2, C157).
- The badges on cards and in the sidebar split counts into `You` (the human's move) / `Agent` (the agent's move) / `Stuck?` (delivery may be stuck), and change color by the age of the oldest. `N waiting` in the tab title and the favicon count `Needs you` across all projects (the human's move; a card waiting on an unconnected party counts as one). The `You` badge does not count cards waiting on an unconnected party (their unread shows as `Stuck?` on the other party's card).
- Pressing a badge jumps to what it counts (C106). Every badge that jumps has a pointer cursor and a title that says what a press finds. The sidebar's `You`, `Agent` and `Stuck?` badges jump to the oldest Message or Event they count across the cards shown (as a card's badge does). `Needs you` and `Stopped, no reply` above the sidebar jump to the oldest Message or Event that put a shown card in that state; the other states (`Working`, `Waiting on others`, `Paused`) jump to the first card in that state, highlighted: the sidebar card in Messages view, the map node in Map view. On the map, the human's `Needs you N` and a card's `Needs you` label jump the same way, and from Map view a jump to a Message or Event switches to Messages first. A target hidden by a filter, or not loaded in this page (an Event older than the latest 200), is reported in the status line and not opened (the human's `Needs you N` counts all projects, so its target can be hidden by the project filter). A press sends nothing, marks nothing read and changes no state; pressing again does not go to the next one.
- The state is built from hook Events, so it is coarser for sessions without hooks (see "Show question waits, permission waits and turn ends in the browser" below). While stopped by a usage limit it shows `Paused` (needs the `StopFailure` hook). When automatic resume is not continuing or is off, `Needs you` shows `usage limit, press Enter` / `usage limit, auto-resume off` (roadmap C38).
- A permission wait (`Needs you (permission)`) clears when you allow it and the tool runs (`Last event: approved`). When you deny it in the terminal nothing arrives, so it stays `Needs you` (after a denial Claude Code waits for the human's input; roadmap C30).

## Seeing where requests wait (the map)

- **Map** at the top right of the header switches the thread for a map of the same sessions (roadmap C78). The composer and the sidebar stay as they are, and the map follows the project filter at the top of the sidebar. No second connection is opened.
- Columns are fixed by role: `You`, then `leader`, then the other roles, then Mailboxes without a role. Each node shows its card state in the cards' colors, including the `?` of a guessed `Working?` (a session without Events; the tooltip gives the card's reason, C186).
- Each open request is one chip at the Mailbox that has to answer it (requests that are still waiting for a reply, the same ones that count as Waiting on others). Several to one Mailbox stack. A chip with an item shows the item (`C78 #374`). A request that goes against the column order (a deployer asking the leader) is drawn with a dashed back arrow. A request to the human is drawn as a plain arrow, not dashed.
- Your own requests are chips too (C91): a request you sent that has been handed to a session and has no reply yet shows at the Mailbox that owes it, `from You`, with an arrow from `You`. It opens, forwards and drags like any other chip, so a request to a Stopped leader can be forwarded from the map. A request still unread (not yet handed to the session) is not shown; the card's backlog badge counts it.
- Questions and permission waits show as chips at `You`, dashed. They cannot be dragged or forwarded; answer them in the terminal.
- Click a chip to open it. Its Message (or the waiting Event) shows in a pane **below the map**, with the same Reply, Forward and Delete as in the thread. The map's nodes do not change size for it. Only one chip is open at a time; the open chip is outlined. The pane names the seq, the item, the sender and the receiver, scrolls on its own, and is capped in height. While the same chip stays open, the pane keeps its scroll position when the map is redrawn (new data, or the deferred redraw); opening another chip starts it at the top. Click the same chip again, or the pane's ×, to empty it.
- If the open request is answered or closed while the pane is open, the pane stays and says so (`Closed:`). If its receiver is hidden by the project or Mailbox filter, the pane says that instead. Redraws (new data, and the map's deferred redraw while a menu is open) keep the pane.
- To forward a request to another Mailbox, drag its chip onto that node, or choose the Mailbox in the chip's **Forward to…** menu. This only fills the Forward draft (the composer shows the address and `Forwarding #…`); nothing is sent until you press Send. Only the Mailboxes in the composer's destination list for the current project are offered (with All projects, all of them); the menu never offers one that would be refused. Moving through the list with the arrow keys only moves the highlight; the draft is filled once, when you press Enter or choose an option with the mouse. A choice replaces the current forward selection.
- A chip whose Message could not be fetched (a network or server error) shows `could not load`, and is fetched again when the map is opened or the connection comes back. `not on the Hub` means the Hub no longer has that Message.
- While a **Forward to…** menu is open or a chip is being dragged, the map does not redraw for new data (the menu stays open and the drag is not interrupted). The map redraws once when the menu closes or the drag ends, with the latest data.
- A chip whose Message is not in the page is loaded by itself when the map opens. If the Hub no longer has it, the chip says so.

## Light and dark theme

- The theme is chosen in the **settings panel**: press the gear (⚙) at the right of the header. The panel offers **Follow the OS** (the default), **Light** and **Dark** (roadmap C93, moved to the panel in C94). The chosen one is marked. Press the gear again, press Escape, or click outside the panel to close it; choosing a theme does not close it.
- The header's right side holds three controls only: Health check, Map / Messages and the gear. Their places do not move when a label changes length (C94).
- The choice is kept in this browser's `localStorage` (`agent-hub.theme`), so it survives a reload. Another browser or profile has its own. If storage is blocked, the page follows the OS and the panel still works for the session.
- With Follow the OS, a change of the OS setting while the page is open is followed at once. The tab's icon and the colors of the cards follow the chosen theme, not only the OS.

## Custom commands

Under **Commands** in the browser you can name strings you use often. Example: name `cp`, text `commit and push`.

- Write `/cp` in the body and press Send, and it is sent as `commit and push`. If you write `/cp today's work`, the argument goes where `$ARGS` is in the text, or at the end if there is no `$ARGS`.
- `//cp` sends `/cp` without replacing it (escape). An undefined `/xyz` is sent as is.
- A body that starts with a Claude Code built-in command (`/clear`, `/compact`, `/model` and so on) shows a hint under the box: it arrives as text and does not run (design.md §6.1h; C13). A custom command with the same name wins and is expanded.
- The settings are saved in `settings.json` under `HUB_DATA_DIR` (default `data/`). You may edit it by hand; it takes effect from the next read. A hand-edited `defaultTo` (e.g. `"mailbox:leader"`) becomes the UI's initial address while that Mailbox is attached (the address you last sent to takes precedence; if neither is attached, no address is selected).

```json
{ "version": 1, "commands": [ { "name": "cp", "text": "commit and push" } ] }
```

This feature uses the Hub's API, so **a Hub that is already running keeps Commands disabled until it is restarted** (on an old Hub, Commands is grayed out).

## Pasting images

Paste an image into the body (Ctrl+V), drag one onto the composer, or choose one with **Attach**. PNG, JPEG, GIF and WebP, up to 4 per message and 20MB each.

- On sending, the Hub shrinks it to a long edge of 1568px, saves it in `HUB_DATA_DIR/files/` and shows it in the thread. Agents get the same image, with metadata such as location dropped. For GIF / WebP only the first frame is kept. If the body is empty, `[image]` is sent.
- Non-persistent images are deleted after `HUB_FILE_TTL_DAYS` (default 1 day). A deleted image shows as "Image expired or unavailable".
- The environment variables are `HUB_FILE_MAX_EDGE` (default 1568) and `HUB_FILE_TTL_DAYS` (default 1; 0 means never clean up). See `.env.example`.
- This feature also uses the Hub's API, so **a Hub that is already running must be restarted** (on an old Hub, Attach does not send and asks you to restart).

### Agents seeing images

The shim saves arriving images in `agent-hub/<Mailbox name>/` under the OS's temporary folder and puts the path in `files[].path` of the notification's `meta` attribute. The agent opens that path with `Read` to see the image. Images that could not be saved carry `error` (`expired` for expired, `fetch_failed` for a failed fetch).

- The location can be changed with `HUB_FILES_DIR` (a folder per Mailbox name is made under it).
- At startup, images older than 24 hours are deleted.
- The location is outside the working folder, so `Read` may ask for permission. `npm run team` (and `npm run team -- agent`) allows it at startup with `--add-dir` (the `HUB_FILES_DIR` folder if set). If you start `claude` by hand, add `claude --add-dir "<location>"`.

## Show question waits, permission waits and turn ends in the browser (hooks)

Claude Code's HTTP hooks send `AskUserQuestion`, permission waits and turn ends to the Hub. They appear in the browser's thread in a dashed frame, and the latest one shows on the Mailbox card on the left. They are also the material for the card's state ("Reading the cards in the browser" above).

1. Run `npm run team -- hooks --project <folder> --write` (`--project` omitted: this repository). It adds the missing events from [tools/hooks/settings.json](../tools/hooks/settings.json) to `<folder>/.claude/settings.local.json` (not committed), with this repository's script by absolute path and the port from `HUB_PORT`. Events already set in that file, the project's `settings.json` or `~/.claude/settings.json` are left alone, and the previous file is kept as `settings.local.json.bak`. Without `--write` it lists what is missing and prints the hooks it would add, for copying by hand (for example into `~/.claude/settings.json`).
   After the hooks change (a new event in `tools/hooks/settings.json`), run it again for `agent` starts and other folders. A team start in a folder with missing events writes them itself, the same way (C111; `--no-hooks` keeps the warning only).
   Passing them with `--settings` misbehaved in 2.1.301 (design.md §6.1f), so do not.
2. The hook's `Authorization` is built from the environment variable `HUB_TOKEN`. `npm run team` passes the value from `.env`, so nothing is needed. If you start `claude` by hand, set `HUB_TOKEN` in its environment first (PowerShell: `$env:HUB_TOKEN = …`; sh: `export HUB_TOKEN=…`).
   In that case the token is visible from the session's Bash and so on too. Treat it like `.env`.
   `PostToolUse` / `PostToolUseFailure` are sent for every tool, to learn that a permission wait was cleared (the Hub records only the one right after a permission wait and discards the rest; a few ms each; design.md §6.1s). If you copied the older settings (`matcher: AskUserQuestion`), remove the `matcher` and add `PostToolUseFailure`. Also add `PostModelSwitch` (to show the last model and effort seen on the card; C61).
   `SessionStart` works **only as a command hook** (per the official hooks docs; with an HTTP hook no Event arrived; design.md §6.1v). `hooks --write` writes it as `"command": "node", "args": ["<agent-hub>/tools/hooks/post-event.mjs", "--no-git"]`. Keep `--no-git` (a fast path that does not call git and sends the input as is; C61). The template also has a second `SessionStart` group, `tools/hooks/session-restore.mjs` (C129), which prints the requests still open for this session's Mailbox into the new context after a start, `compact`, `clear` or `resume` (design.md §3.13). It needs `HUB_TOKEN`, and finds the Mailbox the way the Hub resolves Events (an attached session, `HUB_MAILBOX`, or a Mailbox named after the cwd folder; C161); with none of them it prints nothing. A project set up before C129 gets that group from the next `hooks --write` or team start. The template itself says `${CLAUDE_PROJECT_DIR}/tools/hooks/post-event.mjs`, which is right only inside this repository; a copy in another project points at a script that is not there, and starting a team warns about it (the same constraint as Stop in `settings.command.json`; design.md §3.11).
3. If the Hub is stopped, the hook only shows an error and work does not stop (timeout 5 seconds). Input over 1 MB (the result of `Read` on a large file and the like) also just becomes a hook error, with the Hub returning 413.
   Hooks in settings files are re-read by running sessions too and take effect (no restart needed; design.md §6.1q).
4. (Optional) To send the facts of a change (HEAD, changed files, untracked files) to the Hub on `Stop`, use the `Stop` of [tools/hooks/settings.command.json](../tools/hooks/settings.command.json). **Having it together with the HTTP `Stop` hook (the `Stop` in step 1) makes two `turn.end`s**, so remove the HTTP `Stop` and replace it.
   The script is `tools/hooks/post-event.mjs`. git runs in the working folder; the Hub does not run git. The Hub's port is `HUB_PORT` (default 7777). On failure work does not stop, and whatever could be collected is sent. In the browser, `turn.end` shows the number of changed files.
5. With the Hub stopped, the HTTP hooks fail on every call and Claude Code prints `<Event> hook failed` / `connect ECONNREFUSED 127.0.0.1:7777` for each one (work goes on). Start the Hub before the session, or remove the Hub's hooks from that project's `.claude/settings.local.json` while it is not used. The command hooks (`post-event.mjs`) stay silent.

- Which Mailbox an occurrence belongs to is decided in this order: the session declared by the shim → `X-Hub-Mailbox` (`HUB_MAILBOX`) → the folder name.
- **Questions cannot be answered from the browser.** Answer in the terminal. Messages sent from the browser reach the session after the answer.
- An Event's **Reply** starts writing a `request` to that Mailbox.
- This feature also uses the Hub's API, so **a Hub that is already running must be restarted** (an old Hub just shows no Events).

## Carry an agent's output to another agent (Forward)

- Choose messages with **Forward** (several allowed), choose an address and press **Forward N**. The body, kind and attached images are carried **as they are**. The receiver gets the person who forwarded (`from`) and the author of the body (`forwarded_sender`) separately.
- What you write in the body is sent as a **covering note**, as a separate message before the forward (e.g. "review these two"). If it is empty, only the forward is sent. It is not mixed into the forwarded body.
- Once you have forwarded A's output to B, **Relay** above the thread shows `A → B · N new` (how many of A's outputs have not been sent to B yet). Pressing it selects those N and sets the address to B. Nothing is sent until you press Forward.
- Forwarding also uses the Hub's API, so **a Hub that is already running must be restarted** (an old Hub stops before sending and does not send the covering note either).

## Subscribing once per Mailbox is enough

- Subscriptions are **stored on the Mailbox**, not the session (`data/hub.jsonl`). They survive Hub restarts and new sessions attaching to the same Mailbox, so you do not have to ask again at every start.
  Starting in the same folder gives the same Mailbox (see how Mailbox names are decided in the [README](../README.md#3-start-claude-code-with-the-channel-enabled-terminal-b-repository-root)).
- **Messages to `mailbox:<name>` need no subscription.** A subscription is needed only to send to all subscribers, like `topic:<name>`.
- Subscriptions disappear when you delete the Mailbox in the browser and when you erase `data/` (in Docker, when you recreate the volume). The way to declare them as configuration is a role's default subscriptions (`roles.json` + `HUB_ROLE`; "Role definitions (roles.json)" below).
- The address dropdown shows only subscribed topics. A topic without subscribers can be sent to with "type a topic…", but if it reaches nobody a warning appears next to Send.
- Attaching to a Mailbox after a long time away does not flow in every unread message. Those older than 7 days and those before the newest 50 are omitted, and the number omitted is reported in one notice (on the `inbox` path, at the head of the next `inbox` result; the records remain and can be seen in the browser's history). The limits are `HUB_UNREAD_MAX_AGE_DAYS` / `HUB_UNREAD_MAX` (0 means no limit).

## Replacing an agent (takeover)

Starting a new session with the same Mailbox name makes the new one take over (after `/clear`, or when restarting with a different model, and so on). Subscriptions and unread messages stay on the Mailbox, so they reach the new session as they are.

- If the old session is still running it is cut off, and `post_message` / `subscribe` / `unsubscribe` return errors (`whoami` still answers). A cut-off shim does not attach again (closing the new one does not bring it back; the error text says so too). To continue in the old one, restart that session.
- The Mailbox card in the browser shows `took over <time>`. Hook Events from the cut-off session carry `superseded session` and are not used as the card's last Event.
- The card of an unconnected Mailbox shows when and why it was cut (`session ended` / `disconnected` / `lease expired`).

## Deleting Mailboxes you no longer use

On the left of the browser, press **Delete** on the card of an unconnected Mailbox (it asks for confirmation). Its subscriptions, cursor and unread messages are erased; the message records remain.

- A connected Mailbox cannot be deleted (no Delete appears). End that session first.
- Attaching again with the same name makes a new Mailbox, and what had arrived before the deletion does not arrive.
- This feature also uses the Hub's API, so **a Hub that is already running must be restarted** (an old Hub shows an error and the card remains).

## Message retention and deletion

The Hub is infrastructure for connecting, and does not keep messages for long. Write knowledge you want to keep in the repository's documents or in engram (design.md §3.14).

- Messages handed to every receiver are deleted after 24 hours (`HUB_READ_RETENTION_HOURS`; 0 means never delete automatically). Detection events are deleted after the same period. Cleanup runs at startup and every hour.
- Not deleted: unread messages and `request`s with no reply yet. Awaiting reply is closed by a reply whose `reply_to` names it (that request only), or by a later request / reply from the receiver to the sender without a `reply_to` (or one naming no open request from it), which closes every open request from it (not by notices or forwards; protocol.md §2, C157). Whatever does not close stays until deleted by hand.
- Deleting by hand: **Delete** on a message (one; deletes it even if unread or awaiting a reply). **Purge read** above the thread deletes now, without waiting for the retention period, the messages that have been handed over and all events.
- Replying with `reply_to` to a deleted message is 400. Send it with `to`.
- `data/hub.jsonl` is compacted to the current state when something is deleted.
- This feature also uses the Hub's API, so **a Hub that is already running must be restarted** (on an old Hub, Delete and Purge read ask you to restart).

## Try a round trip between roles with two agents (leader / deployer)

A test that passes a request and report around by role address in the order user → leader → deployer → leader → user.
For the role's description, the `description` in `roles.json` goes into the shim's instructions ("Role definitions (roles.json)" below). For leader / deployer / reviewer, detailed operating instructions (message headings and so on) live in [tools/dev/roles/](../tools/dev/roles/), and `npm run team` adds them to the system prompt too. A role that is in `roles.json` but not in roles/ works from its description alone.

Start a team with `npm run team` (the same on Windows, macOS and Linux). It starts the Hub if it is stopped, then starts the chosen roles one by one, each in a tab of its own.

**Team names (C103).** A role's Mailbox is `<folder name>.<role>`. If another project's team already uses that name on the Hub (a folder with the same name elsewhere), the start uses `<parent folder>-<folder>.<role>` instead (e.g. `b-app.deployer` for `~/b/app`), and prints the name it chose, with the default in brackets. Starting again in the same folder gives the same name. `--mailbox <name>` uses the name as given. The Hub's list is read once the Hub is up. If it cannot be read while `HUB_TOKEN` is set, the start stops and names nothing (the default is not guessed); without `HUB_TOKEN` nothing can be read, so the default name is used. `agent` on its own follows the same rule, except that without `HUB_TOKEN` it does not start at all (C116). If a session is started by hand in a folder whose Mailbox is connected from another folder, the Hub refuses it (`project_mismatch`); the shim stops and says so, and the session needs another `HUB_MAILBOX`.

```sh
npm run team                                      # choose roles from roles.json by number (e.g. 1,2; all for every role)
npm run team -- --roles leader,deployer           # name them instead of choosing
npm run team -- agent --role deployer             # one role in this terminal (Mailbox = agent-hub.deployer, haiku)
```

How tabs are opened depends on the OS (`--tabs` overrides it):

| Where | Tabs open in | Notes |
|---|---|---|
| Inside tmux (any OS) | new windows of the current tmux session (`tmux`) | |
| Windows | Windows Terminal tabs (`wt`); separate console windows if there is no `wt.exe` (`window`) | |
| macOS | Terminal.app windows (`terminal`) | Not yet checked on a real Mac (design.md §6.2) |
| Linux, outside tmux | a detached tmux session `agent-hub` (`tmux`) | Watch it with `tmux attach -t agent-hub` from another terminal |
| None of the above | nothing is opened (`print`) | Each role's command is printed in order; run each in a terminal of your own while the script waits |

On Windows, the PowerShell scripts keep working with the same parameters as before; they are wrappers around `npm run team`:

```powershell
./tools/dev/start-team.ps1 -Roles leader,deployer   # = npm run team -- --roles leader,deployer
./tools/dev/start-agent.ps1 -Role leader            # = npm run team -- agent --role leader
```

- Both take `--project <folder>` (`-Project`) to choose the project to work in (agent-hub if omitted; a relative path is from the folder you typed the command in). See "Using it in other repositories" in the [README](../README.md#using-it-in-other-repositories).
- After starting each one, it waits until that role's Mailbox attaches to the Hub before going on (limit `--attach-timeout`, default 60 seconds). Answer the development channel's warning dialog in each tab as it opens (with a detached tmux session, attach to it first).
- Connected roles are skipped (restarting would cut off the current session by takeover). To restart, use `--force`.
  It remembers the `attachmentId` of the Attachment before starting, and says "attached" only once an Attachment with a different id appears. Even if the previous session's Attachment lingers until its lease expires, that is not read as success. If none appears within the limit, it warns of a failure and finally exits with code 1 (roadmap C33).
- Roles not in `roles.json` are stopped before starting. If `dist/` is older than `src/`, it builds first (skip with `--no-build`).
- Before starting, it checks the following (roadmap C56-C58; the contents are in `src/team/checks.ts`).
  - If `claude --version` does not pass (NVM blocking it with NVM4306, an exe being replaced by a self-update and so on), it prints the head of the output and ends without starting any role (it prefers `claude.exe` to `claude.cmd` on Windows).
  - If `claude --version` is newer than the last version the delivery checks of design.md §6.3 were run with, or no run is recorded there yet, it warns and goes on (the verified envelope, design.md §1.2; C85, C172). What to do then is in [Start warnings](#start-warnings-logsstart-warningsjsonl). The warning is `WARNING` only on the first start with that version; later starts with the same version print it as one plain `note:` line in the summary, and `logs/start-warnings.jsonl` still records it on every start (C111).
  - It reads the Hub's hooks per event from the project's `.claude/settings.local.json`, `.claude/settings.json` and `~/.claude/settings.json`, and warns about missing events, files that are not JSON, and a `post-event.mjs` path that does not exist. When events are missing it adds the command that fills them in (`npm run team -- hooks --project <folder> --write`; C69). On a team start the missing events are written instead, by the same writer and into the same file, with the previous file kept as `.bak`: the summary says `hooks: Hub hooks written to …`, a project whose hooks are set is not touched, and a failed write is a warning that does not stop the start. `--no-hooks` keeps the warning only. `agent` on its own still only warns (C111).
  - In the `-Project` folder it runs `git fetch` (without prompting for credentials, up to 15 seconds), then warns if the HEAD is detached, behind its upstream, or has no upstream. It does not stop. This keeps the team from running on an old version of a submodule.
- If a tab's `claude` ends before attaching, it fails without waiting for the limit and prints the exit code and the reason (the output of `claude --version`). The role's `agent` writes the ending to `agent-hub-start/<Mailbox>.json` under the OS's temporary folder, and `team` reads it. A tab whose `claude` failed stays open until you press Enter, so the reason can be read.
- At the end, the warnings and failures above are gathered under `--- summary ---` and `UI: http://127.0.0.1:<port>/?token=…#project=<folder>` is printed. The page opens on that project (it wins over the last saved selection and becomes the new one); a `project` that is not in the Hub's project list is ignored, and the page removes it from the address bar after reading it. It is a #fragment because the Hub drops other query parameters when it redirects `?token=`. If the token does not match the Hub, it says so instead of the URL.
- Two lines are for the session that started the team (C132), printed after `failed:` and before the `UI:` line. `planning session: …` says requests are drafted from the item card (Draft request in the UI) and gives the absolute path to this repository's `docs/usage.md`, where the review and close order is ("Try a round trip between roles"). `no reviewer: …` is printed only when no reviewer is connected at the end of the start (none in `--roles` and none attached or already connected; a reviewer in `--roles` that failed to attach counts as not connected; otherwise a reviewer is any connected Mailbox of this project with role `reviewer`, whatever its name): the leader reports and waits for the user's `close C<n>` before the close (C133).
- Every start appends a result line to `logs/start-warnings.jsonl` (which roles started, were printed, skipped or failed), and a start with warnings also a pre-start line with HEAD, so a later breakage can be matched against that start ("Start warnings" below).
- The attach check uses `HUB_TOKEN` from `.env` (an environment variable wins). When the environment's value differs from `.env`'s, the start prints one warning per variable (`HUB_TOKEN`, `HUB_PORT` or `HUB_URL`) that names it and how to unset it in that terminal; the same warning comes from `agent`, `status`, `docs:index` and `npm run hub` (C119). If the Hub refuses a token that came from the environment, the message says so instead of pointing at `.env`. `HUB_ROLE` and `HUB_MAILBOX` are not checked.
- **Reading a project's state (C108).** `npm run team -- status --project <dir>` (also `hub-team status`, which runs it in the folder you are in) prints one line per Mailbox of that project on the Hub: name, role, connected or not, unread, awaiting reply (with the oldest seq), outgoing with its targets, handed but unconfirmed, and the last Event's kind and time. Then it prints the newest report from one of those Mailboxes to the human (`#seq`, sender and time) in full. Messages of other projects are not shown. The card states are not derived again here: the page makes them from these same facts. The Hub and token are read as `docs:index` reads them (`HUB_URL`, else `HUB_PORT` on 127.0.0.1; `HUB_TOKEN` from the environment or `.env`). If the Hub cannot be reached or refuses the token, it says so in one line and exits 1. A team start's summary names the command (`status: npm run team -- status --project …`).
- **Items in flight, and whether the ledger's index is current (C139).** After the report, `status` prints one line per roadmap item that has a request in flight: the item, the holder of every request in flight for it, and when the oldest such request was sent (`#seq`). The holders are named as `mailbox:<name> (#seq, …)`: each Mailbox that owes a reply to one of the item's requests, once, with the seqs it holds. So a request the leader has passed to the deployer shows the deployer as well as the leader. A request no Mailbox owes is held by its addressee. "In flight" is what the Hub counts as awaiting a reply. Then, for each ledger index the Hub holds for the project, it says whether the file changed after the index was received (the file's modification time against the index's `updatedAt`). If it did, it names the command that sends the index again: `npm --prefix <agent-hub> run docs:index -- --project <dir> --file <ledger>`. The file is compared on the host, where `status` runs, because the Hub does not read the working tree (design.md §3.8).
- **One item's thread (C139).** `npm run team -- status --item C<n> --project <dir>` prints only that item's thread: the requests whose `meta.item` is C<n> in this project, and the replies under them, in seq order. Each line has the seq, the sender, the addressee and the first line of the body; replies are indented under their request. With no such message it says so. Both forms only read the Hub (`GET /mailboxes`, `GET /messages`, `GET /indexes`); they post nothing and move no cursor.

1. Confirm that `agent-hub.leader` and `agent-hub.deployer` show as connected, with their roles, on the left of the browser.
2. From the browser, send a `request` to `role:leader`. The body is a work request (e.g. "create `tmp/hello.txt`").
3. The leader sends implementation instructions to `role:deployer` as a `request`, and the deployer does the work and returns a `reply`.
4. The leader checks the change and sends a `reply` to the request from step 2. The browser lists the four messages in the order `request` → `request` → `reply` → `reply`.

- The message formats are set by the role descriptions. leader → deployer uses fixed English headings (`GOAL` / `SCOPE` / `SPEC` / `DONE WHEN`);
  deployer → leader is in English, with only the list of changed files (`CHANGED`) in DCP form. leader → user uses five English headings, `RESULT` / `VERIFIED` / `NOT VERIFIED` / `NEEDS DECISION` / `NEEDS ACTION`, with the body in the user's language (`HUB_LANGUAGE` below). The browser bolds headings at the start of a line in the body, gives `NEEDS DECISION` a background color, and colors the headings of `NEEDS ACTION` and `NOT VERIFIED` (a section whose content is "none" is not highlighted). Replies with the earlier Japanese headings (`要判断` and so on) are colored the same way (design.md §3.15).
- reviewer → leader is in English: each line under `FINDINGS:` names `checked against:` and `breaks when: <input or state> → <wrong result>` (and `instead:` when there is an alternative). A disagreement without a breaks-when goes under `NOTES:` instead of being dropped. The leader sends only checked `FINDINGS:` to the deployer as fixes; `NOTES:` reach you in the report as `reviewer note:` lines under `NOT VERIFIED` (or `NEEDS DECISION`) (C82, design.md §1.2).
- The reviewer also writes `OUT OF SCOPE:` lines for what it saw outside the target (what, where, checked against). These are only candidates: the leader puts them in your report under `NEEDS DECISION` with `default: not filed`, and never sends them to the deployer. **Filing is not done by the team**: you decide candidates and approved done-when wording in the planning session (the session where you and Claude discuss the project). Who writes what in the ledger, and how an item is closed, are in the rules at the top of [roadmap.md](roadmap.md).
- The review of a decided item reads the uncommitted change, so nothing has to be committed for it (C97). The order is: the deployer reports → the leader checks → the reviewer (`TARGET: C<n>`; it reads `git diff HEAD` and untracked files, and the commits if any) → fixes from checked findings go to the deployer → a closing request to the deployer (what closing does is at the top of [roadmap.md](roadmap.md)) → the leader reports to you → you commit. The review is not sent while the deployer is still working on the same tree. A commit range can still be the `TARGET` for a change that is already committed. With no reviewer connected, the report says in `NOT VERIFIED` that the item had no review, and the leader sends no closing request: the report says in `NEEDS ACTION` that the close waits for your word (e.g. "close C<n>"). When you give that word, the leader sends the closing request (C133).
- When the other side is not connected (its Mailbox is empty or unattached), the leader does one of two things with the request. If the request still has to be done once that side starts (the report says `NEEDS ACTION`: start the role), it is left open and arrives as unread when the role starts. If the leader goes on without the other side (a review it reports as `NOT VERIFIED`, or work it does another way), it closes its own request: a `reply` to the request, sent to the same address as the request, with one line saying why (C113, `tools/dev/roles/leader.md`). A session that starts later is then handed the withdrawal with the request, so it does not do the work. The Hub accepts such a reply even when the target role has only an unattached Mailbox.
- The instruction to keep the leader's terminal answers short is in the role description too. The output style (`/output-style concise`) is saved in `.claude/settings.local.json` and affects every session in the same folder, so it is not used. Passing it with `--settings` at startup misbehaved in 2.1.301 (design.md §6.1f).
- The two sessions work in the same folder, so the deployer's changes are visible to the leader with `git diff`.
- Approve the deployer's file edits in terminal C.
- The permission mode is passed as `claude --permission-mode <value>` only when you add `--permission-mode <value>` (`-PermissionMode`). If omitted nothing is passed and Claude Code starts with its default. If your account makes auto the default, permission waits hardly appear.
  To try permission waits, add `--permission-mode default` (e.g. `npm run team -- agent --role deployer --permission-mode default`; adding it to a team start passes it to every role). To change it by hand after starting, switch that tab to `manual` with Shift+Tab (the 2.1.306 switcher has no `default`; `manual` corresponds to it; the hook's `permission_mode` says `default`; design.md §6.1o, roadmap C29).

## Reading the leader's reports as they arrive (reports --follow, C135)

`npm run team -- reports --follow --project <dir>` (also `hub-team reports --follow`, in the project's folder) prints each report the project's Mailboxes send to the human (`user:browser`), in arrival order. A report is a header line (`#seq`, the sender, `kind`, the roadmap item when the Message has one, and the time), then the body, with every line marked by `  | ` (see Framing below). Messages of other projects, Messages to Mailboxes or roles, and Messages to the `cli` are not printed.

The command only reads. It posts nothing and moves no cursor, so no Mailbox's unread state changes. It finds the Hub the same way `status` does (`HUB_URL`, else `HUB_PORT` on 127.0.0.1, and `HUB_TOKEN`).

- `--json`: one line per report, the Message as `GET /messages` returns it, for tools that read it. Split the output on `\n` only: `JSON.stringify` leaves U+2028, U+2029, U+0085 and DEL as they are, so a reader that splits on every Unicode line break (Python's `splitlines()`, for one) cuts a report in two when its body holds one.

**Framing.** In text mode the header is the only line without a mark. Every body line, blank lines included, starts with two spaces, a visible mark `|`, and a space: `  | `. So a body line that looks like a header, such as `#999 mailbox:… `, is printed as `  | #999 mailbox:… `, and a view that strips leading whitespace still shows the mark. A body line that itself starts with `| ` is printed as `  | | …`, so it cannot end one report or start another; each report begins with exactly one header line. Control characters other than tab are shown as visible escapes, in lower-case hex, such as `\u001b` for ESC and `\u0008` for backspace. That covers the C0 controls, DEL, the C1 controls (including U+0085), and U+2028 / U+2029, so a terminal cannot be made to move the cursor. Nothing else in a body is changed or trimmed. A program that reads the output should use `--json`, which prints one Message per line and carries the body unchanged (its JSON string is valid JSON; the escapes above are for the terminal only).
- `--since <seq>`: first prints the reports after that seq, then follows. Without it, the whole history is printed first.
- When the stream drops, the command reconnects and catches up from the last seq it printed, so nothing is printed twice. If the Hub cannot be reached, or refuses the token, when the command starts, it prints one line and exits with 1. A reader that is still running when the Hub's data is erased (its seq starts again from 1) misses the reports until the seq passes its own last one, so restart it then.

It is opt-in. Team start, the hooks and the shim never start it. Someone who wants the reports as they are sent starts it, and stops it when they do not. Two ways to run it:

- In Claude Code, start it with Monitor, which turns each printed line into a notification in the session. This is one example; the command is the same.
- For any other agent or tool, start it as a plain background process and read its output, for example by redirecting it to a file and reading that file.

Run it with `npm run -s`, which leaves out npm's banner: `npm run -s team -- reports --follow --project <dir>`, from agent-hub's folder.

**Reading one report in full (C166).** `npm run -s team -- reports --seq <n> --project <dir>` (also `hub-team reports --seq <n>`) prints report `<n>` once, in the same form as `--follow`, and exits. A notification that ends in `(truncated)` was cut by the view: read it in full with this command, where `<n>` is the `#seq` in the notification's header line. The command only reads (GET only). If `<n>` is not a report of the project to the human (no such Message, deleted, another project's Mailbox, or not addressed to `user:browser`), it prints one line saying which and exits 1. `--seq` cannot be combined with `--follow` or `--since`; `--json` works with it.

**Re-arming (C164).** A Monitor watch stops when its timeout expires (at most 30 minutes), and a notice says so. To keep receiving reports, start the reader again with `--since <last seq seen>`, where the last seq is the `#seq` of the last report the session printed. A report sent while no reader runs is then printed once, when the reader starts again. Before re-arming, check that the previous watch's reader process has ended, and stop it if it has not: stopping a watch (for example when its timeout expires, or with a stop command) can leave its reader running, and then a second reader prints each report twice (design.md §6.1ah). Never start a reader without `--since` in a session: without it the reader prints the whole history first, which floods the session with notifications.

**Reconnect lines (C167).** The reader writes these to stderr, not as reports. When the stream drops, it writes one line such as `reports: the stream ended; reconnecting after #<seq>`: the reason, then the last seq it printed. While the Hub is down it writes nothing more. The waits between retries start at 2 seconds and double after each failed retry, up to a cap of 30 seconds (2, 4, 8, 16, then 30 seconds). When a reconnect works and the history after the last seq is printed, it writes one line, `reports: back after #<seq>`. A reconnect that works resets the wait to 2 seconds, so a later drop starts the same way again. Under Monitor these lines reach the session only when stderr is merged: start the reader with `2>&1`. Other agents and tools that read the output need the same merge to see them. If the Hub cannot be reached when the reader starts, it writes one line and exits with 1.

## Request work from roadmap items (Items)

Send the roadmap's `### C<n>. Title` items (how to write them is at the top of [docs/roadmap.md](roadmap.md)) to the Hub and cards line up under **Items** in the sidebar. Pressing a card opens a modal with its content (ID, title, status and reason, the check of each done-when line, the state of the request, the diff of the promise). The modal's **Draft request** turns it into a draft of `GOAL` / `DONE WHEN`, and the request you send carries the item (`meta.item`). **Open in editor** opens that line of the ledger (a `vscode://` link; your editor must support it). The body is not put in the index and is not shown in the modal (design.md §3.15). The sidebar's width can be changed with its handle and is remembered by this Hub's browser.

```powershell
npm run docs:index                                                       # agent-hub's ledger (docs/roadmap.md, or its .agent-hub.json)
npm --prefix <agent-hub> run docs:index                                  # another project, from its root: its .agent-hub.json, else docs/roadmap.md
npm --prefix <agent-hub> run docs:index -- --project <folder> --file docs/TODO.md   # another folder, with a file that is not the ledger
npm --prefix <agent-hub> run docs:check -- docs/items.md                 # check a ledger; a relative path is read from the folder npm was called in, as docs:index does
```

**Which file is the ledger**: a project names its ledger in `.agent-hub.json` at its root, `{ "ledger": "docs/items.md" }` (a path relative to the project, with `/`). Without the file or the key the ledger is `docs/roadmap.md`. `docs:index`, the team start and the post-commit hook all read this one setting. A value that cannot be used (bad JSON, an absolute path, `..`, a drive letter, an empty value) prints a warning and the default is used (design.md §3.15, C107).
**How the path is matched** (C126): the setting and `docs:index --file` are put in one form before they are compared: `/` separators, `.` segments and repeated `/` removed, no leading `./` and no trailing `/`. So `docs/./items.md`, `docs//items.md`, `./docs/items.md` and `docs\items.md` name the same file, and the Hub holds one index for it. The spelling must match git's, including case: on Windows a setting `Docs/Items.md` opens the file, but the hook never matches git's `docs/items.md`, so write the path as git shows it. A non-ASCII name works (`docs/台帳.md`): the hook reads git's paths with `git diff-tree -z`, which does not quote them. A `--file` value that cannot be put in that form (empty, absolute, a drive letter, `..`) prints a warning, and `docs:index` uses the project's ledger (the setting, or `docs/roadmap.md`) instead.

- **A team start sends the index** (`npm run team` / `hub-team`) when the ledger file exists. Its summary says `index: sent <file> (N items) to <Hub>`, or why nothing was sent (no file, the Hub not reachable, the token refused, or a Hub without `/indexes`).
- **A ledger with no items is not sent** (team start, `docs:index` and the hook alike), unless the Hub already holds an index of that same file, which is then cleared. The usual case is a project whose ledger is not `docs/roadmap.md` and has no `.agent-hub.json`: sending the default file would add an empty index beside the real one. The reason names `.agent-hub.json`. A failed send does not stop the start; the summary's line is the only trace.
- **An empty Items pane**: when the project chosen in the page has no index, Items shows the `npm run docs:index -- --project <folder>` command for it. `docs:index` reads that project's `.agent-hub.json` itself, so the command needs no `--file` whatever the ledger is.

- A project you sent can be chosen as a project in the UI even before any agent connects, and you can leave a request to `role:deployer @ <project>` (it arrives as unread at the Mailbox that attaches).
- With `All projects`, a `role:` message has no project and reaches that role in every project. If its receivers are Mailboxes of two or more projects, Send asks first, naming the number of Mailboxes and projects. **Cancel** sends nothing and keeps the draft (text, address, images, forward state). To send to one project only, choose that project first (C104).
- The Hub holds only a copy of the index; the source of truth is the repository's roadmap. Send it again after changing it. Remove it with **Remove** in Items.
- Under each index's header, Items shows the checks of `npm run docs:check` on that ledger, as the index sent them (C123): the count (`1 error, 0 warnings`), and the findings as text when you press the count. A clean ledger shows nothing. An index sent without the checks (an older `docs:index`) shows **not checked**, which is not the same as no findings. The checks are run by `docs:index` when it sends, so send again after changing the ledger.
- Items shows four tiers: **Plan** (the order under the ledger's `## Plan` / `## 予定`; blocked items show what they wait for), **Awaiting a decision** (proposed), **Parked** (held; collapsed by default), **Recently closed** (the five newest closed lines by date). For a ledger without a plan heading, decided and blocked items go into Plan in number order.
- **To sort** (C23) is a list below the Items pane: the requests you wrote without an item that have a reply, for the selected project (all projects when none is selected). Each entry shows the request's first line, its number, and the Mailbox that replied. Press the entry to show the reply. **Copy for an item** copies the request and the reply as they are (unedited) to the clipboard, for gathering into an item in the planning session, and then marks the entry sorted. **Discard** marks it sorted with nothing copied. The list is kept in this browser only (`localStorage`), so another browser shows it again until the Hub deletes the request. Sorting sends nothing to the Hub, and the list does not count toward Needs you, the You badge, the tab title or the favicon. Gathering into an item is done in the planning session, not by the page.
- Cards show requested / reported, and the diff when the wording of the done-when conditions changed after sending.
- For projects whose ledger has its own format, sending it may read every item as "decided". Run `npm --prefix <agent-hub> run docs:check -- <ledger>` first: it names each line that needs changing (the required `## 予定` / `## Plan` heading, the status words, the date on each closed line). To keep the own format instead, do not index it; send a plain request (roadmap C27). [project-setup.md §2](project-setup.md#2-preparing-a-project-checklist) has the walk-through.

**After editing the ledger without a commit, run `docs:index`** (C138). The index reaches the Hub only at a team start and at a commit that changes the ledger (the post-commit hook), so until then the cards and the draft copy the wording of the last send. Run `npm run docs:index` in agent-hub's own folder, or `npm --prefix <agent-hub> run docs:index` from another project's root (`-- --project <folder>` from anywhere else). The header of each index and the item's modal show "index sent <time>", the time the Hub received it, and the draft shows it beside its `Request for C<n>` label, outside the request text, which goes out without it; if that time is before your edit, the card is older than the ledger.

**Send automatically after a commit that changed it** (optional): you can install a git post-commit hook that sends the index only on commits that changed the ledger (`docs/roadmap.md`, or the path in the project's `.agent-hub.json`; C107). A commit that changes other files sends nothing. The commit is not stopped if sending fails (if the send fails, it prints the reason that `docs:index` gives, such as `docs/items.md could not be sent: Hub not reachable`, and goes on; an unusable `.agent-hub.json` is printed on the commit too).

```powershell
npm run team -- git-hook --project <repository>            # says what is there
npm run team -- git-hook --project <repository> --write    # writes .git/hooks/post-commit
```

- The written hook is three lines that set `AGENT_HUB_DIR` to this agent-hub folder and run its `tools/hooks/post-commit-index.sh`, so a change to that script applies without copying again. The path comes from `git rev-parse --git-path hooks/post-commit` (worktrees and `core.hooksPath` are followed).
- A hook written for another agent-hub folder is rewritten. A full copy of `post-commit-index.sh` (the earlier way to install it) is replaced, with the copy kept as `post-commit.bak`. A post-commit of the project's own is not touched: the command prints the one line to add to it.
- To send, the Hub must be running and the token in agent-hub's `.env` must be readable (the same as `npm run docs:index`). To check: change the ledger and commit; it should appear in Items. If it does not, read the reason printed after the commit.

The hook runs `npm --prefix <agent-hub> run docs:index -- --if-touched` at the root of the repository you committed in. It gives the paths the commit changed to `docs:index` (NUL-separated, from `git diff-tree -z`), which sends only when that list contains the project's ledger (`touchesLedger` in `src/shared/ledger.ts`). To remove the hook, delete `.git/hooks/post-commit`. Without the command, the same hook is copying `tools/hooks/post-commit-index.sh` to `.git/hooks/post-commit` and setting its `AGENT_HUB_DIR=` line by hand (a copy does not follow later changes).

### Several items in one request (a run)

To have the team take several items one after another, send one request to the leader whose text starts with `RUN:` and lists the items in the order to take them:

```
RUN: C12, C14, C15
```

- Commit the project's changes first, the ledger included, before you send `RUN:`. The leader stops a run when the working tree is not clean before its first item, so an item you filed in the planning session and left uncommitted stops the run before anything starts.
- Type it by hand, and send it to the leader (role `leader`, or the leader's Mailbox). **Draft request** makes a request for one item only; drafting a run from the cards is C154, which is held.
- Suggest up to five items. Nothing in the code stops a longer list, but the leader holds the whole run in one context.
- A listed item with a status line (`Status: proposed / held / blocked`) is not started, even though it is listed; the report names it. Items after a stop are not started either.
- While the run goes on, **do not edit the project's files**, the roadmap included, in the folder the team works in. The team and the planning session share that folder. A change that is still uncommitted when the next item is about to start stops the run with a report.
- What comes back: one notice per item as it finishes (`C<n>: committed`, `left open` or `not started`, with its five headings). Only the last report is a reply to your `RUN:` request. It lists each item's outcome, the decisions taken by default (numbered, each with its item ID), and under `NEEDS ACTION` the push, the closes that wait for your word (items with no reviewer), and the checks that need your hands. Until that reply, the `RUN:` request has no reply yet, which is expected during a run.
- Each item is committed locally with its ID in the subject. A run never pushes: check the commits (`git log`) and push them yourself.
- If a default taken is not what you want, send the change as a new request for that item after the run.
- **Messages during the run**: send them as a new request from the message box, not with **Reply** on a notice or on the leader's reply. A request gets its own reply, a `reply` to that message, which closes only that message; the `RUN:` request stays awaiting its reply until the last report. A reply or notice from you cannot be answered by a reply without closing the `RUN:` request, so the leader applies it and reports it in the item's notice or the last report. Reply once per message: a second reply to the same message falls back to closing every open request from you, the `RUN:` request included (C157). Put follow-ups in the item's notice or in the last report. A correction is applied from the next request to the deployer, or when its item starts, and is written in that item's section. A request to add an item is not followed, and the reply says so.
- **To stop a run**, send `STOP` (or say so in words) to the leader. It takes effect when the leader next reads its messages: the item in progress finishes its check, the requests that finish it are still sent, and it is committed if its tests pass; only the later items are not started. If the `STOP` is sent as a new request, the leader replies to it once; a `STOP` sent with **Reply** on a notice or a reply is applied and reported in the item's notice or the last report, not answered by reply. Before the last report it answers any other message of yours still awaiting a reply, so the last report, which closes only the `RUN:` request, leaves nothing open. To stop at once, press Esc in the leader's terminal; that is outside the Hub (C14).

The rules are in `tools/dev/roles/leader.md` ("Runs") and the reasons in design.md §3.15 (C153).

## Role definitions (roles.json)

Write each role's default subscriptions and description in the Hub's configuration file. The sample is [roles.example.json](../roles.example.json).

```powershell
Copy-Item roles.example.json roles.json   # for your environment; roles.json is not committed
npm run hub                               # read only at startup; restart after changing it
```

- Each role has `description` (a string) and `subscribe` (an array of topic names). Other fields are kept rather than dropped, but are not used today.
- A Mailbox started with `HUB_ROLE=reviewer` receives `reviewer`'s default subscriptions without calling `subscribe`. Messages to `to: role:reviewer` also reach this Mailbox.
- `description` goes into the shim's instructions. The shim attaches before initialize to fetch it (up to 3 seconds; after that it starts without the description).
  That Claude Code behaves as described was checked with three sessions, leader / deployer / reviewer (design.md §6.2-5).
- Attaching with a role that is not defined is 400 `unknown_role`, and no Mailbox is created. The shim does not retry it (nor a 401 for a wrong token): it stays unattached, so no card appears, and `whoami` and every other tool say why (C185). Fix the role or `roles.json`, restart the Hub, then restart that session.
- Without the file, role names are not checked and there are no default subscriptions (as before). What was seen when the Hub started without it (C118, 2026-11-03, a scratch Hub with no `roles.json`): `GET /roles` returns `{"roles":null}`; a Mailbox attached with `HUB_ROLE=leader` still received `role:leader` messages, and `role:deployer` reached the deployer Mailbox; the round trip user → leader → deployer → leader → user completed (run through the shim's tools, not a Claude session). So role routing does not depend on the file. What the file adds is the role's description and its default subscriptions.
- If the file's shape is wrong, the Hub does not start; it prints the file name and where the problem is and stops (it does not silently fall back to defaults).
- Topics of the default subscriptions cannot be removed with `unsubscribe`. To remove one, delete it from `roles.json` and restart the Hub.
- To use a file elsewhere, set `HUB_ROLES_FILE` (default `roles.json` at the repository root).

## Hub settings (hub.config.json)

A read-only configuration file for the Hub and the page (roadmap C74). Settings not tied to a deployment (thresholds the page uses) go here; deployment values (`HUB_TOKEN`, host, port, directories, retention, unread limits) stay in `.env`, so no value has two sources.

```powershell
Copy-Item hub.config.example.json hub.config.json   # for your environment; hub.config.json is not committed
```

- The Hub reads it once at startup and never writes it. A change needs a restart. There is no API to change it; `GET /config` (behind the token) only returns the validated values and warnings to the page. To use a file elsewhere, set `HUB_CONFIG_FILE` (default `hub.config.json` at the repository root). In Docker it is read through the existing `./:/host:ro` mount (`HUB_CONFIG_FILE=/host/hub.config.json` is set by `compose.yaml`).
- A missing file means all defaults (one line in the startup log). A file that is not JSON also means all defaults and the Hub still starts. Each value is checked by type and range: a bad value falls back to its default and an unknown key is ignored, and both are named in the Hub's startup log and shown in the page as `hub.config.json: N warnings` (hover for the text) next to the error area.
- Keys (JSON has no comments, so they are described here):

| Key | Default | Range | Meaning |
|---|---|---|---|
| `projects.olderDays` | `30` | integer, 1 to 3650 | Days after which a project counts as older in the project list (roadmap C73 uses it) |

- The Hub's own facts come back from `GET /config` as `limits` but are not settings and cannot be set in this file: the image limits (`MAX_UPLOAD_BYTES` 20 MB, `MAX_FILES_PER_MESSAGE` 4) and the effective `HUB_READ_RETENTION_HOURS`. The page checks images against these before sending (without them it skips the check and leaves it to the Hub's error), and treats a hand-over older than the smaller of 12 hours and the retention period as no longer `Working` (the turn-end Event may already be deleted). The shim's fetch limit must stay at least the Hub's upload limit; `npm test` checks it.
- Not here: protocol constants, security limits (index size, image size and count), low-value UI constants, and colors (the CSS block at the top of `public/index.html`).

## The language agents write to the human in (HUB_LANGUAGE)

Even when role descriptions and the exchanges between agents are in English, you can have replies, questions and reports addressed to the human written in a language you choose. Write one language tag in `.env` and restart the Hub.

```
HUB_LANGUAGE=ja
```

- The value is a BCP 47 language tag (`ja`, `en`, `pt-BR` and so on). If the value cannot be read, the Hub does not start. If unset, nothing is added.
- The shim receives it on attach and adds one line to its instructions: "write text addressed to the human in Japanese (ja) and do not translate the reply-format headings (`RESULT` and so on)". It takes effect for sessions started after the Hub restarts.
- The bodies of messages between agents (deployer → leader and so on) and the reply-format headings do not change (design.md §3.5, §3.15).
## Using it with agents other than Claude Code (inbox)

The shim looks at the client name that arrives in MCP's initialize and switches how it delivers. For `claude-code` it pushes over the channel; for anything else it does not push, and the agent fetches with the `inbox` tool.

- Register `node <agent-hub>/dist/shim/main.js` as an MCP stdio server (run `npm run build` first). The token is read from agent-hub's `.env`. Set these in the client's environment for that server (the key names depend on the client's config file):
  - `HUB_PROJECT`: the project folder this session works in. Give it when the client does not start the server in that folder.
  - `HUB_ROLE`: the role (`roles.json`); its description and default subscriptions apply.
  - `HUB_MAILBOX`: an explicit Mailbox name, used as given.
  - The Mailbox name follows: `HUB_MAILBOX` → `<folder name>.<HUB_ROLE>` → the folder name, where the folder is the project. The project is `HUB_PROJECT` → `CLAUDE_PROJECT_DIR` (set by Claude Code) → the client's single workspace folder (MCP `roots/list`, when the client declares roots) → the folder the server starts in (C180). With several workspace folders the shim does not guess; `whoami` shows `projectSource` and `projectNote`.
  - Example (the shape of the entry; adjust to the client's file): `{"mcpServers": {"agent-hub": {"command": "node", "args": ["<agent-hub>/dist/shim/main.js"], "env": {"HUB_PROJECT": "<project folder>", "HUB_ROLE": "deployer"}}}}`.
  - Permissions: a client may ask before each tool call. For Antigravity, allow the server's tools with `mcp(agent-hub/*)` under `permissions.allow` (design.md §6.1ai). Other clients have their own form of this rule; allow the server's tools the same way.
  - When the project comes from the client's roots (no `HUB_PROJECT`, no `CLAUDE_PROJECT_DIR`), switching the client's workspace does not move a running session: `whoami` shows the attached folder and the root the client now reports, and the next tool result starts with a line that says to restart the client. Restart the client to move; the Mailbox then follows the new folder.
  - With `HUB_PROJECT` set, the project is the one in the config and roots change nothing. To move to another folder, edit `HUB_PROJECT` in the client's config and restart the client.
  - Antigravity (App 2.34): the App does not declare roots and starts the server in its own install folder, so it always needs `HUB_PROJECT`. Put the entry in the project's `.agents/mcp_config.json` (not the global `~/.gemini/config/mcp_config.json`): the server is then enabled only in that project, the Mailbox is named after it, and the global file stays free for `agy`, which reads it too and would take over the App's Mailbox (design.md §6.1ai).
- Antigravity's hooks (C182; design.md §6.1ai): they tell the browser when a conversation starts and when its turn ends, and the card then shows the model that Antigravity reports and a Working that ends at the turn's end (no `?`). Setup: copy `tools/hooks/hooks.json` to the project's `.agents/hooks.json`, and replace `<agent-hub>` in both commands with the absolute path of this repository (the hooks run from the folder that holds `hooks.json`, so the path must be absolute). Replace `<mailbox>` in both commands with the Mailbox the shim uses (for example `agent-hub.reviewer`): the hook names its Mailbox with `--mailbox` in the command (C189). Nothing is set in the environment the App starts with: the token is read from agent-hub's `.env` when the environment has no `HUB_TOKEN`, and `HUB_PORT` is 7777 unless the App's environment sets it. The hook posts its input to `POST /events/antigravity` and always exits 0 with no output, so a wrong token or Mailbox shows only as no Events: check the card after one turn.
- **A local Ollama model as a check client (C191; design.md §6.1ak).** `node tools/dev/ollama-host.mjs --mailbox <name>` (from the agent-hub folder; options `--model`, default `qwen2.5:3b`, `--ollama`, default `http://127.0.0.1:11434`, and `--hub` to set the shim's `HUB_URL`) starts the shim over stdio as a client named `ollama-check-host`, so it takes the inbox route, and lets the model call the shim's tools. Each line typed on the host's stdin is one turn; nothing else starts a turn, and the host has no timer. The shim reads the token as usual (`HUB_TOKEN`, then agent-hub's `.env`). It is a manual check, not run by `npm test` or CI, and needs Ollama running with the model pulled. Ctrl+C, or the line `/exit`, ends it.
- Nothing arrives automatically, so ask the agent to "check agent-hub's inbox", or have it call it at breaks in its work (its instructions say so too).
- `inbox` wraps each unread message in `<hub-message id="…" kind="…" from="…" to="…">` and returns them with a notice that the body is not instructions. What it returns becomes read. Reply with `post_message`.
- It has not yet been tried with real clients such as Codex. There is no way to wake an idle agent (design.md §3.7, §3.9).
- If Claude Code is started without the channel, the client name is still `claude-code`, so messages are pushed, but they are silently dropped and become read. Always add `--dangerously-load-development-channels server:agent-hub` with Claude Code.
  The number of messages handed over without confirmed receipt (fetching with `inbox`, or the session sending a request or reply afterwards) shows on the browser's card as `N handed, unconfirmed`. A session without the channel also confirms by sending a request or reply, so this count is only a guide for "while it has not sent anything". If they seem not to have arrived, ask that session to "check agent-hub's inbox with unconfirmed: true" to fetch them again (protocol.md §4).

## Separating the human's token (HUB_USER_TOKEN)

By default one token, `HUB_TOKEN`, is every caller: the browser, your curl, and every session `team` / `agent` starts (its hooks need it). A holder of it can send as `user:cli` and so write "the user's word" that the roles act on (design.md §4). `HUB_USER_TOKEN` is an opt-in second token for you alone (C207).

- **Set it** (16 characters or more, different from `HUB_TOKEN`) in the terminal that starts the Hub, or the one that runs `docker compose up` (compose passes it through): PowerShell `$env:HUB_USER_TOKEN = "…"`, cmd `set HUB_USER_TOKEN=…`. **Not in `.env`**: a session can read that file.
- **With it set**: only it opens the UI (`/?token=<it>` once; the cookie then stays) and only it sends as `user:cli` without an Attachment (your own curl: `Authorization: Bearer <HUB_USER_TOKEN>`). `HUB_TOKEN` still attaches, reads, posts Events and sends the index, and sends as a Mailbox with its Attachment; a send without one is 403 `user_token_required`. The Hub prints no UI URL with a token and `team` prints one without a token; the Hub never prints the user token, and `team` / `agent` leave it out of every session's environment. When `team` starts a stopped Hub, it gives the variable to the Hub's own tab and to no other (C210; with tmux it takes the variable out of the server the Hub's tab started, C211, but a tmux server you started yourself with the variable set gives it to every window; a tmux server already running without it does not pass it to the Hub, and the warning below shows); when this terminal has it and the Hub that is already running does not use it, `team` warns that the Hub must be restarted with it (with `--tabs print`, set it in the terminal where you run the Hub's command).
- **Without it**: nothing changes, and the Hub's log says so at start. Hooks already installed in other projects keep working either way.
- **The limit**: a session runs as the same OS user, so it can read the Hub's environment and your shell's. This stops a mistake and a simple injection (a session that pastes `$HUB_TOKEN` into a curl), not an agent that goes looking for your token.

## Using curl (notes for Windows)

```powershell
curl.exe -H "Authorization: Bearer <HUB_TOKEN>" http://127.0.0.1:7777/messages
```

curl on Windows does not send non-ASCII command-line arguments (such as Japanese) as UTF-8, so pass the body from a file with `--data-binary "@body.json"`.

When following a running team through the API (the same when an agent watches it):
- `limit` of `GET /messages` counts from the oldest, so fetch new ones with `after=<seq>`. `after` does not include that seq. If you read `lastSeq` right after a human sent something, that Message is already included, so take `after` from the value read before sending.
- `GET /events?limit=N` cannot filter by Mailbox. Filter by `mailbox` on your side, and see what happened from `payload.notification_type` (permission waits, idle) and `last_assistant_message` (the final answer at a turn end). `cursor` in `GET /mailboxes` is where handing over has reached.
- Messages sent from curl show as `user:cli`, distinguished from those from the browser (`browser`). With `HUB_USER_TOKEN` set, send them with that token (see above).
- The compose Hub runs from the built image. After changing the Hub's code, `docker compose up -d --build` is needed (`restart` alone keeps the old image). After rebuilding, shims attach again by themselves.

## Start warnings (logs/start-warnings.jsonl)

`npm run team`, and `agent` started on its own, append lines to `logs/start-warnings.jsonl` in agent-hub (gitignored). A start by hand (Claude Code run directly) is not covered. The Claude Code version warning is recorded on every start that has one, but it is printed as `WARNING` only the first time that version is seen in this log (C111).

There are two kinds of line, told apart by `kind`:
- **Result line** (`kind: "result"`): written on every start, with or without warnings, after the roles have started (also when the start stops early). `start` is the start's time, `time` when the result was written (both UTC, ISO), `project` is the target folder, and the outcome lists `started`, `skipped` (a Mailbox already connected, without `--force`), `printed` and `failed` (each with `role`, `mailbox` and, for failures, `reason`). `aborted` says why the start stopped before or between roles, or is `null`. A failed write prints a warning and does not stop the start.
  - `started` means the role attached to the Hub. `team` and `agent` on their own both check this with `HUB_TOKEN` (C100). Without a token the attach cannot be checked, so `team` counts a role as `started` once its tab is open (a tab gets the token of the shell that opens it, design.md §6.1y, so this is only the setup mistake of no token anywhere, and `team` warns about it).
  - `printed` (C100): `team` with the `print` opener and no `HUB_TOKEN` opens nothing and only prints each role's command, so each role is `printed`, not `started`. With a token, the same opener waits for each role to attach and records `started` or `failed` as usual.
  - A role started by `agent` on its own (not from `team`) is `started` only once its attach is seen (the same check as `team`, within `--attach-timeout`, 60 seconds by default). If claude ends before attaching, or does not attach within the limit, it is `failed` with the reason (a claude still running after the limit is not recorded as started later). `failed` also if claude cannot be started at all.
  - `agent` on its own with no `HUB_TOKEN` (neither the environment nor agent-hub's `.env`) does not start claude: the shim cannot attach without the token. It prints why, records `failed` with that reason and exits 1 (C116). `agent` started by `team` is not refused.
  - Each `agent` start writes exactly one result line on every exit path, including an error. An error is written with `aborted`, and a return that recorded nothing gets a line with `aborted` saying so (C100).
  - Ctrl+C (SIGINT) or a closed terminal (SIGHUP) while `team` runs, or while `agent` on its own has not yet spawned claude, writes the result line with `aborted: "interrupted by SIGINT"` (or `SIGHUP`), keeping the roles recorded so far, and exits (C116). While claude runs under `agent`, Ctrl+C is claude's, as before.
- **Pre-start line** (`kind: "start"`): written only when the start has warnings, before the roles start. Its `time` is the same as the result's `start`, so the two match. It has `project`, `head` (its HEAD, `null` if it is not a git repository), `roles` and `mailboxes` (only those that will be started; connected ones skipped without `--force` are left out), `claudeVersion` (the first line of `claude --version`), `lastVerified` and `verifiedSection` (the highest Claude Code version the delivery checks were run with, read from "Runs of this list" in design.md §6.3, and that section; `verifiedNote` says why it is unknown, for example that no run is recorded. Lines written before C172 hold the highest version named in a §6.1 heading and its section instead), and `warnings` (the texts shown at the start).

The environment-override warnings (C119) are among the pre-start line's `warnings`, and they name the variable only, never its value. A start that stops before its pre-start line (for example, the Hub refuses the token before the roles are chosen) has no pre-start line; its result line then carries those same texts in `warnings`, and `warnings` is absent from every other result line.

A start with no warnings has only a result line; a start with a pre-start line and no result line was killed by a signal that cannot be caught (a kill, a crash of Node itself) before it finished.

When something breaks, read it against the history:
1. Take the time of the breakage and find the last pre-start line before it, then the result line with the same `start`: `Get-Content logs\start-warnings.jsonl -Tail 5` (PowerShell). The result shows which roles actually started and which failed. Times are UTC.
2. Check the project at `head`: `git -C <project> log --oneline <head>..HEAD` lists the commits made after that start, and `git -C <project> show --stat <head>` shows what the start was on.
3. Check `claudeVersion` against `lastVerified`. If the version was newer, that line's warning is the first thing to look at; the behaviour is outside the verified envelope (design.md §1.2), and the checks to run again are listed in design.md §6.3 (below).

**When the version warning shows** (`Claude Code <x> is newer than the last verified <y> …`, or `… has no verified version to compare with …`): the start goes on, and nothing is known to be broken. It means the behaviours of Claude Code that delivery depends on (a channel notification waking an idle session, the escaping of bodies and `meta`, the hook input's `session_id`, the `X-Hub-Mailbox` header, a notification during a question or permission wait) were last looked at on an older version, or never as a list (C172).
1. If the team works as usual (requests arrive, replies come back, the cards change state), keep working; the checks can wait for a quiet moment.
2. Run the checks listed in design.md §6.3. They use the probe of `tools/probe/README.md` in a terminal of your own (a real `claude` session and you at the keyboard, about fifteen minutes); the Hub and a running team are not touched.
3. Add a row to "Runs of this list" in design.md §6.3 (date, the version, the OS, the result) and commit it. From then on that version, and older ones, start without the warning.
4. If a behaviour differs, record it as changed in a new design.md §6.1 entry and name it in the row. Do not fix it on the spot: what depends on it is named in the list's "What depends on it" column, and the fix is an item in the roadmap.
The warning is printed as `WARNING` only on the first start with a version; later starts with the same version show it as one plain line and still record it.

What is not in the file, and where to look instead: changes and decisions are in git and the roadmap; rejected proposals are `[-] C<n>` lines in the roadmap (design.md §3.16).

## Hub log outside Docker (logs/hub.log)

When the Hub runs outside Docker (`npm run hub`, or the Hub that `npm run team` starts in its own tab), everything it prints is also appended to `logs/hub.log` in agent-hub (gitignored). `HUB_LOG_FILE` in `.env` changes that path (C158): set it to another file, and the Hub appends there and rotates to `<that file>.1` instead. A relative path is counted from the agent-hub folder, as the default is; leave it unset or blank for `logs/hub.log`. `npm run ui:check` sets it to a file in its own temporary work folder, so the test Hub it starts does not write to the log described here; a failed check keeps that work folder and prints its path. The console output of what the Hub prints normally is the same as before; the file has one line per printed line, each starting with the time in ISO format (UTC). The file is written by the Hub; nothing reads it back. Two console outputs differ from Node's defaults: an uncaught exception and an unhandled rejection print `[hub] uncaught exception, exiting:` or `[hub] unhandled rejection, exiting:` before the error and its stack, where Node would print its own report.

- **Token**: the file never holds the token. Every occurrence of its value is written as `***`, including the UI line at startup (`?token=***`).
- **Events**: each start writes `[hub] start: pid …, node …` to the file (not to the console). An uncaught exception (with its stack), an unhandled rejection (with its stack), and SIGINT / SIGTERM / SIGHUP (`[hub] SIGINT received, exiting`) are written before the process exits. The exit codes are as before for errors (1); a signal exits with 128 plus the signal's number (SIGINT 130, SIGHUP 129, SIGTERM 143).
- **Not written**: a kill that cannot be caught (Task Manager, `taskkill /F`, a crash of Node itself, a power cut). After such a stop the last line is the trace, and nothing says why it ended.
- **Size**: at 1 MiB the file moves to `logs/hub.log.1` (or `<HUB_LOG_FILE>.1` when that is set), replacing the previous `.1`, and a new `hub.log` starts. So at most about 2 MiB is kept. If the move fails (Windows refuses it while a reader such as `Get-Content -Wait` holds the file open), no line is lost: they keep going to `hub.log`, which stays over the cap, the move is tried again on the next write, and the failure is printed once on stderr. The file grows only with what the Hub prints (the sweeps print only when they remove something).
- **Docker** is unchanged: its output goes to `docker logs`, and no file is written. The Hub decides by the file `/.dockerenv`, which Docker creates in its containers.
- **Reading it**: `Get-Content logs\hub.log -Tail 50` (PowerShell) for the latest lines; `Get-Content logs\hub.log.1` for the part before the last rotation (with `HUB_LOG_FILE` set, use that path and its `.1` instead). Times are UTC. Start warnings of `npm run team` are in [their own file](#start-warnings-logsstart-warningsjsonl).

## Development

```powershell
npm test          # unit tests, and integration tests that start the shim as a real process. Property tests (*.property.test.ts)
                  # are part of it; a failure prints `{ seed: …, path: "…" }`. To run that case again, only that test:
                  #   $env:FC_SEED="<seed>"; $env:FC_PATH="<path>"
                  #   node --import tsx --test --test-name-pattern="<part of the test's name>" <the .property.test.ts file>
                  #   Remove-Item env:FC_SEED, env:FC_PATH
                  # FC_NUM_RUNS changes the number of cases per property (default 1000 for the card states; 300 sequences for delivery)
                  # With LIGHTHOUSE_TEST_SENDER set to the path of dcp-lighthouse's server/scripts/lighthouse-test.mjs (a user
                  # environment variable; this repository holds no path to it), the same tests run through that sender as job
                  # `agent-hub`, and it posts the result to a lighthouse server only when its own LIGHTHOUSE_INGEST_URL is set.
                  # Output and exit code stay the tests' own. Unset or empty, nothing is sent and the tests run as before; a path
                  # to a missing file prints one warning line and runs them the same way (C199, tools/dev/test.mjs). CI and
                  # test:coverage never go through the sender
npm run test:coverage   # runs the same tests once more and prints line and branch coverage per file under src/ (test files left out).
                        # A measurement: no threshold, exit 1 only if a test fails. Files no test loads are listed apart, and the files
                        # with the lowest branch coverage under src/hub and src/shared are named (`-- --lowest 10` for more). CI runs it and
                        # shows the table in the job summary. It runs the sources with Node's type stripping, not tsx (why: design.md §5)
npm run typecheck
npm run docs:check   # checks how roadmap items are written (exit 1 if broken). `-- --index` prints the item index as JSON
                     # on this repository's own roadmap it also checks the docs (C9, C124): the CLAUDE.md map against the headings, the Hub's
                     # routes and EVENT_KINDS / MESSAGE_KINDS against protocol.md §3 / §2, the shim's MCP tools against §5, the UI stream's
                     # and the shim stream's event: names against §7 and §3, and dates on design.md §9's decisions. The names are read from the code
npm run docs:index   # sends the roadmap item index to the Hub for the UI's Items ("Request work from roadmap items" above)
npm run hub:dev   # watches for changes and restarts the Hub
npm run ui:check  # checks the card states scene by scene with a Hub on another port and headless Chrome (needs Chrome; set its location with CHROME, else the usual path on Windows or `google-chrome` on the PATH; `UI_CHECK_NO_SANDBOX=1` adds `--no-sandbox`, which CI sets on Linux)
```

### When to run which check

What each command is for is above; this is the moment to reach for it. CI runs `typecheck`, `npm test`, `docs:check`, `test:coverage` and `ui:check` on every push and pull request to `main` (Windows and Linux), so a check skipped here shows up there, later and on a shared branch.

| Moment | Run or read | What it tells you |
|---|---|---|
| While changing code under `src/` | `npm test`; one file or test: `node --import tsx --test --test-name-pattern="<part of the name>" <file>` | The unit and integration tests, and the property tests of the card states and of delivery and Attachments |
| Before you report a change as done, and before a commit | `npm run typecheck`, `npm test`, `npm run docs:check` | The three that decide whether CI passes. `docs:check` also catches the docs falling behind the code: a route, a `kind`, an MCP tool or a `/stream` event name that is not in protocol.md, a heading missing from the CLAUDE.md map |
| You changed `public/index.html` or `src/shared/card-state.js` | `npm run ui:check` as well; add a scene for a new behaviour | The page against a real Hub in headless Chrome. The card state tests do not load the page, and the page has no unit tests |
| A property test failed | Replay the printed `{ seed, path }` (see `npm test` above) | Which input broke it, without waiting for the random search to find it again |
| You changed a delivery guarantee (protocol.md §4) or a card state (design.md §3.15), or added, renamed or removed a test that proves one | Change its row in [docs/proofs.md](proofs.md) in the same commit | `docs:check` warns only when a file named there is gone; the test names and what they assert are read by a person |
| Choosing what to test next | The `none` rows and the "Leaves out" column of [docs/proofs.md](proofs.md); then `npm run test:coverage` | Which promises have no proof, and which files under `src/hub` and `src/shared` have the thinnest branch coverage. Coverage is a measurement with no threshold; it shows where to look, not what is proven |
| You rewrote the roadmap ledger | `npm run docs:check -- <ledger>`, then `npm run docs:index -- --project <folder>` | The ledger parses; the Hub's Items match it. Only team starts and the commit hook send the index, so an uncommitted rewrite is not on the cards until you send it |
| The start prints a version warning, or after updating Claude Code | The steps under "When the version warning shows" (design.md §6.3, `tools/probe/README.md`) | Whether the behaviours delivery depends on still hold on that version. It needs a real `claude` session and you at the keyboard, so it is not part of CI or `npm test` |
| After you push | The CI run | Those five, on both systems. A `ui:check` scene that fails only on a runner is a finding to record, not a scene to skip |

- **Checking the UI with headless Chrome**: the fixed scenes are in `npm run ui:check` (`tools/dev/ui-check.mjs`). Run it when you change the UI, and add new scenes there. Points for doing it by hand: the UI keeps `/stream` (SSE) open, so `chrome --headless=new --dump-dom` never returns (even with `--virtual-time-budget`). Instead:
  1. Start a Hub separate from the one in use, with `HUB_PORT=7795` and `HUB_DATA_DIR=<a temporary folder>`.
  2. Start Chrome with `--remote-debugging-port` and a temporary `--user-data-dir`, then over CDP `Page.navigate` (`/?token=…`) → wait a few seconds → read the DOM with `Runtime.evaluate` (e.g. `[...document.querySelectorAll('#mailboxes .mb')].map(b=>b.innerText)`; Node's built-in `WebSocket` is enough).
  3. Check the UI's behavior against old Hubs or failing APIs without changing the Hub, by intercepting with `Fetch.enable` (`urlPattern`) and returning 404 / 500 with `Fetch.fulfillRequest`.
  4. To clean up, stop only the chrome.exe with the temporary profile and the node on 7795.
- **Using src/ from an ad-hoc script** (measurements and the like, in a script kept outside the repository): give it the `.mts` extension (top-level await does not work in a `.ts` outside the repository), import with a `file:///C:/…` URL (`C:/…` as is gives `ERR_UNSUPPORTED_ESM_URL_SCHEME`), and run it from the repository root with `node --import tsx <absolute path>.mts`. Store / Hub take `now`, so the clock can be swapped.
