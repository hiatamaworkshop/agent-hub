// The environment a Claude Code session gets from `team` / `agent` (C207). A session can read it, so the human's token must not be in it,
// even when the terminal that started the team has HUB_USER_TOKEN set. HUB_TOKEN is the one the hooks and the shim need

export function withoutUserToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Any case: Windows reads a variable by any case of its name, and a copy of process.env keeps the case it was set with (C211)
  return Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== 'HUB_USER_TOKEN'))
}

export function sessionEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  return { ...withoutUserToken(base), ...extra }
}

// The UI line `team` prints for a Hub that takes only the user token: no token in the URL, and the way to open it once
export function userTokenUiLine(hubUrl: string, projectDir: string, fragment: string): string {
  return `UI: ${hubUrl}/#${fragment} (this Hub takes only HUB_USER_TOKEN: open ${hubUrl}/?token=<your user token> once, then this URL; project ${projectDir})`
}

// Run `open` (the call that opens one tab) with HUB_USER_TOKEN in this process's environment, so that tab, and only that tab, inherits it
// (C210: the Hub's own tab). The variable is removed again afterwards, whatever `open` does. No value: nothing changes
export function withUserToken<T>(value: string | undefined, open: () => T): T {
  if (!value) return open()
  process.env.HUB_USER_TOKEN = value
  try {
    return open()
  } finally {
    delete process.env.HUB_USER_TOKEN
  }
}

// `team` has HUB_USER_TOKEN and the running Hub does not use it (it was started without, or an opener did not pass it on)
export const USER_TOKEN_UNUSED_WARNING =
  'HUB_USER_TOKEN is set in this terminal, but the Hub is not using it: it was started without it, so any holder of HUB_TOKEN can still send as the human. Stop the Hub and start it again with HUB_USER_TOKEN set (usage.md, "Separating the human\'s token")'
