// The environment a Claude Code session gets from `team` / `agent` (C207). A session can read it, so the human's token must not be in it,
// even when the terminal that started the team has HUB_USER_TOKEN set. HUB_TOKEN is the one the hooks and the shim need

export function withoutUserToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { HUB_USER_TOKEN: _dropped, ...rest } = env
  return rest
}

export function sessionEnv(base: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  return { ...withoutUserToken(base), ...extra }
}

// The UI line `team` prints for a Hub that takes only the user token: no token in the URL, and the way to open it once
export function userTokenUiLine(hubUrl: string, projectDir: string, fragment: string): string {
  return `UI: ${hubUrl}/#${fragment} (this Hub takes only HUB_USER_TOKEN: open ${hubUrl}/?token=<your user token> once, then this URL; project ${projectDir})`
}
