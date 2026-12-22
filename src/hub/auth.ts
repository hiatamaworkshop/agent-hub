// 認証 (protocol.md §1, design.md §4)。shim / hooks は Bearer、ブラウザは cookie
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'

export const COOKIE_NAME = 'hub_session'

// 'user-bearer': a Bearer that may send as the human (HUB_USER_TOKEN, or HUB_TOKEN while no user token is set). 'bearer': HUB_TOKEN once HUB_USER_TOKEN is set (C207)
export type AuthKind = 'bearer' | 'user-bearer' | 'cookie'
export type AuthEnv = { Variables: { auth: AuthKind } }

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export class Auth {
  // cookie にはトークンそのものではなく派生値を入れる
  readonly cookieValue: string
  private readonly token: string
  private readonly userToken: string | null

  // userToken (C207): the human's own token. When it is set, the cookie and `?token=` come from it alone, and a Bearer HUB_TOKEN is not the human
  constructor(token: string, userToken?: string | null) {
    this.token = token
    this.userToken = userToken || null
    this.cookieValue = createHmac('sha256', this.userToken ?? token).update('agent-hub browser session').digest('base64url')
  }

  get userTokenSet(): boolean {
    return this.userToken !== null
  }

  // A Bearer token: which kind it is, or null when it matches neither
  bearerKind(t: string | undefined): 'bearer' | 'user-bearer' | null {
    if (t === undefined) return null
    if (this.userToken !== null) {
      if (same(t, this.userToken)) return 'user-bearer'
      return same(t, this.token) ? 'bearer' : null
    }
    return same(t, this.token) ? 'user-bearer' : null
  }

  // `?token=` of the UI: the user token when one is set, else HUB_TOKEN
  checkUiToken(t: string | undefined): boolean {
    return t !== undefined && same(t, this.userToken ?? this.token)
  }

  // Authorization があればそれだけで判定する (誤ったトークンを cookie で救わない)
  middleware(): MiddlewareHandler<AuthEnv> {
    return async (c, next) => {
      const header = c.req.header('authorization')
      if (header !== undefined) {
        const m = /^Bearer\s+(.+)$/i.exec(header)
        const kind = m ? this.bearerKind(m[1]) : null
        if (kind === null) return c.json({ error: 'unauthorized' }, 401)
        c.set('auth', kind)
        return next()
      }
      const cookie = getCookie(c, COOKIE_NAME)
      if (cookie === undefined || !same(cookie, this.cookieValue)) return c.json({ error: 'unauthorized' }, 401)
      // cookie 認証の状態変更は同一オリジンからだけ受け付ける (CSRF 対策)
      if (!SAFE_METHODS.has(c.req.method) && c.req.header('origin') !== new URL(c.req.url).origin) {
        return c.json({ error: 'forbidden_origin' }, 403)
      }
      c.set('auth', 'cookie')
      return next()
    }
  }
}
