// HUB_USER_TOKEN: the human's own token, opt-in (C207, design.md §4). Pure checks so the start-up rules can be tested

export const USER_TOKEN_NOT_SET_WARNING =
  'HUB_USER_TOKEN is not set, so any holder of HUB_TOKEN (every session `team` / `agent` starts has it) can send as the human. See design.md §4 and usage.md "Separating the human\'s token"'

// The reason the Hub must not start with these tokens, or null when they are usable. userToken '' / undefined means not set
export function userTokenProblem(token: string, userToken: string | undefined): string | null {
  if (!userToken) return null
  if (userToken.length < 16) return 'Set HUB_USER_TOKEN to 16 characters or more (or unset it)'
  if (userToken === token) return 'HUB_USER_TOKEN is the same as HUB_TOKEN, so it separates nothing. Use a different value (or unset it)'
  return null
}

// The line the Hub prints for the UI. The user token is never printed: the log is a file in this folder that a session can read
export function uiLine(shown: string, port: number, token: string, userToken: string | undefined): string {
  if (userToken) return `[hub] UI: http://${shown}:${port}/ (open it once with ?token=<HUB_USER_TOKEN>; the cookie then stays)`
  return `[hub] UI: http://${shown}:${port}/?token=${token}`
}
